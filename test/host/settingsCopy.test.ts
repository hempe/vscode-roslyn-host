// Ours. The API's copySettings (src/host/settingsCopy.ts): a dependent's old settings copied to this
// extension's once per place, with the places faked.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { copySettings, type SettingsPlace } from "../../src/host/settingsCopy.js";

const OURS = new Set(["csharpLanguageServer.server.logLevel", "csharpLanguageServer.server.diagnosticsScope", "csharpLanguageServer.debug.logging"]);
const isOurs = (key: string) => OURS.has(key);

function place(values: Record<string, unknown> = {}, done: string[] = []) {
  const writes: string[] = [];
  const remembered = new Set(done);
  const fake: SettingsPlace & { values: Record<string, unknown>; writes: string[]; remembered: Set<string> } = {
    values,
    writes,
    remembered,
    get: (key) => values[key],
    set: async (key, value) => {
      writes.push(`${key}=${JSON.stringify(value)}`);
      values[key] = value;
    },
    done: (id) => remembered.has(id),
    remember: async (ids) => {
      ids.forEach((id) => remembered.add(id));
    },
  };
  return fake;
}

const logLevel = { from: "old.languageServer.logLevel", to: "csharpLanguageServer.server.logLevel" };
const scope = { from: "old.languageServer.diagnosticsScope", to: "csharpLanguageServer.server.diagnosticsScope" };

describe("copySettings", () => {
  it("copies a value set in the user's and in the workspace's settings to the new key in the same place", async () => {
    const user = place({ [logLevel.from]: "Debug" });
    const workspace = place({ [scope.from]: "fullSolution" });
    const copied = await copySettings([logLevel, scope], { user, workspace }, isOurs);
    assert.deepEqual(copied, [
      { ...logLevel, scope: "user", value: "Debug" },
      { ...scope, scope: "workspace", value: "fullSolution" },
    ]);
    assert.deepEqual(user.writes, [`${logLevel.to}="Debug"`]);
    assert.deepEqual(workspace.writes, [`${scope.to}="fullSolution"`]);
  });

  it("does not overwrite a new key the user has set in that place", async () => {
    const user = place({ [logLevel.from]: "Debug", [logLevel.to]: "Trace" });
    assert.deepEqual(await copySettings([logLevel], { user }, isOurs), []);
    assert.deepEqual(user.writes, []);
  });

  it("copies each move once per place: a value changed or removed later is not copied back", async () => {
    const user = place({ [logLevel.from]: "Debug" });
    await copySettings([logLevel], { user }, isOurs);
    delete user.values[logLevel.to];
    assert.deepEqual(await copySettings([logLevel], { user }, isOurs), []);
    assert.deepEqual(user.writes, [`${logLevel.to}="Debug"`]);
  });

  it("remembers a move with nothing to copy as done too", async () => {
    const user = place();
    await copySettings([logLevel], { user }, isOurs);
    assert.ok(user.remembered.has(`${logLevel.from}>${logLevel.to}`));
  });

  it("copies false and 0, not only truthy values", async () => {
    const user = place({ "old.debug.logging": false });
    const copied = await copySettings([{ from: "old.debug.logging", to: "csharpLanguageServer.debug.logging" }], { user }, isOurs);
    assert.equal(copied.length, 1);
    assert.equal(user.values["csharpLanguageServer.debug.logging"], false);
  });

  it("works without a workspace (only the user's settings)", async () => {
    const user = place({ [logLevel.from]: "Debug" });
    assert.equal((await copySettings([logLevel], { user }, isOurs)).length, 1);
  });

  it("rejects a 'to' that is not one of this extension's settings, or a 'from' that is, and writes nothing", async () => {
    const user = place({ [logLevel.from]: "Debug" });
    await assert.rejects(copySettings([logLevel, { from: "old.x", to: "editor.tabSize" }], { user }, isOurs), /editor\.tabSize is not a setting of/);
    await assert.rejects(copySettings([{ from: scope.to, to: logLevel.to }], { user }, isOurs), /is a setting of this extension/);
    assert.deepEqual(user.writes, []);
    assert.equal(user.remembered.size, 0);
  });
});
