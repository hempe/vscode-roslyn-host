// Ours. The "C# Tests (Language Server)" output channel: created on the first test run, the same one
// for every later run and server start; the client commands that use it come and go with the server
// (whileRunning), the channel stays until the extension ends.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createdOnce } from "../../src/languageServer/createdOnce.js";
import { whileRunning } from "../../src/languageServer/whileRunning.js";
import type { ServerPhase } from "../../src/languageServer/serverState.js";

function channels() {
  const made: { name: string; disposed: boolean }[] = [];
  const create = () => {
    const channel = { name: `channel ${made.length + 1}`, disposed: false, dispose: () => (channel.disposed = true) };
    made.push(channel);
    return channel;
  };
  return { made, create };
}

describe("createdOnce", () => {
  it("creates nothing until asked, then hands out the same one", () => {
    const { made, create } = channels();
    const once = createdOnce(create);
    assert.equal(made.length, 0);
    assert.equal(once.get(), once.get());
    assert.equal(made.length, 1);
  });

  it("outlives the registrations that use it across server restarts", () => {
    const { made, create } = channels();
    const once = createdOnce(create);
    const listeners = new Set<(s: { phase: ServerPhase }) => void>();
    const state = {
      status: { phase: "starting" as ServerPhase },
      onDidChange(listener: (s: { phase: ServerPhase }) => void) {
        listeners.add(listener);
        return { dispose: () => listeners.delete(listener) };
      },
    };
    const set = (phase: ServerPhase) => {
      state.status = { phase };
      for (const l of [...listeners]) {
        l(state.status);
      }
    };
    // What registerServerCommands does with it: a test run writes to it while the server runs.
    const used: unknown[] = [];
    whileRunning(state, () => {
      used.push(once.get());
      return { dispose: () => undefined };
    });
    for (let i = 0; i < 4; i++) {
      set("running");
      set("restarting");
    }
    assert.equal(made.length, 1);
    assert.ok(used.every((c) => c === used[0]));
    assert.equal(made[0].disposed, false);
    once.dispose();
    assert.equal(made[0].disposed, true);
  });

  it("disposes nothing when it never created one", () => {
    const { made, create } = channels();
    createdOnce(create).dispose();
    assert.equal(made.length, 0);
  });
});
