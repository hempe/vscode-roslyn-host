// Ours. The restore the server runs by itself (a project never restored, or the solution when several
// are): it shows it only as work-done progress, the only one it creates with `cancellable: true`
// (Roslyn 5.15, RestoreHandler.RestoreAsync): begin "Restore" / "Restore started", reports "Restoring
// <file name>" (in the language VS Code asked for), end "Restore complete". restoreProgress.ts turns
// that into status.restoring (the files) and status.activity.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";
import { followServerRestores, matchRestoredFile, RestoreProgress, type RestoreUpdate } from "../../src/languageServer/restoreProgress.js";

const root = path.resolve("/ws");
const sln = path.join(root, "Shop.slnx");
const core = path.join(root, "src", "Shop.Core", "Shop.Core.csproj");
const coreTests = path.join(root, "tests", "Shop.Core.Tests", "Shop.Core.Tests.csproj");

const tick = () => new Promise((resolve) => setImmediate(resolve));

function tracker(resolve: (message: string) => Promise<string | undefined> = async (m) => matchRestoredFile(m, [sln, core, coreTests])) {
  const updates: RestoreUpdate[] = [];
  const asked: string[] = [];
  const progress = new RestoreProgress((u) => updates.push(u), async (m) => {
    asked.push(m);
    return resolve(m);
  });
  return { progress, updates, asked };
}

describe("matchRestoredFile", () => {
  it("finds the file the server names among the known ones, by its whole name", () => {
    assert.equal(matchRestoredFile("Restoring Shop.Core.csproj", [sln, core, coreTests]), core);
    assert.equal(matchRestoredFile("Restoring Shop.Core.Tests.csproj", [sln, core, coreTests]), coreTests);
    assert.equal(matchRestoredFile("Restoring Shop.slnx", [sln, core, coreTests]), sln);
  });

  it("finds it in another language's message, with or without a space before it", () => {
    assert.equal(matchRestoredFile("正在还原Shop.Core.csproj", [core]), core);
    assert.equal(matchRestoredFile("Wiederherstellen von „Shop.Core.csproj“", [core]), core);
  });

  it("does not take a name that is only part of another", () => {
    assert.equal(matchRestoredFile("Restoring MyShop.Core.csproj", [core]), undefined);
    assert.equal(matchRestoredFile("Restore started", [core, sln]), undefined);
  });
});

describe("RestoreProgress", () => {
  it("follows a restore from begin to end: the file, then nothing", async () => {
    const { progress, updates } = tracker();
    progress.handle("t1", { kind: "begin", title: "Restore", message: "Restore started", cancellable: true });
    progress.handle("t1", { kind: "report", message: "Restoring Shop.slnx", cancellable: true });
    await tick();
    progress.handle("t1", { kind: "end", message: "Restore complete" });
    assert.deepEqual(updates, [
      { restoring: [], activity: "Restore started" },
      { restoring: [sln], activity: "Restoring Shop.slnx" },
      { restoring: undefined, activity: undefined },
    ]);
  });

  it("ignores progress that is not a restore (loading a solution cannot be cancelled)", async () => {
    const { progress, updates } = tracker();
    progress.handle("load", { kind: "begin", title: "Loading Shop.slnx", message: "Loading Shop.slnx", cancellable: false });
    progress.handle("load", { kind: "report", message: "Loading Shop.Core.csproj" });
    progress.handle("load", { kind: "end" });
    await tick();
    assert.deepEqual(updates, []);
  });

  it("asks once per message: the server repeats the stage with every line of dotnet restore", async () => {
    const { progress, updates, asked } = tracker();
    progress.handle("t1", { kind: "begin", title: "Restore", message: "Restore started", cancellable: true });
    for (let i = 0; i < 5; i++) {
      progress.handle("t1", { kind: "report", message: "Restoring Shop.Core.csproj", cancellable: true });
    }
    await tick();
    assert.deepEqual(asked, ["Restoring Shop.Core.csproj"]);
    assert.equal(updates.filter((u) => u.restoring?.length).length, 1);
  });

  it("goes from one project to the next, and names one it cannot place by the server's file name", async () => {
    const { progress, updates } = tracker();
    progress.handle("t1", { kind: "begin", title: "Restore", cancellable: true });
    progress.handle("t1", { kind: "report", message: "Restoring Shop.Core.csproj", cancellable: true });
    await tick();
    progress.handle("t1", { kind: "report", message: "Restoring Canonical.csproj", cancellable: true });
    await tick();
    assert.deepEqual(updates.at(-2)?.restoring, [core]);
    assert.deepEqual(updates.at(-1)?.restoring, ["Canonical.csproj"]);
  });

  it("keeps two restores apart and ends with the last", async () => {
    const { progress, updates } = tracker();
    progress.handle("a", { kind: "begin", title: "Restore", cancellable: true });
    progress.handle("b", { kind: "begin", title: "Restore", cancellable: true });
    progress.handle("a", { kind: "report", message: "Restoring Shop.Core.csproj", cancellable: true });
    progress.handle("b", { kind: "report", message: "Restoring Shop.Core.Tests.csproj", cancellable: true });
    await tick();
    assert.deepEqual(updates.at(-1)?.restoring, [core, coreTests]);
    progress.handle("a", { kind: "end" });
    assert.deepEqual(updates.at(-1)?.restoring, [coreTests]);
    progress.handle("b", { kind: "end" });
    assert.deepEqual(updates.at(-1), { restoring: undefined, activity: undefined });
  });

  it("drops a name that arrives after its restore ended", async () => {
    let release: (value: string | undefined) => void = () => undefined;
    const { progress, updates } = tracker(() => new Promise((resolve) => (release = resolve)));
    progress.handle("t1", { kind: "begin", title: "Restore", cancellable: true });
    progress.handle("t1", { kind: "report", message: "Restoring Shop.Core.csproj", cancellable: true });
    progress.handle("t1", { kind: "end" });
    release(core);
    await tick();
    assert.deepEqual(updates.at(-1), { restoring: undefined, activity: undefined });
  });

  it("forgets everything on reset (the server stopped)", async () => {
    const { progress, updates } = tracker();
    progress.handle("t1", { kind: "begin", title: "Restore", cancellable: true });
    progress.reset();
    progress.handle("t1", { kind: "end" });
    await tick();
    assert.deepEqual(updates, [{ restoring: [], activity: "Restore" }]);
  });
});

