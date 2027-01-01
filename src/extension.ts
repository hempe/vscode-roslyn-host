// Ours (skeleton). Activates the extracted language server and the netcoredbg debug adapter, and
// returns the API. The F5 experience (configuration provider, build before launch, external
// terminal, browser, hot reload) stays in the host extension; here a launch configuration must name
// the program itself.

import * as vscode from "vscode";
import type { CSharpLanguageServerApi } from "./api.js";
import { DEBUG_TYPE, unpackConfig } from "./debug/debugConfig.js";
import { DebuggerStateStore } from "./debug/debugState.js";
import { clearDebuggerCache } from "./debug/netcoredbgDownloader.js";
import { NetcoredbgDescriptorFactory } from "./debug/netcoredbgAdapter.js";
import { setHostProjects, setHostSolution, hostSolution } from "./host/hostWorkspace.js";
import { activateLanguageServer } from "./languageServer/activate.js";
import { COMMANDS } from "./identity.js";
import { setBuildConfiguration } from "./solutionExplorer/buildConfiguration/buildConfigurationState.js";

export function activate(context: vscode.ExtensionContext): CSharpLanguageServerApi {
  activateDebugAdapter(context);
  const { controller, state } = activateLanguageServer(context);

  const running = () => {
    const client = controller.languageClient;
    if (!client) {
      throw new Error("The C# language server is not running.");
    }
    return client;
  };

  return {
    apiVersion: 1,
    async openSolution(solutionFile) {
      // The language server's own listener (languageServer/activate.ts) restarts it when needed.
      setHostSolution(solutionFile);
    },
    async openProjects(projectFiles) {
      // The listener only restarts when the solution changed; loose projects replacing loose projects
      // need the restart here.
      const listenerRestarts = state.status.solution !== undefined && hostSolution() === undefined;
      setHostProjects(projectFiles);
      if (!listenerRestarts && state.status.phase === "running") {
        await controller.restart();
      }
    },
    async setBuildConfiguration(name) {
      setBuildConfiguration(name);
    },
    sendServerRequest(type, params, token) {
      return running().sendRequest(type as string, params, token);
    },
    sendServerNotification(method, params) {
      return running().sendNotification(method, params);
    },
    get status() {
      return state.status;
    },
    onDidChangeStatus: state.onDidChange,
    debugType: DEBUG_TYPE,
  };
}

export function deactivate(): void {}

/** The netcoredbg adapter for DEBUG_TYPE, with restart as in the original's debug/activate.ts. */
function activateDebugAdapter(context: vscode.ExtensionContext): void {
  const state = new DebuggerStateStore();
  const output = vscode.window.createOutputChannel("C# Debugger");
  const toRestart = new Map<string, vscode.DebugConfiguration>();
  context.subscriptions.push(
    state,
    output,
    vscode.debug.registerDebugAdapterDescriptorFactory(
      DEBUG_TYPE,
      new NetcoredbgDescriptorFactory(context, state, output, (session, config) => {
        toRestart.set(session.id, config);
      }),
    ),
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
