// Ours. The API other extensions call (src/host/apiImpl.ts), with the server behind it faked: what
// each call checks, what it changes, and when its promise settles.

import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";
import { createApi, samePath, type ApiDeps } from "../../src/host/apiImpl.js";
import {
  awaitHostSolutionChoice,
  currentHost,
  hostChoice,
  hostProjects,
  hostSolution,
  hostSolutionChoice,
  onDidChangeHostWorkspace,
  setHostProjects,
  setHostSolution,
} from "../../src/host/hostWorkspace.js";
import type { ServerStatus } from "../../src/languageServer/serverState.js";
import type { DebuggerStatus } from "../../src/debug/debugState.js";
import { ServerExtensionRegistry } from "../../src/host/serverExtensions.js";

const root = path.resolve("/repo");
const sln = path.join(root, "App.sln");
const app = path.join(root, "App", "App.csproj");
const lib = path.join(root, "Lib", "Lib.csproj");
const plugin = path.join(root, "plugins", "Plugin.dll");
const other = path.join(root, "plugins", "Other.dll");

/**
 * `report`: how the server spells the project paths it loaded. VS Code's Uri.fsPath writes a Windows
 * drive letter in lower case, so a host's "C:\\ws\\App.csproj" comes back as "c:\\ws\\App.csproj".
 */
