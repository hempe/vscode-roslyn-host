// Runs the checks in test/e2e/suite in a real VS Code, once per scenario, each with its own profile,
// extensions folder and copy of the fixture under CSLS_WORK. `npm run test:integration` runs it.
// On Linux it needs a display of its own: test/e2e/run.sh starts an Xvfb one (CI uses xvfb-run); it
// refuses to run without DISPLAY, or with the desktop's :0. Windows and macOS run it directly.
//
// Environment:
//   CSLS_WORK            work folder (default: a fresh folder under $TMPDIR)
//   CSLS_SCENARIOS       comma-separated subset of: own, ms, fork, gone (default: all; gone needs fork)
//   VSCODE_EXECUTABLE    the VS Code binary (default: downloaded by @vscode/test-electron into CSLS_CACHE)
//   CSLS_CACHE           kept between runs: the downloaded language server and debugger, VS Code (default: $CSLS_WORK/../cache)
//   CSLS_MS_EXTENSIONS   folder with ms-dotnettools.csharp-* and ms-dotnettools.vscode-dotnet-runtime-* (the "ms" scenario);
//                        unset: fetched from the Marketplace into CSLS_CACHE (no account needed)
//   CSLS_SERVER_EXTENSION a server extension assembly (Shinobi .NET Studio's Shinobi.Refactorings.dll for Roslyn
//                        5.13+) for the "own" scenario's server extension steps; unset: those steps are not run
//   CSLS_FORK_EXTENSIONS folder with muhammad-sammy.csharp-* and ms-dotnettools.vscode-dotnet-runtime-* (the "fork" scenario);
//                        unset: fetched from Open VSX (the runtime from the Marketplace) into CSLS_CACHE
// Prints one line per step and writes $CSLS_WORK/summary.json. Exit code 0 only when every step passed.

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { downloadAndUnzipVSCode, runTests } from "@vscode/test-electron";
import { fetchExtension } from "./fetchExtension.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");
const SERVER_ID = "placeholder.csharp-language-server";

if (process.platform === "linux" && (!process.env.DISPLAY || /^:0(\.0)?$/.test(process.env.DISPLAY))) {
  console.error("DISPLAY must be an Xvfb display of your own (test/e2e/run.sh starts one); refusing to open windows on the desktop.");
  process.exit(2);
}
delete process.env.WAYLAND_DISPLAY;

const requestedWork = process.env.CSLS_WORK ? path.resolve(process.env.CSLS_WORK) : mkdtempSync(path.join(process.env.TMPDIR ?? os.tmpdir(), "csls-e2e-"));
mkdirSync(requestedWork, { recursive: true });
// The long form of the path. Windows runners have TEMP as an 8.3 short name (C:\Users\RUNNER~1\...),
// which .NET expands (Path.GetFullPath): the server's documents and the PDB's sources would be under
// C:\Users\runneradmin\... while VS Code keeps RUNNER~1, and no file or breakpoint would match. A user's
// folder, opened in VS Code, has its long form.
const work = realpathSync.native(requestedWork);
const cache = process.env.CSLS_CACHE ?? path.join(path.dirname(work), "cache");
mkdirSync(cache, { recursive: true });
const scenarios = (process.env.CSLS_SCENARIOS ?? "own,ms,fork,gone").split(",").map((s) => s.trim()).filter(Boolean);

// Tests never touch the user's own dotnet/NuGet state.
const home = path.join(work, "home");
mkdirSync(home, { recursive: true });
Object.assign(process.env, {
  HOME: home,
  DOTNET_CLI_HOME: home,
  NUGET_PACKAGES: path.join(work, "nuget"),
  DOTNET_CLI_TELEMETRY_OPTOUT: "1",
  DOTNET_NOLOGO: "1",
  DOTNET_SKIP_FIRST_TIME_EXPERIENCE: "1",
  DBUS_SESSION_BUS_ADDRESS: "disabled:",
  BROWSER: "true",
});

console.log(`work folder: ${work}`);

// 1. Build the extension, the consumer and the suite.
execFileSync("node", ["esbuild.mjs"], { cwd: root, stdio: "inherit" });
await build({
  entryPoints: [path.join(root, "test/api-consumer/src/extension.ts")],
  bundle: true, format: "cjs", platform: "node", target: "node20", external: ["vscode"],
  outfile: path.join(root, "test/api-consumer/dist/extension.js"), logLevel: "warning",
});
await build({
  entryPoints: [path.join(here, "suite/index.ts")],
  bundle: true, format: "cjs", platform: "node", target: "node20", external: ["vscode"],
  outfile: path.join(here, "dist/suite.js"), logLevel: "warning",
});

