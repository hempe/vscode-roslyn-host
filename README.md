# <display name>

The C# language server (Roslyn) and the .NET debugger (netcoredbg) for VS Code and other editors that use Open VSX, as one small extension that other extensions can depend on.

- **Language server:** IntelliSense, diagnostics, navigation, refactorings and formatting for C#, and Razor (`.razor`, `.cshtml`) in the same server.
- **Debugger:** netcoredbg, downloaded on first use.
- **Shared:** an extension that builds on it asks this one for the server instead of starting its own, so only one server runs.

The code comes from [C# Solution Explorer](https://github.com/Jomblebee/csharp-solution-explorer) by jomblebee (MIT), extracted with its history.

## Install

- VS Code Marketplace: `<marketplace link>`
- Open VSX: `<open vsx link>`

Needs a .NET SDK on the machine (`dotnet --version`).

## License

MIT, see [LICENSE](LICENSE). Third-party components: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
