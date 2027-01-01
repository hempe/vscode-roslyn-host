// Ours. Rerun Source Generators (src/languageServer/sourceGenerators.ts): the notification the
// server takes, and what happens while it is not running.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { rerunSourceGenerators, REFRESH_SOURCE_GENERATORS } from "../../src/languageServer/sourceGenerators.js";

describe("rerunSourceGenerators", () => {
  it("asks the running server to run every source generator again", async () => {
    const sent: { method: string; params: unknown }[] = [];
    const ran = await rerunSourceGenerators({ sendNotification: async (method, params) => void sent.push({ method, params }) });
    assert.equal(ran, true);
    assert.deepEqual(sent, [{ method: "workspace/_roslyn_refreshSourceGenerators", params: { forceRegeneration: true } }]);
    assert.equal(REFRESH_SOURCE_GENERATORS, "workspace/_roslyn_refreshSourceGenerators");
  });

  it("does nothing while the server is not running", async () => {
    assert.equal(await rerunSourceGenerators(undefined), false);
  });
});
