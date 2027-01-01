// Ours. The API other extensions get from `vscode.extensions.getExtension(id).exports` (after
// `activate()`), version 1. The implementation is host/apiImpl.ts; README.md, "The API", shows its use.

import type * as vscode from "vscode";
import type { RequestType } from "vscode-languageclient";
import type { DebuggerStatus } from "./debug/debugState.js";
import type { ServerStatus } from "./languageServer/serverState.js";

export type { ServerPhase, ServerStatus } from "./languageServer/serverState.js";
export type { DebuggerPhase, DebuggerStatus } from "./debug/debugState.js";

/**
 * Hooks a host extension (a Solution Explorer) can plug in with `registerHost`; each one is optional
 * and replaces this extension's own, simpler way of doing it.
 */
export interface CSharpLanguageServerHost {
  /**
   * Finds workspace files for these globs (`**\/*.csproj`), as absolute paths: the host's discovery
   * with its excludes. Used when the server loads loose projects it finds itself (loadMode `projects`
   * and `openProjects`, or `auto` without a solution). Default: every match outside bin, obj,
   * node_modules and .git.
   */
  findFiles?(globs: readonly string[]): Promise<string[]>;
  /**
   * Restores a project: for the restore check (projects restored on another machine or path, with
   * `force`) and when the server sends `workspace/_roslyn_projectNeedsRestore`. The server waits for
   * the promise. Default: `dotnet restore <project> [--force]`. (The pinned Roslyn server restores a
   * project that was never restored by itself, without asking.)
   */
  restore?(projectFile: string, options: { force: boolean }): Promise<void>;
  /**
   * The project.assets.json the restore check reads for this project (the host may know about moved
   * intermediate folders). `undefined`: the default, `obj/project.assets.json` next to the project.
   */
  assetsFile?(projectFile: string): Promise<string | undefined>;
  /**
   * Starts a debug session again that asked to restart (a launch configuration with `restartWith`, or
   * a program that started too slowly: `slowStart`) once it has ended. Default: starts the
   * configuration packed into `restartWith` again.
   */
  restartDebugSession?(session: vscode.DebugSession, config: vscode.DebugConfiguration, slowStart: boolean): Promise<void>;
}

/** A sub-action of a nested code action the server offered (`roslyn.client.nestedCodeAction`'s `NestedCodeActions`). */
export interface ServerCodeAction {
  title: string;
  data: unknown;
}

export interface CSharpLanguageServerApi {
  /** Raised only for changes a caller has to adapt to; additions keep the version. */
  readonly apiVersion: 1;

  /**
   * Loads this solution (.sln or .slnx) into the server instead of what it loaded before, restarting
   * it when it had loaded something else.
   *
   * Resolves once the server has opened it (`status.solution` is the file; the projects may still be
   * loading, see `status.activity`), or at once while the server is off (`disabled`, `msExtConflict`,
   * `stopped`, `failed`): it then loads the solution when it starts. A first start downloads the server
   * (about 55 MB), so the promise can take a while; it has no time limit of its own.
   *
   * Rejects when the file is not a .sln/.slnx or does not exist, or when the user's
   * `csharpLanguageServer.server.loadMode` setting never loads a solution (`projects`, `openProjects`).
   */
  openSolution(solutionFile: string): Promise<void>;

  /**
   * Loads these projects instead of a solution (their references load with them). Settles like
   * `openSolution`, once `status.projects` lists them. Rejects on an empty list, a file that is not a
   * .csproj/.vbproj/.fsproj or does not exist, and when `loadMode` is `solution` or `openProjects`.
   */
  openProjects(projectFiles: readonly string[]): Promise<void>;

  /**
   * The host has several solutions and the user has not chosen one yet: the server loads nothing
   * (`status.awaitingSolution`) until `openSolution`. Settles once the server waits (or is off).
   * Rejects on an empty list.
   */
  awaitSolutionChoice(candidates: readonly string[]): Promise<void>;

  /**
   * The MSBuild Configuration the server loads projects with (`Debug`, `Release`, ...; empty means
   * `Debug`). A running server restarts when it changes; resolves when it runs again (or is off).
   */
  setBuildConfiguration(name: string): Promise<void>;

