// Ours. What the status view says: while another C# extension runs its own server, it says which one
// and that this server starts once that one is gone.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildRows } from "../../src/languageServer/languageServerStatusRows.js";
import { conflictDetail } from "../../src/languageServer/conflicts.js";

describe("the status view's rows", () => {
  it("say why the server is off while another C# extension is enabled", () => {
    const conflictWith = { id: "muhammad-sammy.csharp", name: "C# extension (Open VSX)" };
    const rows = buildRows({ phase: "msExtConflict", conflictWith, detail: conflictDetail(conflictWith) });
    assert.equal(rows[0].label, "Off — another C# extension is active");
    const detail = rows.find((r) => r.label.includes("muhammad-sammy.csharp"));
    assert.ok(detail, JSON.stringify(rows));
    assert.match(detail.label, /starts when that extension is disabled or uninstalled/);
  });

  it("show the loaded solution while running", () => {
    const rows = buildRows({ phase: "running", solution: "/repo/App.sln", version: "5.15.0" });
    assert.equal(rows[0].label, "Running");
    assert.ok(rows.some((r) => r.label === "Solution" && r.value === "App.sln"));
  });
});
