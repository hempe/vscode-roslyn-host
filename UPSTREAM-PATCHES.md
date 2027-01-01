# Patches for upstream (Jomblebee/csharp-solution-explorer)

Commits on our branches that touch his files, marked `Seam:` or `Fix:`. His paths are kept, so
`git format-patch <commit>^..<commit>` applies to his repo. New files they add come with them.

## Branch `acquisition` (downloads and runtime)

| Commit | What | His files |
| --- | --- | --- |
| Fix: downloads check a pinned SHA-512 and size, time out when stalled, can be cancelled, and never leave a partial file | `downloadFile` takes `{ signal, stallTimeoutMs, expected }`; named errors | `src/shared/httpDownload.ts` |
| Fix: pinned SHA-512 per version and platform, cancellable downloads, fallback feed per download, atomic install, pruning that spares other windows' versions | pin table and script, download path moved to vscode-free modules, leases and lock for pruning | `src/shared/versionedCache.ts`, `src/languageServer/roslynDownloader.ts`, `src/debug/netcoredbgDownloader.ts` (new: `src/shared/{downloadPins,cacheLease,versionedInstall}.ts`, `src/languageServer/roslynAcquire.ts`, `src/debug/netcoredbgAcquire.ts`, `scripts/update-download-pins.ts`) |
| Seam: the server launch takes the dotnet muxer and DOTNET_ROOT the runtime check found | optional `dotnetPath` / `runtimeEnv` on `ResolvedServer` | `src/languageServer/roslynServer.ts`, `src/languageServer/roslynClient.ts` |
| Fix: check for a .NET 10+ runtime before the download, and say what failed: runtime, download or start | runtime finder, failure messages, lease on the running version | `src/languageServer/languageServerController.ts` (new: `dotnetRuntime.ts`, `startFailure.ts`) |
| Fix: the runtime check names the version the host picks | | (new file only) |
| Fix: the debugger holds a lease on its cached version and reports a failed download in its status | | `src/debug/netcoredbgAdapter.ts` |
| Fix: the pin comments say to run the pin script | doc comments | `src/languageServer/roslynPackage.ts`, `src/debug/netcoredbgPackage.ts` |

Not his: `src/extension.ts` (registers the factory as a disposable), the test helpers under
`test/support/`.

On his side the messages name his `csharpSolutionExplorer.*` settings; here they come from
`src/identity.ts` (the merge of `coexistence` moved the two literals in `roslynAcquire.ts` and
`netcoredbgAcquire.ts` to it).

## Branch `server-extensions` (extension assemblies, small gaps)

| Commit | What | His files |
| --- | --- | --- |
| 093981e | Fix: the server is started with `--telemetryLevel off` (its default is `all`) | `src/languageServer/roslynServer.ts` |
| 0c866f7 | Seam: the launch takes extension assemblies (`--extension`) and a hook that sees every request's params; `status.serverExtensions`; `followServerExtensions()` | `roslynServer.ts`, `roslynClient.ts`, `languageServerController.ts`, `activate.ts`, `serverState.ts` |
| 666caeb | Fix: a setting for each of the server's 13 inlay hint options (Microsoft's names read too); Razor's filter follows them | `serverConfiguration.ts`, `roslynClient.ts` (settings in `package.json`: his namespace on his side) |
| 902ff0a | Fix: a start leaves the phase `stopped` at once | `languageServerController.ts` |
| bb3d24f | Fix: a compressed download is checked by its unpacked bytes | `src/shared/httpDownload.ts` |
| caf901b | Fix: Install .NET Runtime when no .NET 10+ is found (dotnet-install at a pinned commit, SHA-512 checked) | `dotnetRuntime.ts`, `startFailure.ts`, `languageServerController.ts`, `src/shared/downloadPins.ts`, `scripts/update-download-pins.ts` (new: `runtimeInstall.ts`) |

