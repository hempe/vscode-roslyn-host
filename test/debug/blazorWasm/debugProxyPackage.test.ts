import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEBUG_PROXY_VERSIONS,
  debugProxyFor,
  debugProxyNupkgUrl,
  frameworkMajor,
} from "../../../src/debug/blazorWasm/debugProxyPackage.js";
import { DEBUG_PROXY_PINS, debugProxyPin } from "../../../src/debug/blazorWasm/debugProxyPins.js";

describe("frameworkMajor", () => {
  it("reads the .NET major of a target framework", () => {
    assert.equal(frameworkMajor("net8.0"), 8);
    assert.equal(frameworkMajor("net10.0"), 10);
    assert.equal(frameworkMajor("net11.0-browser"), 11);
    assert.equal(frameworkMajor(" NET10.0 "), 10);
  });

  it("has none for .NET Standard, .NET Framework or nothing", () => {
    assert.equal(frameworkMajor("netstandard2.1"), undefined);
    assert.equal(frameworkMajor("net48"), undefined);
    assert.equal(frameworkMajor("net472"), undefined);
    assert.equal(frameworkMajor(""), undefined);
  });
});

describe("debugProxyFor", () => {
  it("takes the proxy of the app's own major for .NET 8, 10 and 11", () => {
    assert.deepEqual(debugProxyFor("net8.0"), { major: 8, version: DEBUG_PROXY_VERSIONS[8] });
    assert.deepEqual(debugProxyFor("net10.0"), { major: 10, version: DEBUG_PROXY_VERSIONS[10] });
    assert.deepEqual(debugProxyFor("net11.0"), { major: 11, version: DEBUG_PROXY_VERSIONS[11] });
  });

  it("takes the newest for a newer .NET, and says so", () => {
    const choice = debugProxyFor("net12.0");
    assert.equal(choice.major, 11);
    assert.match(choice.note ?? "", /net12\.0.*\.NET 11/);
  });

  it("takes the oldest for an older .NET, and the newest when the framework is unknown", () => {
    assert.equal(debugProxyFor("net7.0").major, 8);
    assert.equal(debugProxyFor("").major, 11);
    assert.ok(debugProxyFor("").note);
  });
});

describe("debugProxyNupkgUrl", () => {
  it("is nuget.org's flat container path, in lower case", () => {
    assert.equal(
      debugProxyNupkgUrl("11.0.1"),
      "https://api.nuget.org/v3-flatcontainer/microsoft.aspnetcore.components.webassembly.devserver/11.0.1/microsoft.aspnetcore.components.webassembly.devserver.11.0.1.nupkg",
    );
    assert.equal(debugProxyNupkgUrl("1.0.0-RC", "http://feed/"), "http://feed/microsoft.aspnetcore.components.webassembly.devserver/1.0.0-rc/microsoft.aspnetcore.components.webassembly.devserver.1.0.0-rc.nupkg");
  });
});

describe("debug proxy pins", () => {
  it("cover every pinned version, and only those (the script was run after a bump)", () => {
    for (const version of Object.values(DEBUG_PROXY_VERSIONS)) {
      const pin = debugProxyPin(version);
      assert.ok(pin, `no pin for ${version}: run npx tsx scripts/update-download-pins.ts --blazor-only`);
      assert.match(pin.sha512, /^[0-9a-f]{128}$/);
      assert.ok((pin.size ?? 0) > 0);
    }
    assert.deepEqual(Object.keys(DEBUG_PROXY_PINS).sort(), Object.values(DEBUG_PROXY_VERSIONS).sort());
    assert.equal(debugProxyPin("0.0.0-none"), undefined);
  });
});
