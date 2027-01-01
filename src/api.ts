// Ours (skeleton). The API other extensions get from `vscode.extensions.getExtension(id).exports`
// (after `activate()`). Draft, version 1.

import type * as vscode from "vscode";
import type { RequestType } from "vscode-languageclient";
import type { ServerStatus } from "./languageServer/serverState.js";

export type { ServerPhase, ServerStatus } from "./languageServer/serverState.js";

export interface CSharpLanguageServerApi {
  readonly apiVersion: 1;

  /** Loads this solution (.sln/.slnx) into the server; restarts a server that loaded something else. */
  openSolution(solutionFile: string): Promise<void>;
  /** Loads these projects instead of a solution. */
  openProjects(projectFiles: readonly string[]): Promise<void>;
  /** The MSBuild Configuration the server loads projects with (Debug, Release, ...); restarts when it changes. */
  setBuildConfiguration(name: string): Promise<void>;

  /**
   * Sends a request to the running Roslyn server, like the C# extension's
   * `experimental.sendServerRequest`. Rejects when the server is not running.
   */
  sendServerRequest<P, R, E>(type: RequestType<P, R, E> | string, params: P, token?: vscode.CancellationToken): Promise<R>;
  /** Sends a notification to the running server. */
  sendServerNotification<P>(method: string, params: P): Promise<void>;

  /** Current state: downloading, starting, running (with the loaded solution or projects), failed, ... */
  readonly status: ServerStatus;
  readonly onDidChangeStatus: vscode.Event<ServerStatus>;

  /** The debug type to launch or attach with: `{ type: debugType, request: "launch", program, args, cwd, env }`. */
  readonly debugType: string;
}
