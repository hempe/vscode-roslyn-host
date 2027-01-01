// A global cache laid out as `<root>/<version>/<rid>/`, used for both the downloaded language
// server and the downloaded debug adapter. Old versions are pruned after a successful download so
// they don't accumulate across version bumps.

import { randomBytes } from "node:crypto";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { liveLeaseVersions, withCacheLock } from "./cacheLease.js";

/**
 * Which cached version directories may be pruned: every one except the version currently in use
 * and the versions another window still uses (`inUse`, from their leases). Names starting with a
 * dot are the cache's own folders (leases, the lock, trash) and never versions. Pure (no IO) so it
 * stays unit-testable. If `keep` is not among `existing` (e.g. an override path is in use) nothing
 * is held back for it.
 */
export function versionsToPrune(
  existing: readonly string[],
  keep: string,
  inUse: ReadonlySet<string> = new Set(),
): string[] {
  return existing.filter((v) => v !== keep && !v.startsWith(".") && !inUse.has(v));
}

/**
 * Removes every cached version under `rootDir` except `keepVersion` and those another window holds
 * a lease on (see cacheLease.ts). Best-effort: a missing root, a lock that can't be had or a failed
 * removal is ignored, since callers run this fire-and-forget. Returns the version folder names that
 * were removed, for logging.
 *
 * Each version is first renamed to `.trash-…` (one atomic step; on Windows it fails while a file
 * in it is open, which leaves the version whole) and then deleted, so a version is either complete
 * or gone, never half-deleted. Trash left by an interrupted prune goes on the next one.
 */
export async function pruneVersionCache(rootDir: string, keepVersion: string): Promise<string[]> {
  let entries: import("node:fs").Dirent[];
  try {
    entries = await fsp.readdir(rootDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const names = entries.filter((e) => e.isDirectory()).map((e) => e.name);
  const removed: string[] = [];
  const trash: string[] = names.filter((n) => n.startsWith(TRASH_PREFIX)).map((n) => path.join(rootDir, n));
  try {
    await withCacheLock(rootDir, async () => {
      const inUse = await liveLeaseVersions(rootDir);
      for (const name of versionsToPrune(names, keepVersion, inUse)) {
        const aside = path.join(rootDir, `${TRASH_PREFIX}${name}-${randomBytes(4).toString("hex")}`);
        try {
          await fsp.rename(path.join(rootDir, name), aside);
          trash.push(aside);
          removed.push(name);
        } catch {
          // In use or already gone; retried on a later start.
        }
      }
    });
  } catch {
    // The lock could not be had; try again on a later start.
  }
  // Outside the lock: deleting can take a while, and nothing uses the trash.
  for (const dir of trash) {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  return removed;
}

const TRASH_PREFIX = ".trash-";

export async function clearVersionCache(rootDir: string): Promise<void> {
  await fsp.rm(rootDir, { recursive: true, force: true });
}
