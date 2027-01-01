// Ours. One Blazor WebAssembly debug session, start to stop, without `vscode` (the adapter in
// blazorWasmAdapter.ts hands it VS Code's pieces; the unit tests hand it fakes):
//
// 1. Reads the project: standalone or hosted, its target framework, the launch profile.
// 2. Finds or downloads the debugging proxy of the app's .NET major, and starts it, pointed at a
//    DevTools port it picks for the browser.
// 3. Starts the app: `dotnet run` for a standalone app (its C# runs in the browser only), or the
//    server of a hosted app / Web App as a child session of the .NET debug type (its C# can be
//    debugged too), after a build.
// 4. Waits until the app listens, then starts the browser as a child session of js-debug with
//    `inspectUri` pointing at the proxy.
// 5. Stop ends all of it; so does the browser or the app ending on its own.

import * as path from "node:path";
import { debugProxyFor } from "./debugProxyPackage.js";
import {
  appUrl,
  buildBrowserLaunch,
  hostAndPort,
  hostedServerLaunch,
  projectFromConfig,
  standaloneCommand,
  type AppCommand,
  type BlazorWasmConfig,
} from "./blazorWasmConfig.js";
import type { ResolvedLaunchProfile } from "../../solutionExplorer/parsers/launchSettingsReader.js";
import type { WebAssemblyKind } from "../../browser/window/browserPlan.js";

/** What MSBuild and the launch settings say about the project. */
export interface ProjectFacts {
  kind: WebAssemblyKind | undefined;
  targetFramework: string;
  /** The assembly the project builds (the server's, when hosted). */
  program: string;
  /** The launch profile (named, or the default), if the project has launch settings. */
  profile: ResolvedLaunchProfile | undefined;
}

/** A process we started; `onExit` fires once. */
export interface RunningProcess {
  stop(): void;
  onExit(listener: (code: number | null) => void): void;
}

/** A child debug session (the browser, the hosted server). */
export interface ChildSession {
  readonly name: string;
}

export interface BlazorWasmDeps {
  listDir(dir: string): string[];
  readProject(project: string, launchProfile: string | undefined): Promise<ProjectFacts>;
  /** The proxy's BrowserDebugHost.dll for this package version (downloaded when missing). */
  acquireProxy(version: string): Promise<string>;
  freePort(): Promise<number>;
  startProxy(entryPath: string, devToolsPort: number): Promise<RunningProcess & { url: string }>;
  /** Runs the standalone app; its output goes to `log`. */
  startApp(command: AppCommand): RunningProcess;
  /** Builds the project (Debug); rejects with the build's message when it fails. */
  build(project: string): Promise<void>;
  /** Resolves when something accepts connections at host:port; rejects after `timeoutMs` or when `cancelled` says so. */
  waitForPort(host: string, port: number, timeoutMs: number, cancelled: () => boolean): Promise<void>;
  /** Starts a child session of this one; resolves `undefined` when VS Code refused to start it. */
  startChild(config: Record<string, unknown>): Promise<ChildSession | undefined>;
  stopChild(child: ChildSession): Promise<void>;
  log(text: string): void;
}

/** How long the app may take to listen (a standalone app is built by `dotnet run` first). */
export const APP_START_TIMEOUT_MS = 180_000;

/** How long Stop waits for the child sessions to end before it reports the run ended. */
export const CHILD_STOP_TIMEOUT_MS = 5_000;

export class BlazorWasmRun {
  private proxy: RunningProcess | undefined;
  private app: RunningProcess | undefined;
  private server: ChildSession | undefined;
  private browser: ChildSession | undefined;
  private stopping = false;
  private endedBy: string | undefined;
  private readonly endListeners: ((reason: string) => void)[] = [];

  constructor(
    private readonly config: BlazorWasmConfig,
    private readonly deps: BlazorWasmDeps,
  ) {}

  /** Fires once when the run ended on its own (the browser closed, the app ended) or was stopped. */
  onEnd(listener: (reason: string) => void): void {
    this.endListeners.push(listener);
  }

