// Downloads and caches the Roslyn language server. We fetch the RID-specific `.nupkg` directly over
// HTTP (a `.nupkg` is a ZIP) and unzip it ourselves — no `dotnet restore`, so no .NET SDK is
// required just to obtain the server (a runtime is still needed to run it). The cache is global and
// keyed by version;
// a `.complete` marker written only after the expected binary is verified means an aborted or
// partial download never leaves a "usable" cache behind.

import * as path from "node:path";
import * as vscode from "vscode";
import { makeReporter } from "../shared/httpDownload.js";
import { serverPin } from "../shared/downloadPins.js";
import { isInstalled } from "../shared/versionedInstall.js";
import { acquireLease, type Lease } from "../shared/cacheLease.js";
import { clearVersionCache, pruneVersionCache } from "../shared/versionedCache.js";
import { Rid } from "./rid.js";
import { installServer, ResolvedServer, serverDir } from "./roslynAcquire.js";
import { serverEntry } from "./roslynPackage.js";

// Moved to the vscode-free roslynAcquire.ts so the download path is unit-testable; re-exported
// for the existing importers.
export { FeedUnreachableError } from "./roslynAcquire.js";
export type { ResolvedServer } from "./roslynAcquire.js";

/**
 * Ensures the given server version for `rid` is present in the global cache, downloading and
 * extracting it (with a cancellable progress notification) on a cache miss. Returns the resolved
 * entry point. The download is checked against the pinned SHA-512 before extraction; a version
 * without a pin (the `version` setting) is downloaded unverified, with a line in `log`.
 */
export async function ensureServerDownloaded(
  storageRoot: vscode.Uri,
  rid: Rid,
  version: string,
  log?: (line: string) => void,
): Promise<ResolvedServer> {
  const entry = serverEntry(rid);
  const ridDir = serverDir(storageRoot.fsPath, version, rid);
  if (await isInstalled(ridDir, entry.relPath)) {
    return { rid, version, dir: ridDir, entryPath: path.join(ridDir, entry.relPath), kind: entry.kind };
  }
  const expected = serverPin(version, rid);
  if (!expected) {
    log?.(
      `[download] No pinned checksum for C# language server ${version} (${rid}): it is downloaded without ` +
        "an integrity check. Only the version this extension pins is verified.",
    );
  }
  return vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: `Downloading C# language server ${version} (${rid})`,
      cancellable: true,
    },
    async (progress, token) => {
      const controller = new AbortController();
      const subscription = token.onCancellationRequested(() => controller.abort());
      try {
        return await installServer(storageRoot.fsPath, rid, version, {
          expected,
          report: makeReporter(progress),
          signal: controller.signal,
          log,
        });
      } finally {
        subscription.dispose();
      }
    },
  );
}

/** Absolute path to the global server cache root (`<storage>/roslyn`). */
function cacheRoot(storageRoot: vscode.Uri): string {
  return path.join(storageRoot.fsPath, "roslyn");
}

/** Removes every cached server version except `keepVersion`. Returns the removed folder names. */
export function pruneServerCache(storageRoot: vscode.Uri, keepVersion: string): Promise<string[]> {
  return pruneVersionCache(cacheRoot(storageRoot), keepVersion);
}

/** Deletes the entire server cache (`<storage>/roslyn`). Used by the "Clear Server Cache" command. */
export function clearServerCache(storageRoot: vscode.Uri): Promise<void> {
  return clearVersionCache(cacheRoot(storageRoot));
}

/**
 * Marks `version` as used by this window until the lease is released, so a prune in another window
 * keeps it (see cacheLease.ts). Take it before checking the cache.
 */
export function leaseServerVersion(storageRoot: vscode.Uri, version: string): Promise<Lease> {
  return acquireLease(cacheRoot(storageRoot), version);
}