  /**
   * Sends a request to the running Roslyn server, like the C# extension's
   * `experimental.sendServerRequest`: a method name (`"workspace/symbol"`) or a `RequestType`. Rejects
   * when the server is not running; the message says its phase (and the conflicting extension).
   */
  sendServerRequest<P, R, E>(type: RequestType<P, R, E> | string, params: P, token?: vscode.CancellationToken): Promise<R>;

  /** Sends a notification to the running server. Rejects when it is not running. */
  sendServerNotification<P>(method: string, params: P): Promise<void>;

  /**
   * Resolves a code action the server offered (for instance one of the `NestedCodeActions` of a
   * "Suppress or configure issues" group) and applies its edit. True when an edit was applied. Rejects
   * when the server is not running.
   */
  applyCodeAction(action: ServerCodeAction): Promise<boolean>;

  /**
   * Loads .NET assemblies into the server as extensions (Roslyn's `--extension`, what the C# extension
   * does with `csharpExtensionLoadPaths`): code refactoring providers, analyzers, and handlers that
   * `sendServerRequest` reaches with `server/_vs_activateExtension` and
   * `textDocument/_vs_dispatchExtensionMessage` (README.md, "Server extensions"). Full paths of `.dll`
   * files. A manifest can list them instead (`contributes.csharpExtensionLoadPaths`, relative to the
   * extension's folder): they are then loaded at the first start, with no restart.
   *
   * The server loads extensions only when it starts: a running server that lacks one restarts once
   * (assemblies added while it starts are picked up by that start). Resolves when the server runs with
   * them (`status.serverExtensions` lists them), or at once while it is off; it loads them when it
   * starts. Razor's own extension is still loaded by the server itself.
   *
   * Disposing the returned Disposable takes them out of the list; the server drops them at its next
   * start (no restart for that). Rejects on an empty list, a path that is not absolute, not a `.dll`, or
   * does not exist; nothing is added then.
   */
  addServerExtensions(assemblyPaths: readonly string[]): Promise<vscode.Disposable>;

  /** Plugs in the host's hooks until the returned Disposable is disposed. One host at a time: throws while another is registered. */
  registerHost(host: CSharpLanguageServerHost): vscode.Disposable;

  /**
   * A snapshot of the server's state: `phase` (`downloading`, `starting`, `running`, `restarting`,
   * `stopped`, `disabled`, `failed`, or `msExtConflict` while another C# extension runs its own server:
   * `conflictWith` names it), `version`, the loaded `solution` or `projects`, `razor`, `activity` (set
   * while it loads or restores; gone when the projects are loaded) and `detail` (why it is off or failed).
   */
  readonly status: ServerStatus;

  /** Fires with a new snapshot on every change of `status`. */
  readonly onDidChangeStatus: vscode.Event<ServerStatus>;

  /**
   * The debug type of the debugger (netcoredbg today). Launch: `{ type: debugType, request: "launch", name,
   * program: "<the .dll>", args?, cwd?, env?, stopAtEntry? }`; attach: `{ type: debugType, request:
   * "attach", name, processId, program? }`. The caller builds the program first. Available whether or
   * not the language server runs.
   */
  readonly debugType: string;

  /**
   * The debug type for Blazor WebAssembly apps: runs the app (standalone with `dotnet run`, or the
   * server of a hosted app / Blazor Web App under `debugType`) and debugs its C# in the browser
   * through VS Code's JavaScript debugger and the debugging proxy (downloaded per .NET major).
   * Launch: `{ type: blazorWasmDebugType, request: "launch", name, project: "<the .csproj>", url?,
   * launchSettingsProfile?, browser?: "chrome" | "edge", browserConfig?, hosted?, program?, env?,
   * args?, build? }`. Available whether or not the language server runs.
   */
  readonly blazorWasmDebugType: string;

  /** The debugger's state: `idle`, `downloading`, `ready`, `debugging`, `failed` (`detail`), ... */
  readonly debuggerStatus: DebuggerStatus;
  readonly onDidChangeDebuggerStatus: vscode.Event<DebuggerStatus>;
  /** Finds or downloads the debugger now (for example while the program builds), so F5 need not wait for it. */
  acquireDebugger(): Promise<void>;
}
