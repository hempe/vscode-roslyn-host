// Ours. What the extension downloads and starts for SharpDbg (sharpDbgPackage.ts) and what the
// proxy leaves to it.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  SHARPDBG_COMMIT,
  SHARPDBG_FEATURES,
  SHARPDBG_VERSION,
  sharpDbgAssetUrl,
  sharpDbgCommand,
  sharpDbgStartFailureMessage,
} from "../../src/debug/sharpDbgPackage.js";
import { sharpDbgPin } from "../../src/debug/sharpDbgPins.js";

describe("SharpDbg package", () => {
  it("pins a full commit, and the build of this version has a SHA-512 pin", () => {
    assert.match(SHARPDBG_COMMIT, /^[0-9a-f]{40}$/);
    assert.ok(SHARPDBG_VERSION.includes(SHARPDBG_COMMIT.slice(0, 7)), "the version names the commit");
    const pin = sharpDbgPin(SHARPDBG_VERSION);
    assert.match(pin?.sha512 ?? "", /^[0-9a-f]{128}$/);
    assert.ok((pin?.size ?? 0) > 1_000_000);
  });

  it("downloads from a release of this repository, never from upstream or 'latest'", () => {
    const url = sharpDbgAssetUrl(SHARPDBG_VERSION);
    assert.equal(url, `https://github.com/hempe/vscode-roslyn-host/releases/download/sharpdbg-${SHARPDBG_VERSION}/sharpdbg-${SHARPDBG_VERSION}.zip`);
    assert.doesNotMatch(url, /latest/);
  });

  it("starts SharpDbg.Cli.dll with the runtime's dotnet, speaking DAP, with its log only when asked", () => {
    assert.deepEqual(sharpDbgCommand("/dn/dotnet", "/s/SharpDbg.Cli.dll"), { command: "/dn/dotnet", args: ["/s/SharpDbg.Cli.dll", "--interpreter=vscode"] });
    assert.deepEqual(sharpDbgCommand("/dn/dotnet", "/s/SharpDbg.Cli.dll", "/logs/a.log").args.at(-1), "--engineLogging=/logs/a.log");
  });

  it("the proxy emulates nothing for SharpDbg (it has logpoints, hit counts and readable values itself)", () => {
    assert.equal(SHARPDBG_FEATURES.emulateLogpointsAndHitCounts, false);
    assert.equal(SHARPDBG_FEATURES.readableValues, false);
    assert.equal(SHARPDBG_FEATURES.configurationDoneFailureIsSlowStart, false, "its failures are not netcoredbg's five seconds");
  });

  it("a start failure names SharpDbg and the way back to netcoredbg", () => {
    const message = sharpDbgStartFailureMessage("You must install .NET to run this application.\nmore");
    assert.match(message, /^SharpDbg could not start: You must install \.NET to run this application\. /);
    assert.match(message, /csharpLanguageServer\.debug\.debugger/);
  });

  it("the patches the build applies are listed in UPSTREAM-PATCHES.md", () => {
    const root = path.join(__dirname, "../..");
    const listed = fs.readFileSync(path.join(root, "UPSTREAM-PATCHES.md"), "utf8");
    for (const patch of fs.readdirSync(path.join(root, "scripts/sharpdbg/patches"))) {
      assert.ok(listed.includes(patch), `${patch} is not in UPSTREAM-PATCHES.md`);
    }
  });
});
