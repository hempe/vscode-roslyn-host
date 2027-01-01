// Ours. The e2e suite's path checks (paths.ts), with what the Windows runner reported (CI run
// 53188380912): closeSolution's projects came back as "d:\\a\\_temp\\…" for the workspace "D:\\a\\_temp\\…".

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { hasPaths, samePaths } from "./paths.js";

const reported = ["d:\\a\\_temp\\csls-e2e\\own\\ws\\App\\App.csproj", "d:\\a\\_temp\\csls-e2e\\own\\ws\\Multi\\Multi.csproj", "d:\\a\\_temp\\csls-e2e\\own\\ws\\Web\\Web.csproj"];
const app = "D:\\a\\_temp\\csls-e2e\\own\\ws\\App\\App.csproj";
const web = "D:\\a\\_temp\\csls-e2e\\own\\ws\\Web\\Web.csproj";

describe("e2e path checks", () => {
  it("find the workspace's projects in what the server reports on Windows (drive letter in lower case)", () => {
    assert.equal([app, web].every((p) => reported.includes(p)), false); // the check that failed on the runner
    assert.equal(hasPaths(reported, [app, web], "win32"), true);
  });

  it("tell a list of exactly these projects from one with more or others", () => {
    assert.equal(samePaths([reported[0]], [app], "win32"), true);
    assert.equal(samePaths(reported, [app], "win32"), false);
    assert.equal(samePaths([reported[2]], [app], "win32"), false);
  });

  it("keep case on Linux and macOS", () => {
    assert.equal(hasPaths(["/ws/App/App.csproj"], ["/ws/App/App.csproj"], "linux"), true);
    assert.equal(hasPaths(["/ws/app/App.csproj"], ["/ws/App/App.csproj"], "darwin"), false);
  });
});
