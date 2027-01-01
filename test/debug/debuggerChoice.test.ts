// Ours. Which debugger a session gets: the setting `debug.debugger` (auto, sharpdbg, netcoredbg), and
// what `auto` does where SharpDbg cannot run (no .NET 11 runtime) or cannot be had (offline).

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { AUTO_DEBUGGER, chooseDebugger, readDebuggerSetting } from "../../src/debug/debuggerChoice.js";

describe("readDebuggerSetting", () => {
  it("takes the three values, case as written in the manifest", () => {
    assert.equal(readDebuggerSetting("auto"), "auto");
    assert.equal(readDebuggerSetting("sharpdbg"), "sharpdbg");
    assert.equal(readDebuggerSetting("netcoredbg"), "netcoredbg");
  });

  it("reads anything else as auto", () => {
    assert.equal(readDebuggerSetting(undefined), "auto");
    assert.equal(readDebuggerSetting("vsdbg"), "auto");
    assert.equal(readDebuggerSetting(3), "auto");
  });
});

describe("chooseDebugger", () => {
  it("auto is SharpDbg where a .NET 11 runtime runs it", () => {
    assert.equal(AUTO_DEBUGGER, "sharpdbg");
    assert.deepEqual(chooseDebugger("auto", { sharpDbgRuntime: true, sharpDbgPath: false }), { name: "sharpdbg", fallback: true });
  });

  it("auto is netcoredbg without a .NET 11 runtime, and says why", () => {
    const choice = chooseDebugger("auto", { sharpDbgRuntime: false, sharpDbgPath: false });
    assert.equal(choice.name, "netcoredbg");
    assert.match(choice.reason ?? "", /\.NET 11/);
  });

  it("auto with a SharpDbg of the user's own still needs its runtime", () => {
    assert.equal(chooseDebugger("auto", { sharpDbgRuntime: false, sharpDbgPath: true }).name, "netcoredbg");
  });

  it("an explicit choice is kept, with no fallback", () => {
    assert.deepEqual(chooseDebugger("sharpdbg", { sharpDbgRuntime: false, sharpDbgPath: false }), { name: "sharpdbg", fallback: false });
    assert.deepEqual(chooseDebugger("netcoredbg", { sharpDbgRuntime: true, sharpDbgPath: true }), { name: "netcoredbg", fallback: false });
  });
});
