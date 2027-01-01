// Ours. The debug type for Blazor WebAssembly (identity.ts, BLAZOR_WASM_DEBUGGER_TYPE): a session
// of its own that runs the app and the debugging proxy and has the browser (VS Code's built-in
// JavaScript debugger) and, for a hosted app, the server (the .NET debug type) as child sessions.
// blazorWasmRun.ts does the work; here are VS Code's and Node's pieces for it, and the few DAP
// messages the parent session answers itself.

import { execFile, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";
import * as vscode from "vscode";
import { makeReporter } from "../../shared/httpDownload.js";
import { detachedSpawnOptions, killTree } from "../../shared/killProcess.js";
import { msbuildEnv } from "../../shared/msbuild.js";
import { getLaunchSettingsPath, parseLaunchSettings } from "../../solutionExplorer/parsers/launchSettingsReader.js";
import { queryProjectOutput } from "../projectOutput.js";
import { pickLaunchProfile, type AppCommand, type BlazorWasmConfig } from "./blazorWasmConfig.js";
import { BlazorWasmRun, type BlazorWasmDeps, type ChildSession, type ProjectFacts, type RunningProcess } from "./blazorWasmRun.js";
import { findDebugProxy, installDebugProxy } from "./debugProxyAcquire.js";
import { debugProxyCommand, startDebugProxy } from "./debugProxyProcess.js";
import { debugProxyPin } from "./debugProxyPins.js";

interface Request {
  seq: number;
  type: string;
  command: string;
  arguments?: { breakpoints?: unknown[] };
}

export class BlazorWasmAdapter implements vscode.DebugAdapter {
  private readonly emitter = new vscode.EventEmitter<vscode.DebugProtocolMessage>();
  private readonly subscriptions: vscode.Disposable[] = [];
  private seq = 0;
  private run: BlazorWasmRun | undefined;
  private terminated = false;

  readonly onDidSendMessage = this.emitter.event;

  constructor(
    private readonly session: vscode.DebugSession,
    private readonly storage: vscode.Uri,
    private readonly output: vscode.OutputChannel,
  ) {}

  handleMessage(message: vscode.DebugProtocolMessage): void {
    const request = message as Request;
    if (request.type !== "request") {
      return;
    }
    switch (request.command) {
      case "initialize":
        this.respond(request, { supportsConfigurationDoneRequest: true, supportsTerminateRequest: true });
        this.event("initialized");
        return;
      case "launch":
        void this.launch(request);
        return;
      case "setBreakpoints":
        // The browser's session (and the server's) answer for them.
        this.respond(request, { breakpoints: (request.arguments?.breakpoints ?? []).map(() => ({ verified: false })) });
        return;
      case "threads":
        this.respond(request, { threads: [] });
        return;
      case "disconnect":
      case "terminate":
        void (this.run?.stop() ?? Promise.resolve()).then(() => {
          this.respond(request);
          this.end();
        });
        return;
      default:
        this.respond(request);
    }
  }

  private async launch(request: Request): Promise<void> {
    const config = this.session.configuration as unknown as BlazorWasmConfig;
    const run = new BlazorWasmRun(config, this.deps());
    this.run = run;
    run.onEnd((reason) => {
      this.log(`Debugging ended: ${reason}.\n`);
      this.end();
    });
    this.subscriptions.push(
      vscode.debug.onDidTerminateDebugSession((ended) => {
        if (ended.parentSession?.id === this.session.id) {
          run.childEnded(ended);
        }
      }),
    );
    try {
      await run.start();
      this.respond(request);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.output.appendLine(`Blazor WebAssembly: ${message}`);
      this.send({ type: "response", request_seq: request.seq, command: request.command, success: false, message });
      this.end();
    }
  }

  private deps(): BlazorWasmDeps {
    const storage = this.storage.fsPath;
    return {
      listDir: (dir) => fs.readdirSync(dir),
      readProject: (project, profile) => readProject(project, profile),
      acquireProxy: async (version) => {
        const found = await findDebugProxy(storage, version);
        if (found) {
          return found.entryPath;
        }
        const expected = debugProxyPin(version);
        if (!expected) {
          this.log(`No pinned checksum for the Blazor WebAssembly debugging proxy ${version}: it is downloaded without an integrity check.\n`);
        }
        return vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: `Downloading the Blazor WebAssembly debugging proxy ${version}`, cancellable: true },
          async (progress, token) => {
            const controller = new AbortController();
            const subscription = token.onCancellationRequested(() => controller.abort());
            try {
              return (await installDebugProxy(storage, version, { expected, report: makeReporter(progress), signal: controller.signal })).entryPath;
            } finally {
              subscription.dispose();
            }
          },
        );
      },
      freePort,
      startProxy: async (entry, port) => {
        const proxy = await startDebugProxy(debugProxyCommand("dotnet", entry, port, process.pid), {
          log: (text) => this.output.append(text),
        });
        return { url: proxy.url, stop: proxy.stop, onExit: (listener) => proxy.process.on("close", listener) };
      },
      startApp: (command) => this.startApp(command),
      build: (project) => this.build(project),
      waitForPort,
      startChild: (config) => this.startChild(config),
      stopChild: async (child) => {
        await vscode.debug.stopDebugging(child as vscode.DebugSession);
      },
      log: (text) => this.log(text),
    };
  }

  private startApp(command: AppCommand): RunningProcess {
    this.log(`${command.command} ${command.args.join(" ")}\n`);
    const child = spawn(command.command, command.args, {
      cwd: command.cwd,
      env: { ...process.env, ...command.env },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      ...detachedSpawnOptions,
    });
    for (const category of ["stdout", "stderr"] as const) {
      child[category].setEncoding("utf8");
      child[category].on("data", (text: string) => this.event("output", { category, output: text }));
    }
    const listeners: ((code: number | null) => void)[] = [];
    let exited = false;
    const exit = (code: number | null): void => {
      if (!exited) {
        exited = true;
        listeners.forEach((l) => l(code));
      }
    };
    child.on("error", (err) => {
      this.log(`The app did not start: ${err.message}\n`);
      exit(null);
    });
    child.on("close", (code) => exit(code));
    return {
      stop: () => {
        if (child.exitCode === null && child.signalCode === null) {
          killTree(child);
        }
      },
      onExit: (listener) => listeners.push(listener),
    };
  }

  private build(project: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = execFile(
        "dotnet",
        ["build", project, "--configuration", "Debug", "-nologo", "-v", "q"],
        { windowsHide: true, maxBuffer: 32 * 1024 * 1024, env: msbuildEnv() },
        (err, stdout, stderr) => {
          const text = `${stdout}${stderr}`;
          if (err) {
            const lines = text.split(/\r?\n/).filter((l) => /error/i.test(l)).slice(0, 10);
            reject(new Error(`The build of ${path.basename(project)} failed.${lines.length ? `\n${lines.join("\n")}` : ""}`));
          } else {
            resolve();
          }
        },
      );
      child.stdout?.on("data", (text: string) => this.event("output", { category: "console", output: text }));
    });
  }

  private async startChild(config: Record<string, unknown>): Promise<ChildSession | undefined> {
    let child: vscode.DebugSession | undefined;
    const started = vscode.debug.onDidStartDebugSession((s) => {
      if (s.parentSession?.id === this.session.id && s.name === config.name) {
        child ??= s;
      }
    });
    try {
      const ok = await vscode.debug.startDebugging(this.session.workspaceFolder, config as vscode.DebugConfiguration, {
        parentSession: this.session,
        // Not managed by the parent: VS Code would send a Stop of the child to the parent, and the
        // parent's own Stop of its children back to itself. A child ending ends the parent instead
        // (BlazorWasmRun.childEnded).
        consoleMode: vscode.DebugConsoleMode.MergeWithParent,
      });
      return ok ? child : undefined;
    } finally {
      started.dispose();
    }
  }

  private log(text: string): void {
    this.event("output", { category: "console", output: text });
  }

  private end(): void {
    if (!this.terminated) {
      this.terminated = true;
      this.event("terminated");
    }
  }

  dispose(): void {
    void this.run?.stop();
    this.subscriptions.forEach((s) => s.dispose());
    this.emitter.dispose();
  }

  private respond(request: Request, body: object = {}): void {
    this.send({ type: "response", request_seq: request.seq, command: request.command, success: true, body });
  }

  private event(event: string, body: object = {}): void {
    this.send({ type: "event", event, body });
  }

  private send(message: object): void {
    this.emitter.fire({ seq: ++this.seq, ...message } as vscode.DebugProtocolMessage);
  }
}

