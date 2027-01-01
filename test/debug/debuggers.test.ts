// Ours. The debugger behind the debug type is one implementation of DotnetDebugger (netcoredbg
// today); pickDebugger chooses it. Which one is still open, so nothing else names netcoredbg.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_DEBUGGER, launchProblem, pickDebugger, type DotnetDebugger } from "../../src/debug/debuggers.js";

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

describe("launchProblem", () => {
  // `program` is not required in the manifest: a dependent's provider may fill it in (from a `project`
  // attribute of its own). What still lacks it when the session starts is stopped here, with a reason.
  it("stops a launch that still has no program once every provider has resolved it", () => {
    const problem = launchProblem({ type: "t", request: "launch", name: "App", project: "App.csproj" });
    assert.match(problem ?? "", /"App" has no "program"/);
    assert.match(problem ?? "", /\.dll/);
    assert.ok(launchProblem({ type: "t", request: "launch", name: "App", program: "  " }));
  });

  it("lets a launch with a program through, and the external-terminal attach (launch with processId)", () => {
    assert.equal(launchProblem({ type: "t", request: "launch", name: "App", program: "/w/App.dll" }), undefined);
    assert.equal(launchProblem({ type: "t", request: "launch", name: "App", processId: 42, program: "/w/App.dll" }), undefined);
  });

  it("leaves attach alone (the manifest requires processId, program is optional)", () => {
    assert.equal(launchProblem({ type: "t", request: "attach", name: "App", processId: 42 }), undefined);
  });
});
