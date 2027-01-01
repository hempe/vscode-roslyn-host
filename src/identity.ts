// Ours in its values (this extension's own namespace, csharpLanguageServer.*); the module itself is a
// seam meant for upstream, where it holds the original csharpSolutionExplorer.* ids.
//
// Every id this extension shows VS Code (setting sections, command, view and context ids, the debug
// type, the language client's id) and the names it uses in messages, in one place. The language server
// and debugger code reads them from here instead of repeating string literals, so the code can run
// under another extension's identity by changing only this file (and package.json, which a test
// compares with it). Free of `vscode` so the pure modules and their tests can import it.

/** Shown in messages: "… the bundled server of <PRODUCT_NAME> …". */
export const PRODUCT_NAME = "C# Language Server";

/** Setting sections: `<LANGUAGE_SERVER_SECTION>.enabled`, `<DEBUG_SECTION>.debuggerPath`, … */
export const LANGUAGE_SERVER_SECTION = "csharpLanguageServer.server";
export const DEBUG_SECTION = "csharpLanguageServer.debug";

/** The full id of a setting, for messages that tell the user which one to change. */
export const languageServerSetting = (key: string): string => `${LANGUAGE_SERVER_SECTION}.${key}`;
export const debugSetting = (key: string): string => `${DEBUG_SECTION}.${key}`;

/** The setting that runs F5 in a terminal, if this extension has one (the slow-start message names it). */
export const F5_CONSOLE_SETTING: string | undefined = undefined;

/** Commands (in the palette unless marked internal). */
export const COMMANDS = {
  showMenu: "csharpLanguageServer.showMenu",
  restart: "csharpLanguageServer.restart",
  stop: "csharpLanguageServer.stop",
  start: "csharpLanguageServer.start",
  showLogs: "csharpLanguageServer.showLogs",
  openCacheFolder: "csharpLanguageServer.openCacheFolder",
  clearCache: "csharpLanguageServer.clearCache",
  openSettings: "csharpLanguageServer.openSettings",
  /** Internal: the server status, for the integration tests. */
  status: "csharpLanguageServer.internal.status",
  /** Internal: applies one sub-action of a nested code action without a QuickPick. */
  applyNestedCodeAction: "csharpLanguageServer.internal.applyNestedCodeAction",
  /** Runs every source generator again (extension.ts). */
  rerunSourceGenerators: "csharpLanguageServer.rerunSourceGenerators",
  /** Picks the project (and target framework) a file is read in (languageServer/projectContext.ts). */
  changeProjectContext: "csharpLanguageServer.changeProjectContext",
  /** Deletes the downloaded debuggers, netcoredbg and SharpDbg (registered in extension.ts). */
  debugClearCache: "csharpLanguageServer.debug.clearCache",
} as const;

/** The status view (a tree in the Explorer). */
export const STATUS_VIEW = "csharpLanguageServer.status";

/** `when`-clause context keys. */
export const CONTEXT_KEYS = {
  running: "csharpLanguageServer.running",
  conflict: "csharpLanguageServer.conflict",
} as const;

/** The language client's id; VS Code reads `<id>.trace.server` for its protocol trace. */
export const LANGUAGE_CLIENT_ID = "csharpLanguageServer.server";

/**
 * The output channel of the debugger (download, adapter start, its log). Not "C# Debugger": an
 * extension that depends on this one may have its own channel of that name (jomblebee's F5 flow).
 */
export const DEBUGGER_OUTPUT_CHANNEL = `${PRODUCT_NAME}: Debugger`;

/** The debug type the debugger (SharpDbg or netcoredbg, see debug/debuggerSwitch.ts) is registered for. */
export const DEBUGGER_TYPE = "csharpLanguageServer.dotnet";

/**
 * The debug type for Blazor WebAssembly apps (debug/blazorWasm/): runs the app and the debugging
 * proxy, and debugs the browser through VS Code's JavaScript debugger.
 */
export const BLAZOR_WASM_DEBUGGER_TYPE = "csharpLanguageServer.blazorwasm";

/**
 * Whether the manifest names this extension `editor.defaultFormatter` for C# and Razor. When it does,
 * a stand-in formatter explains why nothing happens while the server is off (formattingFallback.ts).
 */
export const CLAIMS_DEFAULT_FORMATTER = false;

/** Extensions that bring their own C# language server: while one is enabled, ours stays off. */
export const CONFLICTING_EXTENSIONS: readonly { id: string; name: string }[] = [
  { id: "ms-dotnettools.csharp", name: "Microsoft C# extension" },
  { id: "muhammad-sammy.csharp", name: "C# extension (Open VSX)" },
  { id: "jomblebee.jomblebee-csharp-solution-explorer", name: "C# Solution Explorer by jomblebee" },
];

/**
 * The manifest key other extensions list their server extension assemblies under, relative to their
 * folder: the C# extension's (`contributes.csharpExtensionLoadPaths`). An extension written for the
 * C# extension's server then works with this one unchanged; host/serverExtensions.ts reads it.
 */
export const SERVER_EXTENSION_MANIFEST_KEY = "csharpExtensionLoadPaths";

/**
 * Publishers whose manifest assemblies are meant for the C# extension's own server (C# Dev Kit and
 * its components need Microsoft's brokered services); they are not loaded into ours.
 */
export const SERVER_EXTENSION_SKIPPED_PUBLISHERS: readonly string[] = ["ms-dotnettools"];

/** The language status item that shows a C# file's project context (languageServer/projectContextPicker.ts). */
export const PROJECT_CONTEXT_STATUS = "csharpLanguageServer.projectContext";
