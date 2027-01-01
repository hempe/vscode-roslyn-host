// Ours. debuggerDefaults.ts: what the debugger gets from the settings, and where launch.json wins.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { applyDebuggerDefaults, readDebuggerDefaults } from "../../src/debug/debuggerDefaults.js";

/** Settings as VS Code has them: `set` where someone set them, package.json's defaults otherwise. */
function settings(set: Record<string, unknown>) {
  const defaults: Record<string, unknown> = {
    "csharpLanguageServer.debug.justMyCode": true,
    "csharpLanguageServer.debug.symbolOptions.searchPaths": [],
    "csharpLanguageServer.debug.symbolOptions.searchMicrosoftSymbolServer": true,
    "csharpLanguageServer.debug.symbolOptions.searchNuGetOrgSymbolServer": true,
    "csharpLanguageServer.debug.symbolOptions.cachePath": "",
    "csharpLanguageServer.debug.symbolOptions.moduleFilter.mode": "loadAllButExcluded",
    "csharpLanguageServer.debug.symbolOptions.moduleFilter.excludedModules": [],
    "csharpLanguageServer.debug.symbolOptions.moduleFilter.includedModules": [],
  };
  return readDebuggerDefaults(
    (key) => set[key],
    (key) => set[key] ?? defaults[key],
  );
}

describe("debugger defaults from the settings", () => {
  it("by default: Just My Code, both symbol servers, no filter, the debugger's cache", () => {
    assert.deepEqual(settings({}), {
      justMyCode: true,
      symbolOptions: { searchPaths: [], searchMicrosoftSymbolServer: true, searchNuGetOrgSymbolServer: true },
    });
  });

  it("reads Microsoft's names where ours are not set, and ours win", () => {
    const microsoft = settings({
      "csharp.debug.justMyCode": false,
      "csharp.debug.symbolOptions.searchMicrosoftSymbolServer": false,
      "csharp.debug.symbolOptions.searchPaths": ["https://symbols.example/"],
      "csharp.debug.symbolOptions.cachePath": "/tmp/symbols",
    });
    assert.deepEqual(microsoft, {
      justMyCode: false,
      symbolOptions: { searchPaths: ["https://symbols.example/"], searchMicrosoftSymbolServer: false, searchNuGetOrgSymbolServer: true, cachePath: "/tmp/symbols" },
    });
    const ours = settings({ "csharp.debug.justMyCode": false, "csharpLanguageServer.debug.justMyCode": true });
    assert.equal(ours.justMyCode, true);
  });

  it("passes a module filter only when it filters", () => {
    assert.deepEqual(settings({ "csharpLanguageServer.debug.symbolOptions.moduleFilter.excludedModules": ["Microsoft.*.dll", ""] }).symbolOptions.moduleFilter, {
      mode: "loadAllButExcluded",
      excludedModules: ["Microsoft.*.dll"],
    });
    assert.deepEqual(
      settings({
        "csharp.debug.symbolOptions.moduleFilter.mode": "loadOnlyIncluded",
        "csharp.debug.symbolOptions.moduleFilter.includedModules": ["Newtonsoft.Json.dll"],
      }).symbolOptions.moduleFilter,
      { mode: "loadOnlyIncluded", includedModules: ["Newtonsoft.Json.dll"] },
    );
  });

  it("ignores values of the wrong type", () => {
    const odd = settings({ "csharpLanguageServer.debug.justMyCode": "no", "csharpLanguageServer.debug.symbolOptions.searchPaths": "https://x" });
    assert.equal(odd.justMyCode, true);
    assert.deepEqual(odd.symbolOptions.searchPaths, []);
  });
});

describe("applying the defaults to launch and attach", () => {
  const defaults = settings({ "csharpLanguageServer.debug.justMyCode": false });

  it("fills in what the configuration leaves out", () => {
    assert.deepEqual(applyDebuggerDefaults({ program: "App.dll" }, defaults, { symbolOptions: true }), {
      program: "App.dll",
      justMyCode: false,
      symbolOptions: defaults.symbolOptions,
    });
  });

  it("keeps what launch.json says", () => {
    const own = { searchPaths: ["/pdbs"] };
    assert.deepEqual(applyDebuggerDefaults({ justMyCode: true, symbolOptions: own }, defaults, { symbolOptions: true }), {
      justMyCode: true,
      symbolOptions: own,
    });
  });

  it("gives symbolOptions only to a debugger that reads them", () => {
    assert.deepEqual(applyDebuggerDefaults({ processId: 7 }, defaults, { symbolOptions: false }), { processId: 7, justMyCode: false });
  });
});
