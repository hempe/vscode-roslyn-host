# <display name>

The C# language server (Roslyn) and a .NET debugger (SharpDbg, or netcoredbg) for VS Code and other editors that use Open VSX, as one small extension that other extensions can depend on.

- **Language server:** IntelliSense, diagnostics, navigation, refactorings and formatting for C#, and Razor (`.razor`, `.cshtml`) in the same server.
- **Debugger:** SharpDbg, with netcoredbg as the fallback, downloaded on first use. See "The debugger" below.
- **Shared:** an extension that builds on it asks this one for the server instead of starting its own, so only one server runs.

The code comes from [C# Solution Explorer](https://github.com/Jomblebee/csharp-solution-explorer) by jomblebee (MIT, copyright jomblebee), extracted with its history. Our changes to his files are small and listed in [UPSTREAM-PATCHES.md](UPSTREAM-PATCHES.md), so they can go back to him.

## Install

- VS Code Marketplace: `<marketplace link>`
- Open VSX: `<open vsx link>`

Needs a .NET SDK on the machine (`dotnet --version`). The server itself runs on .NET 10 or newer.

- **No .NET 10 runtime?** The message that says so has an **Install .NET Runtime** button. It
  installs the .NET runtime alone into this extension's storage, for the server only: no PATH, no
  system folders. It uses Microsoft's `dotnet-install` script from a pinned commit of
  [dotnet/install-scripts](https://github.com/dotnet/install-scripts), checked against its pinned
  SHA-512 before it runs.
- **No telemetry.** The server is started with `--telemetryLevel off` (its own default is `all`).
  The extension sends nothing either.

## In the editor

Besides IntelliSense, diagnostics and the rest, a few things you set or run:

- **Inlay hints.** `inlayHints.parameterNames` (`none`, `literals`, `all`) and `inlayHints.types`
  (`none`, `var`, `all`) set them in two steps. For finer control, each of the server's 13 options has
  a setting of its own, named as in Microsoft's C# extension (for example
  `csharpLanguageServer.server.inlayHints.enableInlayHintsForLambdaParameterTypes`). A setting you set
  wins over the two summary settings. Microsoft's own names (`dotnet.inlayHints.*`,
  `csharp.inlayHints.*`) in your settings count too, so settings you had there keep working.
- **Project context.** A file of a multi-targeted project (`<TargetFrameworks>net10.0;net8.0</TargetFrameworks>`)
  is read for one framework at a time, which decides what `#if NET8_0` means for IntelliSense and
  errors. The `{}` item next to "C#" in the status bar names it; **Change Project Context…** picks
  another. Other extensions can run the command with a file and `{ projectName, tfm }`, as with
  Microsoft's `csharp.changeProjectContext`.
- **Rerun Source Generators.** Runs every source generator again and updates the generated files.
- **Diagnostics scope.** `diagnosticsScope` (`openFiles`, the default; `fullSolution`; `none`) sets
  how widely errors and warnings are reported, for analyzers and the compiler. While it is not set,
  Microsoft's `dotnet.backgroundAnalysis.analyzerDiagnosticsScope` and
  `dotnet.backgroundAnalysis.compilerDiagnosticsScope` count, each for its own.
- **Projects that are not loaded.** Opening a file of a project the server has not loaded (left out
  of a solution filter, or unloaded by a Solution Explorer) does not load it: the file opens as a
  loose file, as in Microsoft's C# extension. `loadProjectsOnDemand` turns loading on (no restart);
  unset, it is on only with `loadMode` `openProjects`. Microsoft's `dotnet.projects.loadOnDemand`
  counts too.

## The debugger

The debug type `csharpLanguageServer.dotnet` runs .NET programs under one of two debuggers. The
setting `csharpLanguageServer.debug.debugger` chooses, from the next debug session on:

- **`auto`** (the default): SharpDbg where a .NET 11 runtime or newer is installed, netcoredbg
  otherwise. When SharpDbg cannot be downloaded (offline, proxy), that session gets netcoredbg; the
  output channel "C# Language Server: Debugger" says which one runs and why.