Not his: `src/host/serverExtensions.ts`, the API member `addServerExtensions`, and
`src/languageServer/{sourceGenerators,projectContext,projectContextPicker}.ts` (new files he could
take as they are, with his ids in `identity.ts`).

## Branch `api-gaps` (what jomblebee's switch to this extension found)

| Commit | What | His files |
| --- | --- | --- |
| 97ebe59 | Seam: the debugger's output channel name in `identity.ts` (`DEBUGGER_OUTPUT_CHANNEL`, his value "C# Debugger"); the start-failure message names it | `src/debug/netcoredbgPackage.ts` (and `src/identity.ts`) |

Not his: the API members `closeSolution` and `copySettings`, `registerHost`'s `opensWorkspace`
(`src/host/`, the stand-in `activeSolution.ts`), `launchProblem` in `src/debug/debuggers.ts`, and
`api/`.

## Branch `windows-tests` (tests on Windows)

| Commit | What | His files |
| --- | --- | --- |
| Fix: path tests expect native paths, so they pass on Windows | expected values built with `path.join` / `path.resolve` instead of POSIX literals; code unchanged | `test/solutionExplorer/parsers/launchSettingsReader.test.ts`, `test/debug/debugConfig.test.ts` |

## Skeleton and branch `coexistence` (ids, coexistence, API seams)

In this order (later ones need `identity.ts` from eb7bead):

| Commit | What | Why he would want it |
| --- | --- | --- |
| b7f3ee8 | Seam: `activateLanguageServer` returns the controller; the controller exposes its client | Lets other code reach the running client |
| 1b69fc1 | Seam: the extension id the formatter drift guard checks | One constant instead of a literal |
| 0db9d3b | Seam: the formatter test fixture derives publisher and name from `EXTENSION_ID` | Same |
| eb7bead | Seam: every id (settings, commands, view, context keys, debug type, client id) in `src/identity.ts`, with his values | One file to change for another identity; no behaviour change |
| a584fe8 | Fix: stays off for `muhammad-sammy.csharp` too; `roslyn.client.*` and `dotnet.test.run` registered only while the server runs | With the Open VSX C# extension two Roslyn servers ran; the commands clashed with both C# extensions |
| e0b11af | Seam: the stand-in formatter only when the manifest claims the default formatter (`CLAIMS_DEFAULT_FORMATTER`) | No change for him (true) |
| 95afa45 | Seam: tests read the setting section from `identity.ts` | Follows eb7bead |
| ecc3043 | Seam: `NetcoredbgDescriptorFactory.acquireAdapter()` | Get the debugger without a session (download ahead of F5) |
| 98d583c | Seam: the status view's rows in `languageServerStatusRows.ts` (pure) | Unit-testable |

Not for him: the commits marked `Skeleton:`, `Identity:`, `API`, and everything under `src/host/`,
`src/api.ts`, `src/extension.ts`, `src/debug/debuggers.ts`, `src/debug/netcoredbgDebugger.ts` and
the stand-ins under `src/solutionExplorer/` (his real versions live in his repository).

## Branch `windows-server` (Windows: documents the server matches)

| Commit | What | His files |
| --- | --- | --- |
| 33aecc5 | Fix: file URIs to the server write a Windows drive letter's colon as `:` (`file:///c:/…`); `c%3A` made System.Uri read a folder, so every open document was a miscellaneous file (no semantic diagnostics, no completion from other files, no project contexts). The handshake's solution/project URIs and the Razor locations use the same conversion | `src/languageServer/protocolUri.ts`, `src/languageServer/roslynClient.ts`, `src/languageServer/razor/razorEndpoints.ts` |

## Branch `sharpdbg` (SharpDbg as the debugger)

