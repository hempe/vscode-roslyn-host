// Stand-in (skeleton, ours). Same exports as the original (which also persists the value in
// workspaceState); here the host extension sets it through the API's setBuildConfiguration.

import * as vscode from "vscode";

export const DEFAULT_BUILD_CONFIGURATION = "Debug";

let configuration = DEFAULT_BUILD_CONFIGURATION;
const emitter = new vscode.EventEmitter<void>();

/** Fires whenever the build configuration changes. */
export const onDidChangeBuildConfiguration = emitter.event;

/** The active build configuration (never empty). */
export function getBuildConfiguration(): string {
  return configuration;
}

export function setBuildConfiguration(name: string): void {
  const next = name.trim() || DEFAULT_BUILD_CONFIGURATION;
  if (next === configuration) {
    return;
  }
  configuration = next;
  emitter.fire();
}

export function disposeBuildConfiguration(): void {
  emitter.dispose();
}
