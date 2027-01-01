// Ours. The .NET assemblies the Roslyn server loads as extensions (`--extension`): the ones other
// extensions add through the API (addServerExtensions) and the ones their manifests list under the C#
// extension's key (identity.ts, SERVER_EXTENSION_MANIFEST_KEY). The controller reads `paths()` at every
// start. Free of `vscode`, so it is unit-tested (test/host/serverExtensions.test.ts).

import * as path from "node:path";
import { SERVER_EXTENSION_MANIFEST_KEY, SERVER_EXTENSION_SKIPPED_PUBLISHERS } from "../identity.js";

export interface Disposable {
  dispose(): void;
}

export class ServerExtensionRegistry {
  /** Assembly → how many API registrations hold it; a Map keeps the order they came in. */
  private readonly added = new Map<string, number>();
  private manifest: readonly string[] = [];

  /** Throws unless `file` is an absolute path of an existing .dll; returns it normalised. */
  static validate(file: string, exists: (file: string) => boolean): string {
    if (!path.isAbsolute(file)) {
      throw new Error(`${file} is not an absolute path; server extensions are given by their full path.`);
    }
    const normal = path.normalize(file);
    if (!/\.dll$/i.test(normal)) {
      throw new Error(`${normal} is not a .dll; the server loads .NET assemblies as extensions.`);
    }
    if (!exists(normal)) {
      throw new Error(`${normal} does not exist.`);
    }
    return normal;
  }

  /** Adds assemblies until the returned Disposable is disposed (once; a second dispose does nothing). */
  add(files: readonly string[]): Disposable {
    const unique = [...new Set(files)];
    for (const file of unique) {
      this.added.set(file, (this.added.get(file) ?? 0) + 1);
    }
    let disposed = false;
    return {
      dispose: () => {
        if (disposed) {
          return;
        }
        disposed = true;
        for (const file of unique) {
          const count = (this.added.get(file) ?? 0) - 1;
          if (count > 0) {
            this.added.set(file, count);
          } else {
            this.added.delete(file);
          }
        }
      },
    };
  }

  /** Replaces the assemblies the manifests list; true when the list changed. */
  setManifestPaths(files: readonly string[]): boolean {
    const changed = files.length !== this.manifest.length || files.some((f, i) => f !== this.manifest[i]);
    this.manifest = [...files];
    return changed;
  }

  /** What the server should load: the API's first, then the manifests', each once. */
  paths(): string[] {
    return [...new Set([...this.added.keys(), ...this.manifest])];
  }
}

export interface ManifestSource {
  id: string;
  extensionPath: string;
  packageJSON: { contributes?: Record<string, unknown> } | undefined;
}

/**
 * The assemblies installed extensions list under SERVER_EXTENSION_MANIFEST_KEY, as full paths inside
 * each extension's folder. Entries that are not strings or point outside the folder are left out, as
 * are the C# extensions' own (SERVER_EXTENSION_SKIPPED_PUBLISHERS).
 */
export function manifestServerExtensions(extensions: readonly ManifestSource[]): string[] {
  const found: string[] = [];
  for (const extension of extensions) {
    const publisher = extension.id.split(".")[0]?.toLowerCase();
    if (SERVER_EXTENSION_SKIPPED_PUBLISHERS.includes(publisher)) {
      continue;
    }
    const listed = extension.packageJSON?.contributes?.[SERVER_EXTENSION_MANIFEST_KEY];
    if (!Array.isArray(listed)) {
      continue;
    }
    for (const entry of listed) {
      if (typeof entry !== "string") {
        continue;
      }
      const full = path.resolve(extension.extensionPath, entry);
      const inside = path.relative(extension.extensionPath, full);
      if (inside.startsWith("..") || path.isAbsolute(inside)) {
        continue;
      }
      found.push(full);
    }
  }
  return found;
}