  /** Starts everything; on failure stops what had started and rejects. */
  async start(): Promise<void> {
    try {
      await this.startAll();
    } catch (err) {
      await this.stop(`failed: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
  }

  private async startAll(): Promise<void> {
    const { config, deps } = this;
    const project = projectFromConfig(config, deps.listDir);
    const facts = await deps.readProject(project, config.launchSettingsProfile);
    const hosted = config.hosted ?? facts.kind === "hosted";
    if (config.hosted === undefined && facts.kind === undefined) {
      throw new Error(
        `${path.basename(project)} is not a Blazor WebAssembly app, nor a server that hands one out (no Microsoft.AspNetCore.Components.WebAssembly.Server reference).`,
      );
    }
    const url = appUrl(config.url, facts.profile);

    const choice = debugProxyFor(facts.targetFramework);
    if (choice.note) {
      deps.log(`${choice.note}\n`);
    }
    const entry = await deps.acquireProxy(choice.version);
    this.checkStopped();
    const devToolsPort = await deps.freePort();
    const proxy = await deps.startProxy(entry, devToolsPort);
    this.proxy = proxy;
    proxy.onExit(() => void this.stop("the debugging proxy ended"));
    this.checkStopped();
    deps.log(`Blazor WebAssembly debugging proxy ${choice.version} listens on ${proxy.url}.\n`);

    if (hosted) {
      if (config.build !== false) {
        deps.log(`Building ${path.basename(project)}…\n`);
        await deps.build(project);
        this.checkStopped();
      }
      const server = await deps.startChild(
        hostedServerLaunch({
          sessionName: config.name,
          program: config.program ?? facts.program,
          cwd: config.cwd ?? path.dirname(project),
          url: config.url,
          profile: facts.profile,
          config,
        }),
      );
      if (!server) {
        throw new Error("The server's debug session did not start.");
      }
      this.server = server;
    } else {
      const app = deps.startApp(standaloneCommand(project, config));
      this.app = app;
      app.onExit((code) => void this.stop(`the app ended (exit code ${code ?? "unknown"})`));
    }
    this.checkStopped();

    const { host, port } = hostAndPort(url);
    try {
      await deps.waitForPort(host, port, APP_START_TIMEOUT_MS, () => this.stopping);
    } catch (err) {
      // Cancelled because the run ended meanwhile: say why it ended.
      this.checkStopped();
      throw err;
    }
    this.checkStopped();

    const browser = await deps.startChild(
      buildBrowserLaunch({
        sessionName: config.name,
        url,
        webRoot: config.webRoot ?? path.dirname(project),
        browser: config.browser,
        devToolsPort,
        proxyUrl: proxy.url,
        timeout: config.timeout,
        browserConfig: config.browserConfig,
      }),
    );
    if (!browser) {
      throw new Error("The browser's debug session did not start.");
    }
    this.browser = browser;
    this.checkStopped();
  }

  /** A child session ended: the browser or the hosted server. Ends the whole run. */
  childEnded(child: ChildSession): void {
    if (child === this.browser) {
      this.browser = undefined;
      void this.stop("the browser was closed");
    } else if (child === this.server) {
      this.server = undefined;
      void this.stop("the server ended");
    }
  }

  /** Stops the browser, the app and the proxy. Safe to call more than once. */
  async stop(reason = "stopped"): Promise<void> {
    if (this.stopping) {
      return;
    }
    this.stopping = true;
    this.endedBy = reason;
    const browser = this.browser;
    const server = this.server;
    this.browser = undefined;
    this.server = undefined;
    const children = [browser && this.deps.stopChild(browser), server && this.deps.stopChild(server)].map((p) => p?.catch(() => undefined));
    // The processes go at once, whatever the child sessions do.
    this.app?.stop();
    this.proxy?.stop();
    await Promise.race([Promise.all(children), new Promise((resolve) => setTimeout(resolve, CHILD_STOP_TIMEOUT_MS).unref?.())]);
    for (const listener of this.endListeners.splice(0)) {
      listener(reason);
    }
  }

  get stopped(): boolean {
    return this.stopping;
  }

  private checkStopped(): void {
    if (this.stopping) {
      throw new StoppedError(this.endedBy ?? "stopped");
    }
  }
}

/** The run was stopped while it started (Stop pressed, the app ended during the build). */
export class StoppedError extends Error {
  constructor(reason: string) {
    super(`The debug session ended while it started: ${reason}.`);
    this.name = "StoppedError";
  }
}