| Commit | What | His files |
| --- | --- | --- |
| d2c3dca | Seam: the proxy takes the adapter's features (`AdapterFeatures`: emulated logpoints and hit counts, readable values, the start-failure message; netcoredbg's by default), the descriptor factory another engine (`DebugEngine`) | `src/debug/netcoredbgProxy.ts`, `src/debug/netcoredbgAdapter.ts` |
| b6c5242 | Seam: `AdapterFeatures.configurationDoneFailureIsSlowStart`: only netcoredbg's failing `configurationDone` means "slower than five seconds"; another adapter's message is shown as it is (the program left behind is ended either way) | `src/debug/netcoredbgProxy.ts` |
| 5c4d8bf | Seam: `DebuggerStatus.name` | `src/debug/debugState.ts` |
| d163c36 | Fix: SharpDbg's placeholder `<No Name>` gets the Linux thread name like netcoredbg's `<No name>` | `src/debug/threadNames.ts` |

## Branch `symbols` (stepping into .NET and NuGet code)

| Commit | What | His files |
| --- | --- | --- |
| 2ce6d6b | Seam: `AdapterFeatures.launchArguments`: the adapter's features may fill in the arguments of `launch` and `attach` (the settings' `justMyCode`, `symbolOptions`) | `src/debug/netcoredbgProxy.ts` |
| e48e12e | Fix: the external-terminal flow's attach keeps `justMyCode` and `symbolOptions` of the launch (it kept only `processId` and `program`) | `src/debug/netcoredbgProxy.ts` |

Not his: `src/debug/debuggerDefaults.ts`, `src/debug/debuggerSettings.ts`, the settings
`debug.justMyCode` and `debug.symbolOptions.*` (his namespace on his side), the wiring in
`netcoredbgDebugger.ts` and `sharpDbgDebugger.ts`.

Not his: `src/debug/sharpDbg*.ts`, `debuggerChoice.ts`, `debuggerSwitch.ts`, the wiring in
`src/extension.ts`, `scripts/build-sharpdbg.ts`, `test/dap/`.

### SharpDbg (MattParkerDev/SharpDbg): the patches our build applies

`scripts/sharpdbg/patches`, applied in name order on `SHARPDBG_COMMIT`. **Not posted**; each goes
up as a pull request with its test, once it is ready.

