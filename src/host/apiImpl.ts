// Ours. The implementation behind the API (api.ts). Free of `vscode` at run time: extension.ts passes
// in the server (controller, state) and the settings, so the rules of each call are unit-tested with
// a fake server (test/host/api.test.ts).

import * as path from "node:path";
import type { CSharpLanguageServerApi, ServerCodeAction, SettingCopied, SettingMove } from "../api.js";
import type { DebuggerStatus } from "../debug/debugState.js";
import type { ServerPhase, ServerStatus } from "../languageServer/serverState.js";
import { ServerExtensionRegistry } from "./serverExtensions.js";
import {
  awaitHostSolutionChoice,
  hostProjects,
  hostSolution,
  hostSolutionChoice,
  registerHost,
  setHostProjects,
  setHostSolution,
} from "./hostWorkspace.js";

interface Disposable {
  dispose(): unknown;
}

interface Client {
  sendRequest(type: unknown, params: unknown, ...token: unknown[]): Promise<unknown>;
  sendNotification(method: string, params: unknown): Promise<void>;
}

export interface ApiDeps {
  state: {
    readonly status: ServerStatus;
    onDidChange(listener: (status: ServerStatus) => void): Disposable;
  };
  /** The controller's restart (sets the phase to "restarting" before it returns its promise). */
  restart(): Promise<void>;
  /** The controller's followBuildConfiguration: restarts a server launched with another configuration. */
  followBuildConfiguration(): Promise<void>;
  setBuildConfiguration(name: string): void;
  /** The extension assemblies the server loads at its start. */
  serverExtensions: Pick<ServerExtensionRegistry, "add">;
  /** The controller's followServerExtensions: restarts a running server that lacks one of them. */
  followServerExtensions(): Promise<void>;
  /** The running language client, if any. */
  client(): Client | undefined;
  /** Runs the server's nested-code-action helper command (only registered while the server runs). */
  applyCodeAction(action: ServerCodeAction): Promise<boolean>;
  debuggerState: {
    readonly status: DebuggerStatus;
    onDidChange(listener: (status: DebuggerStatus) => void): Disposable;
  };
  acquireDebugger(): Promise<void>;
  /** The user's `loadMode` setting. */
  loadMode(): string;
  fileExists(file: string): boolean;
  /** Copies a dependent's old settings once (settingsCopy.ts, wired to VS Code's settings in extension.ts). */
  copySettings(moves: readonly SettingMove[]): Promise<SettingCopied[]>;
  debugType: string;
  blazorWasmDebugType: string;
  /** How paths compare (default: this machine's). */
  platform?: NodeJS.Platform;
}

/** Phases in which the server stays as it is until someone starts it (or the conflict goes away). */
const OFF: readonly ServerPhase[] = ["disabled", "msExtConflict", "stopped", "failed"];
const isOff = (status: ServerStatus) => OFF.includes(status.phase);
const isSettled = (status: ServerStatus) => isOff(status) || status.phase === "running";

