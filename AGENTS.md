# Working on this repository as an agent

What this is: jomblebee's C# language server and netcoredbg debugger (MIT), extracted with their
history into an extension of their own. See [README.md](README.md).

## Quality bar

Ours, the same as in Shinobi .NET Studio: see its
[AGENTS.md](https://github.com/hempe/vscode-dot-studio/blob/2.0/AGENTS.md), "What done means" and
"How to work". In short:

- Tests first: a failing unit test for every behaviour, then the code.
- What a user sees gets a check in a real VS Code (test/e2e), on an Xvfb display of your own.
- Judge by exit codes. Wait for the thing, never a fixed sleep.
- Report what you could not verify (Windows and macOS, until CI runs there).

## His code and ours

His files keep their paths and names, so fixes can go back to him as patches:

- A change to one of his files is a small commit of its own, with a message starting `Seam:` (a
  refactor that lets us plug in) or `Fix:` (a bug fix he would want too).
- List each such commit in [UPSTREAM-PATCHES.md](UPSTREAM-PATCHES.md).
- Don't redesign his code for taste.
- Our files say `Ours` in their first comment: `src/api.ts`, `src/extension.ts`, `src/host/`, the
  stand-ins under `src/solutionExplorer/`, `src/debug/debuggers.ts`, `src/debug/netcoredbgDebugger.ts`,
  the SharpDbg files (`src/debug/sharpDbg*.ts`, `debuggerChoice.ts`, `debuggerSwitch.ts`,
  `scripts/build-sharpdbg.ts`, `scripts/sharpdbg/`), `test/manifest.test.ts`, `test/host/`,
  `test/api-consumer/`, `test/e2e/`, `test/dap/`.
- SharpDbg is upstream too (MattParkerDev/SharpDbg): a fix to it is a patch in
  `scripts/sharpdbg/patches` (bump `p<n>` in `SHARPDBG_VERSION`), listed in UPSTREAM-PATCHES.md, and
  offered to him with its test.
- The ids this extension shows VS Code live in `src/identity.ts`; `test/manifest.test.ts` compares
  them with package.json.
- Never rewrite history, and never touch the `main` branch or the `extracted-*` tags: they are the
  pure extraction, which his later work is merged into.

## Running the tests

The debugger checklist over DAP (`npm run test:dap`, no VS Code; test/dap/README.md):

```bash
CSLS_DAP_DOTNET_NET11_0=<Microsoft's .NET 11> npm run test:dap   # both debuggers, net10.0 and net11.0
```

```bash
npm ci
npx tsc --noEmit                      # typecheck
npm test                              # unit tests (node --test)
npx tsx --test test/host/api.test.ts  # one file
```

The checks in a real VS Code (`npm run test:integration`; needs the .NET SDK):

```bash
npm run test:integration                 # Windows, macOS; Linux under xvfb-run (as CI does)
CSLS_DISPLAY=:86 test/e2e/run.sh         # Linux on this machine: starts an Xvfb display of its own
```

- `VSCODE_EXECUTABLE` uses a VS Code you have; unset, @vscode/test-electron downloads one.
- The `ms` and `fork` scenarios fetch Microsoft's C# extension from the Marketplace and the Open VSX
  one from Open VSX (no account). `CSLS_MS_EXTENSIONS` / `CSLS_FORK_EXTENSIONS` point at local copies
  instead.
- Scenarios: `own` (no other C# extension), `ms` and `fork` (it stays off), `gone` (it comes back),
  `blazor` (Blazor WebAssembly apps from the templates, debugged in a browser). `CSLS_SCENARIOS=own`
  runs one.
- `blazor` makes its apps for `CSLS_BLAZOR_FRAMEWORKS` (default `net10.0,net11.0`; an SDK of the
  app's major is pinned when installed) and debugs in `CSLS_BROWSER` (a Chromium; unset: Chrome).
  The distro's source-built .NET 11 runtime crashes netcoredbg: on such a machine put Microsoft's
  .NET first on `PATH` (and `DOTNET_ROOT`).
- Each scenario gets its own profile, extensions folder, HOME, NuGet folder and fixture copy under
  `CSLS_WORK`. The downloaded server and debugger are kept in `CSLS_CACHE` for the next run.
- `run.sh` starts its own Xvfb display and refuses a taken one; `run.mjs` refuses `DISPLAY=:0`.
- `own` runs F5 with each debugger (`CSLS_DEBUGGERS`, default `sharpdbg,netcoredbg`). Until the
  release of the pinned SharpDbg build exists, give it the local build:
  `CSLS_SHARPDBG_ARCHIVE=artifacts/sharpdbg-<version>.zip` (from `scripts/build-sharpdbg.ts`).
- Results: one line per step, and `$CSLS_WORK/summary.json`. A failed scenario also prints the end
  of this extension's logs (its output channels, the server's log); all logs stay under
  `$CSLS_WORK/<scenario>/user-data/logs`, and CI keeps them as the artifact `e2e-logs-<os>`.
