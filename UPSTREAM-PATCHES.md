# Changes to jomblebee's files

Commits on top of the extraction (tag `extracted-035c147`) that touch his files. Each applies to his
repository as it is (`git format-patch -1 <sha>`, then `git am`), in this order: the paths are his.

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
`src/api.ts`, `src/extension.ts` and the stand-ins under `src/solutionExplorer/` (his real versions
live in his repository).
