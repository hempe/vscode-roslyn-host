// Download, checksum and install of netcoredbg from its GitHub release, without `vscode`, so it
// runs in unit tests against a local fake server. `netcoredbgDownloader.ts` wraps it in VS Code's
// progress notification.

import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { extractTarGz, extractZipPrefix } from "../shared/archive.js";
import { DownloadUnreachableError, DownloadStalledError, downloadFile, type ExpectedFile, type Reporter } from "../shared/httpDownload.js";
import { installVersioned } from "../shared/versionedInstall.js";
import { ARCHIVE_PREFIX, archiveKind, binaryRelPath, DebugRid, releaseAssetUrl } from "./netcoredbgPackage.js";
import { debugSetting } from "../identity.js";

export interface ResolvedDebugger {
  rid: DebugRid;
  version: string;
  /** Absolute path to the extracted directory. */
  dir: string;
  /** Absolute path to the `netcoredbg` executable. */
  binaryPath: string;
}

/** Raised when GitHub can't be reached, so callers can point at the `debuggerPath` escape hatch. */
export class DebuggerUnreachableError extends Error {
  constructor(cause: unknown) {
    super(
      "Could not download the .NET debugger from GitHub. Check your internet connection or proxy " +
        "(VS Code's 'http.proxy' setting or the HTTPS_PROXY environment variable), " +
        `or set '${debugSetting("debuggerPath")}' to a locally built netcoredbg.`,
    );
    this.name = "DebuggerUnreachableError";
    this.cause = cause;
  }
}

export interface DebuggerInstallOptions {
  /** The pinned checksum; `undefined` installs unverified (only for an unpinned version override). */
  expected: ExpectedFile | undefined;
  report: Reporter;
  signal?: AbortSignal;
  stallTimeoutMs?: number;
  /** Where to download from instead of the GitHub release (tests). */
  assetUrl?: string;
}

export function debuggerDir(storageRoot: string, version: string, rid: DebugRid): string {
  return path.join(storageRoot, "netcoredbg", version, rid);
}

export async function installDebugger(
  storageRoot: string,
  rid: DebugRid,
  version: string,
  options: DebuggerInstallOptions,
): Promise<ResolvedDebugger> {
  const ridDir = debuggerDir(storageRoot, version, rid);
  await installVersioned({
    ridDir,
    entryRelPath: binaryRelPath(rid),
    populate: async (tmpDir, archivePath) => {
      try {
        await downloadFile(options.assetUrl ?? releaseAssetUrl(rid, version), archivePath, options.report, "the .NET debugger", {
          signal: options.signal,
          stallTimeoutMs: options.stallTimeoutMs,
          expected: options.expected,
        });
      } catch (err) {
        throw err instanceof DownloadUnreachableError || err instanceof DownloadStalledError
          ? new DebuggerUnreachableError(err)
          : err;
      }
      options.report("Extracting…");
      if (archiveKind(rid) === "zip") {
        await extractZipPrefix(archivePath, ARCHIVE_PREFIX, tmpDir);
      } else {
        // tar keeps the `netcoredbg/` wrapper directory, so extract and then unwrap it.
        const raw = `${archivePath}.raw`;
        try {
          await extractTarGz(archivePath, raw);
          await fsp.rename(path.join(raw, "netcoredbg"), tmpDir);
        } finally {
          await fsp.rm(raw, { recursive: true, force: true });
        }
      }
      const tmpBinary = path.join(tmpDir, binaryRelPath(rid));
      if (await fsp.access(tmpBinary).then(() => true, () => false)) {
        // Extraction does not always preserve the executable bit.
        await fsp.chmod(tmpBinary, 0o755);
      }
    },
  });
  return { rid, version, dir: ridDir, binaryPath: path.join(ridDir, binaryRelPath(rid)) };
}
