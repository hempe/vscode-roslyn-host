// Ours. Activates the extracted language server and the netcoredbg debug adapter, and
// returns the API. The F5 experience (configuration provider, build before launch, external
// terminal, browser, hot reload) stays in the host extension; here a launch configuration must name
// the program itself.

import { existsSync } from "node:fs";
import * as vscode from "vscode";
import type { CSharpLanguageServerApi } from "./api.js";
import { DEBUG_TYPE, unpackConfig } from "./debug/debugConfig.js";
import { DebuggerStateStore } from "./debug/debugState.js";
import { clearDebuggerCache } from "./debug/netcoredbgDownloader.js";
import { pickDebugger } from "./debug/debuggers.js";
import { NetcoredbgDebugger } from "./debug/netcoredbgDebugger.js";
import { createApi } from "./host/apiImpl.js";
import { activateLanguageServer } from "./languageServer/activate.js";
import { COMMANDS, LANGUAGE_SERVER_SECTION } from "./identity.js";
import { setBuildConfiguration } from "./solutionExplorer/buildConfiguration/buildConfigurationState.js";

export function activate(context: vscode.ExtensionContext): CSharpLanguageServerApi {
  activateDebugAdapter(context);
  const { controller, state } = activateLanguageServer(context);
  return createApi({
    state,
    restart: () => controller.restart(),
    followBuildConfiguration: () => controller.followBuildConfiguration(),
    setBuildConfiguration,
    client: () => controller.languageClient,
    loadMode: () => vscode.workspace.getConfiguration(LANGUAGE_SERVER_SECTION).get<string>("loadMode", "auto"),
    fileExists: existsSync,
    debugType: DEBUG_TYPE,
  });
}

export function deactivate(): void {}

/** The debugger for DEBUG_TYPE (netcoredbg), with restart as in the original's debug/activate.ts. */
function activateDebugAdapter(context: vscode.ExtensionContext): void {
  const state = new DebuggerStateStore();
  const output = vscode.window.createOutputChannel("C# Debugger");
  const toRestart = new Map<string, vscode.DebugConfiguration>();
  const dotnetDebugger = pickDebugger([
    new NetcoredbgDebugger(context, state, output, (session, config) => {
      toRestart.set(session.id, config);
    }),
  ]);
  context.subscriptions.push(
    state,
    output,
    vscode.debug.registerDebugAdapterDescriptorFactory(DEBUG_TYPE, {
      createDebugAdapterDescriptor: (session) => dotnetDebugger.createDebugAdapterDescriptor(session),
    }),
    vscode.debug.onDidTerminateDebugSession((session) => {
      if (session.type !== DEBUG_TYPE) {
        return;
      }
      state.set({ phase: "idle" });
      const config = toRestart.get(session.id);
      toRestart.delete(session.id);
      if (typeof config?.restartWith === "string") {
        const again = unpackConfig(config.restartWith) as vscode.DebugConfiguration;
        void vscode.debug.startDebugging(session.workspaceFolder, again, { noDebug: session.configuration.noDebug === true });
      }
    }),
    vscode.commands.registerCommand(COMMANDS.debugClearCache, async () => {
      await clearDebuggerCache(context.globalStorageUri);
      void vscode.window.showInformationMessage("The downloaded .NET debugger was removed. It will be fetched again on the next debug session.");
    }),
  );
}
