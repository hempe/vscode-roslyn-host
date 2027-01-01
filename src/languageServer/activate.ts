// Entry point for the C# language server subsystem, kept out of the extension's main activate() so
// the wiring stays focused. Creates the shared state, the controller, the dedicated status UI, and
// the triggers that restart the server when its settings change or the Microsoft C# extension is
// installed/removed.

import * as vscode from "vscode";
import { ControllerExtras, LanguageServerController } from "./languageServerController.js";
import { showLanguageServerMenu } from "./languageServerMenu.js";
import { LanguageServerStatusBar, LanguageServerStatusView } from "./languageServerStatusView.js";
import { ServerStateStore } from "./serverState.js";
import { LIVE_SETTINGS } from "./serverConfiguration.js";
import { FORMATTER_LANGUAGES } from "./formatterContribution.js";
import { getActiveSolution } from "../solutionExplorer/activeSolution/activeSolution.js";
import { onDidChangeBuildConfiguration } from "../solutionExplorer/buildConfiguration/buildConfigurationState.js";
import { fallbackMessage, shouldRegisterFallbackFormatter } from "./formattingFallback.js";
import { conflictChanged, findConflict } from "./conflicts.js";
import { CLAIMS_DEFAULT_FORMATTER, COMMANDS, LANGUAGE_SERVER_SECTION, STATUS_VIEW } from "../identity.js";


export function activateLanguageServer(
  context: vscode.ExtensionContext,
  extras: ControllerExtras = {},
): { controller: LanguageServerController; state: ServerStateStore } {
  const state = new ServerStateStore();
  // `{ log: true }` because vscode-languageclient 10 requires a LogOutputChannel for its
  // `outputChannel` option. Side effect on this channel: entries get a timestamp and a level, and
  // VS Code's own log-level picker filters them.
  const output = vscode.window.createOutputChannel("C# Language Server", { log: true });
  const controller = new LanguageServerController(context, state, output, extras);

  const statusView = new LanguageServerStatusView(state);
  const statusBar = new LanguageServerStatusBar(state);

  let settingsNeedingRestart = restartSettings();
  const currentConflict = () => findConflict((id) => vscode.extensions.getExtension(id) !== undefined);
  let conflict = currentConflict();

  context.subscriptions.push(
    state,
    { dispose: () => void controller.dispose() },
    statusBar,
    vscode.window.registerTreeDataProvider(STATUS_VIEW, statusView),
    vscode.commands.registerCommand(COMMANDS.showMenu, () =>
      showLanguageServerMenu(state),
    ),
    // Read-only view of the server status for the integration tests (hidden from the palette).
    vscode.commands.registerCommand(COMMANDS.status, () => ({ ...state.status })),
    vscode.commands.registerCommand(COMMANDS.restart, () =>
      controller.restart(),
    ),
    vscode.commands.registerCommand(COMMANDS.stop, () =>
      controller.stop(),
    ),
    vscode.commands.registerCommand(COMMANDS.start, () =>
      controller.start(),
    ),
    vscode.commands.registerCommand(COMMANDS.openSettings, () =>
      vscode.commands.executeCommand(
        "workbench.action.openSettings",
        LANGUAGE_SERVER_SECTION,
      ),
    ),
    vscode.commands.registerCommand(COMMANDS.showLogs, () =>
      controller.showLogs(),
    ),
    vscode.commands.registerCommand(COMMANDS.openCacheFolder, () =>
      openCacheFolder(context),
    ),
    vscode.commands.registerCommand(COMMANDS.clearCache, () =>
      clearCache(controller),
    ),
    // Restart when a language-server setting changes (enable/disable, version, path, log level). The
    // server reads some settings again by itself (LIVE_SETTINGS), so those need no restart.
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration(LANGUAGE_SERVER_SECTION)) {
        return;
      }
      const previous = settingsNeedingRestart;
      settingsNeedingRestart = restartSettings();
      if (previous !== settingsNeedingRestart) {
        void controller.restart();
      }
    }),
    // Another build configuration: the server has to load the projects again with it.
    onDidChangeBuildConfiguration(() => void controller.followBuildConfiguration()),
    // Open Solution… / Switch Solution…: reload the server with the new solution. Only once a
    // handshake has run: a server still starting reads the active solution when it gets there.
    { dispose: getActiveSolution().onDidChange(() => {
      const status = state.status;
      const handshakeDone = status.solution !== undefined || status.projects !== undefined || status.awaitingSolution === true;
      const mode = vscode.workspace.getConfiguration(LANGUAGE_SERVER_SECTION).get<string>("loadMode", "auto");
      const usesSolution = mode === "auto" || mode === "solution";
      if (handshakeDone && usesSolution && status.solution !== getActiveSolution().activeSolution) {
        void controller.restart();
      }
    }) },
    // Re-evaluate only when a C# extension with its own server appears/disappears, to avoid needless
    // restarts.
    vscode.extensions.onDidChange(() => {
      const next = currentConflict();
      if (conflictChanged(conflict, next)) {
        conflict = next;
        void controller.restart();
      }
    }),
  );

  // The stand-in only makes sense when the manifest names this extension the default formatter.
  if (CLAIMS_DEFAULT_FORMATTER) {
    registerFallbackFormatter(state, context.subscriptions);
  }

  void controller.start();
  return { controller, state };
}

