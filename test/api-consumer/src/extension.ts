// A tiny extension that depends on the C# Language Server and uses its API the way a Solution
// Explorer would: it gets the API from the dependency, registers a host, and calls every member.
// The checks in test/e2e drive it through its exports and read what it saw.

import { execFile } from "node:child_process";
import * as vscode from "vscode";
import type {
  CSharpLanguageServerApi,
  CSharpLanguageServerHost,
  DebuggerStatus,
  ServerCodeAction,
  ServerStatus,
} from "../../../src/api.js";

const SERVER_EXTENSION = "placeholder.csharp-language-server";

export interface ConsumerExports {
  /** The API members this extension has called or read, sorted. */
  called(): string[];
  /** The API's own member names, sorted (to check `called()` against). */
  members(): string[];
  /** Every server phase seen through onDidChangeStatus, in order. */
  phases: string[];
  /** Every debugger phase seen through onDidChangeDebuggerStatus, in order. */
  debuggerPhases: string[];
  /** The calls the server made to the host's hooks: "restore <file>", "findFiles <globs>", ... */
  hostCalls: string[];
  apiVersion(): number;
  openSolution(file: string): Promise<void>;
  openProjects(files: string[]): Promise<void>;
  awaitSolutionChoice(candidates: string[]): Promise<void>;
  setBuildConfiguration(name: string): Promise<void>;
  sendServerRequest(method: string, params: unknown): Promise<unknown>;
  sendServerNotification(method: string, params: unknown): Promise<void>;
  applyCodeAction(action: ServerCodeAction): Promise<boolean>;
  registerHost(): void;
  unregisterHost(): void;
  status(): ServerStatus;
  debugType(): string;
  debuggerStatus(): DebuggerStatus;
  acquireDebugger(): Promise<void>;
  /** Resolves with the first status that `done` accepts (now or later); rejects after `ms`. */
  waitForStatus(done: (status: ServerStatus) => boolean, ms: number, what: string): Promise<ServerStatus>;
}

export async function activate(context: vscode.ExtensionContext): Promise<ConsumerExports> {
  const extension = vscode.extensions.getExtension<CSharpLanguageServerApi>(SERVER_EXTENSION);
  if (!extension) {
    throw new Error(`${SERVER_EXTENSION} is not installed.`);
  }
  const api = await extension.activate();
  const called = new Set<string>();
  const use = <T>(member: keyof CSharpLanguageServerApi, run: () => T): T => {
    called.add(member);
    return run();
  };

  if (use("apiVersion", () => api.apiVersion) !== 1) {
    throw new Error(`Expected API version 1, got ${api.apiVersion}.`);
  }

  const phases: string[] = [];
  const debuggerPhases: string[] = [];
  context.subscriptions.push(
    use("onDidChangeStatus", () => api.onDidChangeStatus((status) => phases.push(status.phase))),
    use("onDidChangeDebuggerStatus", () => api.onDidChangeDebuggerStatus((status) => debuggerPhases.push(status.phase))),
  );

  const hostCalls: string[] = [];
  const host: CSharpLanguageServerHost = {
    async restore(projectFile, options) {
      hostCalls.push(`restore ${projectFile}${options.force ? " --force" : ""}`);
      await dotnet(["restore", projectFile, ...(options.force ? ["--force"] : [])]);
    },
    async findFiles(globs) {
      hostCalls.push(`findFiles ${globs.join(" ")}`);
      const found = await Promise.all(globs.map((glob) => vscode.workspace.findFiles(glob, "**/{bin,obj}/**")));
      return found.flat().map((uri) => uri.fsPath);
    },
    async assetsFile(projectFile) {
      hostCalls.push(`assetsFile ${projectFile}`);
      return undefined;
    },
  };
  let registration: vscode.Disposable | undefined;

  return {
    called: () => [...called].sort(),
    members: () => Object.keys(api).sort(),
    phases,
    debuggerPhases,
    hostCalls,
    apiVersion: () => use("apiVersion", () => api.apiVersion),
    openSolution: (file) => use("openSolution", () => api.openSolution(file)),
    openProjects: (files) => use("openProjects", () => api.openProjects(files)),
    awaitSolutionChoice: (candidates) => use("awaitSolutionChoice", () => api.awaitSolutionChoice(candidates)),
    setBuildConfiguration: (name) => use("setBuildConfiguration", () => api.setBuildConfiguration(name)),
    sendServerRequest: (method, params) => use("sendServerRequest", () => api.sendServerRequest(method, params)),
    sendServerNotification: (method, params) => use("sendServerNotification", () => api.sendServerNotification(method, params)),
    applyCodeAction: (action) => use("applyCodeAction", () => api.applyCodeAction(action)),
    registerHost: () => {
      registration = use("registerHost", () => api.registerHost(host));
      context.subscriptions.push(registration);
    },
    unregisterHost: () => {
      registration?.dispose();
      registration = undefined;
    },
    status: () => use("status", () => api.status),
    debugType: () => use("debugType", () => api.debugType),
    debuggerStatus: () => use("debuggerStatus", () => api.debuggerStatus),
    acquireDebugger: () => use("acquireDebugger", () => api.acquireDebugger()),
    waitForStatus: (done, ms, what) =>
      new Promise((resolve, reject) => {
        if (done(api.status)) {
          resolve(api.status);
          return;
        }
        const timer = setTimeout(() => {
          subscription.dispose();
          reject(new Error(`Timed out after ${ms} ms waiting for ${what}; status: ${JSON.stringify(api.status)}`));
        }, ms);
        const subscription = api.onDidChangeStatus((status) => {
          if (done(status)) {
            clearTimeout(timer);
            subscription.dispose();
            resolve(status);
          }
        });
      }),
  };
}

export function deactivate(): void {}

function dotnet(args: string[]): Promise<void> {
  // A plain child process: a real host's restore would show progress in its UI.
  return new Promise((resolve, reject) => {
    execFile("dotnet", args, { windowsHide: true }, (error, _stdout, stderr) =>
      error ? reject(new Error(stderr.trim() || error.message)) : resolve(),
    );
  });
}
