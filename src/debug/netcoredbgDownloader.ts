// Downloads and caches the netcoredbg debug adapter from its GitHub release. The cache is global
// and keyed by version; a `.complete` marker written only after the executable is verified means an
// aborted download never leaves a "usable" cache behind.

import * as path from "node:path";
import * as vscode from "vscode";
import { debuggerPin } from "../shared/downloadPins.js";
import { makeReporter } from "../shared/httpDownload.js";
import { isInstalled } from "../shared/versionedInstall.js";
import { acquireLease, type Lease } from "../shared/cacheLease.js";
import { clearVersionCache, pruneVersionCache } from "../shared/versionedCache.js";
import { debuggerDir, installDebugger, ResolvedDebugger } from "./netcoredbgAcquire.js";
import { binaryRelPath, DebugRid } from "./netcoredbgPackage.js";

// Moved to the vscode-free netcoredbgAcquire.ts so the download path is unit-testable; re-exported
// for the existing importers.
export { DebuggerUnreachableError } from "./netcoredbgAcquire.js";
export type { ResolvedDebugger } from "./netcoredbgAcquire.js";

/**
 * Ensures the given netcoredbg version for `rid` is in the global cache, downloading and extracting
 * it (with a cancellable progress notification) on a cache miss. Returns the resolved executable.
 * The archive is checked against the pinned SHA-512 before extraction; a version without a pin
 * (the `version` setting) is downloaded unverified, with a line in `log`.
 *
 * No ad-hoc code signing is needed on macOS: Samsung already ships the binary linker-signed, and
 * files fetched programmatically carry no `com.apple.quarantine` attribute — verified on
 * macOS arm64. Do not "fix" this by adding a `codesign` step.
 */
export async function ensureDebuggerDownloaded(
  storageRoot: vscode.Uri,
  rid: DebugRid,
  version: string,
  log?: (line: string) => void,
): Promise<ResolvedDebugger> {
  const ridDir = debuggerDir(storageRoot.fsPath, version, rid);
  if (await isInstalled(ridDir, binaryRelPath(rid))) {
    return { rid, version, dir: ridDir, binaryPath: path.join(ridDir, binaryRelPath(rid)) };
  }
  const expected = debuggerPin(version, rid);
  if (!expected) {
    log?.(
      `No pinned checksum for netcoredbg ${version} (${rid}): it is downloaded without an integrity check. ` +
        "Only the versions this extension pins are verified.",
    );
  }
  return vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: `Downloading .NET debugger ${version} (${rid})`,
      cancellable: true,
    },
    async (progress, token) => {
      const controller = new AbortController();
      const subscription = token.onCancellationRequested(() => controller.abort());
      try {
        return await installDebugger(storageRoot.fsPath, rid, version, {
          expected,
          report: makeReporter(progress),
          signal: controller.signal,
        });
      } finally {
        subscription.dispose();
      }
    },
  );
}

/** Absolute path to the global debugger cache root (`<storage>/netcoredbg`). */
function cacheRoot(storageRoot: vscode.Uri): string {
  return path.join(storageRoot.fsPath, "netcoredbg");
}

/** Removes every cached debugger version except `keepVersion`. Returns the removed folder names. */
export function pruneDebuggerCache(storageRoot: vscode.Uri, keepVersion: string): Promise<string[]> {
  return pruneVersionCache(cacheRoot(storageRoot), keepVersion);
}

export function clearDebuggerCache(storageRoot: vscode.Uri): Promise<void> {
  return clearVersionCache(cacheRoot(storageRoot));
}

/**
 * Marks `version` as used by this window until the lease is released, so a prune in another window
 * keeps it (see cacheLease.ts). Take it before checking the cache.
 */
export function leaseDebuggerVersion(storageRoot: vscode.Uri, version: string): Promise<Lease> {
  return acquireLease(cacheRoot(storageRoot), version);
}
