// Ours (skeleton): the pure parts of the host state the stand-ins read.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import {
  hostChoice,
  hostFiles,
  hostProjects,
  hostSolution,
  onDidChangeHostWorkspace,
  projectsInSolution,
  registerHost,
  setHostProjects,
  setHostSolution,
} from "../../src/host/hostWorkspace.js";
import { getActiveSolution } from "../../src/solutionExplorer/activeSolution/activeSolution.js";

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

describe("projectsInSolution of a solution filter (.slnf)", () => {
  it("reads the filter's projects, relative to the folder of the solution it names", () => {
    const slnf = JSON.stringify({
      solution: {
        path: "..\\Big.slnx",
        projects: ["src\\App\\App.csproj", "tests/App.Tests/App.Tests.csproj", "docs/readme.md"],
      },
    });
    assert.deepEqual(projectsInSolution(path.join(root, "filters", "App.slnf"), slnf), [
      path.join(root, "src", "App", "App.csproj"),
      path.join(root, "tests", "App.Tests", "App.Tests.csproj"),
    ]);
  });

  it("reads a filter written with a byte order mark, as Visual Studio writes it", () => {
    const slnf = "\uFEFF" + JSON.stringify({ solution: { path: "A.sln", projects: ["App/App.csproj"] } });
    assert.deepEqual(projectsInSolution(path.join(root, "A.slnf"), slnf), [path.join(root, "App", "App.csproj")]);
  });

  it("reads nothing from a filter that is not valid JSON or has no projects", () => {
    assert.deepEqual(projectsInSolution(path.join(root, "A.slnf"), "{ not json"), []);
    assert.deepEqual(projectsInSolution(path.join(root, "A.slnf"), JSON.stringify({ solution: { path: "A.sln" } })), []);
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

describe("a host that opens the workspace itself (registerHost with opensWorkspace)", () => {
  const sln = path.join(root, "A.sln");

  it("holds the first load until the host says what to load", async () => {
    setHostSolution(undefined);
    const registration = registerHost({ opensWorkspace: true });
    try {
      let done: string | undefined;
      const waiting = hostChoice(10_000).then((how) => (done = how));
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(done, undefined, "the load did not wait");
      setHostSolution(sln);
      assert.equal(await waiting, "told");
      assert.equal(hostSolution(), sln);
    } finally {
      registration.dispose();
    }
  });

  it("counts closeSolution's 'nothing' as an answer too", async () => {
    setHostSolution(undefined);
    const registration = registerHost({ opensWorkspace: true });
    try {
      const waiting = hostChoice(10_000);
      setHostSolution(undefined);
      assert.equal(await waiting, "told");
    } finally {
      registration.dispose();
    }
  });

  it("waits at most the time limit, once: later loads do not wait again", async () => {
    setHostSolution(undefined);
    const registration = registerHost({ opensWorkspace: true });
    try {
      assert.equal(await hostChoice(20), "timeout");
      assert.equal(await hostChoice(10_000), "none");
    } finally {
      registration.dispose();
    }
  });

  it("stops waiting when the host's registration is disposed", async () => {
    setHostSolution(undefined);
    const registration = registerHost({ opensWorkspace: true });
    const waiting = hostChoice(10_000);
    registration.dispose();
    assert.equal(await waiting, "none");
  });

  it("does not wait for a host that did not say it opens the workspace, or after it has spoken", async () => {
    const plain = registerHost({});
    assert.equal(await hostChoice(10_000), "none");
    plain.dispose();
    const speaking = registerHost({ opensWorkspace: true });
    setHostProjects([path.join(root, "B.csproj")]);
    assert.equal(await hostChoice(10_000), "none");
    speaking.dispose();
    assert.equal(await hostChoice(10_000), "none");
  });

  it("makes the stand-ins the handshake reads wait: the active solution and the host's files", async () => {
    setHostSolution(undefined);
    const registration = registerHost({ opensWorkspace: true, findFiles: async () => ["found"] });
    try {
      const resolution = getActiveSolution().refresh();
      const files = hostFiles(["**/*.csproj"]);
      await new Promise((resolve) => setImmediate(resolve));
      setHostSolution(sln);
      assert.deepEqual(await resolution, { kind: "active", solution: sln, reason: "setting" });
      assert.deepEqual(await files, ["found"]);
    } finally {
      registration.dispose();
      setHostSolution(undefined);
    }
  });
});
