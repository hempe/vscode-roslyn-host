# C# Language Server (Roslyn + netcoredbg)

A small VS Code extension that runs the Roslyn C# language server (with Razor) and the netcoredbg
debugger, and gives other extensions an API to drive them. A Solution Explorer extension depends on
it, tells it which solution to load, and gets IntelliSense, diagnostics, Razor and debugging without
bundling a server of its own. Two such extensions installed side by side then share one server.

Draft: not published, working name, publisher `placeholder`.

## Credit

The language server client, the Razor cohosting, the downloads and the netcoredbg adapter are
jomblebee's code from [C# Solution Explorer](https://github.com/Jomblebee/csharp-solution-explorer)
(MIT, copyright jomblebee, see [LICENSE](LICENSE)), extracted with its history. Our changes to his
files are small and listed in [UPSTREAM-PATCHES.md](UPSTREAM-PATCHES.md), so they can go back to him.

## Plays well with others

It stays off, with no server, no formatter and none of the commands the C# extensions also register,
while one of these is enabled:

- Microsoft's C# extension (`ms-dotnettools.csharp`)
- the Open VSX C# extension (`muhammad-sammy.csharp`)
- jomblebee's C# Solution Explorer (`jomblebee.jomblebee-csharp-solution-explorer`), which still
  bundles its own copy of this server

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
