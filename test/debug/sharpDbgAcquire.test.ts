// Ours. SharpDbg's download: our build's archive from this repository's release, checked against its
// pin, unpacked into the versioned cache; a .NET 11+ runtime is what runs it.

import { describe, it, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { installSharpDbg, SharpDbgNotPinnedError, SharpDbgUnreachableError, sharpDbgDir } from "../../src/debug/sharpDbgAcquire.js";
import { DownloadIntegrityError } from "../../src/shared/httpDownload.js";
import { FakeFeed, startFakeFeed } from "../support/fakeFeed.js";
import { makeZip } from "../support/zip.js";

const sha512 = (b: Buffer): string => createHash("sha512").update(b).digest("hex");
const noReport = (): void => undefined;
const version = "0.0.1-abcdef0-p1";

describe("installSharpDbg", () => {
  let feed: FakeFeed;
  let storage: string;
  const zip = makeZip({ "SharpDbg.Cli.dll": "dll", "runtimes/linux-x64/native/libdbgshim.so": "so", "LICENSE.txt": "MIT" }, 0o644);

  before(async () => {
    feed = await startFakeFeed();
    feed.route("/sharpdbg.zip", { kind: "file", body: zip });
  });
  after(async () => {
    await feed.close();
  });
  beforeEach(() => {
    storage = fs.mkdtempSync(path.join(os.tmpdir(), "csls-sharpdbg-"));
  });
  afterEach(() => {
    fs.rmSync(storage, { recursive: true, force: true });
  });

  it("unpacks the whole archive into <storage>/sharpdbg/<version>/any, the native parts included", async () => {
    const installed = await installSharpDbg(storage, version, {
      assetUrl: `${feed.url}/sharpdbg.zip`,
      expected: { sha512: sha512(zip), size: zip.length },
      report: noReport,
    });
    assert.equal(installed.dir, sharpDbgDir(storage, version));
    assert.equal(installed.dir, path.join(storage, "sharpdbg", version, "any"));
    assert.equal(installed.entryPath, path.join(installed.dir, "SharpDbg.Cli.dll"));
    assert.equal(fs.readFileSync(path.join(installed.dir, "runtimes/linux-x64/native/libdbgshim.so"), "utf8"), "so");
  });

  it("uses the cached copy without downloading again", async () => {
    const options = { assetUrl: `${feed.url}/sharpdbg.zip`, expected: { sha512: sha512(zip) }, report: noReport };
    await installSharpDbg(storage, version, options);
    const again = await installSharpDbg(storage, version, { ...options, assetUrl: `${feed.url}/gone.zip` });
    assert.equal(fs.existsSync(again.entryPath), true);
  });

  it("refuses an archive that does not match the pin and keeps nothing", async () => {
    await assert.rejects(
      installSharpDbg(storage, version, { assetUrl: `${feed.url}/sharpdbg.zip`, expected: { sha512: "00".repeat(64) }, report: noReport }),
      DownloadIntegrityError,
    );
    assert.equal(fs.existsSync(sharpDbgDir(storage, version)), false);
  });

  it("never downloads a version without a pin", async () => {
    await assert.rejects(
      installSharpDbg(storage, version, { assetUrl: `${feed.url}/sharpdbg.zip`, expected: undefined, report: noReport }),
      (err: unknown) => err instanceof SharpDbgNotPinnedError && /sharpDbgPath/.test(err.message),
    );
  });

  it("says so, and names the way out, when the release cannot be reached", async () => {
    await assert.rejects(
      installSharpDbg(storage, version, {
        assetUrl: "http://127.0.0.1:9/none.zip",
        expected: { sha512: sha512(zip) },
        report: noReport,
      }),
      (err: unknown) => err instanceof SharpDbgUnreachableError && /netcoredbg/.test(err.message),
    );
  });
});
