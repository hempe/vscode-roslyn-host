// Every id this extension shows VS Code (setting sections, command, view and context ids, the debug
// type, the language client's id) and the names it uses in messages, in one place. The language server
// and debugger code reads them from here instead of repeating string literals, so the code can run
// under another extension's identity by changing only this file (and package.json, which a test
// compares with it). Free of `vscode` so the pure modules and their tests can import it.

/** Shown in messages: "… the bundled server of <PRODUCT_NAME> …". */
export const PRODUCT_NAME = "C# Solution Explorer";

/** Setting sections: `<LANGUAGE_SERVER_SECTION>.enabled`, `<DEBUG_SECTION>.debuggerPath`, … */
export const LANGUAGE_SERVER_SECTION = "csharpSolutionExplorer.languageServer";
export const DEBUG_SECTION = "csharpSolutionExplorer.debug";

/** The full id of a setting, for messages that tell the user which one to change. */
export const languageServerSetting = (key: string): string => `${LANGUAGE_SERVER_SECTION}.${key}`;
export const debugSetting = (key: string): string => `${DEBUG_SECTION}.${key}`;

/** The setting that runs F5 in a terminal, if this extension has one (the slow-start message names it). */
export const F5_CONSOLE_SETTING: string | undefined = debugSetting("f5Console");

/** Commands (in the palette unless marked internal). */
export const COMMANDS = {
  showMenu: "csharpSolutionExplorer.languageServer.showMenu",
  restart: "csharpSolutionExplorer.languageServer.restart",
  stop: "csharpSolutionExplorer.languageServer.stop",
  start: "csharpSolutionExplorer.languageServer.start",
  showLogs: "csharpSolutionExplorer.languageServer.showLogs",
  openCacheFolder: "csharpSolutionExplorer.languageServer.openCacheFolder",
  clearCache: "csharpSolutionExplorer.languageServer.clearCache",
  openSettings: "csharpSolutionExplorer.languageServer.openSettings",
  /** Internal: the server status, for the integration tests. */
  status: "csharpSolutionExplorer.internal.languageServerStatus",
  /** Internal: applies one sub-action of a nested code action without a QuickPick. */
  applyNestedCodeAction: "csharpSolutionExplorer.internal.applyNestedCodeAction",
} as const;

/** The status view (a tree in the Explorer). */
export const STATUS_VIEW = "csharpSolutionExplorer.languageServerView";

/** `when`-clause context keys. */
export const CONTEXT_KEYS = {
  running: "csharpSolutionExplorer.languageServer.running",
  conflict: "csharpSolutionExplorer.languageServer.msConflict",
} as const;

/** The language client's id; VS Code reads `<id>.trace.server` for its protocol trace. */
export const LANGUAGE_CLIENT_ID = "csharpSolutionExplorer.languageServer";

/** The debug type the netcoredbg adapter is registered for. */
export const NETCOREDBG_DEBUG_TYPE = "csharp-netcoredbg";

/**
 * Whether the manifest names this extension `editor.defaultFormatter` for C# and Razor. When it does,
 * a stand-in formatter explains why nothing happens while the server is off (formattingFallback.ts).
 */
export const CLAIMS_DEFAULT_FORMATTER = true;

/** Extensions that bring their own C# language server: while one is enabled, ours stays off. */
export const CONFLICTING_EXTENSIONS: readonly { id: string; name: string }[] = [
  { id: "ms-dotnettools.csharp", name: "Microsoft C# extension" },
  { id: "muhammad-sammy.csharp", name: "C# extension (Open VSX)" },
];
