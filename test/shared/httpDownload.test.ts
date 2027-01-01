import { describe, it, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  DownloadCancelledError,
  DownloadHttpError,
  DownloadIncompleteError,
  DownloadIntegrityError,
  DownloadStalledError,
  DownloadUnreachableError,
  downloadFile,
} from "../../src/shared/httpDownload.js";
import { FakeFeed, startFakeFeed } from "../support/fakeFeed.js";

const body = Buffer.alloc(200_000, 7);
const sha512 = createHash("sha512").update(body).digest("hex");
const noReport = (): void => undefined;

describe("downloadFile", () => {
  let feed: FakeFeed;
  let dir: string;
  let dest: string;

  before(async () => {
    feed = await startFakeFeed();
  });
  after(async () => {
    await feed.close();
  });
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "csls-download-"));
    dest = path.join(dir, "file.tmp");
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("writes a file whose SHA-512 and size match the pin", async () => {
    feed.route("/ok", { kind: "file", body });
    await downloadFile(`${feed.url}/ok`, dest, noReport, "the thing", { expected: { sha512, size: body.length } });
    assert.deepEqual(fs.readFileSync(dest), body);
  });

  it("checks a compressed answer by the bytes after decompression, not by its content-length", async () => {
    const text = Buffer.from("#!/usr/bin/env bash\n".repeat(5000));
    feed.route("/gzip", { kind: "gzip", body: text });
    await downloadFile(`${feed.url}/gzip`, dest, noReport, "the script", {
      expected: { sha512: createHash("sha512").update(text).digest("hex"), size: text.length },
    });
    assert.deepEqual(fs.readFileSync(dest), text);
  });

  it("accepts the pin in upper case too", async () => {
    feed.route("/ok-upper", { kind: "file", body });
    await downloadFile(`${feed.url}/ok-upper`, dest, noReport, "the thing", {
      expected: { sha512: sha512.toUpperCase() },
    });
    assert.equal(fs.existsSync(dest), true);
  });

  it("deletes a tampered download and says it does not match the checksum", async () => {
    const tampered = Buffer.from(body);
    tampered[1000] = 8;
    feed.route("/tampered", { kind: "file", body: tampered });
    await assert.rejects(
      downloadFile(`${feed.url}/tampered`, dest, noReport, "the thing", { expected: { sha512, size: body.length } }),
      (err: unknown) => {
        assert.ok(err instanceof DownloadIntegrityError);
        assert.match(err.message, /the thing/);
        assert.match(err.message, /SHA-512/);
        assert.match(err.message, /deleted/);
        assert.equal(err.expected, sha512);
        assert.equal(err.actual, createHash("sha512").update(tampered).digest("hex"));
        return true;
      },
    );
    assert.equal(fs.existsSync(dest), false);
  });

  it("refuses a file of another size before reading all of it", async () => {
    feed.route("/bigger", { kind: "file", body: Buffer.concat([body, Buffer.from("x")]) });
    await assert.rejects(
      downloadFile(`${feed.url}/bigger`, dest, noReport, "the thing", { expected: { sha512, size: body.length } }),
      DownloadIntegrityError,
    );
    assert.equal(fs.existsSync(dest), false);
  });

  it("deletes a download the server cut off half-way", async () => {
    feed.route("/partial", { kind: "partial", body, sendBytes: 50_000 });
    await assert.rejects(downloadFile(`${feed.url}/partial`, dest, noReport, "the thing"), DownloadIncompleteError);
    assert.equal(fs.existsSync(dest), false);
  });

  it("gives up on a download that stops sending", async () => {
    feed.route("/stall", { kind: "stall", body, sendBytes: 10_000 });
    const started = Date.now();
    await assert.rejects(
      downloadFile(`${feed.url}/stall`, dest, noReport, "the thing", { stallTimeoutMs: 300 }),
      (err: unknown) => {
        assert.ok(err instanceof DownloadStalledError);
        assert.match(err.message, /no data/i);
        return true;
      },
    );
    assert.ok(Date.now() - started < 5_000);
    assert.equal(fs.existsSync(dest), false);
  });

  it("gives up on a server that never answers", async () => {
    feed.route("/silent", { kind: "silent" });
    await assert.rejects(
      downloadFile(`${feed.url}/silent`, dest, noReport, "the thing", { stallTimeoutMs: 300 }),
      DownloadStalledError,
    );
  });

  it("reports a 404 with its status", async () => {
    await assert.rejects(downloadFile(`${feed.url}/missing`, dest, noReport, "the thing"), (err: unknown) => {
      assert.ok(err instanceof DownloadHttpError);
      assert.equal(err.status, 404);
      return true;
    });
    assert.equal(fs.existsSync(dest), false);
  });

  it("says the host cannot be reached when nothing listens", async () => {
    const closed = await startFakeFeed();
    const url = closed.url;
    await closed.close();
    await assert.rejects(downloadFile(`${url}/x`, dest, noReport, "the thing"), DownloadUnreachableError);
  });

  it("stops when cancelled and deletes what it had", async () => {
    feed.route("/slow", { kind: "stall", body, sendBytes: 10_000 });
    const controller = new AbortController();
    const reports: (number | undefined)[] = [];
    const pending = downloadFile(
      `${feed.url}/slow`,
      dest,
      (_m, fraction) => {
        reports.push(fraction);
        controller.abort();
      },
      "the thing",
      { signal: controller.signal, stallTimeoutMs: 10_000 },
    );
    await assert.rejects(pending, DownloadCancelledError);
    assert.ok(reports.length > 0);
    assert.equal(fs.existsSync(dest), false);
  });

  it("does not start when already cancelled", async () => {
    feed.route("/never", { kind: "file", body });
    const controller = new AbortController();
    controller.abort();
    const before = feed.requests.length;
    await assert.rejects(
      downloadFile(`${feed.url}/never`, dest, noReport, "the thing", { signal: controller.signal }),
      DownloadCancelledError,
    );
    assert.equal(feed.requests.length, before);
  });

  it("reports progress as a fraction when the length is known", async () => {
    feed.route("/progress", { kind: "file", body });
    const fractions: number[] = [];
    await downloadFile(`${feed.url}/progress`, dest, (_m, f) => f !== undefined && fractions.push(f), "the thing");
    assert.equal(fractions.at(-1), 1);
  });

  it("downloads without a length header too", async () => {
    feed.route("/nolength", { kind: "file", body, contentLength: false });
    await downloadFile(`${feed.url}/nolength`, dest, noReport, "the thing", { expected: { sha512 } });
    assert.equal(fs.statSync(dest).size, body.length);
  });
});
