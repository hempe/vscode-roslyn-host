// Orchestrates the C# language server lifecycle: decides whether to run (setting + auto-off when the
// Microsoft C# extension is present), resolves the server (local override or download), starts the
// LSP client, performs the Roslyn handshake, and drives the shared state. Owns restart/dispose.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import { FileChangeType, LanguageClient } from "vscode-languageclient/node";
import { getBuildConfiguration } from "../solutionExplorer/buildConfiguration/buildConfigurationState.js";
import { CrashTracker } from "./crashPolicy.js";
import { GeneratedConfigSync } from "./generatedConfigSync.js";
import { toProtocolUri } from "./protocolUri.js";
import { detectRid } from "./rid.js";
import {
  createLanguageClient,
  performHandshake,
  registerRoslynProtocol,
  registerServerCommands,
} from "./roslynClient.js";
import { RestoreCheck } from "./restoreCheck.js";
import {
  clearServerCache,
  ensureServerDownloaded,
  leaseServerVersion,
  pruneServerCache,
  ResolvedServer,
} from "./roslynDownloader.js";
import type { Lease } from "../shared/cacheLease.js";
import { findDotnetRuntime, FoundRuntime, MIN_RUNTIME_MAJOR, missingRuntimeMessage, nodeRuntimeProbe, runtimeLaunchEnv } from "./dotnetRuntime.js";
import { installPrivateRuntime, privateRuntimeDir } from "./runtimeInstall.js";
import { downloadFile, makeReporter } from "../shared/httpDownload.js";
import { detachedSpawnOptions, killTree } from "../shared/killProcess.js";
import {
  DOTNET_DOWNLOAD_URL,
  RuntimeMissingError,
  StartFailureNotice,
  StartStep,
  startFailureNotice,
} from "./startFailure.js";
import { decideRazor, ROSLYN_LS_VERSION } from "./roslynPackage.js";
import { localServerKind, RazorLaunch } from "./roslynServer.js";
import { HtmlDocumentManager } from "./razor/htmlDocumentManager.js";
import { registerRazorEndpoints } from "./razor/razorEndpoints.js";
import { ServerStateStore } from "./serverState.js";
import { Conflict, conflictDetail, dependsOn, findConflict } from "./conflicts.js";
import { EXTENSION_ID } from "./formatterContribution.js";
import { whileRunning } from "./whileRunning.js";
import { createdOnce } from "./createdOnce.js";
import { TESTS_OUTPUT_CHANNEL } from "./runTests.js";
import { followServerRestores, hostRestoreCandidates } from "./restoreProgress.js";
import { CONTEXT_KEYS, LANGUAGE_SERVER_SECTION, PRODUCT_NAME } from "../identity.js";

/**
 * Outcome of resolving Razor cohosting for a start: off (disabled via setting), unavailable (the
 * resolved server is too old to route Razor to the cohost handlers, or the package is missing the
 * cohost files), or loaded (the bundled cohost files are ready to launch). Nothing is downloaded
 * separately — the Razor service ships inside the server package.
 */
type RazorResolution =
  | { kind: "off" }
  | { kind: "unavailable"; detail: string }
  | { kind: "loaded"; launch: RazorLaunch; version: string };

const CONTEXT_RUNNING = CONTEXT_KEYS.running;
const CONTEXT_MS_CONFLICT = CONTEXT_KEYS.conflict;
const MS_CONFLICT_NOTIFIED_KEY = "languageServer.msConflictNotified";

/** What the embedding extension plugs into the server it starts. */
export interface ControllerExtras {
  /** The extension assemblies to load (`--extension`), read at every start. */
  serverExtensions?: () => readonly string[];
  /** Sees the params of every request before it is sent (the project context stamps them). */
  beforeRequest?: (params: unknown) => void;
}

