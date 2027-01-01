// Ours. Download, checksum and install of the Blazor WebAssembly debugging proxy (BrowserDebugHost)
// from the DevServer package on nuget.org, without `vscode`, so it runs in unit tests against a
// local fake feed. debugProxyDownloader.ts wraps it in VS Code's progress notification. Cached
// like the server and netcoredbg: `<storage>/blazor-debug-proxy/<version>/any/`, installed
// atomically (versionedInstall.ts).

import * as path from "node:path";
import { extractZipPrefix } from "../../shared/archive.js";
import { DownloadStalledError, DownloadUnreachableError, downloadFile, type ExpectedFile, type Reporter } from "../../shared/httpDownload.js";
import { installVersioned, isInstalled } from "../../shared/versionedInstall.js";
import { DEBUG_PROXY_ARCHIVE_PREFIX, DEBUG_PROXY_ENTRY, DEBUG_PROXY_PLATFORM, debugProxyNupkgUrl } from "./debugProxyPackage.js";

export const DEBUG_PROXY_CACHE = "blazor-debug-proxy";

export interface ResolvedDebugProxy {
  version: string;
  /** The folder with BrowserDebugHost.dll and its dependencies. */
  dir: string;
  /** BrowserDebugHost.dll, started with `dotnet exec`. */
  entryPath: string;
}

/** nuget.org could not be reached. */
export class DebugProxyUnreachableError extends Error {
  constructor(cause: unknown) {
    super(
      "Could not download the Blazor WebAssembly debugging proxy from nuget.org. Check your internet connection or proxy " +
        "(VS Code's 'http.proxy' setting or the HTTPS_PROXY environment variable).",
    );
    this.name = "DebugProxyUnreachableError";
    this.cause = cause;
  }
}

export interface DebugProxyInstallOptions {
  /** The pinned checksum; `undefined` installs unverified. */
  expected: ExpectedFile | undefined;
  report: Reporter;
  signal?: AbortSignal;
  stallTimeoutMs?: number;
  /** Where to download from instead of nuget.org (tests). */
  packageUrl?: string;
}

export function debugProxyDir(storageRoot: string, version: string): string {
  return path.join(storageRoot, DEBUG_PROXY_CACHE, version, DEBUG_PROXY_PLATFORM);
}

const resolved = (storageRoot: string, version: string): ResolvedDebugProxy => {
  const dir = debugProxyDir(storageRoot, version);
  return { version, dir, entryPath: path.join(dir, DEBUG_PROXY_ENTRY) };
};

/** The installed proxy of `version`, or `undefined` when it has to be downloaded. */
export async function findDebugProxy(storageRoot: string, version: string): Promise<ResolvedDebugProxy | undefined> {
  return (await isInstalled(debugProxyDir(storageRoot, version), DEBUG_PROXY_ENTRY)) ? resolved(storageRoot, version) : undefined;
}

export async function installDebugProxy(storageRoot: string, version: string, options: DebugProxyInstallOptions): Promise<ResolvedDebugProxy> {
  await installVersioned({
    ridDir: debugProxyDir(storageRoot, version),
    entryRelPath: DEBUG_PROXY_ENTRY,
    populate: async (tmpDir, archivePath) => {
      try {
        await downloadFile(options.packageUrl ?? debugProxyNupkgUrl(version), archivePath, options.report, "the Blazor WebAssembly debugging proxy", {
          signal: options.signal,
          stallTimeoutMs: options.stallTimeoutMs,
          expected: options.expected,
        });
      } catch (err) {
        throw err instanceof DownloadUnreachableError || err instanceof DownloadStalledError ? new DebugProxyUnreachableError(err) : err;
      }
      options.report("Extracting…");
      await extractZipPrefix(archivePath, DEBUG_PROXY_ARCHIVE_PREFIX, tmpDir);
    },
  });
  return resolved(storageRoot, version);
}
