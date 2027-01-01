// Ours. The API other extensions get from the C# Language Server extension: the types, and two
// constants. It imports nothing at run time (only `vscode`'s types), so a dependent can copy this one
// file into its repository or install the package in this folder (api/package.json) as a dev
// dependency. The implementation is src/host/apiImpl.ts; README.md, "The API", shows its use.
//
//   const extension = vscode.extensions.getExtension<CSharpLanguageServerApi>(EXTENSION_ID);
//   const api = await extension!.activate();
//   if (api.apiVersion !== API_VERSION) { /* ask the user to update one of the two */ }

import type * as vscode from "vscode";

/**
 * The extension's id, for `vscode.extensions.getExtension(EXTENSION_ID)`. Your package.json names it
 * once more in `extensionDependencies` (a manifest cannot import it).
 */
export const EXTENSION_ID = "placeholder.csharp-language-server";

/**
 * The API version these types describe. `api.apiVersion` is raised only for changes a caller has to
 * adapt to; members added later keep it (check for them with `typeof api.member === "function"`).
 */
export const API_VERSION = 1;

/** The server's phase; `msExtConflict` while another C# extension runs its own server (`conflictWith`). */
export type ServerPhase = "disabled" | "msExtConflict" | "downloading" | "starting" | "running" | "restarting" | "stopped" | "failed";

/** A snapshot of the language server's state (`api.status`). */
export interface ServerStatus {
  phase: ServerPhase;
  /** The server's version. */
  version?: string;
  /** The .NET runtime identifier the server was downloaded for (`linux-x64`, `win-arm64`, ...). */
  rid?: string;
  /** How the server was launched. */
  launch?: "native" | "dotnet";
  /** The solution the server opened, if any (absolute path). */
  solution?: string;
  /** True while the host chooses among several solutions (`awaitSolutionChoice`): nothing is loaded. */
  awaitingSolution?: boolean;
  /** The loose projects the server opened, if any (absolute paths). */
  projects?: string[];
  /** What it is doing ("Loading solution…", "Restoring…"); gone when the projects are loaded. */
  activity?: string;
  /**
   * Set while the server runs `dotnet restore` by itself (a project that was never restored, or the
   * solution when several projects need it; the host's `restore` hook is not asked for those): the
   * project or solution files it restores, absolute paths (the name the server gave for one it did not
   * load, such as its own project for loose files). Empty until the server names the first. Absent
   * when it restores nothing. `activity` has the server's text meanwhile. The server starts it right
   * after the projects have loaded, so it can begin just after `activity` went away.
   */
  restoring?: string[];
  /** In the `msExtConflict` phase: the extension that runs its own C# language server. */
  conflictWith?: { id: string; name: string };
  /** Why the server is off or failed. */
  detail?: string;
  /** Whether Razor was loaded into the server (absent: not tried); `detail` says why not. */
  razor?: { loaded: boolean; version?: string; detail?: string };
  /** The extension assemblies the running server was started with (`addServerExtensions`). */
  serverExtensions?: string[];
}

export type DebuggerPhase = "idle" | "disabled" | "unsupportedPlatform" | "downloading" | "ready" | "building" | "debugging" | "failed";

/** The debugger's state (`api.debuggerStatus`). */
export interface DebuggerStatus {
  phase: DebuggerPhase;
  /** Which debugger: "sharpdbg" or "netcoredbg" (the setting `csharpLanguageServer.debug.debugger` chooses). */
  name?: string;
  version?: string;
  /** The runtime identifier the debugger was downloaded for (netcoredbg; SharpDbg's build runs everywhere). */
  rid?: string;
  /** Short progress text. */
  activity?: string;
  /** Why it failed, shown to the user. */
  detail?: string;
}

/**
 * A typed request for `sendServerRequest`, such as vscode-languageclient's `RequestType<P, R, E>`
 * (any object with its `method` and the phantom `_` that carries the types fits).
 */
export interface ServerRequestType<P, R> {
  readonly method: string;
  readonly _?: readonly [P, R, ...unknown[]];
}

/**
 * Hooks a host extension (a Solution Explorer) can plug in with `registerHost`; each one is optional
 * and replaces this extension's own, simpler way of doing it.
 */