export class LanguageServerController {
  private client: LanguageClient | undefined;
  private starting: Promise<void> | undefined;
  /** The projected-HTML store for Razor cohosting; created once, outlives individual clients. */
  private razorManager: HtmlDocumentManager | undefined;
  /** Per-client Razor cohost handlers; disposed when the client stops. */
  private razorEndpoints: vscode.Disposable | undefined;
  /** Bumped for every launched client, so a crash from an already-replaced client is ignored. */
  private generation = 0;
  /** The build configuration the latest client was launched with. */
  private launchedConfiguration = "";
  /** Rolling crash history that decides whether a dead server is brought back up. */
  private readonly crashes = new CrashTracker();
  /** Pending backoff before an automatic restart. */
  private crashTimer: ReturnType<typeof setTimeout> | undefined;
  /** Finds projects restored on another machine once the server has loaded them; see restoreCheck.ts. */
  private readonly restoreCheck: RestoreCheck;
  /** Keeps the cached server version this window runs from out of other windows' pruning. */
  private lease: Lease | undefined;

  /** The extension assemblies the latest client was launched with (`--extension`). */
  private launchedExtensions: readonly string[] = [];

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly state: ServerStateStore,
    private readonly output: vscode.LogOutputChannel,
    private readonly extras: ControllerExtras = {},
  ) {
    // Global commands the server's CodeLens/completions/code-actions invoke. Registered only while the
    // server runs: the C# extensions register the same ids, and the second registration throws. They
    // resolve the current client lazily since it is recreated on every restart.
    // The test runs' output channel outlives them: created on the first run, not per server start.
    const testsOutput = createdOnce(() => vscode.window.createOutputChannel(TESTS_OUTPUT_CHANNEL));
    this.context.subscriptions.push(testsOutput);
    this.context.subscriptions.push(whileRunning(state, () => registerServerCommands(() => this.client, this.output, testsOutput.get)));
    this.context.subscriptions.push(this.watchNewComponents());
    this.restoreCheck = new RestoreCheck({ state, output, restartServer: () => this.restart() });
  }

  /** The running client, for other extensions' requests (undefined while stopped or starting). */
  get languageClient(): LanguageClient | undefined {
    return this.client?.isRunning() ? this.client : undefined;
  }

  /** Starts (or, if already starting, joins the in-flight start). */
  start(): Promise<void> {
    if (!this.starting) {
      // At once, not after the first await of doStart: whoever reads the status meanwhile (the API's
      // openSolution right after activation) would take the "stopped" of before the start for an end.
      if (this.state.status.phase === "stopped") {
        this.state.update({ phase: "starting", activity: "Starting server…", detail: undefined });
      }
      this.starting = this.doStart().finally(() => {
        this.starting = undefined;
      });
    }
    return this.starting;
  }

  async restart(): Promise<void> {
    // An explicit restart is the user's "try again": forget the crash history so a server that keeps
    // crashing gets its full allowance of automatic recoveries again.
    this.cancelCrashRestart();
    this.crashes.reset();
    this.state.update({ phase: "restarting", activity: "Restarting…" });
    await this.start();
  }

  /** Restarts a running server that was launched with another build configuration. */
  async followBuildConfiguration(): Promise<void> {
    // A start under way may have read the previous value already.
    await this.starting;
    if (this.state.status.phase === "running" && this.launchedConfiguration !== getBuildConfiguration()) {
      await this.restart();
    }
  }

  /**
   * Restarts a running server that was launched without one of the extension assemblies it should
   * load now (`extras.serverExtensions`). One that is no longer wanted stays loaded until the next start.
   */
  async followServerExtensions(): Promise<void> {
    // A start under way may have read the previous list already.
    await this.starting;
    const wanted = this.extras.serverExtensions?.() ?? [];
    if (this.state.status.phase === "running" && wanted.some((file) => !this.launchedExtensions.includes(file))) {
      await this.restart();
    }
  }

  /**
   * Stops the running server for this session without touching the `enabled` setting. A subsequent
   * `start()`/`restart()` (or a config change) brings it back; a window reload re-evaluates the
   * setting. Use for ad-hoc control from the status-bar menu; use the setting for a durable off.
   */
  async stop(): Promise<void> {
    this.cancelCrashRestart();
    this.crashes.reset();
    await this.stopClient();
    this.state.set({ phase: "stopped", detail: "Stopped from the status-bar menu." });
    await this.setRunningContext(false);
  }

  /**
   * Stops the server, deletes the whole download cache, then restarts — which re-downloads the
   * current version fresh (or lands in the disabled/msExtConflict state if the server is off). A
   * "reset" for a corrupted download or to force a clean re-provision.
   */
  async clearCache(): Promise<void> {
    await this.stopClient();
    this.state.update({ phase: "restarting", activity: "Clearing server cache…" });
    try {
      await clearServerCache(this.context.globalStorageUri);
      this.output.appendLine("[C# Language Server] Cleared the server cache.");
    } catch (err) {
      this.output.appendLine(`[C# Language Server] Failed to clear the server cache: ${errMessage(err)}`);
      void vscode.window.showErrorMessage(`Could not clear the C# language server cache: ${errMessage(err)}`);
    }
    await this.restart();
  }

  private async doStart(): Promise<void> {
    this.cancelCrashRestart();
    await this.stopClient();
    const config = vscode.workspace.getConfiguration(LANGUAGE_SERVER_SECTION);

    if (!config.get<boolean>("enabled", true)) {
      this.state.set({ phase: "disabled", detail: "Disabled via settings." });
      await this.setRunningContext(false);
      return;
    }

    const conflict = findConflict(runsOwnServer);
    if (conflict) {
      this.state.set({ phase: "msExtConflict", conflictWith: conflict, detail: conflictDetail(conflict) });
      await this.setRunningContext(false);
      await this.notifyMsConflictOnce(conflict);
      return;
    }

    const rid = detectRid();
    if (!rid) {
      this.state.set({
        phase: "failed",
        detail: `Unsupported platform/architecture: ${process.platform}/${process.arch}.`,
      });
      await this.setRunningContext(false);
      return;
    }

    const version = config.get<string>("version")?.trim() || ROSLYN_LS_VERSION;
    const logLevel = config.get<string>("logLevel", "Information");
    const serverPathOverride = config.get<string>("serverPath")?.trim();

    let step: StartStep = "start";
    try {
      let server: ResolvedServer;
      if (serverPathOverride) {
        await this.releaseLease();
        server = {
          rid,
          version,
          dir: "",
          entryPath: serverPathOverride,
          kind: localServerKind(serverPathOverride),
        };
      } else {
        step = "runtime";
        const runtime = await this.findRuntime();
        step = "download";
        await this.holdLease(version);
        this.state.set({ phase: "downloading", rid, version, activity: "Downloading server…" });
        server = await ensureServerDownloaded(this.context.globalStorageUri, rid, version, (line) =>
          this.output.appendLine(`[C# Language Server] ${line}`),
        );
        server = { ...server, dotnetPath: runtime.dotnetPath, runtimeEnv: runtimeLaunchEnv(runtime, process.arch) };
        step = "start";
        // Reclaim disk from superseded versions; fire-and-forget so it never delays the start.
        void this.pruneOldVersions(version);
      }

      const logDir = this.context.logUri.fsPath;
      await fs.mkdir(logDir, { recursive: true });

      const razor = this.resolveRazor(config, server);

      this.state.set({ phase: "starting", rid, version, activity: "Starting server…" });
      const razorLaunch = razor.kind === "loaded" ? razor.launch : undefined;
      const { client, razorLoaded } = await this.startClient(server, logLevel, logDir, razorLaunch);

      registerRoslynProtocol(client, this.state, this.output, () => void this.restoreCheck.run());
      this.applyRazorState(razor, razorLoaded, client);
      this.state.update({
        phase: "running",
        activity: "Initializing projects…",
        serverExtensions: this.launchedExtensions.length > 0 ? [...this.launchedExtensions] : undefined,
      });
      await this.setRunningContext(true);
      await performHandshake(client, this.state);
    } catch (err) {
      const notice = startFailureNotice(err, step);
      this.output.appendLine(`[C# Language Server] ${notice.detail}`);
      this.state.set({ phase: "failed", rid, version, detail: notice.detail });
      await this.setRunningContext(false);
      if (notice.message) {
        void this.showStartFailure(notice.message, notice.actions);
      }
    }
  }

  /** The .NET runtime to run the server on; throws `RuntimeMissingError` with what to install. */
  private async findRuntime(): Promise<FoundRuntime> {
    const search = await findDotnetRuntime(nodeRuntimeProbe(privateRuntimeDir(this.context.globalStorageUri.fsPath)));
    if (!search.found) {
      this.output.appendLine(`[C# Language Server] No .NET runtime found; looked in: ${search.places.join(", ")}.`);
      throw new RuntimeMissingError(missingRuntimeMessage(search, process.platform));
    }
    const { root, version, source, apphostFinds } = search.found;
    this.output.appendLine(
      `[C# Language Server] .NET runtime ${version} in ${root} (${source})${apphostFinds ? "" : "; the server gets DOTNET_ROOT set to it"}.`,
    );
    return search.found;
  }

  private async showStartFailure(message: string, actions: StartFailureNotice["actions"]): Promise<void> {
    const pick = await vscode.window.showErrorMessage(message, ...actions);
    if (pick === "Retry") {
      await this.restart();
    } else if (pick === "Show Logs") {
      this.showLogs();
    } else if (pick === "Download .NET") {
      await vscode.env.openExternal(vscode.Uri.parse(DOTNET_DOWNLOAD_URL));
    } else if (pick === "Install .NET Runtime") {
      if (await this.installRuntime()) {
        await this.restart();
      }
    }
  }

  /**
   * Installs a .NET runtime for the server into the extension's storage (runtimeInstall.ts), with a
   * progress notification that can be cancelled. True when it is there; a failure is shown.
   */
  private async installRuntime(): Promise<boolean> {
    const log = (line: string) => this.output.appendLine(`[C# Language Server] ${line}`);
    try {
      const dir = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `Installing the .NET ${MIN_RUNTIME_MAJOR} runtime for the C# language server`, cancellable: true },
        async (progress, token) => {
          const abort = new AbortController();
          token.onCancellationRequested(() => abort.abort());
          const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "csls-dotnet-install-"));
          try {
            return await installPrivateRuntime({
              platform: process.platform,
              arch: process.arch,
              storageDir: this.context.globalStorageUri.fsPath,
              tempDir,
              download: (url, dest, expected) =>
                downloadFile(url, dest, makeReporter(progress), "the dotnet-install script", { signal: abort.signal, expected }),
              run: (command, args) => {
                progress.report({ message: "Downloading and unpacking the runtime…" });
                log(`${command} ${args.join(" ")}`);
                return runProcess(command, args, abort.signal, log);
              },
              hasRuntime: async (root) => {
                const versions = await fs.readdir(path.join(root, "shared", "Microsoft.NETCore.App")).catch(() => []);
                return versions.some((v) => Number(v.split(".")[0]) >= MIN_RUNTIME_MAJOR);
              },
            });
          } finally {
            await fs.rm(tempDir, { recursive: true, force: true });
          }
        },
      );
      log(`Installed a .NET runtime for the server in ${dir}.`);
      return true;
    } catch (err) {
      log(`The .NET runtime was not installed: ${errMessage(err)}`);
      const pick = await vscode.window.showErrorMessage(`The .NET runtime could not be installed: ${errMessage(err)}`, "Show Logs", "Download .NET");
      if (pick === "Show Logs") {
        this.showLogs();
      } else if (pick === "Download .NET") {
        await vscode.env.openExternal(vscode.Uri.parse(DOTNET_DOWNLOAD_URL));
      }
      return false;
    }
  }

  /** Takes a lease on `version` (before the cache is checked) and lets go of the previous one. */
  private async holdLease(version: string): Promise<void> {
    if (this.lease?.version === version) {
      return;
    }
    const previous = this.lease;
    this.lease = await leaseServerVersion(this.context.globalStorageUri, version);
    await previous?.release();
  }

  private async releaseLease(): Promise<void> {
    const lease = this.lease;
    this.lease = undefined;
    await lease?.release();
  }

  /**
   * Resolves Razor cohosting for this start. The Razor service ships *inside* the server package, so
   * there is nothing extra to download: when Razor is enabled and the resolved server is new enough to
   * route Razor to the cohost handlers, we point the launch at the bundled files (next to the server
   * binary). An older server (via a `serverPath`/`version` override) or a package missing those files
   * is not fatal — Razor stays on Stufe-1 highlighting and C# runs normally, avoiding the request
   * errors an incompatible server would otherwise raise.
   */
  private resolveRazor(config: vscode.WorkspaceConfiguration, server: ResolvedServer): RazorResolution {
    const enabled = config.get<boolean>("razor.enabled", true);
    const decision = decideRazor(enabled, server.version, path.dirname(server.entryPath), existsSync);
    switch (decision.kind) {
      case "off":
        return { kind: "off" };
      case "unavailable":
        return { kind: "unavailable", detail: decision.detail };
      case "loaded":
        return {
          kind: "loaded",
          version: decision.version,
          launch: { csharpDesignTimePath: decision.paths.csharpDesignTimePath },
        };
    }
  }

  /**
   * Starts the client, first with Razor cohosting enabled. If the server fails to start that way (e.g.
   * it can't wire up the cohost service), retries once C#-only so a Razor problem never takes the C#
   * session down.
   */
  private async startClient(
    server: ResolvedServer,
    logLevel: string,
    logDir: string,
    razor: RazorLaunch | undefined,
  ): Promise<{ client: LanguageClient; razorLoaded: boolean }> {
    if (razor) {
      try {
        const client = await this.startClientWithFallback(server, logLevel, logDir, razor);
        return { client, razorLoaded: true };
      } catch (err) {
        this.output.appendLine(
          `[C# Language Server] Server failed to start with Razor cohosting (${errMessage(err)}); retrying C#-only.`,
        );
        await this.stopClient();
      }
    }
    const client = await this.startClientWithFallback(server, logLevel, logDir, undefined);
    return { client, razorLoaded: false };
  }

  private async startClientWithFallback(
    server: ResolvedServer,
    logLevel: string,
    logDir: string,
    razor: RazorLaunch | undefined,
  ): Promise<LanguageClient> {
    try {
      return await this.launchClient(server, logLevel, logDir, razor);
    } catch (primaryErr) {
      const fallback = dllFallback(server);
      if (!fallback) {
        throw primaryErr;
      }
      this.output.appendLine(
        `[C# Language Server] Native launch failed (${errMessage(primaryErr)}); retrying via 'dotnet exec'.`,
      );
      return this.launchClient(fallback, logLevel, logDir, razor);
    }
  }

  private async launchClient(
    server: ResolvedServer,
    logLevel: string,
    logDir: string,
    razor: RazorLaunch | undefined,
  ): Promise<LanguageClient> {
    const generation = ++this.generation;
    this.launchedConfiguration = getBuildConfiguration();
    this.launchedExtensions = [...(this.extras.serverExtensions?.() ?? [])];
    // The restore the server runs by itself shows in the status (`restoring`); see restoreProgress.ts.
    const restores = followServerRestores(
      this.state,
      () => (this.client === client && client.isRunning() ? { sendRequest: (method: string) => client.sendRequest(method) } : undefined),
      () => generation === this.generation,
      hostRestoreCandidates,
    );
    const client: LanguageClient = createLanguageClient(
      server,
      logLevel,
      logDir,
      this.output,
      this.launchedConfiguration,
      razor,
      () => this.handleCrash(generation),
      {
        extensions: this.launchedExtensions,
        beforeRequest: this.extras.beforeRequest,
        onWorkDoneProgress: (token, value) => restores.handle(token, value),
      },
    );
    this.client = client;
    await client.start();
    return client;
  }

  /**
   * The server process died on its own (Roslyn aborts the process on an unhandled exception in a
   * request handler — the log then ends in "Server process exited with signal SIGABRT"). Without this
   * the session simply stays dead until the user notices and restarts by hand.
   *
   * A full `start()` is used rather than the LSP client's built-in reconnect, because the server needs
   * the `solution/open` handshake again — a reconnected server with nothing loaded gives no
   * diagnostics or IntelliSense.
   */
  private handleCrash(generation: number): void {
    // Ignore a crash reported by a client we already replaced (e.g. the Razor attempt we dropped), and
    // one during startup — `doStart` reports those as a failed start, and restarting on them would
    // loop over a server that cannot come up at all.
    if (generation !== this.generation || this.starting) {
      return;
    }
    // Any further close from this dead client is stale.
    this.generation++;
    const decision = this.crashes.record(Date.now());
    if (decision.kind === "giveUp") {
      void this.reportCrashGiveUp(decision.crashes, decision.windowMs);
      return;
    }
    this.output.appendLine(
      `[C# Language Server] Server crashed; restarting in ${decision.delayMs} ms (attempt ${decision.attempt}).`,
    );
    this.state.update({ phase: "restarting", activity: "Server crashed — restarting…", detail: undefined });
    this.crashTimer = setTimeout(() => {
      this.crashTimer = undefined;
      void this.start();
    }, decision.delayMs);
  }

  /** Leaves the server down after too many crashes and offers the manual ways out. */
  private async reportCrashGiveUp(crashes: number, windowMs: number): Promise<void> {
    const minutes = Math.round(windowMs / 60_000);
    const detail = `The server crashed ${crashes} times within ${minutes} minutes and was not restarted again.`;
    this.output.appendLine(`[C# Language Server] ${detail}`);
    this.state.update({ phase: "failed", activity: undefined, detail });
    await this.setRunningContext(false);
    const pick = await vscode.window.showErrorMessage(
      `C# language server: ${detail}`,
      "Restart",
      "Show Logs",
    );
    if (pick === "Restart") {
      await this.restart();
    } else if (pick === "Show Logs") {
      this.showLogs();
    }
  }

  private cancelCrashRestart(): void {
    if (this.crashTimer) {
      clearTimeout(this.crashTimer);
      this.crashTimer = undefined;
    }
  }

  /** Registers the Razor cohost endpoints (on success) and reflects the outcome in the status. */
  private applyRazorState(razor: RazorResolution, razorLoaded: boolean, client: LanguageClient): void {
    if (razorLoaded && razor.kind === "loaded") {
      this.razorManager ??= this.createRazorManager();
      this.razorEndpoints = registerRazorEndpoints(client, this.razorManager, (m) => this.output.appendLine(m));
      this.state.update({ razor: { loaded: true, version: razor.version } });
    } else if (razor.kind === "loaded") {
      // Cohost files were ready, but the server failed to start with them: fall back to highlighting-only.
      this.state.update({
        razor: {
          loaded: false,
          detail: "Razor cohosting could not be enabled with this server build; using highlighting only.",
        },
      });
    } else if (razor.kind === "unavailable") {
      // The server is too old to route Razor to the cohost handlers, or the package is missing the files.
      this.state.update({ razor: { loaded: false, detail: razor.detail } });
    } else {
      this.state.update({ razor: undefined });
    }
  }

  /** Best-effort removal of superseded cached server versions; logs what it removed, never throws. */
  private async pruneOldVersions(keepVersion: string): Promise<void> {
    try {
      const removed = await pruneServerCache(this.context.globalStorageUri, keepVersion);
      if (removed.length > 0) {
        this.output.appendLine(`[C# Language Server] Pruned old cached server version(s): ${removed.join(", ")}.`);
      }
    } catch (err) {
      this.output.appendLine(`[C# Language Server] Failed to prune old server versions: ${errMessage(err)}`);
    }
  }

  /** See generatedConfigSync.ts. */
  private watchNewComponents(): vscode.Disposable {
    const sync = new GeneratedConfigSync({
      readdir: (folder) => fs.readdir(folder, { withFileTypes: true }),
      modified: (file) => fs.stat(file).then((one) => one.mtimeMs, () => undefined),
      notify: (files) => {
        const changes = files.map((file) => ({ uri: toProtocolUri(vscode.Uri.file(file)), type: FileChangeType.Changed }));
        if (this.client?.isRunning()) {
          // A server that stops right now needs no news.
          this.client.sendNotification("workspace/didChangeWatchedFiles", { changes }).catch(() => undefined);
        }
      },
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now: Date.now,
    });
    const watcher = vscode.workspace.createFileSystemWatcher("**/*.{razor,cshtml}", false, true, true);
    watcher.onDidCreate((uri) => void sync.componentCreated(uri.fsPath));
    return vscode.Disposable.from(watcher, sync);
  }

  private createRazorManager(): HtmlDocumentManager {
    const manager = new HtmlDocumentManager(process.platform === "linux", (m) => this.output.appendLine(m));
    this.context.subscriptions.push(manager.register());
    return manager;
  }

  private async stopClient(): Promise<void> {
    this.razorEndpoints?.dispose();
    this.razorEndpoints = undefined;
    const client = this.client;
    this.client = undefined;
    if (client) {
      // Deliberate stop: a close reported for this client must not count as a crash.
      this.generation++;
      try {
        await client.stop();
      } catch {
        // A server that already exited can throw on stop; nothing to recover.
      }
    }
  }

  /**
   * Publishes the phase to `when`-clause context. The conflict key is derived from the state the
   * caller has just set, so the welcome view can tell "switched off" apart from "stood down for the
   * Microsoft C# extension" — the two need very different advice.
   */
  private async setRunningContext(running: boolean): Promise<void> {
    await vscode.commands.executeCommand("setContext", CONTEXT_RUNNING, running);
    await vscode.commands.executeCommand(
      "setContext",
      CONTEXT_MS_CONFLICT,
      this.state.status.phase === "msExtConflict",
    );
  }

  private async notifyMsConflictOnce(conflict: Conflict): Promise<void> {
    if (this.context.globalState.get<boolean>(MS_CONFLICT_NOTIFIED_KEY)) {
      return;
    }
    await this.context.globalState.update(MS_CONFLICT_NOTIFIED_KEY, true);
    void vscode.window.showInformationMessage(
      `${PRODUCT_NAME} detected the ${conflict.name}, so its bundled language server ` +
        `stays off to avoid conflicts. Disable the ${conflict.name} to use the bundled server.`,
    );
  }

  /** Shows the language server's output channel. */
  showLogs(): void {
    this.output.show(true);
  }

  async dispose(): Promise<void> {
    this.cancelCrashRestart();
    await this.stopClient();
    await this.releaseLease();
    await this.setRunningContext(false);
    this.output.dispose();
  }
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** For a downloaded native apphost, the sibling DLL launched via `dotnet exec`, if it exists. */
function dllFallback(server: ResolvedServer): ResolvedServer | undefined {
  if (server.kind !== "exe" || !server.dir) {
    return undefined;
  }
  const dll = path.join(server.dir, "Microsoft.CodeAnalysis.LanguageServer.dll");
  return existsSync(dll) ? { ...server, entryPath: dll, kind: "dll" } : undefined;
}

/** Runs a command, logging its output; ends with its exit code (a cancel kills it and its children). */
function runProcess(command: string, args: readonly string[], signal: AbortSignal, log: (line: string) => void): Promise<{ code: number; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args], { windowsHide: true, ...detachedSpawnOptions });
    let output = "";
    const onData = (chunk: Buffer) => {
      const text = chunk.toString();
      output += text;
      text.split(/\r?\n/).filter(Boolean).forEach(log);
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    const onAbort = () => killTree(child);
    signal.addEventListener("abort", onAbort, { once: true });
    child.on("error", (err) => {
      signal.removeEventListener("abort", onAbort);
      reject(err);
    });
    child.on("close", (code) => {
      signal.removeEventListener("abort", onAbort);
      if (signal.aborted) {
        reject(new Error("The installation was cancelled."));
      } else {
        resolve({ code: code ?? 1, output });
      }
    });
  });
}

/**
 * Whether the extension `id` is enabled and runs its own C# language server: not when it depends on
 * this extension (then it uses ours).
 */
export function runsOwnServer(id: string): boolean {
  const extension = vscode.extensions.getExtension(id);
  return extension !== undefined && !dependsOn(extension.packageJSON, EXTENSION_ID);
}
