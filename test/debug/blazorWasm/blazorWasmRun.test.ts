import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";
import { BlazorWasmRun, StoppedError, type BlazorWasmDeps, type ChildSession, type ProjectFacts, type RunningProcess } from "../../../src/debug/blazorWasm/blazorWasmRun.js";
import type { BlazorWasmConfig } from "../../../src/debug/blazorWasm/blazorWasmConfig.js";
import { DEBUG_PROXY_VERSIONS } from "../../../src/debug/blazorWasm/debugProxyPackage.js";
import { DEBUG_TYPE } from "../../../src/debug/debugConfig.js";

class FakeProcess implements RunningProcess {
  stopped = false;
  private listeners: ((code: number | null) => void)[] = [];
  constructor(readonly what: string) {}
  stop(): void {
    this.stopped = true;
  }
  onExit(listener: (code: number | null) => void): void {
    this.listeners.push(listener);
  }
  exit(code: number | null): void {
    for (const l of this.listeners) {
      l(code);
    }
  }
}

interface Fakes {
  deps: BlazorWasmDeps;
  events: string[];
  children: { config: Record<string, unknown>; session: ChildSession }[];
  stoppedChildren: string[];
  proxy: FakeProcess & { url: string };
  apps: FakeProcess[];
}

function fakes(facts: Partial<ProjectFacts> = {}, overrides: Partial<BlazorWasmDeps> = {}): Fakes {
  const events: string[] = [];
  const children: Fakes["children"] = [];
  const stoppedChildren: string[] = [];
  const proxy = Object.assign(new FakeProcess("proxy"), { url: "http://127.0.0.1:40000" });
  const apps: FakeProcess[] = [];
  const deps: BlazorWasmDeps = {
    listDir: () => ["App.csproj"],
    readProject: async (project, profile) => {
      events.push(`read ${path.basename(project)}${profile ? ` ${profile}` : ""}`);
      return {
        kind: "standalone",
        targetFramework: "net10.0",
        program: "/ws/App/bin/Debug/net10.0/App.dll",
        profile: { env: {}, args: [], applicationUrls: ["http://localhost:5001"], launchBrowser: true, suppressRunMessages: false },
        ...facts,
      };
    },
    acquireProxy: async (version) => {
      events.push(`acquire ${version}`);
      return `/cache/${version}/BrowserDebugHost.dll`;
    },
    freePort: async () => 9333,
    startProxy: async (entry, port) => {
      events.push(`proxy ${entry} ${port}`);
      return proxy;
    },
    startApp: (command) => {
      events.push(`app ${command.command} ${command.args.join(" ")}`);
      const app = new FakeProcess("app");
      apps.push(app);
      return app;
    },
    build: async (project) => {
      events.push(`build ${path.basename(project)}`);
    },
    waitForPort: async (host, port) => {
      events.push(`wait ${host}:${port}`);
    },
    startChild: async (config) => {
      events.push(`child ${String(config.type)}`);
      const session = { name: String(config.name) };
      children.push({ config, session });
      return session;
    },
    stopChild: async (child) => {
      stoppedChildren.push(child.name);
    },
    log: () => undefined,
    ...overrides,
  };
  return { deps, events, children, stoppedChildren, proxy, apps };
}

const config = (c: Partial<BlazorWasmConfig> = {}): BlazorWasmConfig => ({ name: "Blazor", project: "/ws/App/App.csproj", ...c });

