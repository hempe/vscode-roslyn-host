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

His setting and command ids are unchanged; the messages name `csharpSolutionExplorer.*` settings
as his do.

## Branch `windows-tests` (tests on Windows)

| Commit | What | His files |
| --- | --- | --- |
| Fix: path tests expect native paths, so they pass on Windows | expected values built with `path.join` / `path.resolve` instead of POSIX literals; code unchanged | `test/solutionExplorer/parsers/launchSettingsReader.test.ts`, `test/debug/debugConfig.test.ts` |
