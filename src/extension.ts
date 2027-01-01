// Ours. Activates the extracted language server and the debugger (SharpDbg or netcoredbg), and
// returns the API. The F5 experience (configuration provider, build before launch, external
// terminal, browser, hot reload) stays in the host extension; here a launch configuration must name
// the program itself.

import { existsSync } from "node:fs";
import * as vscode from "vscode";
import type { CSharpLanguageServerApi } from "./api.js";
import { DEBUG_TYPE, unpackConfig } from "./debug/debugConfig.js";
import { DebuggerStateStore } from "./debug/debugState.js";
import { clearDebuggerCache } from "./debug/netcoredbgDownloader.js";
import { launchProblem, type DotnetDebugger } from "./debug/debuggers.js";
import { DebuggerSwitch } from "./debug/debuggerSwitch.js";
import { clearSharpDbgCache, SharpDbgDebugger } from "./debug/sharpDbgDebugger.js";
import { clearDebugProxyCache, registerBlazorWasmDebugger } from "./debug/blazorWasm/registerBlazorWasm.js";
import { NetcoredbgDebugger } from "./debug/netcoredbgDebugger.js";
import { createApi } from "./host/apiImpl.js";
import { currentHost } from "./host/hostWorkspace.js";
import { manifestServerExtensions, ServerExtensionRegistry } from "./host/serverExtensions.js";
import { copySettings, type SettingsPlace } from "./host/settingsCopy.js";
import { activateLanguageServer } from "./languageServer/activate.js";
import { rerunSourceGenerators } from "./languageServer/sourceGenerators.js";
import { ProjectContexts } from "./languageServer/projectContext.js";
import { registerProjectContext } from "./languageServer/projectContextPicker.js";
import { BLAZOR_WASM_DEBUGGER_TYPE, COMMANDS, DEBUG_SECTION, DEBUGGER_OUTPUT_CHANNEL, LANGUAGE_SERVER_SECTION } from "./identity.js";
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
    copySettings: (moves) => copySettings(moves, settingsPlaces(context), isOurSetting(context)),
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
 * The debugger for DEBUG_TYPE (SharpDbg or netcoredbg, per session: debuggerSwitch.ts), with restart as in the original's debug/activate.ts: a
 * registered host restarts the session its own way (restartDebugSession), else the configuration
 * packed into `restartWith` starts again.
 */
function activateDebugAdapter(context: vscode.ExtensionContext): { state: DebuggerStateStore; debugger: DotnetDebugger } {
  const state = new DebuggerStateStore();
  const output = vscode.window.createOutputChannel(DEBUGGER_OUTPUT_CHANNEL);
  const toRestart = new Map<string, { config: vscode.DebugConfiguration; slowStart: boolean }>();
  const onRestart = (session: vscode.DebugSession, config: vscode.DebugConfiguration, slowStart = false) => {
    toRestart.set(session.id, { config, slowStart });
  };
  const dotnetDebugger = new DebuggerSwitch(
    new SharpDbgDebugger(context, state, output, onRestart),
    new NetcoredbgDebugger(context, state, output, onRestart),
    output,
  );
  context.subscriptions.push(
    state,
    output,
    dotnetDebugger,
    vscode.debug.registerDebugAdapterDescriptorFactory(DEBUG_TYPE, {
      createDebugAdapterDescriptor: (session) => {
        // After every provider has resolved the configuration; VS Code shows the message.
        const problem = launchProblem(session.configuration);
        if (problem) {
          throw new Error(problem);
        }
        return dotnetDebugger.createDebugAdapterDescriptor(session);
      },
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
      await clearSharpDbgCache(context.globalStorageUri);
      await clearDebugProxyCache(context.globalStorageUri);
      void vscode.window.showInformationMessage("The downloaded .NET debugger was removed. It will be fetched again on the next debug session.");
    }),
  );
  return { state, debugger: dotnetDebugger };
}

/** Where copySettings remembers the moves it ran: per machine for user settings, per workspace for the workspace's. */
const COPIED_SETTINGS_KEY = "copiedSettings";

/** The user's settings and, with a workspace open, the workspace's, for copySettings. */
function settingsPlaces(context: vscode.ExtensionContext): { user: SettingsPlace; workspace?: SettingsPlace } {
  const place = (memento: vscode.Memento, target: vscode.ConfigurationTarget, pick: (i: ReturnType<vscode.WorkspaceConfiguration["inspect"]>) => unknown): SettingsPlace => ({
    get: (key) => pick(vscode.workspace.getConfiguration().inspect(key)),
    set: (key, value) => Promise.resolve(vscode.workspace.getConfiguration().update(key, value, target)),
    done: (id) => memento.get<string[]>(COPIED_SETTINGS_KEY, []).includes(id),
    remember: (ids) => Promise.resolve(memento.update(COPIED_SETTINGS_KEY, [...new Set([...memento.get<string[]>(COPIED_SETTINGS_KEY, []), ...ids])])),
  });
  const hasWorkspace = (vscode.workspace.workspaceFolders?.length ?? 0) > 0;
  return {
    user: place(context.globalState, vscode.ConfigurationTarget.Global, (i) => i?.globalValue),
    workspace: hasWorkspace ? place(context.workspaceState, vscode.ConfigurationTarget.Workspace, (i) => i?.workspaceValue) : undefined,
  };
}

/** Whether `key` is one of the settings this extension declares. */
function isOurSetting(context: vscode.ExtensionContext): (key: string) => boolean {
  const configuration = (context.extension.packageJSON as { contributes?: { configuration?: { properties?: Record<string, unknown> }[] } }).contributes?.configuration ?? [];
  const keys = new Set(configuration.flatMap((section) => Object.keys(section.properties ?? {})));
  return (key) => keys.has(key) && (key.startsWith(`${LANGUAGE_SERVER_SECTION}.`) || key.startsWith(`${DEBUG_SECTION}.`));
}
