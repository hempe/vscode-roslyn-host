import { describe, it, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DebuggerUnreachableError, debuggerDir, installDebugger } from "../../src/debug/netcoredbgAcquire.js";
import { DownloadHttpError, DownloadIntegrityError } from "../../src/shared/httpDownload.js";
import { FakeFeed, startFakeFeed } from "../support/fakeFeed.js";
import { makeZip } from "../support/zip.js";

const sha512 = (b: Buffer): string => createHash("sha512").update(b).digest("hex");
const noReport = (): void => undefined;
const version = "9.9.9-1";

describe("installDebugger", () => {
  let feed: FakeFeed;
  let storage: string;
  let tarGz: Buffer;
  const zip = makeZip({ "netcoredbg/netcoredbg.exe": "exe", "netcoredbg/ManagedPart.dll": "dll" });

  before(async () => {
    feed = await startFakeFeed();
    const src = fs.mkdtempSync(path.join(os.tmpdir(), "csls-dbg-src-"));
    fs.mkdirSync(path.join(src, "netcoredbg"));
    fs.writeFileSync(path.join(src, "netcoredbg", "netcoredbg"), "#!/bin/sh\n");
    fs.writeFileSync(path.join(src, "netcoredbg", "libdbgshim.so"), "so");
    execFileSync("tar", ["-czf", path.join(src, "a.tar.gz"), "-C", src, "netcoredbg"]);
    tarGz = fs.readFileSync(path.join(src, "a.tar.gz"));
    fs.rmSync(src, { recursive: true, force: true });
    feed.route("/linux.tar.gz", { kind: "file", body: tarGz });
    feed.route("/win.zip", { kind: "file", body: zip });
  });
  after(async () => {
    await feed.close();
  });
  beforeEach(() => {
    storage = fs.mkdtempSync(path.join(os.tmpdir(), "csls-dbg-"));
  });
  afterEach(() => {
    fs.rmSync(storage, { recursive: true, force: true });
  });

  it("installs the Linux tar.gz, unwrapped, with the executable bit (not on Windows, which has none)", async () => {
    const dbg = await installDebugger(storage, "linux-x64", version, {
      assetUrl: `${feed.url}/linux.tar.gz`,
      expected: { sha512: sha512(tarGz), size: tarGz.length },
      report: noReport,
    });
    assert.equal(dbg.binaryPath, path.join(debuggerDir(storage, version, "linux-x64"), "netcoredbg"));
    // Windows has no executable bit: Node reports the mode without 0o111 whatever chmod did.
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(dbg.binaryPath).mode & 0o111, 0o111);
    }
    assert.equal(fs.existsSync(path.join(dbg.dir, "libdbgshim.so")), true);
    assert.deepEqual(fs.readdirSync(path.dirname(dbg.dir)), ["linux-x64"]);
  });

  it("installs the Windows zip", async () => {
    const dbg = await installDebugger(storage, "win-x64", version, {
      assetUrl: `${feed.url}/win.zip`,
      expected: { sha512: sha512(zip) },
      report: noReport,
    });
    assert.equal(fs.readFileSync(dbg.binaryPath, "utf8"), "exe");
  });

  it("refuses an archive that does not match the pin and keeps nothing", async () => {
    await assert.rejects(
      installDebugger(storage, "linux-x64", version, {
        assetUrl: `${feed.url}/linux.tar.gz`,
        expected: { sha512: sha512(Buffer.from("something else")) },
        report: noReport,
      }),
      DownloadIntegrityError,
    );
    assert.deepEqual(fs.readdirSync(path.join(storage, "netcoredbg", version)), []);
  });

  it("reports a missing release asset with its status", async () => {
    await assert.rejects(
      installDebugger(storage, "linux-x64", version, { assetUrl: `${feed.url}/nope`, expected: undefined, report: noReport }),
      (err: unknown) => err instanceof DownloadHttpError && err.status === 404,
    );
  });

  it("points at debuggerPath when GitHub can't be reached", async () => {
    const dead = await startFakeFeed();
    const url = dead.url;
    await dead.close();
    await assert.rejects(
      installDebugger(storage, "linux-x64", version, { assetUrl: `${url}/x`, expected: undefined, report: noReport }),
      (err: unknown) => err instanceof DebuggerUnreachableError && /debuggerPath/.test(err.message),
    );
  });
});
