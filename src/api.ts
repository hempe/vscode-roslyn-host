// Ours. The API other extensions get from `vscode.extensions.getExtension(id).exports` (after
// `activate()`), version 1. The implementation is host/apiImpl.ts; README.md, "The API", shows its use.

import type * as vscode from "vscode";
import type { RequestType } from "vscode-languageclient";
import type { ServerStatus } from "./languageServer/serverState.js";

export type { ServerPhase, ServerStatus } from "./languageServer/serverState.js";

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
   * A snapshot of the server's state: `phase` (`downloading`, `starting`, `running`, `restarting`,
   * `stopped`, `disabled`, `failed`, or `msExtConflict` while another C# extension runs its own server:
   * `conflictWith` names it), `version`, the loaded `solution` or `projects`, `razor`, `activity` (set
   * while it loads or restores; gone when the projects are loaded) and `detail` (why it is off or failed).
   */
  readonly status: ServerStatus;

  /** Fires with a new snapshot on every change of `status`. */
  readonly onDidChangeStatus: vscode.Event<ServerStatus>;

  /**
   * The debug type of the netcoredbg adapter. Launch: `{ type: debugType, request: "launch", name,
   * program: "<the .dll>", args?, cwd?, env?, stopAtEntry? }`; attach: `{ type: debugType, request:
   * "attach", name, processId, program? }`. The caller builds the program first. Available whether or
   * not the language server runs.
   */
  readonly debugType: string;
}