// 2. VS Code.
const vscodeExecutablePath = process.env.VSCODE_EXECUTABLE ?? (await downloadAndUnzipVSCode({ cachePath: path.join(cache, "vscode") }));

const summary = [];
let allOk = true;

for (const scenario of scenarios) {
  const started = Date.now();
  const outcome = await runScenario(scenario).catch((err) => ({ scenario, ok: false, error: String(err?.stack ?? err), results: [] }));
  outcome.seconds = Math.round((Date.now() - started) / 1000);
  summary.push(outcome);
  allOk &&= outcome.ok;
  console.log(`\n== ${scenario}: ${outcome.ok ? "PASS" : "FAIL"} (${outcome.seconds} s)`);
  for (const r of outcome.results) {
    console.log(`  ${r.ok ? "ok  " : "FAIL"} ${r.name} (${Math.round(r.ms / 100) / 10} s)${r.note ? ` — ${r.note}` : ""}`);
    if (!r.ok) {console.log(`       ${String(r.error).split("\n").slice(0, 3).join("\n       ")}`);}
  }
  if (outcome.error) {console.log(`  ${outcome.error}`);}
  if (!outcome.ok) {printLogTails(path.join(work, scenario === "gone" ? "fork" : scenario, "user-data", "logs"));}
  for (const clash of outcome.clashes ?? []) {console.log(`  FAIL command clash in the extension host log: ${clash}`);}
  writeFileSync(path.join(work, "summary.json"), JSON.stringify(summary, null, 2));
}
process.exit(allOk ? 0 : 1);

async function runScenario(scenario) {
  const dir = path.join(work, scenario);
  const profileOf = (name) => path.join(work, name, "user-data");
  const extensionsOf = (name) => path.join(work, name, "extensions");
  // "gone" reuses the fork run's profile and extensions folder, without the fork.
  const userData = scenario === "gone" ? profileOf("fork") : profileOf(scenario);
  const extensionsDir = scenario === "gone" ? extensionsOf("fork") : extensionsOf(scenario);
  mkdirSync(dir, { recursive: true });
  mkdirSync(extensionsDir, { recursive: true });

  let conflictId;
  if (scenario === "ms" || scenario === "fork") {
    conflictId = scenario === "ms" ? "ms-dotnettools.csharp" : "muhammad-sammy.csharp";
    const source = (scenario === "ms" ? process.env.CSLS_MS_EXTENSIONS : process.env.CSLS_FORK_EXTENSIONS) ?? (await fetchConflicting(conflictId));
    if (!existsSync(source)) {throw new Error(`${source} does not exist`);}
    for (const name of readdirSync(source)) {
      if (name.startsWith(`${conflictId}-`) || name.startsWith("ms-dotnettools.vscode-dotnet-runtime-")) {
        cpSync(path.join(source, name), path.join(extensionsDir, name), { recursive: true });
      }
    }
  }
  if (conflictId) {writeExtensionsList(extensionsDir);}
  if (scenario === "gone") {
    for (const name of readdirSync(extensionsDir)) {
      if (name.startsWith("muhammad-sammy.csharp-")) {rmSync(path.join(extensionsDir, name), { recursive: true, force: true });}
    }
    // VS Code's list of installed extensions; without the entry it does not look for the folder.
    const list = path.join(extensionsDir, "extensions.json");
    if (existsSync(list)) {
      const entries = JSON.parse(readFileSync(list, "utf8")).filter((e) => e.identifier?.id !== "muhammad-sammy.csharp");
      writeFileSync(list, JSON.stringify(entries));
    }
  }

  // The fixture, built (App only: Web stays unrestored so the server asks the host to restore it).
  const workspace = path.join(dir, "ws");
  if (!existsSync(workspace)) {
    cpSync(path.join(here, "fixture"), workspace, { recursive: true });
    execFileSync("dotnet", ["build", path.join(workspace, "App", "App.csproj"), "-v", "q", "-nologo"], { stdio: "inherit" });
  }

  // Settings of the profile, and the downloaded server and debugger from an earlier run.
  const settingsDir = path.join(userData, "User");
  mkdirSync(settingsDir, { recursive: true });
  writeFileSync(path.join(settingsDir, "settings.json"), JSON.stringify({
    "workbench.startupEditor": "none",
    "extensions.autoUpdate": false,
    "extensions.autoCheckUpdates": false,
    "telemetry.telemetryLevel": "off",
    "security.workspace.trust.enabled": false,
    "update.mode": "none",
    "git.enabled": false,
  }, null, 2));
  const storage = path.join(settingsDir, "globalStorage", SERVER_ID);
  const cachedStorage = path.join(cache, "globalStorage");
  if (existsSync(cachedStorage) && !existsSync(storage)) {cpSync(cachedStorage, storage, { recursive: true });}

  const results = path.join(dir, "results.json");
  rmSync(results, { force: true });
  let runError;
  try {
    await runTests({
      vscodeExecutablePath,
      extensionDevelopmentPath: [root, path.join(root, "test/api-consumer")],
      extensionTestsPath: path.join(here, "dist/suite.js"),
      launchArgs: [workspace, `--user-data-dir=${userData}`, `--extensions-dir=${extensionsDir}`, "--disable-workspace-trust", "--skip-welcome", "--skip-release-notes", "--disable-telemetry"],
      extensionTestsEnv: {
        CSLS_SCENARIO: scenario === "ms" || scenario === "fork" ? "conflict" : scenario,
        CSLS_CONFLICT_ID: conflictId ?? "",
        CSLS_WORKSPACE: workspace,
        CSLS_RESULTS: results,
        CSLS_SERVER_EXTENSION: process.env.CSLS_SERVER_EXTENSION ?? "",
        CSLS_USER_SETTINGS: path.join(settingsDir, "settings.json"),
      },
    });
  } catch (err) {
    runError = String(err);
  }

  if (scenario === "own" && existsSync(storage) && !existsSync(cachedStorage)) {cpSync(storage, cachedStorage, { recursive: true });}

  const clashes = findClashes(path.join(userData, "logs"));
  const parsed = existsSync(results) ? JSON.parse(readFileSync(results, "utf8")) : { results: [] };
  const ok = !runError && clashes.length === 0 && parsed.results.length > 0 && parsed.results.every((r) => r.ok);
  return { scenario, ok, results: parsed.results, clashes, ...(runError && !parsed.results.some((r) => !r.ok) ? { error: runError } : {}) };
}

