# The debugger checklist over DAP

`npm run test:dap` runs every check against every debugger the extension can use, the way a user
gets it: through the extension's proxy (`src/debug/netcoredbgProxy.ts`, with the debugger's
features), with VS Code's request shapes, and `runInTerminal` answered as VS Code answers it (only
the terminal shell's process id). No VS Code is started. It needs the .NET SDK with the 10 and 11
runtimes (and ASP.NET Core's).

Checks: launch to a line breakpoint; conditional breakpoints, hit counts (`3`, `>= 3`, `% 4`),
logpoints, function breakpoints; step in, over, out, over `await`; locals, `Nullable<T>` members,
string members, statics, `[DebuggerDisplay]`, `[DebuggerTypeProxy]`, collections, dates, lambdas and
LINQ in Watch, Set Value, thread names; exception filters (all, user-unhandled, a type as condition,
an unhandled exception) with the message; Set Next Statement; `console: integratedTerminal`;
attach, pause and disconnect; breakpoints in a `.cshtml` page and a `.razor` component; Step Into
with Just My Code off into `List<T>.Add` (symbols from msdl.microsoft.com) and into Newtonsoft.Json
(symbols from symbols.nuget.org), each with its source through Source Link, checked against the
symbols' checksum; a symbol server that never answers (decompiled code, no hang); Just My Code on
(no symbol server asked). The apps are in `fixture/` (their lines are found by `// L:<name>` markers).

The symbol checks need the network (msdl.microsoft.com, symbols.nuget.org, raw.githubusercontent.com)
and Microsoft's build of the runtime the program runs on: a distribution's source-built runtime has
no symbols on Microsoft's server, so put Microsoft's .NET in `CSLS_DAP_DOTNET_NET10_0` and
`CSLS_DAP_DOTNET_NET11_0` on such a machine. SharpDbg keeps its decompiled assemblies under the
user's local application data folder (`~/.local/share/Temp/SharpIdeSymbolCache`); run the suite with
an isolated `HOME` if that matters.

A check a debugger cannot pass is listed in `KNOWN_GAPS` in `debuggers.dap.ts`, with the reason: it
counts as an expected failure. When a listed check passes, the run fails, so the list stays true.
The run ends with a table of the results (also `$CSLS_DAP_WORK/results.md` and `results.json`).

| Variable | What |
| --- | --- |
| `CSLS_DAP_ADAPTERS` | `netcoredbg,sharpdbg` (default both) |
| `CSLS_DAP_FRAMEWORKS` | `net10.0,net11.0` (default both) |
| `CSLS_DAP_WORK` | work folder: the fixture's copy and build, the downloaded debuggers, the results (default `$TMPDIR/csls-dap`) |
| `CSLS_DAP_DOTNET_NET11_0` (and so on) | a .NET folder the programs of that framework run with (first on `PATH`, `DOTNET_ROOT`) |
| `CSLS_DAP_NETCOREDBG` | a netcoredbg executable instead of the pinned release |
| `CSLS_DAP_SHARPDBG` | a `SharpDbg.Cli.dll` instead of our build |

SharpDbg comes from `artifacts/sharpdbg-<version>.zip` when `scripts/build-sharpdbg.ts` made it (it
must match the pin), else from the pinned release asset. It runs on the .NET 11+ runtime the
extension would find.

On a machine whose .NET 11 runtime is a distribution's source-built one, neither debugger stops in a
net11.0 program: put Microsoft's runtime in `CSLS_DAP_DOTNET_NET11_0` (AGENTS.md, "Running the
tests").