export function createApi(deps: ApiDeps): CSharpLanguageServerApi {
  const { state } = deps;
  const same = (a: string | undefined, b: string) => a !== undefined && samePath(a, b, deps.platform ?? process.platform);

  const running = (): Client => {
    const client = deps.client();
    if (!client) {
      const status = state.status;
      const why = status.conflictWith ? `: ${status.conflictWith.name} (${status.conflictWith.id}) is enabled` : "";
      throw new Error(`The C# language server is not running (${status.phase}${why}).`);
    }
    return client;
  };

  /**
   * After the host changed what to load, waits until the server has loaded it (or is off). The
   * listener in languageServer/activate.ts restarts a server whose handshake opened a solution that is
   * now wrong; a server still starting, or in a handshake that has not read the choice yet, reads the
   * new choice by itself. What is left: a handshake that is done (it set `solution`, `projects` or
   * `awaitingSolution`) with something else, and no restart under way. Then this restarts the server,
   * at most twice.
   */
  const settle = async (loaded: (status: ServerStatus) => boolean): Promise<void> => {
    for (let restarts = 0; ; restarts++) {
      await until((status) => isOff(status) || (status.phase === "running" && (loaded(status) || handshakeDone(status))));
      const status = state.status;
      if (isOff(status) || loaded(status)) {
        return;
      }
      if (restarts === 2) {
        throw new Error(`The C# language server loaded ${describeLoaded(status)} instead.`);
      }
      await deps.restart();
    }
  };

  const until = (done: (status: ServerStatus) => boolean): Promise<void> =>
    new Promise((resolve) => {
      if (done(state.status)) {
        resolve();
        return;
      }
      const subscription = state.onDidChange((status) => {
        if (done(status)) {
          subscription.dispose();
          resolve();
        }
      });
    });

  const requireMode = (allowed: readonly string[], what: string) => {
    const mode = deps.loadMode();
    if (!allowed.includes(mode)) {
      throw new Error(`The loadMode setting is "${mode}", so the server does not load ${what}; it needs ${allowed.map((m) => `"${m}"`).join(" or ")}.`);
    }
  };

  const requireFile = (file: string, kind: RegExp, what: string) => {
    if (!kind.test(file)) {
      throw new Error(`${file} is not ${what}.`);
    }
    if (!deps.fileExists(file)) {
      throw new Error(`${file} does not exist.`);
    }
  };

  return {
    apiVersion: 1,

    async openSolution(solutionFile) {
      const file = path.resolve(solutionFile);
      // A solution filter goes to the server as it is: its solution/open reads the filter.
      requireFile(file, /\.sln[xf]?$/i, "a .sln, .slnx or .slnf file");
      requireMode(["auto", "solution"], "a solution");
      if (hostSolution() !== file) {
        setHostSolution(file);
      }
      await settle((status) => same(status.solution, file));
    },

    async openProjects(projectFiles) {
      if (projectFiles.length === 0) {
        throw new Error("openProjects needs at least one project file.");
      }
      const files = projectFiles.map((f) => path.resolve(f));
      for (const file of files) {
        requireFile(file, /\.(cs|vb|fs)proj$/i, "a project file (.csproj, .vbproj, .fsproj)");
      }
      requireMode(["auto", "projects"], "loose projects");
      setHostProjects(files);
      await settle(
        (status) =>
          status.solution === undefined &&
          files.every((file) => status.projects?.some((loaded) => same(loaded, file))) &&
          (status.projects ?? []).every((loaded) => files.some((file) => same(loaded, file))),
      );
    },

    async awaitSolutionChoice(candidates) {
      if (candidates.length === 0) {
        throw new Error("awaitSolutionChoice needs at least one solution.");
      }
      requireMode(["auto", "solution"], "a solution");
      awaitHostSolutionChoice(candidates);
      await settle((status) => status.awaitingSolution === true);
    },

    async closeSolution() {
      const before = { solution: hostSolution(), projects: hostProjects(), choice: hostSolutionChoice() };
      // Also with nothing set: it is the host's answer a first load may be waiting for (opensWorkspace).
      // The listener in languageServer/activate.ts restarts a server that loaded the solution, right here.
      setHostSolution(undefined);
      if ((before.solution === undefined && before.projects === undefined && before.choice === undefined) || deps.loadMode() === "openProjects") {
        return; // Nothing loaded was the host's, or the mode never reads the host's choice.
      }
      // Loose projects are left out: the host's and the ones found without it cannot be told apart.
      const stale = (status: ServerStatus) =>
        status.phase === "running" &&
        ((before.solution !== undefined && status.solution === before.solution) || (before.choice !== undefined && status.awaitingSolution === true));
      // A running server restarts (a handshake still under way may have read the old choice). One that
      // is still starting reads "nothing" by itself. A restart that joined a start under way can end with
      // the old solution or choice loaded: then once more.
      for (let restarts = 0; restarts < 2; restarts++) {
        if (restarts === 0 ? state.status.phase === "running" : stale(state.status)) {
          await deps.restart();
        }
        await until(isSettled);
      }
    },

    copySettings: (moves) => deps.copySettings(moves),

    async setBuildConfiguration(name) {
      deps.setBuildConfiguration(name);
      await deps.followBuildConfiguration();
      await until(isSettled);
    },

    async addServerExtensions(assemblyPaths) {
      if (assemblyPaths.length === 0) {
        throw new Error("addServerExtensions needs at least one assembly.");
      }
      const files = assemblyPaths.map((file) => ServerExtensionRegistry.validate(file, deps.fileExists));
      const registration = deps.serverExtensions.add(files);
      await deps.followServerExtensions();
      await until((status) => isOff(status) || (status.phase === "running" && files.every((f) => status.serverExtensions?.includes(f))));
      return registration as never;
    },

    async sendServerRequest(type: unknown, params: unknown, token?: unknown) {
      // No trailing undefined: vscode-jsonrpc would send it as a second positional parameter, and the
      // server would look for "<method>/2".
      const client = running();
      return (await (token ? client.sendRequest(type, params, token) : client.sendRequest(type, params))) as never;
    },

    async sendServerNotification(method, params) {
      await running().sendNotification(method, params);
    },

    async applyCodeAction(action) {
      running();
      return deps.applyCodeAction(action);
    },

    registerHost(host) {
      return registerHost(host) as never;
    },

    get status() {
      return copy(state.status);
    },

    onDidChangeStatus: (listener, thisArgs, disposables) => {
      const subscription = state.onDidChange((status) => listener.call(thisArgs, copy(status)));
      const disposable = { dispose: () => void subscription.dispose() };
      disposables?.push(disposable as never);
      return disposable as never;
    },

    debugType: deps.debugType,
    blazorWasmDebugType: deps.blazorWasmDebugType,

    get debuggerStatus() {
      return { ...deps.debuggerState.status };
    },

    onDidChangeDebuggerStatus: (listener, thisArgs, disposables) => {
      const subscription = deps.debuggerState.onDidChange((status) => listener.call(thisArgs, { ...status }));
      const disposable = { dispose: () => void subscription.dispose() };
      disposables?.push(disposable as never);
      return disposable as never;
    },

    acquireDebugger: () => deps.acquireDebugger(),
  };
}

