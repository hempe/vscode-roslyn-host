import { describe, it, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  DebugProxyUnreachableError,
  debugProxyDir,
  findDebugProxy,
  installDebugProxy,
} from "../../../src/debug/blazorWasm/debugProxyAcquire.js";
import { DownloadHttpError, DownloadIntegrityError } from "../../../src/shared/httpDownload.js";
import { FakeFeed, startFakeFeed } from "../../support/fakeFeed.js";
import { makeZip } from "../../support/zip.js";

const sha512 = (b: Buffer): string => createHash("sha512").update(b).digest("hex");
const noReport = (): void => undefined;
const version = "11.0.1";

describe("installDebugProxy", () => {
  let feed: FakeFeed;
  let storage: string;
  // The layout of the DevServer package: the dev server in tools/, the proxy in tools/BlazorDebugProxy/.
  const nupkg = makeZip({
    "tools/blazor-devserver.dll": "devserver",
    "tools/BlazorDebugProxy/BrowserDebugHost.dll": "host",
    "tools/BlazorDebugProxy/BrowserDebugProxy.dll": "proxy",
    "tools/BlazorDebugProxy/BrowserDebugHost.runtimeconfig.json": "{}",
  });
  const packageUrl = (): string => `${feed.url}/devserver.nupkg`;

  before(async () => {
    feed = await startFakeFeed();
    feed.route("/devserver.nupkg", { kind: "file", body: nupkg });
  });
  after(async () => {
    await feed.close();
  });
  beforeEach(() => {
    storage = fs.mkdtempSync(path.join(os.tmpdir(), "csls-proxy-"));
  });
  afterEach(() => {
    fs.rmSync(storage, { recursive: true, force: true });
  });

  it("installs only the proxy folder of the package, checked against the pin", async () => {
    const proxy = await installDebugProxy(storage, version, { packageUrl: packageUrl(), expected: { sha512: sha512(nupkg), size: nupkg.length }, report: noReport });
    assert.equal(proxy.dir, debugProxyDir(storage, version));
    assert.equal(proxy.entryPath, path.join(proxy.dir, "BrowserDebugHost.dll"));
    assert.equal(fs.readFileSync(proxy.entryPath, "utf8"), "host");
    assert.deepEqual(
      fs.readdirSync(proxy.dir).filter((n) => !n.startsWith(".")).sort(),
      ["BrowserDebugHost.dll", "BrowserDebugHost.runtimeconfig.json", "BrowserDebugProxy.dll"],
    );
  });

  it("is found in the cache afterwards, and not before", async () => {
    assert.equal(await findDebugProxy(storage, version), undefined);
    await installDebugProxy(storage, version, { packageUrl: packageUrl(), expected: { sha512: sha512(nupkg) }, report: noReport });
    const before = feed.requests.length;
    const found = await findDebugProxy(storage, version);
    assert.equal(found?.entryPath, path.join(debugProxyDir(storage, version), "BrowserDebugHost.dll"));
    // A second install is a cache hit: nothing is downloaded.
    await installDebugProxy(storage, version, { packageUrl: packageUrl(), expected: { sha512: sha512(nupkg) }, report: noReport });
    assert.equal(feed.requests.length, before);
  });

  it("keeps one folder per version, so apps of two .NET majors each get theirs", async () => {
    await installDebugProxy(storage, "10.0.16", { packageUrl: packageUrl(), expected: undefined, report: noReport });
    await installDebugProxy(storage, "11.0.1", { packageUrl: packageUrl(), expected: undefined, report: noReport });
    assert.deepEqual(fs.readdirSync(path.join(storage, "blazor-debug-proxy")).sort(), ["10.0.16", "11.0.1"]);
  });

  it("refuses a package that does not match the pin and keeps nothing", async () => {
    await assert.rejects(
      installDebugProxy(storage, version, { packageUrl: packageUrl(), expected: { sha512: sha512(Buffer.from("other")) }, report: noReport }),
      DownloadIntegrityError,
    );
    assert.equal(await findDebugProxy(storage, version), undefined);
    assert.deepEqual(fs.readdirSync(path.join(storage, "blazor-debug-proxy", version)), []);
  });

  it("refuses a package without the proxy in it", async () => {
    const empty = makeZip({ "tools/blazor-devserver.dll": "devserver" });
    feed.route("/empty.nupkg", { kind: "file", body: empty });
    await assert.rejects(
      installDebugProxy(storage, version, { packageUrl: `${feed.url}/empty.nupkg`, expected: { sha512: sha512(empty) }, report: noReport }),
      /BrowserDebugHost\.dll/,
    );
  });

  it("reports a missing package with its status", async () => {
    await assert.rejects(
      installDebugProxy(storage, version, { packageUrl: `${feed.url}/nope`, expected: undefined, report: noReport }),
      (err: unknown) => err instanceof DownloadHttpError && err.status === 404,
    );
  });

  it("says nuget.org could not be reached when the host is down", async () => {
    const dead = await startFakeFeed();
    const url = dead.url;
    await dead.close();
    await assert.rejects(
      installDebugProxy(storage, version, { packageUrl: `${url}/x`, expected: undefined, report: noReport }),
      (err: unknown) => err instanceof DebugProxyUnreachableError && /nuget\.org/.test(err.message),
    );
  });
});
