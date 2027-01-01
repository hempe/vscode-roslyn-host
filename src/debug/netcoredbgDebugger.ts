// Ours. netcoredbg as a DotnetDebugger: jomblebee's NetcoredbgDescriptorFactory (download, the DAP
// proxy, restart handling) behind the interface, with the justMyCode setting.

import type * as vscode from "vscode";
import type { DebugAdapterCommand, DotnetDebugger } from "./debuggers.js";
import type { DebuggerStateStore } from "./debugState.js";
import { withDebuggerSettings } from "./debuggerSettings.js";
import { NetcoredbgDescriptorFactory } from "./netcoredbgAdapter.js";
import { NETCOREDBG_FEATURES } from "./netcoredbgProxy.js";

export class NetcoredbgDebugger implements DotnetDebugger {
  readonly name = "netcoredbg";
  private readonly factory: NetcoredbgDescriptorFactory;

  constructor(
    context: vscode.ExtensionContext,
    state: DebuggerStateStore,
    output: vscode.OutputChannel,
    onRestart: (session: vscode.DebugSession, config: vscode.DebugConfiguration, slowStart?: boolean) => void,
  ) {
    // The settings' justMyCode goes into its launch and attach requests; symbolOptions it does not read.
    this.factory = new NetcoredbgDescriptorFactory(context, state, output, onRestart, {
      acquire: () => this.factory.acquireAdapter(),
      features: withDebuggerSettings(NETCOREDBG_FEATURES, { symbolOptions: false }),
    });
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
