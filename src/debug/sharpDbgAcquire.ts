// Ours. Download, checksum and install of our SharpDbg build (sharpDbgPackage.ts), without `vscode`,
// so it runs in unit tests against a local fake server. sharpDbgDebugger.ts wraps it in VS Code's
// progress notification. Unlike netcoredbg's, there is no unverified download: a version without
// a pin is refused.

import * as path from "node:path";
import { extractZipPrefix } from "../shared/archive.js";
import { DownloadStalledError, DownloadUnreachableError, downloadFile, type ExpectedFile, type Reporter } from "../shared/httpDownload.js";
import { installVersioned, isInstalled } from "../shared/versionedInstall.js";
import { debugSetting } from "../identity.js";
import { SHARPDBG_ENTRY, SHARPDBG_PLATFORM, sharpDbgAssetUrl } from "./sharpDbgPackage.js";

export interface InstalledSharpDbg {
  version: string;
  /** The unpacked folder. */
  dir: string;
  /** SharpDbg.Cli.dll in it. */
  entryPath: string;
}

/** The release cannot be reached (offline, proxy, GitHub down). */
export class SharpDbgUnreachableError extends Error {
  constructor(cause: unknown) {
    super(
      "Could not download SharpDbg from GitHub. Check your internet connection or proxy " +
        "(VS Code's 'http.proxy' setting or the HTTPS_PROXY environment variable), " +
        `set '${debugSetting("sharpDbgPath")}' to a SharpDbg you built, or set '${debugSetting("debugger")}' to netcoredbg.`,
    );
    this.name = "SharpDbgUnreachableError";
    this.cause = cause;
  }
}

/** The version has no pinned checksum (a build not made by this extension's workflow). */
export class SharpDbgNotPinnedError extends Error {
  constructor(version: string) {
    super(
      `SharpDbg ${version} has no pinned checksum in this extension, so it is not downloaded. ` +
        `Set '${debugSetting("sharpDbgPath")}' to a SharpDbg you built, or '${debugSetting("debugger")}' to netcoredbg.`,
    );
    this.name = "SharpDbgNotPinnedError";
  }
}

export interface SharpDbgInstallOptions {
  /** The pin; `undefined` refuses the download. */
  expected: ExpectedFile | undefined;
  report: Reporter;
  signal?: AbortSignal;
  stallTimeoutMs?: number;
  /** Where to download from instead of the release (tests). */
  assetUrl?: string;
}

export function sharpDbgDir(storageRoot: string, version: string): string {
  return path.join(storageRoot, "sharpdbg", version, SHARPDBG_PLATFORM);
}

export function sharpDbgCacheRoot(storageRoot: string): string {
  return path.join(storageRoot, "sharpdbg");
}

function installed(storageRoot: string, version: string): InstalledSharpDbg {
  const dir = sharpDbgDir(storageRoot, version);
  return { version, dir, entryPath: path.join(dir, SHARPDBG_ENTRY) };
}

/** The cached copy, or undefined. */
export async function cachedSharpDbg(storageRoot: string, version: string): Promise<InstalledSharpDbg | undefined> {
  return (await isInstalled(sharpDbgDir(storageRoot, version), SHARPDBG_ENTRY)) ? installed(storageRoot, version) : undefined;
}

export async function installSharpDbg(storageRoot: string, version: string, options: SharpDbgInstallOptions): Promise<InstalledSharpDbg> {
  const cached = await cachedSharpDbg(storageRoot, version);
  if (cached) {
    return cached;
  }
  const expected = options.expected;
  if (!expected) {
    throw new SharpDbgNotPinnedError(version);
  }
  await installVersioned({
    ridDir: sharpDbgDir(storageRoot, version),
    entryRelPath: SHARPDBG_ENTRY,
    populate: async (tmpDir, archivePath) => {
      try {
        await downloadFile(options.assetUrl ?? sharpDbgAssetUrl(version), archivePath, options.report, "SharpDbg", {
          signal: options.signal,
          stallTimeoutMs: options.stallTimeoutMs,
          expected,
        });
      } catch (err) {
        throw err instanceof DownloadUnreachableError || err instanceof DownloadStalledError ? new SharpDbgUnreachableError(err) : err;
      }
      options.report("Extracting…");
      await extractZipPrefix(archivePath, "", tmpDir);
    },
  });
  return installed(storageRoot, version);
}