export interface CSharpLanguageServerHost {
  /**
   * True when the host tells the server what to load itself, after it registered: it calls
   * `openSolution`, `openProjects`, `awaitSolutionChoice` or `closeSolution` once it has looked at the
   * workspace. The server's first load then waits for that call (at most 30 seconds) instead of
   * finding projects by itself and loading again once the host has spoken. Register early (in your
   * `activate`, before your discovery), so the wait starts before the server is up.
   */
  readonly opensWorkspace?: boolean;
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

/** One setting to move with `copySettings`: your extension's old key and this extension's new one. */
export interface SettingMove {
  /** The full old key, such as `myExtension.languageServer.logLevel`. */
  from: string;
  /** The full new key: one of this extension's settings, such as `csharpLanguageServer.server.logLevel`. */
  to: string;
}

/** One value `copySettings` wrote. */
export interface SettingCopied extends SettingMove {
  /** Where: the user's settings or the workspace's. */
  scope: "user" | "workspace";
  value: unknown;
}

export interface CSharpLanguageServerApi {
  /** Raised only for changes a caller has to adapt to; additions keep the version (see API_VERSION). */
  readonly apiVersion: 1;

  /**
   * Loads this solution (.sln or .slnx) or solution filter (.slnf) into the server instead of what it
   * loaded before, restarting it when it had loaded something else. A filter loads only the projects it
   * lists (the server reads it); `status.solution` is then the .slnf.
   *
   * Resolves once the server has opened it (`status.solution` is the file; the projects may still be
   * loading, see `status.activity`), or at once while the server is off (`disabled`, `msExtConflict`,
   * `stopped`, `failed`): it then loads the solution when it starts. A first start downloads the server
   * (about 55 MB), so the promise can take a while; it has no time limit of its own.
   *
   * Rejects when the file is not a .sln/.slnx/.slnf or does not exist, or when the user's
   * `csharpLanguageServer.server.loadMode` setting never loads a solution (`projects`, `openProjects`).
   */
  openSolution(solutionFile: string): Promise<void>;

  /**
   * Loads these projects instead of a solution (their references load with them). Settles like
   * `openSolution`, once `status.projects` lists them (on Windows with VS Code's spelling: the drive
   * letter in lower case; compare without case there). Rejects on an empty list, a file that is not a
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
   * The host has no solution any more (it was closed or deleted): forgets what `openSolution`,
   * `openProjects` or `awaitSolutionChoice` set, and the server goes back to what it does with no
   * host, by its `loadMode` (`auto`: every project it finds, through `findFiles`). A running server
   * that loaded the host's choice restarts; resolves when it runs again (or at once while it is off,
   * or when the host had set nothing).
   */
  closeSolution(): Promise<void>;

  /**
   * The MSBuild Configuration the server loads projects with (`Debug`, `Release`, ...; empty means
   * `Debug`). A running server restarts when it changes; resolves when it runs again (or is off).
   */
  setBuildConfiguration(name: string): Promise<void>;

  /**
   * Sends a request to the running Roslyn server, like the C# extension's
   * `experimental.sendServerRequest`: a method name (`"workspace/symbol"`) or a typed request (such as
   * vscode-languageclient's `RequestType`). Rejects when the server is not running; the message says
   * its phase (and the conflicting extension).
   */
  sendServerRequest<P, R>(type: ServerRequestType<P, R>, params: P, token?: vscode.CancellationToken): Promise<R>;
  sendServerRequest<R = unknown>(method: string, params: unknown, token?: vscode.CancellationToken): Promise<R>;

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
   * Copies your extension's old settings to this extension's, once: for an extension that bundled the
   * server and moves its users' values over (MIGRATING.md). For each move, in the user's settings and
   * in the workspace's (not per folder): a value set under `from` is written to `to` where `to` is not
   * set in that place. Each move runs once per place (this extension remembers it, per machine and per
   * workspace), so a value the user changes or removes later is not copied back. The old entries stay
   * in settings.json: VS Code does not write a setting no installed extension declares.
   *
   * Resolves with what it wrote. Rejects when a `to` is not one of this extension's settings, or a
   * `from` is one of them; nothing is written then.
   */
  copySettings(moves: readonly SettingMove[]): Promise<SettingCopied[]>;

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
   * "attach", name, processId, program? }`. The caller builds the program first. `program` is not
   * required in launch.json: your configuration provider may fill it in (from a `project` attribute of
   * yours); a launch that still has none when it starts fails with a message saying so. Available
   * whether or not the language server runs.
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
