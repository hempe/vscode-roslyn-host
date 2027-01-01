// Ours. The implementation behind the API (api.ts). Free of `vscode` at run time: extension.ts passes
// in the server (controller, state) and the settings, so the rules of each call are unit-tested with
// a fake server (test/host/api.test.ts).

import * as path from "node:path";
import type { CSharpLanguageServerApi } from "../api.js";
import type { ServerPhase, ServerStatus } from "../languageServer/serverState.js";
import { hostSolution, setHostProjects, setHostSolution } from "./hostWorkspace.js";

interface Disposable {
  dispose(): unknown;
}

interface Client {
  sendRequest(type: unknown, params: unknown, token?: unknown): Promise<unknown>;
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
  /** The running language client, if any. */
  client(): Client | undefined;
  /** The user's `loadMode` setting. */
  loadMode(): string;
  fileExists(file: string): boolean;
  debugType: string;
}

/** Phases in which the server stays as it is until someone starts it (or the conflict goes away). */
const OFF: readonly ServerPhase[] = ["disabled", "msExtConflict", "stopped", "failed"];
const isOff = (status: ServerStatus) => OFF.includes(status.phase);
const isSettled = (status: ServerStatus) => isOff(status) || status.phase === "running";

export function createApi(deps: ApiDeps): CSharpLanguageServerApi {
  const { state } = deps;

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
   * After the host changed what to load: the listener in languageServer/activate.ts restarts a
   * server that finished its handshake with a solution that is now wrong. A server that runs but
   * loaded something else without that (loose projects replaced by others, or a handshake still under
   * way that may have read the old choice) is restarted here. A server still starting reads the new
   * choice by itself.
   */
  const restartIfStale = async (loaded: (status: ServerStatus) => boolean): Promise<void> => {
    if (state.status.phase === "running" && !loaded(state.status)) {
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
      requireFile(file, /\.slnx?$/i, "a .sln or .slnx file");
      requireMode(["auto", "solution"], "a solution");
      if (hostSolution() !== file) {
        setHostSolution(file);
      }
      const loaded = (status: ServerStatus) => status.solution === file;
      await restartIfStale(loaded);
      await until((status) => isOff(status) || (status.phase === "running" && loaded(status)));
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
      const wanted = [...new Set(files)].sort();
      const loaded = (status: ServerStatus) =>
        status.solution === undefined && sameList([...new Set(status.projects ?? [])].sort(), wanted);
      await restartIfStale(loaded);
      await until((status) => isOff(status) || (status.phase === "running" && loaded(status)));
    },

    async setBuildConfiguration(name) {
      deps.setBuildConfiguration(name);
      await deps.followBuildConfiguration();
      await until(isSettled);
    },

    async sendServerRequest(type, params, token) {
      return (await running().sendRequest(type, params, token)) as never;
    },

    async sendServerNotification(method, params) {
      await running().sendNotification(method, params);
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
  };
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

function copy(status: ServerStatus): ServerStatus {
  return {
    ...status,
    projects: status.projects ? [...status.projects] : undefined,
    razor: status.razor ? { ...status.razor } : undefined,
    conflictWith: status.conflictWith ? { ...status.conflictWith } : undefined,
  };
}
