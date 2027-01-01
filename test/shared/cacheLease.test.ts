import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { acquireLease, isLeaseLive, liveLeaseVersions, withCacheLock } from "../../src/shared/cacheLease.js";
import { pruneVersionCache, versionsToPrune } from "../../src/shared/versionedCache.js";
import { startChild } from "../support/processes.js";

describe("versionsToPrune with versions in use", () => {
  it("keeps versions another window uses", () => {
    assert.deepEqual(versionsToPrune(["4.0", "5.0", "6.0"], "6.0", new Set(["4.0"])), ["5.0"]);
  });

  it("never lists the cache's own folders (leases, lock, trash)", () => {
    assert.deepEqual(versionsToPrune([".in-use", ".lock", ".trash-5.0-1", "5.0"], "6.0"), ["5.0"]);
  });
});

describe("isLeaseLive", () => {
  const host = "this-host";
  const now = Date.parse("2027-01-01T00:00:00Z");
  const alive = (pid: number): boolean => pid === 42;

  it("is live while its process runs on this machine", () => {
    assert.equal(isLeaseLive({ pid: 42, host, at: now - 1000 }, { host, now, alive }), true);
  });

  it("is stale once its process is gone", () => {
    assert.equal(isLeaseLive({ pid: 43, host, at: now - 1000 }, { host, now, alive }), false);
  });

  it("counts a lease of another machine (shared home folder) as live for a week", () => {
    const day = 24 * 60 * 60 * 1000;
    assert.equal(isLeaseLive({ pid: 43, host: "other", at: now - 6 * day }, { host, now, alive }), true);
    assert.equal(isLeaseLive({ pid: 43, host: "other", at: now - 8 * day }, { host, now, alive }), false);
  });
});

describe("cache leases", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "csls-lease-"));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function seedVersion(version: string): void {
    const ridDir = path.join(root, version, "linux-x64");
    fs.mkdirSync(ridDir, { recursive: true });
    fs.writeFileSync(path.join(ridDir, ".complete"), version);
  }

  it("keeps a version this process holds a lease on, and prunes it after release", async () => {
    seedVersion("1.0");
    seedVersion("2.0");
    const lease = await acquireLease(root, "1.0");

    assert.deepEqual(await pruneVersionCache(root, "2.0"), []);
    assert.equal(fs.existsSync(path.join(root, "1.0")), true);

    await lease.release();
    assert.deepEqual(await pruneVersionCache(root, "2.0"), ["1.0"]);
    assert.equal(fs.existsSync(path.join(root, "1.0")), false);
    assert.equal(fs.existsSync(path.join(root, "2.0", "linux-x64", ".complete")), true);
  });

  it("a second process (another window) keeps its version until it ends, even when killed", async () => {
    seedVersion("1.0");
    seedVersion("2.0");
    const other = startChild("lease", root, "1.0");
    assert.equal(await other.firstLine, "ready");

    assert.deepEqual([...(await liveLeaseVersions(root))], ["1.0"]);
    assert.deepEqual(await pruneVersionCache(root, "2.0"), []);
    assert.equal(fs.existsSync(path.join(root, "1.0", "linux-x64", ".complete")), true);

    // A crashed window never releases; its lease goes stale with its process.
    other.proc.kill("SIGKILL");
    await other.done;
    assert.deepEqual(await pruneVersionCache(root, "2.0"), ["1.0"]);
    assert.equal(fs.existsSync(path.join(root, "1.0")), false);
  });

  it("a second process that releases its lease lets the version go", async () => {
    seedVersion("1.0");
    seedVersion("2.0");
    const other = startChild("lease", root, "1.0");
    assert.equal(await other.firstLine, "ready");
    other.proc.stdin!.end();
    assert.equal((await other.done).code, 0);

    assert.deepEqual(await pruneVersionCache(root, "2.0"), ["1.0"]);
  });

  it("leaves no trash behind and removes old trash on the next prune", async () => {
    seedVersion("2.0");
    fs.mkdirSync(path.join(root, ".trash-1.0-123", "linux-x64"), { recursive: true });
    await pruneVersionCache(root, "2.0");
    assert.deepEqual(fs.readdirSync(root).filter((n) => !n.startsWith(".in-use")).sort(), ["2.0"]);
  });

  it("takes over a lock whose owner died", async () => {
    fs.mkdirSync(path.join(root, ".lock"));
    fs.writeFileSync(path.join(root, ".lock", "owner"), JSON.stringify({ pid: 999_999_999, host: os.hostname(), at: Date.now() }));
    assert.equal(await withCacheLock(root, async () => "ran"), "ran");
    assert.equal(fs.existsSync(path.join(root, ".lock")), false);
  });

  it("runs one holder of the lock at a time", async () => {
    const order: string[] = [];
    await Promise.all([
      withCacheLock(root, async () => {
        order.push("a+");
        await new Promise((r) => setTimeout(r, 100));
        order.push("a-");
      }),
      withCacheLock(root, async () => {
        order.push("b+");
        await new Promise((r) => setTimeout(r, 10));
        order.push("b-");
      }),
    ]);
    assert.ok(order.join() === "a+,a-,b+,b-" || order.join() === "b+,b-,a+,a-", order.join());
  });
});
