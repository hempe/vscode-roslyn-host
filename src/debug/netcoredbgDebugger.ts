// Ours. netcoredbg as a DotnetDebugger: jomblebee's NetcoredbgDescriptorFactory (download, the DAP
// proxy, restart handling) behind the interface.

import type * as vscode from "vscode";
import type { DebugAdapterCommand, DotnetDebugger } from "./debuggers.js";
import type { DebuggerStateStore } from "./debugState.js";
import { NetcoredbgDescriptorFactory } from "./netcoredbgAdapter.js";

export class NetcoredbgDebugger implements DotnetDebugger {
  readonly name = "netcoredbg";
  private readonly factory: NetcoredbgDescriptorFactory;

  constructor(
    context: vscode.ExtensionContext,
    state: DebuggerStateStore,
    output: vscode.OutputChannel,
    onRestart: (session: vscode.DebugSession, config: vscode.DebugConfiguration, slowStart?: boolean) => void,
  ) {
    this.factory = new NetcoredbgDescriptorFactory(context, state, output, onRestart);
  }

  acquire(): Promise<DebugAdapterCommand> {
    return this.factory.acquireAdapter();
  }

  createDebugAdapterDescriptor(session: vscode.DebugSession): Promise<vscode.DebugAdapterDescriptor> {
    return this.factory.createDebugAdapterDescriptor(session);
  }

  /** Releases the factory's lease on the cached debugger version. */
  dispose(): void {
    this.factory.dispose();
  }
}