/** Fetches the conflicting extension and the .NET runtime extension it depends on; the folder holding both. */
async function fetchConflicting(id) {
  const folder = path.join(cache, "extensions");
  await fetchExtension(id, id === "ms-dotnettools.csharp" ? "marketplace" : "openvsx", folder);
  await fetchExtension("ms-dotnettools.vscode-dotnet-runtime", "marketplace", folder);
  return folder;
}

/** VS Code's list of installed extensions (extensions.json) for the folders copied in. */
function writeExtensionsList(extensionsDir) {
  const entries = readdirSync(extensionsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(path.join(extensionsDir, e.name, "package.json")))
    .map((e) => {
      const manifest = JSON.parse(readFileSync(path.join(extensionsDir, e.name, "package.json"), "utf8"));
      const location = path.join(extensionsDir, e.name);
      return {
        identifier: { id: `${manifest.publisher}.${manifest.name}`.toLowerCase() },
        version: manifest.version,
        location: { $mid: 1, path: decodeURIComponent(pathToFileURL(location).pathname), scheme: "file" },
        relativeLocation: e.name,
        metadata: { installedTimestamp: Date.now(), ...(e.name.endsWith("-linux-x64") ? { targetPlatform: "linux-x64" } : {}) },
      };
    });
  writeFileSync(path.join(extensionsDir, "extensions.json"), JSON.stringify(entries));
}

/** "command 'x' already exists" in the extension host logs: two extensions registered one command. */
function findClashes(logs) {
  const found = new Set();
  const walk = (dir) => {
    if (!existsSync(dir)) {return;}
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {walk(full);}
      else if (entry.name.endsWith(".log")) {
        for (const m of readFileSync(full, "utf8").matchAll(/command '([^']+)' already exists/g)) {found.add(m[1]);}
      }
    }
  };
  walk(logs);
  return [...found];
}

/**
 * The end of this extension's logs (its output channels and the server's own log), so a failed run in
 * CI shows what the server said; the whole folders stay in the work folder (CI keeps them as an artifact).
 */
function printLogTails(logs) {
  const lines = 80;
  const walk = (dir) => {
    if (!existsSync(dir)) {return [];}
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      return entry.isDirectory() ? walk(full) : [full];
    });
  };
  const ours = walk(logs).filter((file) => file.endsWith(".log") && (file.includes(SERVER_ID) || /C# (Language Server|Debugger)/.test(path.basename(file))));
  for (const file of ours) {
    const text = readFileSync(file, "utf8").trimEnd().split(/\r?\n/);
    console.log(`\n  --- ${path.relative(logs, file)} (last ${Math.min(lines, text.length)} of ${text.length} lines)`);
    for (const line of text.slice(-lines)) {console.log(`  | ${line.slice(0, 400)}`);}
  }
}