- **`sharpdbg`**: [SharpDbg](https://github.com/MattParkerDev/SharpDbg) (MIT, Matt Parker), a
  debugger written in C#. It runs on .NET 11 or newer; the programs it debugs can be older (tested with .NET 10 and 11).
- **`netcoredbg`**: [netcoredbg](https://github.com/Samsung/netcoredbg) (MIT, Samsung). It needs no
  .NET runtime of its own. This extension adds logpoints, hit counts and readable collections
  around it.

What differs, from the DAP suite in [test/dap](test/dap) (same results on .NET 10 and 11 programs):

| | SharpDbg | netcoredbg |
| --- | --- | --- |
| Breakpoints (`.cs`, `.cshtml`, `.razor`), conditions, hit counts, logpoints, function breakpoints | yes | yes (hit counts and logpoints by this extension) |
| Stepping, also over `await`; attach; exceptions with their message | yes | yes |
| `maybe.Value` of a `Nullable<T>` in Watch | yes | no |
| `[DebuggerDisplay]`, `[DebuggerTypeProxy]` | yes | no |
| Lambdas, LINQ, `$"..."` in Watch | yes | no |
| Set Next Statement | yes | no |
| `"console": "integratedTerminal"` | yes | no (the program runs in the Debug Console) |
| Exception filter "all" stops only in your code | yes | no (also once inside the framework at the start) |
| Step into .NET and NuGet code with Just My Code off: symbols from symbol servers, source through Source Link | yes | no |
| Needs | a .NET 11+ runtime; one build for Windows, macOS and Linux (x64, arm64, musl) | a build for the platform (none for Intel Macs, Windows on ARM, musl) |

**Stepping into .NET and NuGet packages.** With `csharpLanguageServer.debug.justMyCode` off (or
`"justMyCode": false` in launch.json), Step Into goes into code that is not yours. SharpDbg then
downloads the module's symbols: from Microsoft's symbol server for .NET's own assemblies, from
nuget.org's for packages, and from the servers and folders in `debug.symbolOptions.searchPaths`
first (a company or Azure DevOps symbol server). The editor shows the real source: embedded in the
symbols, or fetched from where the symbols' Source Link says (GitHub) and checked against the
checksum the symbols record. Without symbols or without network it shows decompiled code.

- Downloads are kept in `debug.symbolOptions.cachePath` (default `~/.dotnet/symbolcache`, shared with
  `dotnet-symbol`), so the second time is instant.
- A stop waits for a download while bytes arrive; after 10 seconds of silence (or a minute in all)
  it shows decompiled code, and the next stop uses the symbols once they are in. The Debug Console
  says what is downloaded from where.
- `debug.symbolOptions.moduleFilter.*` limits the modules: `loadAllButExcluded` with
  `excludedModules`, or `loadOnlyIncluded` with `includedModules` (file names, `*` and `?`).
- With Just My Code on nothing is downloaded, and stepping stays in your code.
- The settings have the names of Microsoft's C# extension (`csharp.debug.justMyCode`,
  `csharp.debug.symbolOptions.*`); Microsoft's count where ours are not set. `symbolOptions` in a
  launch configuration wins over the settings. Unlike Microsoft's, the two servers are on by default.
- netcoredbg has none of this: with Just My Code off it steps into framework code without source.

**Where SharpDbg comes from.** Its author publishes no binaries besides a .NET tool on NuGet, so
this repository builds it: [scripts/build-sharpdbg.ts](scripts/build-sharpdbg.ts) takes a pinned
upstream commit, applies our fixes from [scripts/sharpdbg/patches](scripts/sharpdbg/patches) (each
one is offered upstream, see [UPSTREAM-PATCHES.md](UPSTREAM-PATCHES.md)), restores its packages
checked against the SHA-512 in [lock files](scripts/sharpdbg/locks), and publishes it
framework-dependent. That one archive (8 MB) runs on every platform, because the native piece
(`dbgshim`) of each is inside it. The workflow [sharpdbg.yml](.github/workflows/sharpdbg.yml)
attaches it to a release `sharpdbg-<version>` of this repository; the extension downloads it on the
first debug session and checks its pinned SHA-512, like every other download. The build is
reproducible: with the same .NET SDK (11.0.101) anyone gets the same bytes
(`npx tsx scripts/build-sharpdbg.ts --check-pin`).

Why not the others: a self-contained build per platform needs no runtime but is 43 MB per platform;
the NuGet tool carries none of our fixes. Microsoft's `vsdbg` may only be used with Microsoft's own
editors. `csharpLanguageServer.debug.sharpDbgPath` runs a SharpDbg you built yourself.

## Debugging Blazor WebAssembly

The debug type `csharpLanguageServer.blazorwasm` runs a Blazor WebAssembly app and debugs its C# in
the browser: breakpoints in `.razor` components and `.cs` files, stepping, locals, the call stack.
It needs no C# extension.

```jsonc
// .vscode/launch.json
{
  "type": "csharpLanguageServer.blazorwasm",
  "request": "launch",
  "name": "Blazor",
  "project": "${workspaceFolder}/App/App.csproj"
}
```

- **Which project.** The standalone app (`dotnet new blazorwasm`), or the server that hands the app
  out: a Blazor Web App with WebAssembly components (`dotnet new blazor -int WebAssembly`) or an
  older hosted app. Which of the two it is, it reads from the project.
- **.NET 8, 10 and 11.** The debugging proxy comes from Microsoft's
  `Microsoft.AspNetCore.Components.WebAssembly.DevServer` package on nuget.org (MIT), one pinned
  version per .NET major, checked against its SHA-512 and cached. .NET 11's templates no longer
  bring the proxy along, so it is downloaded for every app, on the first F5. It runs on the .NET
  runtime of its major or newer.
- **What it starts.** A standalone app runs with `dotnet run`, which builds it. A server is built and
  runs under `csharpLanguageServer.dotnet`, so its own C# can be debugged too. Then the browser
  starts through VS Code's built-in JavaScript debugger, connected through the proxy.
- **Stop** ends the browser, the app and the proxy. So does closing the browser, or the app ending.
- **The page.** The launch profile's URL (and its `launchUrl`) from `Properties/launchSettings.json`,
  the first profile unless `launchSettingsProfile` names one. `url` sets it directly.
- **The browser.** Chrome, or Edge with `"browser": "edge"`. Another Chromium-based browser:
  `"browserConfig": { "runtimeExecutable": "/usr/bin/chromium" }`. `browserConfig` goes to the
  browser's launch as it is.
- **Clear Debugger Cache** also removes the downloaded proxies.

More attributes, with the C# extension's `blazorwasm` meaning: `cwd` (the project's folder, when
`project` is not set), `hosted`, `program`, `args`, `env`, `webRoot`, `timeout`. Ours: `build`
(`false`: the server is not built first).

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
| Debugger settings | `csharpLanguageServer.debug.*` (`debugger`, `sharpDbgPath`, and netcoredbg's `version` and `debuggerPath`, `logging`) |
| Commands | `csharpLanguageServer.restart`, `.start`, `.stop`, `.showMenu`, `.showLogs`, `.openCacheFolder`, `.clearCache`, `.rerunSourceGenerators`, `.changeProjectContext`, `csharpLanguageServer.debug.clearCache` |
| Project context status item | `csharpLanguageServer.projectContext` |
| Status view (Explorer) | `csharpLanguageServer.status` |
| Debug type | `csharpLanguageServer.dotnet` (SharpDbg or netcoredbg, see "The debugger"; the type names neither) |
| Blazor WebAssembly debug type | `csharpLanguageServer.blazorwasm` |
| Protocol trace setting | `csharpLanguageServer.server.trace.server` |

In jomblebee's extension the same settings are `csharpSolutionExplorer.languageServer.*` and
`csharpSolutionExplorer.debug.*`, and the debug type is `csharp-netcoredbg`. Values set there are not
carried over by this extension; his can copy them once with `api.copySettings`.

## The API

Get it from the dependency. Its types are in [api/index.ts](api/index.ts), each member documented
there: one file with no run-time imports, with the extension id (`EXTENSION_ID`) and the API version
(`API_VERSION`). Copy it, or install [api/](api/) as a package (not on npm yet).

```ts
// package.json: "extensionDependencies": ["placeholder.csharp-language-server"]
import { API_VERSION, EXTENSION_ID, type CSharpLanguageServerApi } from "./csharpLanguageServerApi"; // a copy of api/index.ts

const api = await vscode.extensions.getExtension<CSharpLanguageServerApi>(EXTENSION_ID)!.activate();
if (api.apiVersion !== API_VERSION) { /* one of the two needs an update */ }

await api.openSolution("/work/App.slnx");        // restarts the server if it loaded something else
const symbols = await api.sendServerRequest("workspace/symbol", { query: "Program" });
await vscode.debug.startDebugging(folder, { type: api.debugType, request: "launch", name: "App", program: "/work/App/bin/Debug/net10.0/App.dll" });
```

What the server loads:

- `openSolution(file)`: a .sln, .slnx or solution filter (.slnf: only its projects load). Resolves once the server has opened it, or at once while it is off (it loads it when it starts).
- `openProjects(files)`: loose projects instead of a solution.
- `awaitSolutionChoice(candidates)`: several solutions, none chosen yet: load nothing until `openSolution`.
- `closeSolution()`: no solution any more: the server goes back to what it finds by itself (by `loadMode`).
- `setBuildConfiguration(name)`: the MSBuild Configuration (Debug, Release); the server restarts with it.

Talking to the server:

- `sendServerRequest(method, params)` and `sendServerNotification(method, params)`: like the C# extension's `experimental.sendServerRequest`. They reject while the server is off, and say why.
- `applyCodeAction(action)`: resolves and applies a code action the server offered, such as "Suppress in source" from a "Suppress or configure issues" group.
- `status` and `onDidChangeStatus`: the phase (`downloading`, `running`, `msExtConflict`, ...), the loaded solution or projects, Razor, what it is doing. `status.restoring`: the files the server restores by itself (a project never restored), while it does.

Server extensions (.NET assemblies loaded into the server, see below):

- `addServerExtensions(assemblyPaths)`: loads them; a running server restarts once. `status.serverExtensions` lists what it loaded.

Debugging:

- `debugType`: the type to launch (`program`, `args`, `cwd`, `env`, `stopAtEntry`) or attach (`processId`) with. The caller builds the program first. `program` is not required in `launch.json` (a dependent's provider may fill it in); a launch without one when it starts fails with a message saying so.
- `blazorWasmDebugType`: the type for Blazor WebAssembly apps (`project`, see "Debugging Blazor WebAssembly").
- `debuggerStatus`, `onDidChangeDebuggerStatus`, `acquireDebugger()`: the debugger's state (`name` says which one), and its download ahead of F5. Its log is the output channel "C# Language Server: Debugger".

Moving from a bundled server:

- `copySettings(moves)`: copies your old settings to this extension's, once per machine and per workspace. See [MIGRATING.md](MIGRATING.md).

Hooks of a host (`registerHost`, all optional):

- `opensWorkspace: true`: the host says what to load (`openSolution`, `openProjects`, `awaitSolutionChoice` or `closeSolution`); the server's first load waits for that, at most 30 seconds. Register in your `activate`, before your discovery.
- `findFiles(globs)`: the host's project discovery, with its excludes.
- `restore(project, { force })`: the host's restore for projects restored on another machine (the restore check); the server waits for it. A project never restored is restored by the server itself: `status.restoring` shows it.
- `assetsFile(project)`: where the project's project.assets.json is.
- `restartDebugSession(session, config, slowStart)`: how a session that asked to restart starts again.

### Server extensions

An extension can put its own .NET code into the server: code refactoring providers, analyzers, and
message handlers it calls itself (Shinobi .NET Studio's refactorings are such an assembly). This is
Roslyn's `--extension`, which Microsoft's C# extension fills from `csharpExtensionLoadPaths`.

Two ways to name the assemblies:

- **In the manifest**, as for the C# extension. They load at the first start, with no restart.

  ```jsonc
  // package.json
  "contributes": { "csharpExtensionLoadPaths": ["out/server/MyRefactorings.dll"] }
  ```

- **With the API**, full paths. A running server restarts once to load them (the server loads
  extensions only when it starts); the promise resolves when it runs with them.

  ```ts
  const registration = await api.addServerExtensions([context.asAbsolutePath("out/server/MyRefactorings.dll")]);
  ```

Razor keeps working: the server loads its own Razor extension by itself, and this extension never
passes that one. Assemblies of `ms-dotnettools.*` extensions (C# Dev Kit) are not loaded; they need
Microsoft's services.

Message handlers (`IExtensionDocumentMessageHandler`) are reached with `sendServerRequest`, as with
the C# extension's `experimental.sendServerRequest`: activate the assembly once per server start,
then send messages to a handler by its full class name.

```ts
await api.sendServerRequest("server/_vs_activateExtension", { assemblyFilePath: dll });
const reply = await api.sendServerRequest("textDocument/_vs_dispatchExtensionMessage", {
  textDocument: { uri: document.uri.toString() },
  messageName: "My.Refactorings.RenameThingHandler",
  message: JSON.stringify({ position: { line: 4, character: 13 } }),
  assemblyFilePath: dll,
});
const answer = JSON.parse((reply as { response: string }).response); // the handler's JSON answer
```

After a restart (`status` goes through `restarting`) the server has forgotten the activation:
activate again. The e2e checks load Shinobi .NET Studio's refactorings this way, offer its Move Type
to Namespace as a code action and apply it (`moveTypeNamespace` in
[test/api-consumer/src/extension.ts](test/api-consumer/src/extension.ts)).

### The test extension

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
- **Users' settings**: values under `csharpSolutionExplorer.languageServer.*` and `.debug.*` are not carried over by themselves. His patch copies them once with `api.copySettings(moves)`.
- **Existing launch.json files** with `"type": "csharp-netcoredbg"`: his manifest could keep that type and rewrite it to `api.debugType` in `resolveDebugConfiguration`. Not tried.
- **His launch.json attributes** (`project`, `launchProfile`, ...): his manifest can contribute a `debuggers` entry for `api.debugType` with them. Whether VS Code merges two extensions' entries for one type is not verified.
- **Razor language and grammar**: both extensions contribute `aspnetcorerazor`; he can drop his.

## Tests

- `npm test`: the unit tests (`node --test`), no VS Code needed.
- `npm run test:integration`: the checks in a real VS Code (`test/e2e`). See [AGENTS.md](AGENTS.md) and [CONTRIBUTING.md](CONTRIBUTING.md).
- `npm run test:dap`: the debugger checklist over the Debug Adapter Protocol, against SharpDbg and netcoredbg, on .NET 10 and 11 programs ([test/dap](test/dap/README.md)).

## License

MIT, see [LICENSE](LICENSE). Third-party components: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
