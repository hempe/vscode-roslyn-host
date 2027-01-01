// Ours (skeleton): the pure parts of the host state the stand-ins read.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import {
  hostProjects,
  hostSolution,
  onDidChangeHostWorkspace,
  projectsInSolution,
  setHostProjects,
  setHostSolution,
} from "../../src/host/hostWorkspace.js";

const root = path.resolve("/repo");

describe("projectsInSolution", () => {
  it("reads the project paths of a .sln and skips solution folders", () => {
    const sln = [
      'Project("{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}") = "App", "src\\App\\App.csproj", "{11111111-1111-1111-1111-111111111111}"',
      "EndProject",
      'Project("{2150E333-8FDC-42A3-9474-1A3956D46DE8}") = "docs", "docs", "{22222222-2222-2222-2222-222222222222}"',
      "EndProject",
      'Project("{F2A71F9B-5D33-465A-A702-920D77279786}") = "Lib", "Lib/Lib.fsproj", "{33333333-3333-3333-3333-333333333333}"',
    ].join("\r\n");
    assert.deepEqual(projectsInSolution(path.join(root, "A.sln"), sln), [
      path.join(root, "src", "App", "App.csproj"),
      path.join(root, "Lib", "Lib.fsproj"),
    ]);
  });

  it("reads the project paths of a .slnx, also inside folders", () => {
    const slnx = `<Solution>
  <Folder Name="/src/">
    <Project Path="src/App/App.csproj" />
  </Folder>
  <Project Path="Tests/Tests.csproj" Type="Classic C#" />
  <File Path="README.md" />
</Solution>`;
    assert.deepEqual(projectsInSolution(path.join(root, "A.slnx"), slnx), [
      path.join(root, "src", "App", "App.csproj"),
      path.join(root, "Tests", "Tests.csproj"),
    ]);
  });
});

describe("host workspace", () => {
  it("holds either a solution or loose projects, and says when it changes", () => {
    let changes = 0;
    const stop = onDidChangeHostWorkspace(() => changes++);
    setHostSolution(path.join(root, "A.sln"));
    assert.equal(hostSolution(), path.join(root, "A.sln"));
    assert.equal(hostProjects(), undefined);
    setHostProjects([path.join(root, "B.csproj")]);
    assert.equal(hostSolution(), undefined);
    assert.deepEqual(hostProjects(), [path.join(root, "B.csproj")]);
    stop();
    setHostSolution(undefined);
    assert.equal(changes, 2);
  });
});