function fakeServer(initial: ServerStatus, options: { mode?: string; files?: string[]; platform?: NodeJS.Platform; report?: (file: string) => string } = {}) {
  const listeners = new Set<(s: ServerStatus) => void>();
  const calls: string[] = [];
  let status = initial;
  const requests: { method: unknown; params: unknown }[] = [];
  const notifications: { method: string; params: unknown }[] = [];
  let configuration = "Debug";
  let debuggerStatus: DebuggerStatus = { phase: "idle" };
  const debuggerListeners = new Set<(s: DebuggerStatus) => void>();
  const registry = new ServerExtensionRegistry();
  const server = {
    registry,
    calls,
    requests,
    notifications,
    get configuration() {
      return configuration;
    },
    setDebugger(next: DebuggerStatus) {
      debuggerStatus = next;
      for (const l of [...debuggerListeners]) {l(debuggerStatus);}
    },
    set(next: Partial<ServerStatus>) {
      status = { ...status, ...next };
      for (const l of [...listeners]) {l(status);}
    },
    /** What the server does after a restart: runs again and loads what the host set. */
    async load() {
      await tick();
      server.set({ phase: "starting" });
      await tick();
      const solution = hostSolution();
      const serverExtensions = registry.paths().length > 0 ? registry.paths() : undefined;
      server.set(
        solution
          ? { phase: "running", solution, projects: undefined, awaitingSolution: undefined, serverExtensions }
          : { phase: "running", solution: undefined, projects: (hostProjects() ?? []).map(options.report ?? ((f) => f)), awaitingSolution: undefined, serverExtensions },
      );
    },
    deps: {
      state: {
        get status() {
          return status;
        },
        onDidChange(listener: (s: ServerStatus) => void) {
          listeners.add(listener);
          return { dispose: () => listeners.delete(listener) };
        },
      },
      restart: async () => {
        calls.push("restart");
        server.set({ phase: "restarting" });
        await server.load();
      },
      followBuildConfiguration: async () => {
        calls.push("follow");
        if (status.phase === "running") {
          server.set({ phase: "restarting" });
          void server.load();
        }
      },
      serverExtensions: registry,
      followServerExtensions: async () => {
        if (status.phase === "running" && registry.paths().some((file) => !(status.serverExtensions ?? []).includes(file))) {
          await server.deps.restart();
        }
      },
      setBuildConfiguration: (name: string) => {
        configuration = name.trim() || "Debug";
      },
      client: () =>
        status.phase === "running"
          ? {
              sendRequest: async (method: unknown, ...rest: unknown[]) => {
                // vscode-jsonrpc sends every extra argument as a positional parameter: a trailing
                // undefined token turns "workspace/symbol" into an unknown "workspace/symbol/2".
                requests.push({ method, params: rest.length === 1 ? rest[0] : rest });
                return { answer: 42 };
              },
              sendNotification: async (method: string, params: unknown) => {
                notifications.push({ method, params });
              },
            }
          : undefined,
      applyCodeAction: async (action: unknown) => {
        if (status.phase !== "running") {
          throw new Error("not running");
        }
        calls.push(`apply ${(action as { title: string }).title}`);
        return true;
      },
      debuggerState: {
        get status() {
          return debuggerStatus;
        },
        onDidChange(listener: (s: DebuggerStatus) => void) {
          debuggerListeners.add(listener);
          return { dispose: () => debuggerListeners.delete(listener) };
        },
      },
      acquireDebugger: async () => {
        calls.push("acquireDebugger");
      },
      loadMode: () => options.mode ?? "auto",
      fileExists: (file: string) => (options.files ?? [sln, app, lib, plugin, other]).includes(file),
      copySettings: async (moves: readonly { from: string; to: string }[]) => {
        calls.push(`copySettings ${moves.map((m) => `${m.from}>${m.to}`).join(" ")}`);
        return [];
      },
      debugType: "csharpLanguageServer.netcoredbg",
      blazorWasmDebugType: "csharpLanguageServer.blazorwasm",
      ...(options.platform ? { platform: options.platform } : {}),
    } satisfies ApiDeps,
  };
  return server;
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

/** The listener activate.ts registers: a running server that loaded another solution restarts. */
function listenLikeActivate(server: ReturnType<typeof fakeServer>) {
  return onDidChangeHostWorkspace(() => {
    const s = server.deps.state.status;
    const handshakeDone = s.solution !== undefined || s.projects !== undefined;
    if (handshakeDone && s.solution !== hostSolution()) {
      void server.deps.restart();
    }
  });
}

let stopListening: (() => void) | undefined;
afterEach(() => {
  stopListening?.();
  stopListening = undefined;
  setHostProjects([]);
});

describe("api basics", () => {
  it("is version 1 and names the debug type", () => {
    const api = createApi(fakeServer({ phase: "stopped" }).deps);
    assert.equal(api.apiVersion, 1);
    assert.equal(api.debugType, "csharpLanguageServer.netcoredbg");
    assert.equal(api.blazorWasmDebugType, "csharpLanguageServer.blazorwasm");
  });

  it("hands out a copy of the status, so a caller cannot change the server's", () => {
    const server = fakeServer({ phase: "running", projects: [app] });
    const api = createApi(server.deps);
    const copy = api.status;
    (copy as { phase: string }).phase = "failed";
    copy.projects?.push(lib);
    assert.equal(api.status.phase, "running");
    assert.deepEqual(api.status.projects, [app]);
  });

  it("says what the server restores by itself, in a copy too", () => {
    const server = fakeServer({ phase: "running", solution: sln, restoring: [app], activity: "Restoring App.csproj" });
    const api = createApi(server.deps);
    const seen: (string[] | undefined)[] = [];
    const sub = api.onDidChangeStatus((s) => seen.push(s.restoring));
    const copy = api.status;
    copy.restoring?.push(lib);
    assert.deepEqual(api.status.restoring, [app]);
    server.set({ restoring: undefined, activity: undefined });
    sub.dispose();
    assert.deepEqual(seen, [undefined]);
  });

  it("reports status changes", () => {
    const server = fakeServer({ phase: "starting" });
    const api = createApi(server.deps);
    const seen: string[] = [];
    const sub = api.onDidChangeStatus((s) => seen.push(s.phase));
    server.set({ phase: "running" });
    sub.dispose();
    server.set({ phase: "stopped" });
    assert.deepEqual(seen, ["running"]);
  });
});

describe("openSolution", () => {
  it("rejects a file that is not a .sln, .slnx or .slnf", async () => {
    const api = createApi(fakeServer({ phase: "running" }).deps);
    await assert.rejects(api.openSolution(app), /\.sln, \.slnx or \.slnf/);
  });

  it("loads a solution filter (.slnf) as it is: the server reads the filter, status.solution is the .slnf", async () => {
    const filter = path.join(root, "App.slnf");
    const server = fakeServer({ phase: "running", solution: sln }, { files: [sln, filter, app] });
    stopListening = listenLikeActivate(server);
    const api = createApi(server.deps);
    await api.openSolution(filter);
    assert.equal(hostSolution(), filter);
    assert.equal(api.status.solution, filter);
    assert.deepEqual(server.calls, ["restart"]);
  });

  it("rejects a solution that does not exist", async () => {
    const api = createApi(fakeServer({ phase: "running" }).deps);
    await assert.rejects(api.openSolution(path.join(root, "Missing.slnx")), /does not exist/);
  });

  it("rejects when the user's loadMode never loads a solution", async () => {
    const api = createApi(fakeServer({ phase: "running" }, { mode: "projects" }).deps);
    await assert.rejects(api.openSolution(sln), /loadMode/);
    assert.equal(hostSolution(), undefined);
  });

  it("restarts a server that loaded loose projects and settles once the solution is loaded", async () => {
    const server = fakeServer({ phase: "running", projects: [app] });
    stopListening = listenLikeActivate(server);
    const api = createApi(server.deps);
    await api.openSolution(sln);
    assert.equal(api.status.phase, "running");
    assert.equal(api.status.solution, sln);
    assert.deepEqual(server.calls, ["restart"]);
  });

  it("lets a handshake under way read the new choice without a restart", async () => {
    const server = fakeServer({ phase: "running" }); // running, nothing loaded yet
    stopListening = listenLikeActivate(server);
    const api = createApi(server.deps);
    const opened = api.openSolution(sln);
    await tick();
    server.set({ solution: hostSolution() }); // the handshake reads the host's choice
    await opened;
    assert.deepEqual(server.calls, []);
  });

  it("restarts when a handshake under way had read the old choice", async () => {
    const server = fakeServer({ phase: "running" });
    stopListening = listenLikeActivate(server);
    const api = createApi(server.deps);
    const opened = api.openSolution(sln);
    await tick();
    server.set({ projects: [app] }); // it had read "no solution" before openSolution
    await opened;
    assert.equal(api.status.solution, sln);
    assert.deepEqual(server.calls, ["restart"]);
  });

  it("does not restart for the solution already loaded", async () => {
    const server = fakeServer({ phase: "running", projects: [app] });
    stopListening = listenLikeActivate(server);
    const api = createApi(server.deps);
    await api.openSolution(sln);
    await api.openSolution(sln);
    assert.deepEqual(server.calls, ["restart"]);
  });

  it("lets a server that is still starting pick the solution up by itself", async () => {
    const server = fakeServer({ phase: "downloading" });
    stopListening = listenLikeActivate(server);
    const api = createApi(server.deps);
    const opened = api.openSolution(sln);
    await server.load();
    await opened;
    assert.equal(api.status.solution, sln);
    assert.deepEqual(server.calls, []);
  });

  it("settles at once while the server stays off, and keeps the solution for later", async () => {
    for (const phase of ["msExtConflict", "disabled", "stopped", "failed"] as const) {
      const api = createApi(fakeServer({ phase }).deps);
      await api.openSolution(sln);
      assert.equal(hostSolution(), sln);
    }
  });
});

describe("openProjects", () => {
  it("rejects an empty list and files that are not projects", async () => {
    const api = createApi(fakeServer({ phase: "running" }).deps);
    await assert.rejects(api.openProjects([]), /at least one/);
    await assert.rejects(api.openProjects([sln]), /not a project/);
    await assert.rejects(api.openProjects([path.join(root, "Gone", "Gone.csproj")]), /does not exist/);
  });

  it("rejects when the user's loadMode never loads these projects", async () => {
    for (const mode of ["solution", "openProjects"]) {
      const api = createApi(fakeServer({ phase: "running" }, { mode }).deps);
      await assert.rejects(api.openProjects([app]), /loadMode/);
    }
  });

  it("replaces loose projects with others (no solution change, so the API restarts itself)", async () => {
    const server = fakeServer({ phase: "running", projects: [app] });
    stopListening = listenLikeActivate(server);
    const api = createApi(server.deps);
    await api.openProjects([app, lib]);
    assert.deepEqual(api.status.projects, [app, lib]);
    assert.deepEqual(server.calls, ["restart"]);
  });

  it("replaces a solution with projects through the listener's restart, not a second one", async () => {
    const server = fakeServer({ phase: "running", solution: sln });
    stopListening = listenLikeActivate(server);
    const api = createApi(server.deps);
    await api.openProjects([lib]);
    assert.deepEqual(api.status.projects, [lib]);
    assert.equal(api.status.solution, undefined);
    assert.deepEqual(server.calls, ["restart"]);
  });

  it("on Windows, settles when the server spells the paths with another case (c: for C:)", async () => {
    const upper = (f: string) => f.toUpperCase();
    const server = fakeServer({ phase: "running", solution: sln }, { platform: "win32", report: upper });
    stopListening = listenLikeActivate(server);
    const api = createApi(server.deps);
    await api.openProjects([app]);
    assert.deepEqual(api.status.projects, [upper(app)]);
    assert.deepEqual(server.calls, ["restart"]);
  });

  it("elsewhere, another case is another file", async () => {
    const server = fakeServer({ phase: "running", solution: sln }, { platform: "linux", report: (f) => f.toUpperCase() });
    stopListening = listenLikeActivate(server);
    const api = createApi(server.deps);
    await assert.rejects(api.openProjects([app]), /loaded the projects/);
  });

  it("does not restart for the same projects in another order", async () => {
    const server = fakeServer({ phase: "running", projects: [lib, app] });
    stopListening = listenLikeActivate(server);
    const api = createApi(server.deps);
    await api.openProjects([app, lib]);
    assert.deepEqual(server.calls, []);
  });
});

describe("closeSolution", () => {
  it("restarts a server that loaded the host's solution (through the listener's restart, not a second one) and loads what it finds", async () => {
    const server = fakeServer({ phase: "running", solution: sln });
    setHostSolution(sln);
    stopListening = listenLikeActivate(server);
    const api = createApi(server.deps);
    await api.closeSolution();
    assert.equal(hostSolution(), undefined);
    assert.equal(api.status.phase, "running");
    assert.equal(api.status.solution, undefined);
    assert.deepEqual(server.calls, ["restart"]);
  });

  it("restarts a server that loaded the host's loose projects", async () => {
    const server = fakeServer({ phase: "running", projects: [app] });
    setHostProjects([app]);
    stopListening = listenLikeActivate(server);
    const api = createApi(server.deps);
    await api.closeSolution();
    assert.equal(hostProjects(), undefined);
    assert.deepEqual(server.calls, ["restart"]);
  });

  it("restarts a server that waited for the host's choice among several solutions", async () => {
    const server = fakeServer({ phase: "running", awaitingSolution: true });
    awaitHostSolutionChoice([sln]);
    stopListening = listenLikeActivate(server);
    const api = createApi(server.deps);
    await api.closeSolution();
    assert.equal(hostSolutionChoice(), undefined);
    assert.notEqual(api.status.awaitingSolution, true);
    assert.deepEqual(server.calls, ["restart"]);
  });

  it("restarts once more when the restart joined a start whose handshake had read the old solution", async () => {
    const server = fakeServer({ phase: "running" });
    setHostSolution(sln);
    const api = createApi(server.deps);
    const realRestart = server.deps.restart;
    let joined = false;
    server.deps.restart = async () => {
      if (!joined) {
        // Joins the start under way, whose handshake had read the solution already.
        joined = true;
        server.calls.push("restart (joined)");
        server.set({ phase: "running", solution: sln });
        return;
      }
      await realRestart();
    };
    await api.closeSolution();
    assert.equal(api.status.solution, undefined);
    assert.deepEqual(server.calls, ["restart (joined)", "restart"]);
  });

  it("does nothing when the host had set nothing", async () => {
    const server = fakeServer({ phase: "running", projects: [app, lib] });
    setHostSolution(undefined);
    const api = createApi(server.deps);
    await api.closeSolution();
    assert.deepEqual(server.calls, []);
  });

  it("is the answer a first load waits for from a host that opens the workspace, also with nothing set", async () => {
    setHostSolution(undefined);
    const api = createApi(fakeServer({ phase: "running" }).deps);
    const registration = api.registerHost({ opensWorkspace: true });
    try {
      const waiting = hostChoice(10_000);
      await api.closeSolution();
      assert.equal(await waiting, "told");
    } finally {
      registration.dispose();
    }
  });

  it("settles at once while the server is off, and keeps nothing for its start", async () => {
    for (const phase of ["msExtConflict", "disabled", "stopped", "failed"] as const) {
      const server = fakeServer({ phase });
      setHostSolution(sln);
      const api = createApi(server.deps);
      await api.closeSolution();
      assert.equal(hostSolution(), undefined);
      assert.deepEqual(server.calls, []);
    }
  });

  it("lets a server that is still starting read 'no solution' by itself", async () => {
    const server = fakeServer({ phase: "downloading" });
    setHostSolution(sln);
    const api = createApi(server.deps);
    const closed = api.closeSolution();
    await server.load();
    await closed;
    assert.equal(api.status.solution, undefined);
    assert.deepEqual(server.calls, []);
  });

  it("restarts nothing with loadMode openProjects, which never reads the host's choice", async () => {
    const server = fakeServer({ phase: "running", projects: [app] }, { mode: "openProjects" });
    setHostProjects([app]);
    const api = createApi(server.deps);
    await api.closeSolution();
    assert.deepEqual(server.calls, []);
  });
});

describe("copySettings", () => {
  it("passes the moves on", async () => {
    const server = fakeServer({ phase: "stopped" });
    const api = createApi(server.deps);
    assert.deepEqual(await api.copySettings([{ from: "old.logLevel", to: "csharpLanguageServer.server.logLevel" }]), []);
    assert.deepEqual(server.calls, ["copySettings old.logLevel>csharpLanguageServer.server.logLevel"]);
  });
});

describe("setBuildConfiguration", () => {
  it("sets the configuration and settles after the restart it causes", async () => {
    const server = fakeServer({ phase: "running", projects: [app] });
    const api = createApi(server.deps);
    await api.setBuildConfiguration("Release");
    assert.equal(server.configuration, "Release");
    assert.deepEqual(server.calls, ["follow"]);
    assert.equal(api.status.phase, "running");
  });

  it("settles at once while the server is off", async () => {
    const server = fakeServer({ phase: "msExtConflict" });
    const api = createApi(server.deps);
    await api.setBuildConfiguration("Release");
    assert.equal(server.configuration, "Release");
  });
});

describe("sendServerRequest and sendServerNotification", () => {
  it("pass requests and notifications to the running server", async () => {
    const server = fakeServer({ phase: "running" });
    const api = createApi(server.deps);
    assert.deepEqual(await api.sendServerRequest("workspace/symbol", { query: "Program" }), { answer: 42 });
    await api.sendServerNotification("$/setTrace", { value: "off" });
    assert.deepEqual(server.requests, [{ method: "workspace/symbol", params: { query: "Program" } }]);
    assert.deepEqual(server.notifications, [{ method: "$/setTrace", params: { value: "off" } }]);
  });

  it("reject while the server is not running, and say why", async () => {
    const server = fakeServer({ phase: "msExtConflict", conflictWith: { id: "ms-dotnettools.csharp", name: "Microsoft C# extension" } });
    const api = createApi(server.deps);
    await assert.rejects(api.sendServerRequest("workspace/symbol", { query: "" }), /not running.*ms-dotnettools\.csharp/);
    await assert.rejects(api.sendServerNotification("$/setTrace", { value: "off" }), /not running/);
  });
});

describe("awaitSolutionChoice", () => {
  it("makes the server load nothing until the host opens one of them", async () => {
    const server = fakeServer({ phase: "running", projects: [app] });
    stopListening = listenLikeActivate(server); // no restart from it: no solution before or after
    const loadNothing = server.load;
    server.load = async () => {
      await tick();
      server.set({ phase: "running", solution: undefined, projects: undefined, awaitingSolution: true });
    };
    const api = createApi(server.deps);
    await api.awaitSolutionChoice([sln, path.join(root, "Other.slnx")]);
    assert.equal(api.status.awaitingSolution, true);
    assert.deepEqual(server.calls, ["restart"]);
    server.load = loadNothing;
  });

  it("rejects an empty list", async () => {
    const api = createApi(fakeServer({ phase: "running" }).deps);
    await assert.rejects(api.awaitSolutionChoice([]), /at least one/);
  });
});

describe("registerHost", () => {
  it("plugs the host's hooks in and takes them out again", () => {
    const api = createApi(fakeServer({ phase: "stopped" }).deps);
    const host = { restore: async () => undefined };
    const registration = api.registerHost(host);
    assert.equal(currentHost(), host);
    registration.dispose();
    assert.equal(currentHost(), undefined);
  });
});

describe("applyCodeAction", () => {
  it("resolves and applies a code action the server offered", async () => {
    const server = fakeServer({ phase: "running" });
    const api = createApi(server.deps);
    assert.equal(await api.applyCodeAction({ title: "Suppress CS0168", data: {} }), true);
    assert.deepEqual(server.calls, ["apply Suppress CS0168"]);
  });

  it("rejects while the server is not running", async () => {
    const api = createApi(fakeServer({ phase: "msExtConflict" }).deps);
    await assert.rejects(api.applyCodeAction({ title: "x", data: {} }), /not running/);
  });
});

describe("the debugger", () => {
  it("reports its status and acquires it on request", async () => {
    const server = fakeServer({ phase: "stopped" });
    const api = createApi(server.deps);
    const seen: string[] = [];
    const sub = api.onDidChangeDebuggerStatus((s) => seen.push(s.phase));
    server.setDebugger({ phase: "downloading" });
    server.setDebugger({ phase: "ready", version: "3.2.0-1092" });
    sub.dispose();
    assert.deepEqual(seen, ["downloading", "ready"]);
    assert.equal(api.debuggerStatus.version, "3.2.0-1092");
    await api.acquireDebugger();
    assert.deepEqual(server.calls, ["acquireDebugger"]);
  });
});

describe("addServerExtensions", () => {
  it("rejects an empty list, a relative path, a file that is not a .dll and a missing one, and adds nothing", async () => {
    const server = fakeServer({ phase: "running" });
    const api = createApi(server.deps);
    await assert.rejects(api.addServerExtensions([]), /at least one/);
    await assert.rejects(api.addServerExtensions(["Plugin.dll"]), /absolute/);
    await assert.rejects(api.addServerExtensions([path.join(root, "plugins", "Plugin.txt")]), /\.dll/);
    await assert.rejects(api.addServerExtensions([plugin, path.join(root, "Missing.dll")]), /does not exist/);
    assert.deepEqual(server.registry.paths(), []);
    assert.deepEqual(server.calls, []);
  });

  it("restarts a running server once and settles when it runs with them", async () => {
    const server = fakeServer({ phase: "running", solution: sln });
    const api = createApi(server.deps);
    await api.addServerExtensions([plugin, other]);
    assert.deepEqual(server.calls, ["restart"]);
    assert.equal(api.status.phase, "running");
    assert.deepEqual(api.status.serverExtensions, [plugin, other]);
  });

  it("does not restart for assemblies the server loaded already", async () => {
    const server = fakeServer({ phase: "running", solution: sln });
    const api = createApi(server.deps);
    await api.addServerExtensions([plugin]);
    await api.addServerExtensions([plugin]);
    assert.deepEqual(server.calls, ["restart"]);
  });

  it("settles at once while the server is off, and keeps them for its start", async () => {
    const server = fakeServer({ phase: "stopped" });
    const api = createApi(server.deps);
    await api.addServerExtensions([plugin]);
    assert.deepEqual(server.calls, []);
    assert.deepEqual(server.registry.paths(), [plugin]);
  });

  it("lets a server that is still starting load them without a restart", async () => {
    const server = fakeServer({ phase: "starting" });
    const api = createApi(server.deps);
    const added = api.addServerExtensions([plugin]);
    await tick();
    server.set({ phase: "running", serverExtensions: server.registry.paths() });
    await added;
    assert.deepEqual(server.calls, []);
  });

  it("takes them out again on dispose, without a restart (the server drops them at its next start)", async () => {
    const server = fakeServer({ phase: "running", solution: sln });
    const api = createApi(server.deps);
    const registration = await api.addServerExtensions([plugin]);
    registration.dispose();
    assert.deepEqual(server.registry.paths(), []);
    assert.deepEqual(server.calls, ["restart"]);
  });

  it("hands out a copy of the loaded list", async () => {
    const server = fakeServer({ phase: "running", solution: sln });
    const api = createApi(server.deps);
    await api.addServerExtensions([plugin]);
    api.status.serverExtensions?.push(other);
    assert.deepEqual(api.status.serverExtensions, [plugin]);
  });
});

describe("samePath", () => {
  it("on Windows ignores case and the kind of slash", () => {
    assert.ok(samePath("c:\\Users\\RUNNER~1\\ws\\App\\App.csproj", "C:\\Users\\RUNNER~1\\ws\\App\\App.csproj", "win32"));
    assert.ok(samePath("C:/ws/App/App.csproj", "c:\\ws\\app\\App.csproj", "win32"));
    assert.ok(!samePath("C:\\ws\\App\\App.csproj", "D:\\ws\\App\\App.csproj", "win32"));
  });

  it("on Linux and macOS compares the paths as they are", () => {
    assert.ok(samePath("/ws/App/App.csproj", "/ws/App/App.csproj", "linux"));
    assert.ok(!samePath("/ws/App/App.csproj", "/ws/app/App.csproj", "darwin"));
  });
});
