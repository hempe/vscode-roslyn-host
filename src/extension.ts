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
import { pickDebugger, type DotnetDebugger } from "./debug/debuggers.js";
import { clearDebugProxyCache, registerBlazorWasmDebugger } from "./debug/blazorWasm/registerBlazorWasm.js";
import { NetcoredbgDebugger } from "./debug/netcoredbgDebugger.js";
import { createApi } from "./host/apiImpl.js";
import { currentHost } from "./host/hostWorkspace.js";
import { manifestServerExtensions, ServerExtensionRegistry } from "./host/serverExtensions.js";
import { activateLanguageServer } from "./languageServer/activate.js";
import { rerunSourceGenerators } from "./languageServer/sourceGenerators.js";
import { ProjectContexts } from "./languageServer/projectContext.js";
import { registerProjectContext } from "./languageServer/projectContextPicker.js";
import { BLAZOR_WASM_DEBUGGER_TYPE, COMMANDS, LANGUAGE_SERVER_SECTION } from "./identity.js";
import { setBuildConfiguration } from "./solutionExplorer/buildConfiguration/buildConfigurationState.js";

export function activate(context: vscode.ExtensionContext): CSharpLanguageServerApi {
  const debugging = activateDebugAdapter(context);
  registerBlazorWasmDebugger(context);
  const serverExtensions = new ServerExtensionRegistry();
  // Before the first start: the assemblies installed extensions list in their manifests.
  const readManifests = () => serverExtensions.setManifestPaths(manifestServerExtensions(vscode.extensions.all).filter((file) => existsSync(file)));
  readManifests();
  const projectContexts = new ProjectContexts();
  const { controller, state } = activateLanguageServer(context, {
    serverExtensions: () => serverExtensions.paths(),
    beforeRequest: (params) => projectContexts.stamp(params),
  });
  context.subscriptions.push(
    registerProjectContext(() => controller.languageClient, state, projectContexts),
    vscode.commands.registerCommand(COMMANDS.rerunSourceGenerators, async () => {
      if (!(await rerunSourceGenerators(controller.languageClient))) {
        void vscode.window.showInformationMessage("The C# language server is not running, so there are no source generators to run.");
      }
    }),
    vscode.extensions.onDidChange(() => {
      if (readManifests()) {
        void controller.followServerExtensions();
      }
    }),
  );
  return createApi({
    state,
    serverExtensions,
    followServerExtensions: () => controller.followServerExtensions(),
    restart: () => controller.restart(),
    followBuildConfiguration: () => controller.followBuildConfiguration(),
    setBuildConfiguration,
    client: () => controller.languageClient,
    loadMode: () => vscode.workspace.getConfiguration(LANGUAGE_SERVER_SECTION).get<string>("loadMode", "auto"),
    fileExists: existsSync,
    applyCodeAction: async (action) =>
      (await vscode.commands.executeCommand<boolean>(COMMANDS.applyNestedCodeAction, action)) === true,
    debuggerState: debugging.state,
    acquireDebugger: async () => {
      await debugging.debugger.acquire();
    },
    debugType: DEBUG_TYPE,
    blazorWasmDebugType: BLAZOR_WASM_DEBUGGER_TYPE,
  });
}

export function deactivate(): void {}

/**
 * The debugger for DEBUG_TYPE (netcoredbg), with restart as in the original's debug/activate.ts: a
 * registered host restarts the session its own way (restartDebugSession), else the configuration
 * packed into `restartWith` starts again.
 */
function activateDebugAdapter(context: vscode.ExtensionContext): { state: DebuggerStateStore; debugger: DotnetDebugger } {
  const state = new DebuggerStateStore();
  const output = vscode.window.createOutputChannel("C# Debugger");
  const toRestart = new Map<string, { config: vscode.DebugConfiguration; slowStart: boolean }>();
  const dotnetDebugger = pickDebugger([
    new NetcoredbgDebugger(context, state, output, (session, config, slowStart = false) => {
      toRestart.set(session.id, { config, slowStart });
    }),
  ]);
  context.subscriptions.push(
    state,
    output,
    dotnetDebugger,
    vscode.debug.registerDebugAdapterDescriptorFactory(DEBUG_TYPE, {
      createDebugAdapterDescriptor: (session) => dotnetDebugger.createDebugAdapterDescriptor(session),
    }),
    vscode.debug.onDidTerminateDebugSession((session) => {
      if (session.type !== DEBUG_TYPE) {
        return;
      }
      state.set({ phase: "idle" });
      const pending = toRestart.get(session.id);
      toRestart.delete(session.id);
      if (!pending) {
        return;
      }
      const hostRestart = currentHost()?.restartDebugSession;
      if (hostRestart) {
        void hostRestart(session, pending.config, pending.slowStart);
      } else if (typeof pending.config.restartWith === "string") {
        const again = unpackConfig(pending.config.restartWith) as vscode.DebugConfiguration;
        void vscode.debug.startDebugging(session.workspaceFolder, again, { noDebug: session.configuration.noDebug === true });
      }
    }),
    vscode.commands.registerCommand(COMMANDS.debugClearCache, async () => {
      await clearDebuggerCache(context.globalStorageUri);
      await clearDebugProxyCache(context.globalStorageUri);
      void vscode.window.showInformationMessage("The downloaded .NET debugger was removed. It will be fetched again on the next debug session.");
    }),
  );
  return { state, debugger: dotnetDebugger };
}
