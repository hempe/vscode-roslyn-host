// Ours. The debugger behind the debug type (identity.ts, DEBUGGER_TYPE), as an interface: which
// debugger we ship is still open (netcoredbg today; SharpDbg and others are being compared), so the
// debug type, the API and the launch configurations name none. extension.ts registers the chosen
// implementation; netcoredbgDebugger.ts is the one there is.

import type * as vscode from "vscode";

/** How VS Code starts the debugger's debug adapter. */
export interface DebugAdapterCommand {
  command: string;
  args: string[];
}

export interface DotnetDebugger {
  /** Short name for messages and logs ("netcoredbg"). */
  readonly name: string;
  /** Finds the debugger (a configured path or the cache) or downloads it. */
  acquire(): Promise<DebugAdapterCommand>;
  /** The adapter for one debug session of DEBUGGER_TYPE. */
  createDebugAdapterDescriptor(session: vscode.DebugSession): Promise<vscode.DebugAdapterDescriptor>;
  /** Releases what it holds (a lease on the cached version, processes). */
  dispose(): void;
}

export const DEFAULT_DEBUGGER = "netcoredbg";

/** The debugger called `name` (default: DEFAULT_DEBUGGER) among `available`. */
export function pickDebugger(available: readonly DotnetDebugger[], name: string = DEFAULT_DEBUGGER): DotnetDebugger {
  const found = available.find((d) => d.name === name);
  if (!found) {
    throw new Error(`There is no debugger called ${name}; available: ${available.map((d) => d.name).join(", ")}.`);
  }
  return found;
}
