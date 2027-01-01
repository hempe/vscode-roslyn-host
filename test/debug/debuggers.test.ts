// Ours. The debugger behind the debug type is one implementation of DotnetDebugger (netcoredbg
// today); pickDebugger chooses it. Which one is still open, so nothing else names netcoredbg.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_DEBUGGER, pickDebugger, type DotnetDebugger } from "../../src/debug/debuggers.js";

const fake = (name: string): DotnetDebugger => ({
  name,
  acquire: async () => ({ command: `/bin/${name}`, args: [] }),
  createDebugAdapterDescriptor: async () => ({}) as never,
  dispose: () => undefined,
});

describe("pickDebugger", () => {
  const available = [fake("netcoredbg"), fake("other")];

  it("takes netcoredbg by default", () => {
    assert.equal(DEFAULT_DEBUGGER, "netcoredbg");
    assert.equal(pickDebugger(available).name, "netcoredbg");
  });

  it("takes the one asked for", () => {
    assert.equal(pickDebugger(available, "other").name, "other");
  });

  it("names the available ones when asked for an unknown one", () => {
    assert.throws(() => pickDebugger(available, "vsdbg"), /vsdbg.*netcoredbg, other/);
  });
});
