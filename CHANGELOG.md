# Changelog

## 0.1.0 (unreleased)

- First version: the Roslyn language server and netcoredbg from jomblebee's C# Solution Explorer 0.25.1, as an extension of their own.
- API `addServerExtensions`, and `contributes.csharpExtensionLoadPaths` in other extensions' manifests: .NET assemblies loaded into the server (`--extension`); Razor still loads by itself.
- The server runs with `--telemetryLevel off`.
- A setting for each of the server's 13 inlay hint options, named like Microsoft's; Microsoft's names in your settings count too.
- Change Project Context… and a status item for files of multi-targeted projects.
- Rerun Source Generators.
- No .NET 10 runtime: Install .NET Runtime puts one into the extension's storage, for the server only.
- Debug type `csharpLanguageServer.blazorwasm` (API `blazorWasmDebugType`): Blazor WebAssembly apps, standalone or in a Blazor Web App, debugged in the browser through VS Code's JavaScript debugger and the debugging proxy from nuget.org (pinned per .NET major, .NET 8 to 11). No C# extension needed.