/** The language-server settings whose change needs a restart, as one comparable string. */
function restartSettings(): string {
  const settings: Record<string, unknown> = { ...vscode.workspace.getConfiguration(LANGUAGE_SERVER_SECTION) };
  for (const key of LIVE_SETTINGS) {
    delete settings[key];
  }
  return JSON.stringify(settings);
}

/**
 * Keeps a no-op formatter registered whenever the language server is not running.
 *
 * The manifest names this extension as `editor.defaultFormatter` for C# and Razor unconditionally,
 * but the real providers only exist while the server runs — and it deliberately stands down when the
 * Microsoft C# extension is installed. Without a stand-in, every format request in that state fails
 * with VS Code's "Extension … is configured as formatter but it cannot format 'csharp'-files", which
 * names no cause and offers no way out. So we answer with no edits and, the first time it actually
 * matters in a session, say why.
 *
 * The stand-in and the real providers must never be registered at once: VS Code's default-formatter
 * lookup takes the first provider matching the extension id, so overlapping them would pick by chance.
 */
function registerFallbackFormatter(state: ServerStateStore, subscriptions: vscode.Disposable[]): void {
  const selector = FORMATTER_LANGUAGES.map((language) => ({ language }));
  let registration: vscode.Disposable | undefined;
  let explained = false;

  const provideEdits = (): vscode.TextEdit[] => {
    const message = fallbackMessage(state.status.phase, state.status.conflictWith);
    if (message && !explained) {
      explained = true;
      void vscode.window.showWarningMessage(message, "Show Server Status").then((choice) => {
        if (choice) {
          void vscode.commands.executeCommand(`${STATUS_VIEW}.focus`);
        }
      });
    }
    return [];
  };

  const sync = (): void => {
    const wanted = shouldRegisterFallbackFormatter(state.status.phase);
    if (wanted === Boolean(registration)) {
      return;
    }
    if (wanted) {
      const provider = { provideDocumentFormattingEdits: provideEdits };
      registration = vscode.Disposable.from(
        vscode.languages.registerDocumentFormattingEditProvider(selector, provider),
        vscode.languages.registerDocumentRangeFormattingEditProvider(selector, {
          provideDocumentRangeFormattingEdits: provideEdits,
        }),
      );
    } else {
      registration?.dispose();
      registration = undefined;
      explained = false; // A server that came up and went down again is worth explaining afresh.
    }
  };

  sync();
  subscriptions.push(
    state.onDidChange(sync),
    { dispose: () => registration?.dispose() },
  );
}

/** Confirms, then resets the server cache (stop → delete → re-download the current version). */
async function clearCache(controller: LanguageServerController): Promise<void> {
  const confirm = await vscode.window.showWarningMessage(
    "Clear the C# language server cache? The server will be stopped and the current version re-downloaded (~55 MB).",
    { modal: true },
    "Clear and Re-download",
  );
  if (confirm) {
    await controller.clearCache();
  }
}

/** Opens the global server cache directory in the OS file manager (creating it if absent). */
async function openCacheFolder(context: vscode.ExtensionContext): Promise<void> {
  const dir = vscode.Uri.joinPath(context.globalStorageUri, "roslyn");
  try {
    await vscode.workspace.fs.createDirectory(dir);
  } catch {
    // Directory may already exist; revealing it below is what matters.
  }
  await vscode.commands.executeCommand("revealFileInOS", dir);
}