const handshakeDone = (status: ServerStatus) =>
  status.solution !== undefined || status.projects !== undefined || status.awaitingSolution === true;

function describeLoaded(status: ServerStatus): string {
  if (status.solution) {
    return status.solution;
  }
  if (status.projects) {
    return `the projects ${status.projects.join(", ")}`;
  }
  return "nothing (it waits for a solution to be chosen)";
}

/**
 * Whether two absolute paths name the same file. On Windows the case does not count: the server's
 * paths come through VS Code's Uri.fsPath, which writes the drive letter in lower case ("c:\\ws"
 * for "C:\\ws"), and NTFS ignores case anyway. Elsewhere they compare as they are.
 */
export function samePath(a: string, b: string, platform: NodeJS.Platform): boolean {
  if (platform !== "win32") {
    return a === b;
  }
  const norm = (p: string) => path.win32.normalize(p).toLowerCase();
  return norm(a) === norm(b);
}

function copy(status: ServerStatus): ServerStatus {
  return {
    ...status,
    projects: status.projects ? [...status.projects] : undefined,
    restoring: status.restoring ? [...status.restoring] : undefined,
    razor: status.razor ? { ...status.razor } : undefined,
    conflictWith: status.conflictWith ? { ...status.conflictWith } : undefined,
    serverExtensions: status.serverExtensions ? [...status.serverExtensions] : undefined,
  };
}
