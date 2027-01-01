# Changelog

## 0.1.0 (unreleased)

- First version: the Roslyn language server and netcoredbg from jomblebee's C# Solution Explorer 0.25.1, as an extension of their own.
- API `addServerExtensions`, and `contributes.csharpExtensionLoadPaths` in other extensions' manifests: .NET assemblies loaded into the server (`--extension`); Razor still loads by itself.
- The server runs with `--telemetryLevel off`.
- A setting for each of the server's 13 inlay hint options, named like Microsoft's; Microsoft's names in your settings count too.
- Change Project Context… and a status item for files of multi-targeted projects.
- Rerun Source Generators.
- No .NET 10 runtime: Install .NET Runtime puts one into the extension's storage, for the server only.
- An extension that lists this one in `extensionDependencies` is no conflict, even if it once bundled its own server.
- API `closeSolution()`: back to the projects the server finds by itself.
- API `registerHost({ opensWorkspace: true })`: the server's first load waits for the host's choice (at most 30 seconds).
- API `copySettings(moves)`: a dependent's old settings copied to this extension's, once.
- The API's types, the extension id and the API version in `api/`, a module with no run-time imports that dependents copy or install.
- `program` is no longer required in launch configurations (another extension's provider may fill it in); a launch without one says so when it starts.
- The debugger's output channel is "C# Language Server: Debugger".
- Windows: open files belong to their projects again (diagnostics, completion from other files, project contexts): file URIs reach the server as `file:///c:/…`, not `file:///c%3A/…`.
- Windows: `openProjects` settles when the server reports the paths with a lower-case drive letter.
- The debugger is SharpDbg where a .NET 11 runtime is installed, netcoredbg otherwise: the setting `csharpLanguageServer.debug.debugger` (`auto`, `sharpdbg`, `netcoredbg`). SharpDbg brings `[DebuggerDisplay]`, `[DebuggerTypeProxy]`, `Nullable<T>` members and LINQ in Watch, Set Next Statement and `console: integratedTerminal`. It is built by this repository from a pinned upstream commit with our fixes (reproducibly), downloaded on the first session and checked against its SHA-512; `debug.sharpDbgPath` runs your own build. API: `debuggerStatus.name`.
- `npm run test:dap`: the debugger checklist over DAP against both debuggers, on .NET 10 and 11 programs.
- Debug type `csharpLanguageServer.blazorwasm` (API `blazorWasmDebugType`): Blazor WebAssembly apps, standalone or in a Blazor Web App, debugged in the browser through VS Code's JavaScript debugger and the debugging proxy from nuget.org (pinned per .NET major, .NET 8 to 11). No C# extension needed.
- Microsoft's `dotnet.backgroundAnalysis.analyzerDiagnosticsScope` and `.compilerDiagnosticsScope` count while `diagnosticsScope` is not set, each for its own scope. The default stays `openFiles`.
- Opening a file of a project that is not loaded (outside a solution filter, unloaded by the host) no longer loads that project: the server's on-demand loading is off, as in Microsoft's C# extension. Setting `loadProjectsOnDemand` (Microsoft's `dotnet.projects.loadOnDemand` counts too); on by itself with `loadMode` `openProjects`.
- Loose C# files with top-level statements get no semantic errors when it is unclear they are a program, as with Microsoft's defaults (`dotnet.projects.enableFileBasedProgramsWhenAmbiguous` counts).
- API `openSolution` takes a solution filter (.slnf); `status.solution` is the filter.
- API `status.restoring`: the files the server restores by itself (a project never restored), while it does.
- One "C# Tests (Language Server)" output channel, not a new one per server start.
- Step into .NET and NuGet code with Just My Code off (SharpDbg): symbols from Microsoft's and nuget.org's symbol servers (and your own, `debug.symbolOptions.*`, Microsoft's `csharp.debug.symbolOptions.*` count too), the real source through Source Link, checked against the symbols' checksum, or embedded; decompiled code without symbols or network. Setting `debug.justMyCode` (Microsoft's `csharp.debug.justMyCode` counts). SharpDbg build p2 (patch 0002, offered upstream).
- Programs started in a terminal keep `justMyCode` and `symbolOptions` of their launch configuration.