| Patch | What | Proof |
| --- | --- | --- |
| `0001-Find-the-runInTerminal-debuggee-by-a-startup-diagnos.patch` | `console: integratedTerminal` in VS Code: VS Code answers `runInTerminal` with only the shell's process id (microsoft/vscode#61640), so SharpDbg refused the launch and the program waited in the terminal, suspended. The debugger now gives the program a diagnostic port of its own (`DOTNET_DiagnosticPorts=<port>,connect,suspend`), the runtime names its process there, and the debugger attaches and resumes it. From the SharpDbg probe (agent `sharpdbg`, 2027-01-01) | its test `LaunchTests.IntegratedTerminal_ClientReportsOnlyTheShellProcessId_StopsAtEntry`; here the DAP check "runInTerminal (integratedTerminal)" (VS Code's answer) and the e2e step "F5 in the integrated terminal stops at a breakpoint (sharpdbg)" |
| `0002-Step-into-framework-and-NuGet-code-symbol-servers-and-sources.patch` | Step into .NET and NuGet code with Just My Code off: the launch/attach option `symbolOptions` (vsdbg's names) downloads a module's portable PDB from symbol servers (SSQP, with the PE's checksums; Microsoft's and nuget.org's on request, a cache, a module filter) when a stop needs its source; a stop waits while the download makes progress, then decompiles as before. Documents not on disk get a `sourceReference`: the `source` request answers with the PDB's embedded text or the Source Link download, checked against the document's checksum (CRLF variant too). Branch `pr/symbol-servers` in the agent `symbols`' clone; issue and PR texts drafted (not posted) | its tests `SymbolStoreTests` (local server) and `SymbolServerStepTests` (step into `List<T>.Add` with msdl.microsoft.com and GitHub; a server that never answers; Just My Code on); here the DAP checks "step into framework code (Just My Code off): symbols and Source Link", "step into a NuGet package: nuget.org symbols and Source Link", "symbol server silent: decompiled, no hang", "Just My Code on: no symbol search" |

## Branch `gaps2` (what Shinobi .NET Studio's host-only run found)

| Commit | What | His files |
| --- | --- | --- |
| 95f1870 | Fix: Microsoft's `dotnet.backgroundAnalysis.analyzerDiagnosticsScope` / `.compilerDiagnosticsScope` count (each for its own scope) while ours is not set; `projects.dotnet_load_on_demand` answered off (the server's default is on: opening a file of a project left out of the solution loaded it), on in `loadMode` `openProjects`; `..._when_ambiguous` answered with Microsoft's default | `src/languageServer/serverConfiguration.ts` (the setting `loadProjectsOnDemand` in `package.json`: his namespace on his side) |
| 1e1b2de | Fix: one "C# Tests (Language Server)" output channel, not one per server start (new: `createdOnce.ts`) | `src/languageServer/runTests.ts`, `roslynClient.ts`, `languageServerController.ts` |
| fca1ca5 | Seam: `ServerStatus.restoring`; `ClientExtras.onWorkDoneProgress` from the client's `handleWorkDoneProgress` middleware | `src/languageServer/serverState.ts`, `roslynClient.ts` |
| fd37b7b | Seam: the controller feeds each client's progress to the restore follower (new: `restoreProgress.ts`, which imports `src/host/hostWorkspace.ts`: his version would read his solution model) | `src/languageServer/languageServerController.ts` |

Not for him: `.slnf` in `openSolution` and `projectsInSolution` (`src/host/`), the API's `status.restoring`.

## Problems in tools under us (not posted)

Found while working here. Nothing is posted anywhere; each needs a fix and proof before it goes up.

### netcoredbg 3.2.0 crashes on a source-built .NET 11 runtime

**Not posted; needs a fix + proof before it goes up.** Found on branch `blazor-wasm` (2027-01-01).

- **What:** netcoredbg 3.2.0-1092 (linux-x64, the pinned release) dies with SIGSEGV as soon as it
  runs any net11.0 program on the distro's source-built .NET 11 runtime (Manjaro's `dotnet-runtime`
  11.0.1 in `/usr/share/dotnet`). The program is left behind, suspended, and has to be killed by hand.
  A Blazor Web App's server (net11.0) under `csharpLanguageServer.dotnet` fails that way: the
  session ends at once.
- **Not with Microsoft's runtime:** the same netcoredbg with Microsoft's .NET 11.0.1 (dotnet-install,
  `--channel 11.0`) runs the same program to its end, and the e2e `blazor` scenario passes for the
  net11.0 Web App. net10.0 programs run fine on the distro's runtime too.
- **Repro** (console app, nothing else):
  ```bash
  dotnet new console -n C11 -o C11 -f net11.0 && dotnet build C11
  (printf 'run\n'; sleep 6; printf 'quit\n') | timeout 20 \
    <globalStorage>/netcoredbg/3.2.0-1092/linux-x64/netcoredbg --interpreter=cli -- dotnet C11/bin/Debug/net11.0/C11.dll
  # source-built runtime: "the monitored command dumped core", exit 139, C11.dll left running
  # Microsoft's runtime (PATH/DOTNET_ROOT on a dotnet-install folder): "stopped, reason: exited, exit-code: 0"
  ```
- **Suspected cause (unconfirmed):** the source-built runtime's debugging pieces (libmscordbi /
  libdbgshim interface, or a build flag) differ from what netcoredbg's bundled dbgshim expects.
  Whose bug it is (netcoredbg, the distro's package, or dotnet/source-build) is still open.
- **Our workaround:** none in the code. The e2e notes in AGENTS.md say to put Microsoft's .NET first on
  `PATH` on such a machine.
