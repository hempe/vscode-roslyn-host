// Ours. What a host extension (a Solution Explorer) can plug in through registerHost, and the stand-ins
// that use it: its project discovery, its restore, its assets-file lookup; and "several solutions, none
// chosen yet", where the server loads nothing until the host opens one.

import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";
import {
  setHostProjects,
  awaitHostSolutionChoice,
  currentHost,
  hostFiles,
  hostSolution,
  onDidChangeHostWorkspace,
  registerHost,
  setHostSolution,
} from "../../src/host/hostWorkspace.js";
import { getActiveSolution } from "../../src/solutionExplorer/activeSolution/activeSolution.js";
import { resolveAssetsFilePath } from "../../src/solutionExplorer/parsers/assetsLocation.js";
import { restore } from "../../src/solutionExplorer/dotnetCli.js";

const root = path.resolve("/repo");
const a = path.join(root, "A.sln");
const b = path.join(root, "B.slnx");

afterEach(() => setHostSolution(undefined));

describe("registerHost", () => {
  it("makes the host's hooks current until disposed", () => {
    const host = { restore: async () => undefined };
    const registration = registerHost(host);
    assert.equal(currentHost(), host);
    registration.dispose();
    assert.equal(currentHost(), undefined);
  });

  it("refuses a second host while one is registered (one Solution Explorer drives the server)", () => {
    const registration = registerHost({});
    assert.throws(() => registerHost({}), /already/);
    registration.dispose();
    registerHost({}).dispose();
  });
});

describe("the stand-ins use the host's hooks", () => {
  it("files: the host's loose projects for project globs, else its findFiles, else nothing", async () => {
    const app = path.join(root, "App", "App.csproj");
    assert.equal(await hostFiles(["**/*.csproj"]), undefined);
    const registration = registerHost({ findFiles: async (globs) => globs.map((g) => path.join(root, g.replace("**/*", "Found"))) });
    assert.deepEqual(await hostFiles(["**/*.csproj"]), [path.join(root, "Found.csproj")]);
    setHostProjects([app]);
    assert.deepEqual(await hostFiles(["**/*.csproj"]), [app]);
    assert.deepEqual(await hostFiles(["**/*.{razor,cshtml}"]), [path.join(root, "Found.{razor,cshtml}")]);
    registration.dispose();
  });

  it("restore: the host's restore, with force passed on", async () => {
    const calls: unknown[] = [];
    const registration = registerHost({ restore: async (project, options) => void calls.push([project, options]) });
    await restore(path.join(root, "App", "App.csproj"), { force: true });
    await restore(path.join(root, "App", "App.csproj"));
    registration.dispose();
    assert.deepEqual(calls, [
      [path.join(root, "App", "App.csproj"), { force: true }],
      [path.join(root, "App", "App.csproj"), { force: false }],
    ]);
  });

  it("assets file: the host's answer, else obj/project.assets.json", async () => {
    const project = path.join(root, "App", "App.csproj");
    assert.equal(await resolveAssetsFilePath(project), path.join(root, "App", "obj", "project.assets.json"));
    const registration = registerHost({ assetsFile: async () => path.join(root, "App", "obj.devcontainer", "project.assets.json") });
    assert.equal(await resolveAssetsFilePath(project), path.join(root, "App", "obj.devcontainer", "project.assets.json"));
    registration.dispose();
  });
});

describe("the active solution (stand-in)", () => {
  it("is the one the host opened", async () => {
    setHostSolution(a);
    assert.deepEqual(await getActiveSolution().refresh(), { kind: "active", solution: a, reason: "setting" });
    assert.equal(getActiveSolution().activeSolution, a);
  });

  it("waits for a choice while the host has several and none chosen", async () => {
    let changes = 0;
    const stop = onDidChangeHostWorkspace(() => changes++);
    awaitHostSolutionChoice([a, b]);
    stop();
    assert.equal(changes, 1);
    assert.equal(hostSolution(), undefined);
    assert.deepEqual(await getActiveSolution().refresh(), { kind: "choose", candidates: [a, b] });
    assert.equal(getActiveSolution().choicePending, true);
    setHostSolution(b);
    assert.equal(getActiveSolution().choicePending, false);
    assert.equal((await getActiveSolution().refresh()).kind, "active");
  });

  it("is none when the host opened nothing", async () => {
    assert.deepEqual(await getActiveSolution().refresh(), { kind: "none" });
  });
});