async function readProject(project: string, profileName: string | undefined): Promise<ProjectFacts> {
  const output = await queryProjectOutput(project);
  const settingsPath = getLaunchSettingsPath(path.dirname(project));
  const settings = fs.existsSync(settingsPath) ? parseLaunchSettings(fs.readFileSync(settingsPath, "utf8")) : undefined;
  return {
    kind: output.webAssembly,
    targetFramework: output.targetFramework,
    program: output.program,
    profile: pickLaunchProfile(settings, profileName),
  };
}

/** A TCP port nobody listens on now, for the browser's DevTools. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

/** Resolves once host:port accepts a connection. */
async function waitForPort(host: string, port: number, timeoutMs: number, cancelled: () => boolean): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (cancelled()) {
      throw new Error("cancelled");
    }
    const open = await new Promise<boolean>((resolve) => {
      const socket = net.connect({ host, port });
      socket.setTimeout(1000);
      socket.once("connect", () => {
        socket.destroy();
        resolve(true);
      });
      socket.once("timeout", () => {
        socket.destroy();
        resolve(false);
      });
      socket.once("error", () => resolve(false));
    });
    if (open) {
      return;
    }
    if (Date.now() > deadline) {
      throw new Error(`The app did not listen on ${host}:${port} within ${Math.round(timeoutMs / 1000)} seconds.`);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}
