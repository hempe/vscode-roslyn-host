// A tiny extension that depends on the C# Language Server and uses its API the way a Solution
// Explorer would: it gets the API from the dependency, registers a host that opens the workspace
// itself (in activate, before anything else), and calls every member. It takes the API from api/, the
// module dependents copy or install. The checks in test/e2e drive it through its exports and read what
// it saw.

import { execFile } from "node:child_process";
import * as vscode from "vscode";
import {
  API_VERSION,
  EXTENSION_ID as SERVER_EXTENSION,
  type CSharpLanguageServerApi,
  type CSharpLanguageServerHost,
  type DebuggerStatus,
  type ServerCodeAction,
  type ServerStatus,
  type SettingCopied,
  type SettingMove,
} from "../../../api/index.js";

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
  /** What the server loaded, in order: "solution <file>", "projects <a>,<b>", "awaiting". */
  loads: string[];
  /** Every `status.restoring` seen that named files (the server's own restores), in order. */
  restoring: string[][];
  apiVersion(): number;
  openSolution(file: string): Promise<void>;
  openProjects(files: string[]): Promise<void>;
  awaitSolutionChoice(candidates: string[]): Promise<void>;
  closeSolution(): Promise<void>;
  copySettings(moves: SettingMove[]): Promise<SettingCopied[]>;
  setBuildConfiguration(name: string): Promise<void>;
  sendServerRequest(method: string, params: unknown): Promise<unknown>;
  sendServerNotification(method: string, params: unknown): Promise<void>;
  applyCodeAction(action: ServerCodeAction): Promise<boolean>;
  /** Adds extension assemblies to the server; the registration stays until the window closes. */
  addServerExtensions(files: string[]): Promise<void>;
  /**
   * Offers a code action "Move <type> to namespace <target>" on a type's name, the way Shinobi .NET
   * Studio does with its refactorings assembly: the plug-in's handlers run in the server, reached with
   * sendServerRequest (`server/_vs_activateExtension`, then `textDocument/_vs_dispatchExtensionMessage`).
   */
  enableMoveTypeNamespace(assembly: string, target: string): void;
  /** Registers the host again after unregisterHost (activate registers it). */
  registerHost(): void;
  unregisterHost(): void;
  status(): ServerStatus;
  debugType(): string;
  blazorWasmDebugType(): string;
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

  if (use("apiVersion", () => api.apiVersion) !== API_VERSION) {
    throw new Error(`Expected API version ${API_VERSION}, got ${api.apiVersion}.`);
  }

  const phases: string[] = [];
  const debuggerPhases: string[] = [];
  const loads: string[] = [];
  const restoring: string[][] = [];
  const recordLoad = (status: ServerStatus) => {
    const load = status.solution
      ? `solution ${status.solution}`
      : status.projects
        ? `projects ${status.projects.join(",")}`
        : status.awaitingSolution
          ? "awaiting"
          : undefined;
    if (load && loads[loads.length - 1] !== load) {
      loads.push(load);
    }
  };
  context.subscriptions.push(
    use("onDidChangeStatus", () =>
      api.onDidChangeStatus((status) => {
        phases.push(status.phase);
        recordLoad(status);
        if (status.restoring?.length && restoring.at(-1)?.join() !== status.restoring.join()) {
          restoring.push(status.restoring);
        }
      }),
    ),
    use("onDidChangeDebuggerStatus", () => api.onDidChangeDebuggerStatus((status) => debuggerPhases.push(status.phase))),
  );

  const hostCalls: string[] = [];
  const host: CSharpLanguageServerHost = {
    // It calls openSolution (the checks do) once it has looked: the server's first load waits for it.
    opensWorkspace: true,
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
  // First, as a Solution Explorer would: before the server reaches its first load.
  let registration: vscode.Disposable | undefined = use("registerHost", () => api.registerHost(host));
  context.subscriptions.push(registration);

  return {
    called: () => [...called].sort(),
    members: () => Object.keys(api).sort(),
    phases,
    debuggerPhases,
    hostCalls,
    loads,
    restoring,
    apiVersion: () => use("apiVersion", () => api.apiVersion),
    openSolution: (file) => use("openSolution", () => api.openSolution(file)),
    openProjects: (files) => use("openProjects", () => api.openProjects(files)),
    awaitSolutionChoice: (candidates) => use("awaitSolutionChoice", () => api.awaitSolutionChoice(candidates)),
    closeSolution: () => use("closeSolution", () => api.closeSolution()),
    copySettings: (moves) => use("copySettings", () => api.copySettings(moves)),
    setBuildConfiguration: (name) => use("setBuildConfiguration", () => api.setBuildConfiguration(name)),
    sendServerRequest: (method, params) => use("sendServerRequest", () => api.sendServerRequest(method, params)),
    sendServerNotification: (method, params) => use("sendServerNotification", () => api.sendServerNotification(method, params)),
    applyCodeAction: (action) => use("applyCodeAction", () => api.applyCodeAction(action)),
    addServerExtensions: async (files) => {
      context.subscriptions.push(await use("addServerExtensions", () => api.addServerExtensions(files)));
    },
    enableMoveTypeNamespace: (assembly, target) => context.subscriptions.push(...moveTypeNamespace(api, assembly, target)),
    registerHost: () => {
      if (!registration) {
        registration = use("registerHost", () => api.registerHost(host));
        context.subscriptions.push(registration);
      }
    },
    unregisterHost: () => {
      registration?.dispose();
      registration = undefined;
    },
    status: () => use("status", () => api.status),
    debugType: () => use("debugType", () => api.debugType),
    blazorWasmDebugType: () => use("blazorWasmDebugType", () => api.blazorWasmDebugType),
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

/** What Shinobi.Refactorings' handlers answer (its HandlerReply): the result, or why there is none. */
interface HandlerReply<R> {
  value?: R;
  refusal?: string;
  error?: string;
}

interface TextEditJson {
  startLine: number;
  startCharacter: number;
  endLine: number;
  endCharacter: number;
  newText: string;
}

interface MoveResult {
  edits: TextEditJson[];
  newFilePath?: string;
  newFileContent?: string;
  others?: { path: string; edits: TextEditJson[] }[];
}

const MOVE_COMMAND = "csharpLanguageServerApiConsumer.moveTypeNamespace";

function moveTypeNamespace(api: CSharpLanguageServerApi, assembly: string, target: string): vscode.Disposable[] {
  let activated: Promise<unknown> | undefined;
  const dispatch = async <R>(uri: vscode.Uri, handler: string, message: unknown): Promise<R | undefined> => {
    // Once per server: it knows the handlers of an assembly only after this.
    activated ??= api.sendServerRequest("server/_vs_activateExtension", { assemblyFilePath: assembly }).catch((err: unknown) => {
      activated = undefined;
      throw err;
    });
    await activated;
    const reply = (await api.sendServerRequest("textDocument/_vs_dispatchExtensionMessage", {
      textDocument: { uri: uri.toString() },
      messageName: handler,
      message: JSON.stringify(message),
      assemblyFilePath: assembly,
    })) as { response?: string };
    const answer = reply.response ? (JSON.parse(reply.response) as HandlerReply<R>) : undefined;
    if (answer?.refusal || answer?.error) {
      throw new Error(answer.refusal ?? answer.error);
    }
    return answer?.value;
  };
  const toRange = (e: TextEditJson) => new vscode.Range(e.startLine, e.startCharacter, e.endLine, e.endCharacter);
  return [
    vscode.languages.registerCodeActionsProvider(
      { language: "csharp" },
      {
        async provideCodeActions(document, range) {
          const position = { line: range.start.line, character: range.start.character };
          const info = await dispatch<{ typeName: string; refusal?: string }>(
            document.uri,
            "Shinobi.Refactorings.MoveTypeNamespaceInfoHandler",
            { position },
          ).catch(() => undefined);
          if (!info || info.refusal) {
            return [];
          }
          const title = `Move ${info.typeName} to namespace ${target}`;
          const action = new vscode.CodeAction(title, vscode.CodeActionKind.Refactor);
          action.command = { command: MOVE_COMMAND, title, arguments: [document.uri, position] };
          return [action];
        },
      },
    ),
    vscode.commands.registerCommand(MOVE_COMMAND, async (uri: vscode.Uri, position: { line: number; character: number }) => {
      const result = await dispatch<MoveResult>(uri, "Shinobi.Refactorings.MoveTypeNamespaceHandler", { position, namespace: target });
      if (!result) {
        return false;
      }
      const edit = new vscode.WorkspaceEdit();
      for (const e of result.edits) {
        edit.replace(uri, toRange(e), e.newText);
      }
      for (const other of result.others ?? []) {
        for (const e of other.edits) {
          edit.replace(vscode.Uri.file(other.path), toRange(e), e.newText);
        }
      }
      if (result.newFilePath && result.newFileContent !== undefined) {
        edit.createFile(vscode.Uri.file(result.newFilePath), { contents: Buffer.from(result.newFileContent) });
      }
      return vscode.workspace.applyEdit(edit);
    }),
  ];
}

function dotnet(args: string[]): Promise<void> {
  // A plain child process: a real host's restore would show progress in its UI.
  return new Promise((resolve, reject) => {
    execFile("dotnet", args, { windowsHide: true }, (error, _stdout, stderr) =>
      error ? reject(new Error(stderr.trim() || error.message)) : resolve(),
    );
  });
}
