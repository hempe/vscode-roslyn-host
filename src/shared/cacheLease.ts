// Which cached versions are in use, across VS Code windows. Every window runs its own extension
// host process, and all of them share one global cache. A window that uses a version (a running
// language server, a debugger it resolved) holds a lease on it: a small file under
// `<root>/.in-use/<version>/`. Pruning skips versions with a live lease, so an update in one window
// never deletes the files a server in another window runs from.
//
// A lease is live while its process runs (checked by pid on this machine), so a crashed window
// frees its versions by itself. Taking a lease and pruning both run under a short lock
// (`<root>/.lock`, a directory, since mkdir is atomic everywhere): a window takes its lease before
// it checks that the version is there, and a prune reads the leases and deletes under the same
// lock, so the two can't interleave.

import { randomBytes } from "node:crypto";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

export const LEASE_DIR = ".in-use";
export const LOCK_DIR = ".lock";

/** A lease of another machine (a home folder shared over the network) counts for this long. */
const FOREIGN_LEASE_MS = 7 * 24 * 60 * 60 * 1000;
/** A lock held longer than this is taken over: no holder needs more than a few seconds. */
const STALE_LOCK_MS = 60_000;
/** How long to wait for the lock before giving up. */
const LOCK_WAIT_MS = 15_000;

export interface LeaseRecord {
  pid: number;
  host: string;
  /** When it was taken (ms since the epoch). */
  at: number;
}

export interface Lease {
  readonly version: string;
  release(): Promise<void>;
}

/** Whether a process with this pid exists on this machine. */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: it exists but belongs to someone else.
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Pure: whether a lease still holds. Another machine's processes can't be checked, so those age out. */
export function isLeaseLive(
  record: LeaseRecord,
  here: { host: string; now: number; alive: (pid: number) => boolean },
): boolean {
  if (record.host !== here.host) {
    return here.now - record.at < FOREIGN_LEASE_MS;
  }
  return here.alive(record.pid);
}

function here(): { host: string; now: number; alive: (pid: number) => boolean } {
  return { host: os.hostname(), now: Date.now(), alive: processAlive };
}

async function readRecord(file: string): Promise<LeaseRecord | undefined> {
  try {
    const parsed = JSON.parse(await fsp.readFile(file, "utf8")) as Partial<LeaseRecord>;
    if (typeof parsed.pid === "number" && typeof parsed.host === "string" && typeof parsed.at === "number") {
      return parsed as LeaseRecord;
    }
  } catch {
    // Unreadable or half-written.
  }
  return undefined;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Runs `fn` while holding the cache lock. A lock whose holder died, or that is older than a
 * minute, is taken over. Throws after 15 seconds of waiting.
 */
export async function withCacheLock<T>(root: string, fn: () => Promise<T>): Promise<T> {
  const lockDir = path.join(root, LOCK_DIR);
  const owner = path.join(lockDir, "owner");
  await fsp.mkdir(root, { recursive: true });
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      await fsp.mkdir(lockDir);
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") {
        throw err;
      }
    }
    if (await lockIsStale(lockDir, owner)) {
      // Move it aside first: only one of several waiters wins the rename.
      const aside = `${lockDir}-stale-${randomBytes(4).toString("hex")}`;
      if (await fsp.rename(lockDir, aside).then(() => true, () => false)) {
        await fsp.rm(aside, { recursive: true, force: true });
      }
      continue;
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for the cache lock ${lockDir}.`);
    }
    await sleep(25 + Math.random() * 50);
  }
  try {
    await fsp.writeFile(owner, JSON.stringify({ pid: process.pid, host: os.hostname(), at: Date.now() }));
    return await fn();
  } finally {
    await fsp.rm(lockDir, { recursive: true, force: true });
  }
}

async function lockIsStale(lockDir: string, owner: string): Promise<boolean> {
  const record = await readRecord(owner);
  if (record) {
    return !isLeaseLive(record, here()) || Date.now() - record.at > STALE_LOCK_MS;
  }
  // No owner yet: it is being written right now, unless the lock is old.
  const stat = await fsp.stat(lockDir).catch(() => undefined);
  return stat !== undefined && Date.now() - stat.mtimeMs > STALE_LOCK_MS;
}

/**
 * Marks `version` under `root` as in use by this process until `release()` (or the process ends).
 * Take it before checking whether the version is cached, so a prune in another window can't remove
 * it in between.
 */
export async function acquireLease(root: string, version: string): Promise<Lease> {
  const dir = path.join(root, LEASE_DIR, version);
  const file = path.join(dir, `${process.pid}-${randomBytes(4).toString("hex")}.json`);
  const write = async (): Promise<void> => {
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(file, JSON.stringify({ pid: process.pid, host: os.hostname(), at: Date.now() }));
  };
  try {
    await withCacheLock(root, write);
  } catch {
    // Without the lock the lease still protects against every later prune.
    await write();
  }
  let released = false;
  return {
    version,
    release: async () => {
      if (!released) {
        released = true;
        await fsp.rm(file, { force: true });
        await fsp.rmdir(dir).catch(() => undefined);
      }
    },
  };
}

/** The versions with a live lease. Removes the lease files of processes that are gone. */
export async function liveLeaseVersions(root: string): Promise<Set<string>> {
  const live = new Set<string>();
  const leaseRoot = path.join(root, LEASE_DIR);
  const versions = await fsp.readdir(leaseRoot).catch(() => [] as string[]);
  const now = here();
  for (const version of versions) {
    const dir = path.join(leaseRoot, version);
    const files = await fsp.readdir(dir).catch(() => [] as string[]);
    for (const name of files) {
      const file = path.join(dir, name);
      const record = await readRecord(file);
      if (record && isLeaseLive(record, now)) {
        live.add(version);
      } else if (record || (await olderThan(file, STALE_LOCK_MS))) {
        // A stale lease, or one that never got its content.
        await fsp.rm(file, { force: true });
      } else {
        // Being written right now.
        live.add(version);
      }
    }
    await fsp.rmdir(dir).catch(() => undefined);
  }
  return live;
}

async function olderThan(file: string, ms: number): Promise<boolean> {
  const stat = await fsp.stat(file).catch(() => undefined);
  return stat === undefined || Date.now() - stat.mtimeMs > ms;
}