describe("followServerRestores", () => {
  function fakeState(initial: { solution?: string; projects?: string[]; activity?: string }) {
    const patches: unknown[] = [];
    const state = {
      status: { ...initial } as { solution?: string; projects?: string[]; activity?: string; restoring?: string[] },
      update(patch: { restoring?: string[]; activity?: string }) {
        patches.push(patch);
        state.status = { ...state.status, ...patch };
      },
    };
    return { state, patches };
  }

  it("names the loaded solution, then clears its activity at the end", async () => {
    const { state } = fakeState({ solution: sln, activity: "Initializing projects…" });
    const progress = followServerRestores(state, () => undefined, () => true, async () => []);
    progress.handle("t", { kind: "begin", title: "Restore", message: "Restore started", cancellable: true });
    progress.handle("t", { kind: "report", message: "Restoring Shop.slnx", cancellable: true });
    await tick();
    assert.deepEqual(state.status.restoring, [sln]);
    assert.equal(state.status.activity, "Restoring Shop.slnx");
    progress.handle("t", { kind: "end", message: "Restore complete" });
    assert.equal(state.status.restoring, undefined);
    assert.equal(state.status.activity, undefined);
  });

  it("leaves an activity someone else set meanwhile", async () => {
    const { state } = fakeState({ solution: sln });
    const progress = followServerRestores(state, () => undefined, () => true, async () => []);
    progress.handle("t", { kind: "begin", title: "Restore", message: "Restore started", cancellable: true });
    state.update({ activity: "Loading solution…" });
    progress.handle("t", { kind: "end" });
    assert.equal(state.status.activity, "Loading solution…");
  });

  it("asks the host's projects, then the server's loaded projects, for a file it does not know", async () => {
    const { state } = fakeState({ solution: sln });
    const asked: string[] = [];
    const client = { sendRequest: async (method: string) => (asked.push(method), [core, coreTests]) };
    const progress = followServerRestores(state, () => client, () => true, async () => [core]);
    progress.handle("t", { kind: "begin", title: "Restore", cancellable: true });
    progress.handle("t", { kind: "report", message: "Restoring Shop.Core.csproj", cancellable: true });
    await tick();
    await tick();
    assert.deepEqual(state.status.restoring, [core]);
    assert.deepEqual(asked, []);
    progress.handle("t", { kind: "report", message: "Restoring Shop.Core.Tests.csproj", cancellable: true });
    await tick();
    await tick();
    assert.deepEqual(state.status.restoring, [coreTests]);
    assert.deepEqual(asked, ["workspace/_roslyn_restorableProjects"]);
  });

  it("changes nothing for a client that was replaced", async () => {
    const { state, patches } = fakeState({ solution: sln });
    const progress = followServerRestores(state, () => undefined, () => false, async () => []);
    progress.handle("t", { kind: "begin", title: "Restore", cancellable: true });
    assert.deepEqual(patches, []);
  });
});
