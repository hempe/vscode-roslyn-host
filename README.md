# <display name>

The C# language server (Roslyn) and the .NET debugger (netcoredbg) for VS Code and other editors that use Open VSX, as one small extension that other extensions can depend on.

- **Language server:** IntelliSense, diagnostics, navigation, refactorings and formatting for C#, and Razor (`.razor`, `.cshtml`) in the same server.
- **Debugger:** netcoredbg, downloaded on first use.
- **Shared:** an extension that builds on it asks this one for the server instead of starting its own, so only one server runs.

The code comes from [C# Solution Explorer](https://github.com/Jomblebee/csharp-solution-explorer) by jomblebee (MIT, copyright jomblebee), extracted with its history. Our changes to his files are small and listed in [UPSTREAM-PATCHES.md](UPSTREAM-PATCHES.md), so they can go back to him.

## Install

- VS Code Marketplace: `<marketplace link>`
- Open VSX: `<open vsx link>`

Needs a .NET SDK on the machine (`dotnet --version`).

## Plays well with others

It stays off, with no server, no formatter and none of the commands the C# extensions also register,
while one of these is enabled:

- Microsoft's C# extension (`ms-dotnettools.csharp`)
- the Open VSX C# extension (`muhammad-sammy.csharp`)
- jomblebee's C# Solution Explorer (`jomblebee.jomblebee-csharp-solution-explorer`), while it still
  bundles its own copy of this server (a version that lists this extension in
  `extensionDependencies` uses this server and is no conflict)

Its status view says which one, and it starts on its own once that extension is disabled or
uninstalled.

- **Client commands.** The Roslyn server points code actions, completions and CodeLens at
  `roslyn.client.nestedCodeAction`, `roslyn.client.fixAllCodeAction`,
  `roslyn.client.completionComplexEdit`, `roslyn.client.peekReferences` and `dotnet.test.run`.
  The C# extensions register the same ids, so this extension registers them only while its server
  runs.
- **Formatting.** It is not named as the default formatter. It formats C# and Razor while its server
  runs; with no other C# formatter installed, VS Code uses it.
- **Debugging.** The debugger has its own type and stays available in every case.

## Its names

All ids are in its own namespace, `csharpLanguageServer`:

| What | Id |
| --- | --- |
| Server settings | `csharpLanguageServer.server.*` (for example `csharpLanguageServer.server.enabled`) |
| Debugger settings | `csharpLanguageServer.debug.*` (`version`, `debuggerPath`, `logging`) |
| Commands | `csharpLanguageServer.restart`, `.start`, `.stop`, `.showMenu`, `.showLogs`, `.openCacheFolder`, `.clearCache`, `csharpLanguageServer.debug.clearCache` |
| Status view (Explorer) | `csharpLanguageServer.status` |
| Debug type | `csharpLanguageServer.dotnet` (netcoredbg today; the type names no debugger, so another can take its place) |
| Protocol trace setting | `csharpLanguageServer.server.trace.server` |

In jomblebee's extension the same settings are `csharpSolutionExplorer.languageServer.*` and
`csharpSolutionExplorer.debug.*`, and the debug type is `csharp-netcoredbg`. Values set there are not
carried over.

## The API

Get it from the dependency. Its types are in [src/api.ts](src/api.ts), each member documented there.

```ts
// package.json: "extensionDependencies": ["placeholder.csharp-language-server"]
import type { CSharpLanguageServerApi } from "./csharpLanguageServerApi"; // a copy of src/api.ts

const api = await vscode.extensions
  .getExtension<CSharpLanguageServerApi>("placeholder.csharp-language-server")!
  .activate();

await api.openSolution("/work/App.slnx");        // restarts the server if it loaded something else
const symbols = await api.sendServerRequest("workspace/symbol", { query: "Program" });
await vscode.debug.startDebugging(folder, { type: api.debugType, request: "launch", name: "App", program: "/work/App/bin/Debug/net10.0/App.dll" });
```

What the server loads:

- `openSolution(file)`: a .sln or .slnx. Resolves once the server has opened it, or at once while it is off (it loads it when it starts).
- `openProjects(files)`: loose projects instead of a solution.
- `awaitSolutionChoice(candidates)`: several solutions, none chosen yet: load nothing until `openSolution`.
- `setBuildConfiguration(name)`: the MSBuild Configuration (Debug, Release); the server restarts with it.

Talking to the server:

- `sendServerRequest(method, params)` and `sendServerNotification(method, params)`: like the C# extension's `experimental.sendServerRequest`. They reject while the server is off, and say why.
- `applyCodeAction(action)`: resolves and applies a code action the server offered, such as "Suppress in source" from a "Suppress or configure issues" group.
- `status` and `onDidChangeStatus`: the phase (`downloading`, `running`, `msExtConflict`, ...), the loaded solution or projects, Razor, what it is doing.

Debugging:

- `debugType`: the type to launch (`program`, `args`, `cwd`, `env`, `stopAtEntry`) or attach (`processId`) with. The caller builds the program first.
- `debuggerStatus`, `onDidChangeDebuggerStatus`, `acquireDebugger()`: the debugger's state, and its download ahead of F5.

Hooks of a host (`registerHost`, all optional):

- `findFiles(globs)`: the host's project discovery, with its excludes.
- `restore(project, { force })`: the host's restore for projects restored on another machine (the restore check); the server waits for it. A project never restored is restored by the server itself.
- `assetsFile(project)`: where the project's project.assets.json is.
- `restartDebugSession(session, config, slowStart)`: how a session that asked to restart starts again.

The tiny extension in [test/api-consumer](test/api-consumer) depends on this one and calls every member; the checks in [test/e2e](test/e2e) drive it in a real VS Code.

## From jomblebee's extension to the API

What his extension would change to depend on this one instead of bundling the server: delete `src/languageServer/` and the netcoredbg adapter files, add the dependency, and replace these uses.

| His code today | With the API |
| --- | --- |
| `extension.ts` calls `activateLanguageServer(context)` | `extensionDependencies` on this extension; `api = await getExtension(id).activate()` |
| The server reads his active solution (`activeSolution.ts`) | `api.openSolution(file)` on every change; `api.awaitSolutionChoice(candidates)` while none is chosen; `api.openProjects(files)` for loose projects |
| The server reads his build configuration and follows its changes | His store stays; `api.setBuildConfiguration(name)` at activation and on each change |
| The server restores through his `dotnetCli.restore` | `registerHost({ restore })`, so restores show in his UI; without it, `dotnet restore` |
| The server finds projects with his discovery (`findWorkspaceFiles`, exclude and .gitignore settings) | `registerHost({ findFiles })` |
| The restore check lists his solution's projects (`findWorkspaceProjects`) | Follows `openSolution` / `openProjects`: the projects the solution file names |
| The restore check finds the assets file with his `resolveAssetsFilePath` | `registerHost({ assetsFile })` |
| `debug/activate.ts` registers `NetcoredbgDescriptorFactory` for `csharp-netcoredbg`, with his restart handling | Delete the registration; his configuration providers register for `api.debugType`; `registerHost({ restartDebugSession })` is his `startAgain` |
| `DEBUG_TYPE` in his F5 provider, F5 ownership, external terminal, Diagnostics view, Test Explorer (`buildAttachConfig`) | `api.debugType`; his `debugConfig.ts` stays (the adapter understands its `restartWith`, `devServer` and `ownsExternalProcess` fields) |
| His `DebuggerStateStore` shows the adapter's download | His store keeps the build phases; `api.debuggerStatus` / `onDidChangeDebuggerStatus`; `api.acquireDebugger()` during the build |
| Command `csharpSolutionExplorer.debug.clearCache` | `csharpLanguageServer.debug.clearCache` |
| Error List Suppress runs `csharpSolutionExplorer.internal.applyNestedCodeAction` | `api.applyCodeAction(action)` |
| "Run Test" / "Debug Test" CodeLens (`dotnet.test.run` in `runTests.ts`) | Served by this extension while its server runs; Debug Test attaches with `api.debugType` |
| `configurationDefaults` names him the C# and Razor formatter; the stand-in formatter | Remove both: this extension formats while its server runs and claims no default |
| The language server's view, commands, menus and walkthrough steps (`csharpSolutionExplorer.languageServerView`, `csharpSolutionExplorer.languageServer.*`) | Remove; this extension contributes `csharpLanguageServer.status` and its commands, which his menus can call by id |
| `when` clauses on `csharpSolutionExplorer.languageServer.running` / `.msConflict` | `csharpLanguageServer.running` / `csharpLanguageServer.conflict` |
| His Options panel lists `csharpSolutionExplorer.languageServer.*` | `csharpLanguageServer.server.*` |
| The test-only command `csharpSolutionExplorer.internal.languageServerStatus` | `api.status` |
| The Microsoft C# check in his F5 policy | Stays his; `api.status.conflictWith` says which extension keeps the server off |

What the API does not cover yet:

- **restoreOrigin.ts**: his `assetsLocation.ts` imports it from `src/languageServer/`. It is pure: move it to `src/shared/` before deleting the folder.
- **Shared modules**: `debugConfig`, `debugState`, `projectOutput`, `errorText`, `httpDownload`, `killProcess`, `msbuild`, `launchSettingsReader` and `attachPidFile` stay in his repository; the rest of his extension uses them.
- **Users' settings**: values under `csharpSolutionExplorer.languageServer.*` and `.debug.*` are not carried over. His patch can copy them once (`inspect()` the old key, write the new one).
- **Existing launch.json files** with `"type": "csharp-netcoredbg"`: his manifest could keep that type and rewrite it to `api.debugType` in `resolveDebugConfiguration`. Not tried.
- **His launch.json attributes** (`project`, `launchProfile`, ...): his manifest can contribute a `debuggers` entry for `api.debugType` with them. Whether VS Code merges two extensions' entries for one type is not verified.
- **Razor language and grammar**: both extensions contribute `aspnetcorerazor`; he can drop his.

## Tests

- `npm test`: the unit tests (`node --test`), no VS Code needed.
- `npm run test:integration`: the checks in a real VS Code (`test/e2e`). See [AGENTS.md](AGENTS.md) and [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT, see [LICENSE](LICENSE). Third-party components: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
