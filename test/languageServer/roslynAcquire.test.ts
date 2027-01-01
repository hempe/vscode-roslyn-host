import { describe, it, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { FeedUnreachableError, installServer, serverDir } from "../../src/languageServer/roslynAcquire.js";
import { DownloadCancelledError, DownloadIntegrityError } from "../../src/shared/httpDownload.js";
import { FakeFeed, startFakeFeed } from "../support/fakeFeed.js";
import { startChild } from "../support/processes.js";
import { makeZip } from "../support/zip.js";

const version = "5.15.0-1.1.1";
const rid = "linux-x64";
const idLower = `roslyn-language-server.${rid}`;
const nupkg = makeZip({
  [`tools/net10.0/${rid}/Microsoft.CodeAnalysis.LanguageServer`]: "#!/bin/sh\n",
  [`tools/net10.0/${rid}/Microsoft.CodeAnalysis.LanguageServer.dll`]: "dll",
  "other/ignored.txt": "x",
});
const pin = { sha512: createHash("sha512").update(nupkg).digest("hex"), size: nupkg.length };
const noReport = (): void => undefined;
/** Same size, one byte of a file's content changed. */
const tampered = Buffer.from(nupkg);
tampered[tampered.indexOf("#!/bin/sh")] = "X".charCodeAt(0);

describe("installServer", () => {
  let feed: FakeFeed;
  let storage: string;
  let primary: ReturnType<FakeFeed["nugetFeed"]>;
  let fallback: ReturnType<FakeFeed["nugetFeed"]>;
  let log: string[];

  before(async () => {
    feed = await startFakeFeed();
  });
  after(async () => {
    await feed.close();
  });
  beforeEach(() => {
    storage = fs.mkdtempSync(path.join(os.tmpdir(), "csls-roslyn-"));
    // Fresh feed names per test so routes from one test don't leak into the next.
    const n = Math.random().toString(36).slice(2);
    primary = feed.nugetFeed(`primary-${n}`);
    fallback = feed.nugetFeed(`fallback-${n}`);
    log = [];
  });
  afterEach(() => {
    fs.rmSync(storage, { recursive: true, force: true });
  });

  const install = (extra: Partial<Parameters<typeof installServer>[3]> = {}) =>
    installServer(storage, rid, version, {
      feeds: [primary.indexUrl, fallback.indexUrl],
      expected: pin,
      report: noReport,
      stallTimeoutMs: 500,
      log: (l) => log.push(l),
      ...extra,
    });

  const listVersionDir = () => fs.readdirSync(path.dirname(serverDir(storage, version, rid)));

  it("installs the pinned package from the primary feed", async () => {
    feed.route(primary.flatPath(idLower, version), { kind: "file", body: nupkg });
    const server = await install();
    assert.equal(server.kind, "exe");
    assert.equal(server.entryPath, path.join(serverDir(storage, version, rid), "Microsoft.CodeAnalysis.LanguageServer"));
    // Windows has no executable bit: Node reports the mode without 0o111 whatever chmod did.
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(server.entryPath).mode & 0o111, 0o111);
    }
    assert.equal(fs.existsSync(path.join(server.dir, "ignored.txt")), false);
    assert.deepEqual(listVersionDir(), [rid]);
  });

  it("uses the cache the second time without asking any feed", async () => {
    feed.route(primary.flatPath(idLower, version), { kind: "file", body: nupkg });
    await install();
    const before = feed.requests.length;
    await install();
    assert.equal(feed.requests.length, before);
  });

  for (const [name, route] of [
    ["is down (500)", { kind: "status", status: 500 }],
    ["does not carry the package (404)", undefined],
    ["breaks off half-way", { kind: "partial", body: nupkg, sendBytes: 100 }],
    ["stalls", { kind: "stall", body: nupkg, sendBytes: 100 }],
    ["serves a tampered file", { kind: "file", body: tampered }],
  ] as const) {
    it(`falls back to the second feed when the first ${name}`, async () => {
      if (route) {
        feed.route(name.includes("500") ? new URL(primary.indexUrl).pathname : primary.flatPath(idLower, version), route);
      }
      feed.route(fallback.flatPath(idLower, version), { kind: "file", body: nupkg });
      const server = await install();
      assert.equal(fs.existsSync(server.entryPath), true);
      assert.ok(log.some((l) => l.includes("instead")), log.join("\n"));
      assert.deepEqual(listVersionDir(), [rid]);
    });
  }

  it("refuses a tampered package on every feed, keeps nothing, and says why", async () => {
    feed.route(primary.flatPath(idLower, version), { kind: "file", body: tampered });
    feed.route(fallback.flatPath(idLower, version), { kind: "file", body: tampered });
    await assert.rejects(install(), (err: unknown) => {
      assert.ok(err instanceof DownloadIntegrityError);
      assert.match(err.message, /checksum/);
      return true;
    });
    assert.deepEqual(listVersionDir(), []);
  });

  it("says the feeds can't be reached when both are offline", async () => {
    const dead = await startFakeFeed();
    const deadUrl = dead.url;
    await dead.close();
    await assert.rejects(
      install({ feeds: [`${deadUrl}/a/index.json`, `${deadUrl}/b/index.json`] }),
      (err: unknown) => {
        assert.ok(err instanceof FeedUnreachableError);
        assert.match(err.message, /internet connection or proxy/);
        assert.match(err.message, /serverPath/);
        return true;
      },
    );
  });

  it("names the version when no feed has it", async () => {
    await assert.rejects(install(), /5\.15\.0-1\.1\.1 for linux-x64 was not found/);
  });

  it("stops at once when cancelled and tries no other feed", async () => {
    feed.route(primary.flatPath(idLower, version), { kind: "stall", body: nupkg, sendBytes: 100 });
    feed.route(fallback.flatPath(idLower, version), { kind: "file", body: nupkg });
    const controller = new AbortController();
    const pending = install({ signal: controller.signal, stallTimeoutMs: 10_000, report: () => controller.abort() });
    await assert.rejects(pending, DownloadCancelledError);
    assert.equal(feed.requests.includes(fallback.flatPath(idLower, version)), false);
    assert.equal(fs.existsSync(serverDir(storage, version, rid)), false);
  });

  it("two windows downloading at once both get a working server", async () => {
    feed.route(primary.flatPath(idLower, version), { kind: "file", body: nupkg });
    const args = ["server", storage, rid, version, primary.indexUrl, pin.sha512, String(pin.size)];
    const [a, b] = await Promise.all([startChild(...args).done, startChild(...args).done]);
    assert.equal(a.code, 0, a.stderr);
    assert.equal(b.code, 0, b.stderr);
    assert.equal(a.stdout.trim(), b.stdout.trim());
    assert.equal(fs.existsSync(a.stdout.trim()), true);
    assert.deepEqual(listVersionDir(), [rid]);
  });
});