describe("BlazorWasmRun, standalone app", () => {
  it("starts the proxy of the app's .NET, then dotnet run, waits for the app, then the browser through the proxy", async () => {
    const f = fakes();
    await new BlazorWasmRun(config(), f.deps).start();
    assert.deepEqual(f.events, [
      "read App.csproj",
      `acquire ${DEBUG_PROXY_VERSIONS[10]}`,
      `proxy /cache/${DEBUG_PROXY_VERSIONS[10]}/BrowserDebugHost.dll 9333`,
      `app dotnet run --project /ws/App/App.csproj --configuration Debug`,
      "wait 127.0.0.1:5001",
      "child pwa-chrome",
    ]);
    const browser = f.children[0].config;
    assert.equal(browser.url, "http://localhost:5001");
    assert.equal(browser.port, 9333);
    assert.equal(browser.inspectUri, "ws://127.0.0.1:40000{browserInspectUriPath}");
    assert.equal(browser.webRoot, "/ws/App");
  });

  it("takes the .NET 11 proxy for a .NET 11 app, and .NET 8's for .NET 8", async () => {
    for (const [tfm, major] of [["net11.0", 11], ["net8.0", 8]] as const) {
      const f = fakes({ targetFramework: tfm });
      await new BlazorWasmRun(config(), f.deps).start();
      assert.ok(f.events.includes(`acquire ${DEBUG_PROXY_VERSIONS[major]}`), f.events.join("\n"));
    }
  });

  it("finds the project in cwd and passes the launch profile on", async () => {
    const f = fakes();
    await new BlazorWasmRun(config({ project: undefined, cwd: "/ws/App", launchSettingsProfile: "https" }), f.deps).start();
    assert.equal(f.events[0], "read App.csproj https");
    assert.ok(f.events.some((e) => e.endsWith("--launch-profile https")));
  });

  it("Stop ends the browser, the app and the proxy, once", async () => {
    const f = fakes();
    const run = new BlazorWasmRun(config(), f.deps);
    const ends: string[] = [];
    run.onEnd((reason) => ends.push(reason));
    await run.start();
    await run.stop();
    await run.stop();
    assert.deepEqual(f.stoppedChildren, ["Blazor: browser"]);
    assert.equal(f.apps[0].stopped, true);
    assert.equal(f.proxy.stopped, true);
    assert.deepEqual(ends, ["stopped"]);
  });

  it("closing the browser ends the run", async () => {
    const f = fakes();
    const run = new BlazorWasmRun(config(), f.deps);
    const ends: string[] = [];
    run.onEnd((reason) => ends.push(reason));
    await run.start();
    run.childEnded(f.children[0].session);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(ends, ["the browser was closed"]);
    assert.equal(f.apps[0].stopped, true);
    assert.equal(f.proxy.stopped, true);
    // The browser has ended already: it is not stopped again.
    assert.deepEqual(f.stoppedChildren, []);
  });

  it("the app ending (a build error in dotnet run) ends the run and stops the browser", async () => {
    const f = fakes();
    const run = new BlazorWasmRun(config(), f.deps);
    const ends: string[] = [];
    run.onEnd((reason) => ends.push(reason));
    await run.start();
    f.apps[0].exit(1);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(ends, ["the app ended (exit code 1)"]);
    assert.deepEqual(f.stoppedChildren, ["Blazor: browser"]);
  });

  it("the app ending before it listens fails the start, and no browser opens", async () => {
    const f = fakes({}, {
      waitForPort: async (_host, _port, _ms, cancelled) => {
        f.apps[0].exit(1);
        await new Promise((r) => setImmediate(r));
        if (cancelled()) {
          throw new Error("cancelled");
        }
      },
    });
    await assert.rejects(new BlazorWasmRun(config(), f.deps).start(), /ended while it started: the app ended \(exit code 1\)/);
    assert.equal(f.children.length, 0);
    assert.equal(f.proxy.stopped, true);
  });

  it("a proxy that fails to start fails the run before the app starts", async () => {
    const f = fakes({}, { startProxy: async () => { throw new Error("no .NET 11 runtime"); } });
    await assert.rejects(new BlazorWasmRun(config(), f.deps).start(), /no \.NET 11 runtime/);
    assert.equal(f.apps.length, 0);
  });

  it("Stop while it starts stops what started and the start rejects", async () => {
    let run: BlazorWasmRun | undefined;
    const f = fakes({}, { waitForPort: async () => { await run!.stop(); } });
    run = new BlazorWasmRun(config(), f.deps);
    await assert.rejects(run.start(), StoppedError);
    assert.equal(f.apps[0].stopped, true);
    assert.equal(f.children.length, 0);
  });

  it("refuses a project that is no Blazor WebAssembly app", async () => {
    const f = fakes({ kind: undefined });
    await assert.rejects(new BlazorWasmRun(config(), f.deps).start(), /not a Blazor WebAssembly app/);
  });
});

