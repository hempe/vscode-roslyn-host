// The client commands the Roslyn server points its code actions, completions and CodeLens at
// (`roslyn.client.*`, `dotnet.test.run`) are registered only while our server runs. The C# extensions
// register the same ids; holding them while our server is off would make their registration throw.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { whileRunning } from "../../src/languageServer/whileRunning.js";
import type { ServerPhase } from "../../src/languageServer/serverState.js";

function fakeState(phase: ServerPhase) {
  const listeners = new Set<(s: { phase: ServerPhase }) => void>();
  const state = {
    status: { phase },
    onDidChange(listener: (s: { phase: ServerPhase }) => void) {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
    set(next: ServerPhase) {
      state.status = { phase: next };
      for (const l of [...listeners]) {l(state.status);}
    },
    listeners,
  };
  return state;
}

function fakeRegistration() {
  const log: string[] = [];
  let live = 0;
  const register = () => {
    live++;
    log.push("register");
    return { dispose: () => { live--; log.push("dispose"); } };
  };
  return { register, log, live: () => live };
}

describe("whileRunning", () => {
  it("registers nothing while the server is off", () => {
    const state = fakeState("msExtConflict");
    const reg = fakeRegistration();
    whileRunning(state, reg.register);
    state.set("disabled");
    state.set("stopped");
    assert.deepEqual(reg.log, []);
  });

  it("registers when the server runs and disposes when it leaves 'running'", () => {
    const state = fakeState("starting");
    const reg = fakeRegistration();
    whileRunning(state, reg.register);
    state.set("running");
    assert.equal(reg.live(), 1);
    state.set("restarting");
    assert.equal(reg.live(), 0);
    state.set("running");
    state.set("running"); // repeated updates (activity changes) do not register twice
    assert.equal(reg.live(), 1);
    state.set("failed");
    assert.deepEqual(reg.log, ["register", "dispose", "register", "dispose"]);
  });

  it("registers at once when the server already runs", () => {
    const state = fakeState("running");
    const reg = fakeRegistration();
    whileRunning(state, reg.register);
    assert.equal(reg.live(), 1);
  });

  it("disposes the commands and stops listening when disposed", () => {
    const state = fakeState("running");
    const reg = fakeRegistration();
    const handle = whileRunning(state, reg.register);
    handle.dispose();
    assert.equal(reg.live(), 0);
    assert.equal(state.listeners.size, 0);
    state.set("running");
    assert.equal(reg.live(), 0);
  });
});