describe("BlazorWasmRun, hosted app or Web App", () => {
  const hostedFacts: Partial<ProjectFacts> = {
    kind: "hosted",
    targetFramework: "net11.0",
    program: "/ws/Server/bin/Debug/net11.0/Server.dll",
    profile: { env: { ASPNETCORE_ENVIRONMENT: "Development", ASPNETCORE_URLS: "http://localhost:5100" }, args: [], applicationUrls: ["http://localhost:5100"], launchBrowser: true, suppressRunMessages: false },
  };
  const hostedConfig = config({ project: "/ws/Server/Server.csproj" });

  it("builds the server, runs it under the .NET debug type, then the browser", async () => {
    const f = fakes(hostedFacts);
    await new BlazorWasmRun(hostedConfig, f.deps).start();
    assert.deepEqual(f.events, [
      "read Server.csproj",
      `acquire ${DEBUG_PROXY_VERSIONS[11]}`,
      `proxy /cache/${DEBUG_PROXY_VERSIONS[11]}/BrowserDebugHost.dll 9333`,
      "build Server.csproj",
      `child ${DEBUG_TYPE}`,
      "wait 127.0.0.1:5100",
      "child pwa-chrome",
    ]);
    const server = f.children[0].config;
    assert.equal(server.program, "/ws/Server/bin/Debug/net11.0/Server.dll");
    assert.equal(server.cwd, "/ws/Server");
    assert.equal((server.env as Record<string, string>).ASPNETCORE_URLS, "http://localhost:5100");
  });

  it("skips the build with build: false, and takes program from the configuration", async () => {
    const f = fakes(hostedFacts);
    await new BlazorWasmRun({ ...hostedConfig, build: false, program: "/other/Server.dll" }, f.deps).start();
    assert.ok(!f.events.some((e) => e.startsWith("build")));
    assert.equal(f.children[0].config.program, "/other/Server.dll");
  });

  it("hosted: true runs a project as hosted whatever MSBuild says", async () => {
    const f = fakes({ ...hostedFacts, kind: undefined });
    await new BlazorWasmRun({ ...hostedConfig, hosted: true }, f.deps).start();
    assert.ok(f.events.includes(`child ${DEBUG_TYPE}`));
  });

  it("a failed build fails the start; nothing runs", async () => {
    const f = fakes(hostedFacts, { build: async () => { throw new Error("Build failed: CS1002"); } });
    await assert.rejects(new BlazorWasmRun(hostedConfig, f.deps).start(), /CS1002/);
    assert.equal(f.children.length, 0);
    assert.equal(f.proxy.stopped, true);
  });

  it("Stop ends the browser and the server sessions and the proxy; the server ending ends the run", async () => {
    const f = fakes(hostedFacts);
    const run = new BlazorWasmRun(hostedConfig, f.deps);
    await run.start();
    await run.stop();
    assert.deepEqual(f.stoppedChildren.sort(), ["Blazor: browser", "Blazor: server"]);
    assert.equal(f.proxy.stopped, true);

    const g = fakes(hostedFacts);
    const again = new BlazorWasmRun(hostedConfig, g.deps);
    const ends: string[] = [];
    again.onEnd((r) => ends.push(r));
    await again.start();
    again.childEnded(g.children[0].session);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(ends, ["the server ended"]);
    assert.deepEqual(g.stoppedChildren, ["Blazor: browser"]);
  });
});

describe("BlazorWasmRun, Stop", () => {
  it("stops the app and the proxy at once, and does not hang on a child session that never ends", async () => {
    const f = fakes({}, { stopChild: () => new Promise<void>(() => undefined) });
    const run = new BlazorWasmRun(config(), f.deps);
    await run.start();
    const stopping = run.stop();
    assert.equal(f.apps[0].stopped, true);
    assert.equal(f.proxy.stopped, true);
    const started = Date.now();
    await stopping;
    assert.ok(Date.now() - started < 10_000);
  });
});
