// Runs inside a real VS Code (started by test/e2e/run.mjs through @vscode/test-electron). Drives the
// API consumer extension (test/api-consumer) and checks what a user of either extension would see.
// One scenario per VS Code start (CSLS_SCENARIO):
//   own       no other C# extension: the server runs, C#/Razor diagnostics, completion, requests,
//             code actions, formatting, F5 to a breakpoint with each debugger (SharpDbg, netcoredbg),
//             configuration and workspace switches
//   conflict  a C# extension with its own server is installed (CSLS_CONFLICT_ID): ours stays off
//   gone      the same profile after that extension was removed: ours runs again
//   blazor    Blazor WebAssembly apps made from the templates (CSLS_BLAZOR_APPS): F5 through the
//             Blazor debug type stops in a .razor component and in a .cs file in the browser, steps,
//             shows locals, and Stop ends the app, the proxy and the browser
// Results go to CSLS_RESULTS as JSON; a failed step fails the run.

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as net from "node:net";
import * as path from "node:path";
import * as vscode from "vscode";
import type { ConsumerExports } from "../../api-consumer/src/extension.js";
import { samePath } from "../../../src/host/apiImpl.js";
import { hasPaths, samePaths } from "../paths.js";

const CONSUMER = "placeholder-test.csharp-language-server-api-consumer";
const SERVER = "placeholder.csharp-language-server";
const CHANGE_PROJECT_CONTEXT = "csharpLanguageServer.changeProjectContext";
const RERUN_SOURCE_GENERATORS = "csharpLanguageServer.rerunSourceGenerators";
const CLIENT_COMMANDS = [
  "roslyn.client.nestedCodeAction",
  "roslyn.client.fixAllCodeAction",
  "roslyn.client.completionComplexEdit",
  "roslyn.client.peekReferences",
  "dotnet.test.run",
];

interface StepResult {
  name: string;
  ok: boolean;
  ms: number;
  error?: string;
  note?: string;
}

const results: StepResult[] = [];
let aborted = false;

async function step(name: string, run: () => Promise<string | void>, options: { critical?: boolean } = {}): Promise<void> {
  if (aborted) {
    results.push({ name, ok: false, ms: 0, error: "skipped: an earlier critical step failed" });
    return;
  }
  const started = Date.now();
  try {
    const note = await run();
    results.push({ name, ok: true, ms: Date.now() - started, ...(note ? { note } : {}) });
  } catch (err) {
    results.push({ name, ok: false, ms: Date.now() - started, error: err instanceof Error ? err.stack ?? err.message : String(err) });
    if (options.critical) {
      aborted = true;
    }
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

/** Polls `probe` until it returns a value (not undefined) or the deadline passes. */
async function waitFor<T>(what: string, ms: number, probe: () => Promise<T | undefined> | T | undefined): Promise<T> {
  const deadline = Date.now() + ms;
  let last: unknown;
  for (;;) {
    try {
      const value = await probe();
      if (value !== undefined) {
        return value;
      }
    } catch (err) {
      last = err;
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out after ${ms} ms waiting for ${what}${last ? ` (last error: ${String(last)})` : ""}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

function withTimeout<T>(promise: Thenable<T>, ms: number, what: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out after ${ms} ms: ${what}`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/** The profile's settings.json (CSLS_USER_SETTINGS). */
function userSettings(): Record<string, unknown> {
  return JSON.parse(readFileSync(process.env.CSLS_USER_SETTINGS!, "utf8")) as Record<string, unknown>;
}

/** Sets (or, with undefined, removes) a key in the profile's settings.json (CSLS_USER_SETTINGS). */
function setUserSetting(key: string, value: unknown): void {
  const file = process.env.CSLS_USER_SETTINGS!;
  const settings = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  if (value === undefined) {
    delete settings[key];
  } else {
    settings[key] = value;
  }
  writeFileSync(file, JSON.stringify(settings, null, 2));
}

/** The log files VS Code keeps of the "C# Tests (Language Server)" output channels made in this profile. */
function testsOutputChannels(): string[] {
  const logs = path.join(path.dirname(path.dirname(process.env.CSLS_USER_SETTINGS!)), "logs");
  return readdirSync(logs, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith("-C# Tests (Language Server).log"));
}

interface ProjectContext {
  _vs_label: string;
  _vs_is_miscellaneous?: boolean;
}

async function projectContexts(consumer: ConsumerExports, uri: vscode.Uri): Promise<ProjectContext[] | undefined> {
  const list = (await consumer.sendServerRequest("textDocument/_vs_getProjectContexts", { _vs_textDocument: { uri: uri.toString() } })) as
    | { _vs_projectContexts?: ProjectContext[] }
    | undefined;
  return list?._vs_projectContexts?.length ? list._vs_projectContexts : undefined;
}

const codeOf = (d: vscode.Diagnostic) => String(typeof d.code === "object" ? d.code.value : d.code);
const MIN = 60_000;

export async function run(): Promise<void> {
  const scenario = process.env.CSLS_SCENARIO ?? "own";
  const ws = process.env.CSLS_WORKSPACE!;
  const paths = {
    sln: path.join(ws, "Fixture.slnx"),
    app: path.join(ws, "App", "App.csproj"),
    web: path.join(ws, "Web", "Web.csproj"),
    program: path.join(ws, "App", "Program.cs"),
    razor: path.join(ws, "Web", "Components", "Counter.razor"),
    dll: path.join(ws, "App", "bin", "Debug", "net10.0", "App.dll"),
    shapes: path.join(ws, "App", "Shapes.cs"),
    shared: path.join(ws, "Multi", "Shared.cs"),
  };
  let consumer!: ConsumerExports;

  await step(
    "the consumer extension activates and gets API version 1 from its dependency",
    async () => {
      const extension = vscode.extensions.getExtension<ConsumerExports>(CONSUMER);
      assert(extension, `${CONSUMER} is not loaded`);
      consumer = await extension.activate();
      assert(consumer.apiVersion() === 1, "API version is not 1");
      consumer.registerHost();
    },
    { critical: true },
  );

  if (scenario === "own") {
    await own(consumer, paths);
  } else if (scenario === "conflict") {
    await conflict(consumer, paths, process.env.CSLS_CONFLICT_ID!);
  } else if (scenario === "blazor") {
    await blazor(consumer, JSON.parse(process.env.CSLS_BLAZOR_APPS ?? "[]") as BlazorApp[]);
  } else if (scenario === "gone") {
    await step("with the other C# extension gone, openSolution starts the server and loads the solution", async () => {
      await withTimeout(consumer.openSolution(paths.sln), 5 * MIN, "openSolution");
      const status = consumer.status();
      assert(status.phase === "running" && status.solution === paths.sln, `status: ${JSON.stringify(status)}`);
      assert(!status.conflictWith, "conflictWith is still set");
    });
  }

  writeFileSync(process.env.CSLS_RESULTS!, JSON.stringify({ scenario, results }, null, 2));
  const failed = results.filter((r) => !r.ok);
  if (failed.length > 0) {
    throw new Error(`${failed.length} step(s) failed: ${failed.map((f) => f.name).join("; ")}`);
  }
}

type Paths = Record<"sln" | "app" | "web" | "program" | "razor" | "dll" | "shapes" | "shared", string>;

/**
 * A server extension assembly (CSLS_SERVER_EXTENSION: Shinobi .NET Studio's Shinobi.Refactorings.dll
 * for Roslyn 5.13+) loaded through the API, and one of its refactorings offered as a code action and
 * applied through the server. The later steps (C# and Razor diagnostics) then run with it loaded.
 */
async function serverExtension(consumer: ConsumerExports, paths: Paths): Promise<void> {
  const assembly = process.env.CSLS_SERVER_EXTENSION;
  await step("addServerExtensions refuses a missing assembly and adds nothing", async () => {
    let message = "";
    await consumer.addServerExtensions([path.join(path.dirname(paths.sln), "Missing.dll")]).catch((err: unknown) => (message = String(err)));
    assert(/does not exist/.test(message), `addServerExtensions: ${message || "resolved"}`);
    assert(!consumer.status().serverExtensions, JSON.stringify(consumer.status().serverExtensions));
  });
  if (!assembly) {
    results.push({ name: "a server extension loads and its refactoring applies", ok: true, ms: 0, note: "not run: CSLS_SERVER_EXTENSION is unset" });
    return;
  }

  await step("addServerExtensions restarts the server once with the assembly, and Razor still loads", async () => {
    const before = consumer.phases.length;
    await withTimeout(consumer.addServerExtensions([assembly]), 5 * MIN, "addServerExtensions");
    const status = consumer.status();
    assert(status.phase === "running" && status.serverExtensions?.includes(assembly), JSON.stringify(status));
    const seen = consumer.phases.slice(before);
    const restarts = seen.filter((p, i) => p === "restarting" && seen[i - 1] !== "restarting").length;
    assert(restarts === 1, `restarts: ${restarts} (${seen.join(" > ")})`);
    assert(status.razor?.loaded === true, `razor: ${JSON.stringify(status.razor)}`);
    await consumer.waitForStatus((s) => s.phase === "running" && !s.activity, 5 * MIN, "the projects to load again");
    await withTimeout(consumer.addServerExtensions([assembly]), MIN, "addServerExtensions again");
    assert(consumer.phases.slice(before).filter((p) => p === "restarting").length === seen.filter((p) => p === "restarting").length, "the second add restarted the server");
    return `${seen.join(" > ")}; razor ${JSON.stringify(status.razor)}`;
  });

  await step("the extension's refactoring shows as a code action and applies through the server", async () => {
    consumer.enableMoveTypeNamespace(assembly, "App.Geometry");
    const shapes = await vscode.workspace.openTextDocument(paths.shapes);
    await vscode.window.showTextDocument(shapes);
    const line = shapes.getText().split("\n").findIndex((l) => l.includes("class Circle"));
    const at = new vscode.Position(line, shapes.lineAt(line).text.indexOf("Circle") + 1);
    const action = await waitFor("the Move Circle code action", 3 * MIN, async () => {
      const all = await vscode.commands.executeCommand<vscode.CodeAction[]>("vscode.executeCodeActionProvider", shapes.uri, new vscode.Range(at, at));
      return all.find((a) => a.title === "Move Circle to namespace App.Geometry");
    });
    assert(action.command, "the code action has no command");
    const applied = await vscode.commands.executeCommand<boolean>(action.command.command, ...(action.command.arguments ?? []));
    assert(applied === true, `applyEdit: ${String(applied)}`);
    const text = await waitFor("the new namespace in Shapes.cs", 30_000, () => (shapes.getText().includes("namespace App.Geometry") ? shapes.getText() : undefined));
    await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
    return text.split("\n").find((l) => l.startsWith("namespace"));
  });
}

async function own(consumer: ConsumerExports, paths: Paths): Promise<void> {
  await step(
    "openSolution downloads and starts the server and loads the solution",
    async () => {
      await withTimeout(consumer.openSolution(paths.sln), 10 * MIN, "openSolution");
      const status = consumer.status();
      assert(status.phase === "running", `phase ${status.phase}: ${status.detail ?? ""}`);
      assert(status.solution === paths.sln, `solution ${status.solution}`);
      // The consumer registered with opensWorkspace: the first load waited for its openSolution.
      assert(consumer.loads[0] === `solution ${paths.sln}`, `loaded before the solution: ${JSON.stringify(consumer.loads)}`);
      await consumer.waitForStatus((s) => s.phase === "running" && !s.activity, 5 * MIN, "the projects to load");
      return `server ${status.version}, razor ${JSON.stringify(consumer.status().razor)}`;
    },
    { critical: true },
  );

  await step("the server's own restore of the never-restored projects shows in status.restoring, and goes at the end", async () => {
    // Multi and Web were never restored: the server restores the solution by itself (one dotnet restore
    // instead of one per project) and says so only through its progress. It starts right after the
    // projects have loaded (the step before may have ended just before it).
    await waitFor("the solution in status.restoring", 2 * MIN, () =>
      consumer.restoring.some((files) => files.some((f) => samePath(f, paths.sln, process.platform))) ? true : undefined,
    );
    const status = await consumer.waitForStatus((s) => s.phase === "running" && s.restoring === undefined, 2 * MIN, "the restore to end");
    assert(!status.activity, `activity: ${status.activity}`);
    return JSON.stringify(consumer.restoring);
  });

  await step("a test run's output channel is made once (here by a Run Test without a document)", async () => {
    await vscode.commands.executeCommand("dotnet.test.run", {});
    const channels = await waitFor("the channel's log file", 30_000, () => (testsOutputChannels().length > 0 ? testsOutputChannels() : undefined));
    assert(channels.length === 1, channels.join(", "));
  });

  await serverExtension(consumer, paths);

  await step("the restore check asks the host's assetsFile hook once the projects are loaded", async () => {
    return waitFor("an assetsFile call", 2 * MIN, () => consumer.hostCalls.find((c) => c.startsWith("assetsFile ")));
  });

  await step("the client commands are registered while the server runs", async () => {
    const commands = new Set(await vscode.commands.getCommands(true));
    const missing = CLIENT_COMMANDS.filter((c) => !commands.has(c));
    assert(missing.length === 0, `missing: ${missing.join(", ")}`);
  });

  const program = await vscode.workspace.openTextDocument(paths.program);
  const greetingLine = program.getText().split("\n").findIndex((l) => l.includes("var greeting"));

  await step("C# diagnostics arrive for an edit in Program.cs", async () => {
    const editor = await vscode.window.showTextDocument(program);
    await editor.edit((b) => b.insert(new vscode.Position(greetingLine, 0), '        int broken = "text";\n        int unused = 1;\n'));
    const found = await waitFor("CS0029 in Program.cs", 3 * MIN, () =>
      vscode.languages.getDiagnostics(program.uri).find((d) => codeOf(d) === "CS0029"),
    );
    return `${codeOf(found)} line ${found.range.start.line + 1}: ${found.message}`;
  });

  await step("completion lists Greeter's members after 'Greeter.'", async () => {
    const line = program.lineAt(program.getText().split("\n").findIndex((l) => l.includes("Greeter.Greet(")));
    const position = new vscode.Position(line.lineNumber, line.text.indexOf("Greeter.") + "Greeter.".length);
    await waitFor("Greet in the completion list", 2 * MIN, async () => {
      const list = await vscode.commands.executeCommand<vscode.CompletionList>("vscode.executeCompletionItemProvider", program.uri, position, ".");
      return list.items.find((i) => (typeof i.label === "string" ? i.label : i.label.label) === "Greet");
    });
  });

  await step("sendServerRequest: workspace/symbol finds Greeter", async () => {
    const symbols = await waitFor("Greeter in workspace/symbol", 2 * MIN, async () => {
      const result = (await consumer.sendServerRequest("workspace/symbol", { query: "Greeter" })) as { name: string; location: { uri: string } }[] | null;
      return result?.some((s) => s.name === "Greeter") ? result : undefined;
    });
    return `${symbols.length} symbol(s)`;
  });

  await step("sendServerNotification reaches the server (it stays running)", async () => {
    await consumer.sendServerNotification("workspace/didChangeConfiguration", { settings: {} });
    assert(consumer.status().phase === "running", "server not running after the notification");
  });

  await step("applyCodeAction applies the server's 'Suppress in source' (as the Error List does)", async () => {
    const unused = program.getText().split("\n").findIndex((l) => l.includes("int unused"));
    const warning = await waitFor("CS0219 on the unused variable", 2 * MIN, () =>
      vscode.languages.getDiagnostics(program.uri).find((d) => codeOf(d) === "CS0219" && d.range.start.line === unused),
    );
    const actions = await waitFor("a nested 'Suppress or configure issues' action", MIN, async () => {
      const all = await vscode.commands.executeCommand<(vscode.CodeAction | vscode.Command)[]>(
        "vscode.executeCodeActionProvider",
        program.uri,
        warning.range,
      );
      const nested = all
        .map((a) => (typeof a.command === "object" ? a.command : (a as vscode.Command)))
        .filter((c) => c?.command === "roslyn.client.nestedCodeAction")
        .flatMap((c) => ((c.arguments?.[0] as { NestedCodeActions?: { title: string; data: { CodeActionPath?: string[] } }[] })?.NestedCodeActions ?? []));
      return nested.length > 0 ? nested : undefined;
    });
    const inSource = actions.find((a) => (a.data.CodeActionPath ?? [a.title]).join(" ").includes("CS0219") && /in Source/i.test(a.title) && !/fix all/i.test(a.title));
    assert(inSource, `no 'in Source' action among: ${actions.map((a) => (a.data.CodeActionPath ?? [a.title]).join(" > ")).join(" | ")}`);
    const applied = await consumer.applyCodeAction(inSource);
    assert(applied, "applyCodeAction returned false");
    await waitFor("the #pragma in Program.cs", 30_000, () => (program.getText().includes("#pragma warning disable CS0219") ? true : undefined));
  });

  await step("it formats C# while its server runs, without being named the default formatter", async () => {
    const formatter = vscode.workspace.getConfiguration("editor", { languageId: "csharp" }).get<string>("defaultFormatter");
    assert(formatter !== SERVER, `editor.defaultFormatter for C# is ${formatter}`);
    const returnLine = program.getText().split("\n").findIndex((l) => l.includes("return 0;"));
    const editor = await vscode.window.showTextDocument(program);
    await editor.edit((b) => b.insert(new vscode.Position(returnLine, 0), "      "));
    const edits = await waitFor("formatting edits", MIN, async () => {
      const result = await vscode.commands.executeCommand<vscode.TextEdit[]>("vscode.executeFormatDocumentProvider", program.uri, { tabSize: 4, insertSpaces: true });
      return result && result.length > 0 ? result : undefined;
    });
    return `${edits.length} edit(s)`;
  });

  await step("Razor diagnostics arrive for an edit in a .razor file", async () => {
    const razor = await vscode.workspace.openTextDocument(paths.razor);
    const editor = await vscode.window.showTextDocument(razor);
    const codeLine = razor.getText().split("\n").findIndex((l) => l.startsWith("@code"));
    await editor.edit((b) => b.insert(new vscode.Position(codeLine + 1, 0), '    private int broken = "text";\n'));
    const found = await waitFor("CS0029 in Counter.razor", 3 * MIN, () =>
      vscode.languages.getDiagnostics(razor.uri).find((d) => codeOf(d) === "CS0029"),
    );
    return `${razor.languageId}: ${codeOf(found)} line ${found.range.start.line + 1}: ${found.message}`;
  });

  await step("the edited files are reverted", async () => {
    for (const file of [paths.program, paths.razor]) {
      await vscode.window.showTextDocument(vscode.Uri.file(file));
      await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
    }
  });

  // Each debugger the setting `debug.debugger` offers (CSLS_DEBUGGERS, default both): F5 to a
  // breakpoint; SharpDbg also with the program in the integrated terminal (runInTerminal, where VS Code
  // answers with only the shell's process id) and with a hit count.
  for (const debuggerName of (process.env.CSLS_DEBUGGERS || "sharpdbg,netcoredbg").split(",")) {
    await step(`F5 through the API's debug type stops at a breakpoint (${debuggerName})`, () => f5ToBreakpoint(debuggerName, {}));
    if (debuggerName === "sharpdbg") {
      await step("F5 in the integrated terminal stops at a breakpoint (sharpdbg)", () => f5ToBreakpoint(debuggerName, { console: "integratedTerminal" }));
      await step("a hit count of 2 stops at the second hit (sharpdbg)", () => f5ToBreakpoint(debuggerName, { hitCondition: "2" }));
      await step("Step Into List.Add with Just My Code off opens its source from Source Link (sharpdbg)", () => stepIntoFramework());
    }
  }
  await vscode.workspace.getConfiguration("csharpLanguageServer.debug").update("debugger", undefined, vscode.ConfigurationTarget.Global);

  /**
   * The setting debug.justMyCode off (the configuration does not say), a breakpoint on `numbers.Add(count)`,
   * then Step Into as the user does: the editor shows List<T>'s source, fetched through Source Link with the
   * symbols from Microsoft's symbol server (the default settings), on the line of the stop.
   */
  async function stepIntoFramework(): Promise<string> {
    const debugSettings = vscode.workspace.getConfiguration("csharpLanguageServer.debug");
    await debugSettings.update("debugger", "sharpdbg", vscode.ConfigurationTarget.Global);
    await debugSettings.update("justMyCode", false, vscode.ConfigurationTarget.Global);
    await debugSettings.update("logging", true, vscode.ConfigurationTarget.Global);
    const type = consumer.debugType();
    const text = (await vscode.workspace.openTextDocument(paths.program)).getText().split("\n");
    const line = text.findIndex((l) => l.includes("// STEP INTO"));
    const breakpoint = new vscode.SourceBreakpoint(new vscode.Location(vscode.Uri.file(paths.program), new vscode.Position(line, 0)));
    vscode.debug.addBreakpoints([breakpoint]);
    const stops: { threadId: number; reason: string }[] = [];
    let next: (() => void) | undefined;
    const tracker = vscode.debug.registerDebugAdapterTrackerFactory(type, {
      createDebugAdapterTracker: () => ({
        onDidSendMessage: (m: { type: string; event?: string; body?: { threadId: number; reason: string } }) => {
          if (m.type === "event" && m.event === "stopped" && m.body) {
            stops.push(m.body);
            next?.();
          }
        },
      }),
    });
    const stopNumber = async (n: number, what: string): Promise<void> => {
      if (stops.length < n) {
        await withTimeout(new Promise<void>((resolve) => (next = () => stops.length >= n && resolve())), 2 * MIN, what);
      }
    };
    try {
      const started = await vscode.debug.startDebugging(vscode.workspace.workspaceFolders?.[0], {
        type,
        request: "launch",
        name: "Step into List.Add",
        program: paths.dll,
        cwd: path.dirname(paths.app),
      });
      assert(started, "startDebugging returned false");
      await stopNumber(1, "the stop at the breakpoint");
      const session = vscode.debug.activeDebugSession;
      assert(session, "no active debug session");
      // Step Into acts on the focused thread: VS Code focuses it once it has handled the stop
      const focusDeadline = Date.now() + 30_000;
      while (!vscode.debug.activeStackItem && Date.now() < focusDeadline) {
        await new Promise((r) => setTimeout(r, 100));
      }
      assert(vscode.debug.activeStackItem, "VS Code focused no thread after the stop");
      const stepped = Date.now();
      await vscode.commands.executeCommand("workbench.action.debug.stepInto");
      await stopNumber(2, "the stop after Step Into");
      let editor = vscode.window.activeTextEditor;
      const deadline = Date.now() + 60_000;
      while (!(editor?.document.uri.path.endsWith("List.cs") && editor.document.getText().includes("public void Add(T item)")) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 250));
        editor = vscode.window.activeTextEditor;
      }
      if (!editor) {
        throw new Error("no editor after Step Into");
      }
      assert(editor.document.uri.path.endsWith("List.cs"), `the editor shows ${editor.document.uri.toString()}`);
      assert(editor.document.getText().includes("public void Add(T item)"), "List.cs without Add");
      const trace = (await session.customRequest("stackTrace", { threadId: stops[1].threadId, startFrame: 0, levels: 1 })) as {
        stackFrames: { name: string; line: number; source?: { origin?: string } }[];
      };
      const top = trace.stackFrames[0];
      assert(/List<int>\.Add/.test(top.name), `stopped in ${top.name}`);
      assert(editor.selection.active.line === top.line - 1, `the editor is on line ${editor.selection.active.line + 1}, the stop on ${top.line}`);
      const ended = new Promise<void>((resolve) => {
        const sub = vscode.debug.onDidTerminateDebugSession((s) => {
          if (s.id === session.id) {
            sub.dispose();
            resolve();
          }
        });
      });
      await vscode.debug.stopDebugging(session);
      await withTimeout(ended, 30_000, "the session to end");
      return `${top.name} line ${top.line} in ${editor.document.uri.scheme}:${path.basename(editor.document.uri.path)} after ${Date.now() - stepped} ms (${top.source?.origin})`;
    } finally {
      tracker.dispose();
      vscode.debug.removeBreakpoints([breakpoint]);
      await debugSettings.update("justMyCode", undefined, vscode.ConfigurationTarget.Global);
      await debugSettings.update("logging", undefined, vscode.ConfigurationTarget.Global);
    }
  }

  async function f5ToBreakpoint(debuggerName: string, options: { console?: string; hitCondition?: string }): Promise<string> {
    await vscode.workspace.getConfiguration("csharpLanguageServer.debug").update("debugger", debuggerName, vscode.ConfigurationTarget.Global);
    await withTimeout(consumer.acquireDebugger(), 5 * MIN, "acquireDebugger");
    const status = consumer.debuggerStatus();
    assert(status.phase === "ready", `debugger: ${JSON.stringify(status)}`);
    assert((status.name ?? "netcoredbg") === debuggerName, `the status names ${status.name}, not ${debuggerName}`);
    const type = consumer.debugType();
    assert(consumer.blazorWasmDebugType() === "csharpLanguageServer.blazorwasm", `blazorWasmDebugType: ${consumer.blazorWasmDebugType()}`);
    const text = (await vscode.workspace.openTextDocument(paths.program)).getText().split("\n");
    const marker = options.hitCondition ? "// HIT" : "// BREAKPOINT";
    const line = text.findIndex((l) => l.includes(marker));
    const breakpoint = new vscode.SourceBreakpoint(
      new vscode.Location(vscode.Uri.file(paths.program), new vscode.Position(line, 0)),
      true,
      undefined,
      options.hitCondition,
    );
    vscode.debug.addBreakpoints([breakpoint]);
    let stopped!: (body: { threadId: number; reason: string }) => void;
    const stop = new Promise<{ threadId: number; reason: string }>((resolve) => (stopped = resolve));
    const tracker = vscode.debug.registerDebugAdapterTrackerFactory(type, {
      createDebugAdapterTracker: () => ({
        onDidSendMessage: (m: { type: string; event?: string; body?: { threadId: number; reason: string } }) => {
          if (m.type === "event" && m.event === "stopped" && m.body) {
            stopped(m.body);
          }
        },
      }),
    });
    try {
      const folder = vscode.workspace.workspaceFolders?.[0];
      const started = await vscode.debug.startDebugging(folder, {
        type,
        request: "launch",
        name: "API F5",
        program: paths.dll,
        cwd: path.dirname(paths.app),
        ...(options.console ? { console: options.console } : {}),
      });
      assert(started, "startDebugging returned false");
      const body = await withTimeout(stop, 2 * MIN, "the stop at the breakpoint");
      const session = vscode.debug.activeDebugSession;
      assert(session, "no active debug session");
      const trace = (await session.customRequest("stackTrace", { threadId: body.threadId, startFrame: 0, levels: 1 })) as {
        stackFrames: { id: number; line: number; source?: { path?: string } }[];
      };
      const top = trace.stackFrames[0];
      assert(top.line === line + 1 && top.source?.path?.endsWith("Program.cs"), `stopped at ${JSON.stringify(top)} (reason ${body.reason})`);
      let hit = "";
      if (options.hitCondition) {
        const answer = (await session.customRequest("evaluate", { expression: "i", frameId: top.id, context: "watch" })) as { result: string };
        assert(answer.result === "1", `stopped with i = ${answer.result}, expected the second hit (i = 1)`);
        hit = `, i = ${answer.result}`;
      }
      const ended = new Promise<void>((resolve) => {
        const sub = vscode.debug.onDidTerminateDebugSession((s) => {
          if (s.id === session.id) {
            sub.dispose();
            resolve();
          }
        });
      });
      await vscode.debug.stopDebugging(session);
      await withTimeout(ended, 30_000, "the session to end");
      return `${status.name ?? "netcoredbg"} ${status.version ?? ""}: reason ${body.reason}, line ${top.line}${hit}; debugger phases ${consumer.debuggerPhases.join(" > ")}`;
    } finally {
      tracker.dispose();
      vscode.debug.removeBreakpoints([breakpoint]);
    }
  }

  await step("a single inlay hint setting, ours or Microsoft's name, turns on names for variable arguments", async () => {
    const doc = await vscode.workspace.openTextDocument(paths.program);
    await vscode.window.showTextDocument(doc);
    const line = doc.getText().split("\n").findIndex((l) => l.includes("WriteLine(greeting)"));
    const range = new vscode.Range(line, 0, line, doc.lineAt(line).text.length);
    const names = async () =>
      (await vscode.commands.executeCommand<vscode.InlayHint[]>("vscode.executeInlayHintProvider", doc.uri, range))
        .map((h) => (typeof h.label === "string" ? h.label : h.label.map((p) => p.value).join("")))
        .filter((l) => l.trim().endsWith(":"));
    const config = vscode.workspace.getConfiguration();
    const ours = "csharpLanguageServer.server.inlayHints.enableInlayHintsForOtherParameters";
    const microsoft = "dotnet.inlayHints.enableInlayHintsForOtherParameters";
    try {
      assert((await names()).length === 0, `a name by default: ${(await names()).join(", ")}`);
      await config.update(ours, true, vscode.ConfigurationTarget.Global);
      const shown = await waitFor("the parameter name with our setting", MIN, async () => ((await names()).length > 0 ? names() : undefined));
      await config.update(ours, undefined, vscode.ConfigurationTarget.Global);
      await waitFor("no name once it is unset", MIN, async () => ((await names()).length === 0 ? true : undefined));
      // VS Code's API writes only contributed settings: Microsoft's goes into settings.json by hand, as a user has it.
      setUserSetting(microsoft, true);
      await waitFor("the parameter name with Microsoft's setting", MIN, async () => ((await names()).length > 0 ? true : undefined));
      return `WriteLine(${shown.join(", ")}greeting)`;
    } finally {
      await config.update(ours, undefined, vscode.ConfigurationTarget.Global);
      setUserSetting(microsoft, undefined);
    }
  });

  await step("Change Project Context reads a multi-targeted file for net8.0: its #if NET8_0 error appears", async () => {
    const shared = await vscode.workspace.openTextDocument(paths.shared);
    await vscode.window.showTextDocument(shared);
    const cs0029 = () => vscode.languages.getDiagnostics(shared.uri).find((d) => codeOf(d) === "CS0029");
    // First the default context (net10.0): the server has analysed the file when any diagnostic pull answered.
    const before = await waitFor("the contexts of Shared.cs", 3 * MIN, async () => {
      const label = await vscode.commands.executeCommand<string | undefined>(CHANGE_PROJECT_CONTEXT, shared.uri, { projectName: "Multi", tfm: "net10.0" });
      return label;
    });
    assert(!cs0029(), "CS0029 already in the net10.0 context");
    const chosen = await vscode.commands.executeCommand<string | undefined>(CHANGE_PROJECT_CONTEXT, shared.uri, { projectName: "Multi", tfm: "net8.0" });
    assert(chosen === "Multi (net8.0)", `chosen: ${chosen}`);
    const found = await waitFor("CS0029 in the net8.0 context", 2 * MIN, cs0029);
    const back = await vscode.commands.executeCommand<string | undefined>(CHANGE_PROJECT_CONTEXT, shared.uri, { projectName: "Multi", tfm: "net10.0" });
    await waitFor("CS0029 gone again in the net10.0 context", 2 * MIN, () => (cs0029() ? undefined : true));
    await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
    return `${before} > ${chosen} (${codeOf(found)} line ${found.range.start.line + 1}) > ${back}`;
  });

  await step("Rerun Source Generators reaches the running server", async () => {
    await vscode.commands.executeCommand(RERUN_SOURCE_GENERATORS);
    assert(consumer.status().phase === "running", `phase ${consumer.status().phase}`);
  });

  await step("setBuildConfiguration restarts the server with Release, and back with Debug", async () => {
    const before = consumer.phases.length;
    await withTimeout(consumer.setBuildConfiguration("Release"), 5 * MIN, "setBuildConfiguration Release");
    const seen = consumer.phases.slice(before);
    assert(seen.includes("restarting"), `no restart: ${seen.join(", ")}`);
    assert(consumer.status().phase === "running", `phase ${consumer.status().phase}`);
    await withTimeout(consumer.setBuildConfiguration("Debug"), 5 * MIN, "setBuildConfiguration Debug");
    assert(consumer.status().phase === "running", `phase ${consumer.status().phase}`);
  });

  await step("openProjects loads loose projects instead of the solution", async () => {
    await withTimeout(consumer.openProjects([paths.app]), 5 * MIN, "openProjects");
    const status = consumer.status();
    // On Windows the server's paths come with VS Code's spelling: the drive letter in lower case.
    const loaded = status.projects ?? [];
    assert(status.solution === undefined && loaded.length === 1 && samePath(loaded[0], paths.app, process.platform), JSON.stringify(status));
  });

  await step("awaitSolutionChoice loads nothing until openSolution", async () => {
    await withTimeout(consumer.awaitSolutionChoice([paths.sln]), 5 * MIN, "awaitSolutionChoice");
    assert(consumer.status().awaitingSolution === true, JSON.stringify(consumer.status()));
    await withTimeout(consumer.openSolution(paths.sln), 5 * MIN, "openSolution");
    assert(consumer.status().solution === paths.sln, JSON.stringify(consumer.status()));
  });

  await step("closeSolution: the server goes back to the projects it finds itself, through the host's findFiles", async () => {
    const calls = consumer.hostCalls.length;
    await withTimeout(consumer.closeSolution(), 5 * MIN, "closeSolution");
    const status = await consumer.waitForStatus(
      (s) => s.phase === "running" && s.solution === undefined && (s.projects?.length ?? 0) > 0,
      2 * MIN,
      "the projects it finds",
    );
    assert(hasPaths(status.projects, [paths.app, paths.web], process.platform), JSON.stringify(status));
    assert(consumer.hostCalls.slice(calls).some((c) => c.startsWith("findFiles ")), `host calls: ${consumer.hostCalls.slice(calls).join("; ")}`);
    await withTimeout(consumer.openSolution(paths.sln), 5 * MIN, "openSolution");
    assert(consumer.status().solution === paths.sln, JSON.stringify(consumer.status()));
  });

  await step("openSolution loads a solution filter (.slnf): only its projects; a file of a project it leaves out is not loaded on demand", async () => {
    const filter = path.join(path.dirname(paths.sln), "AppOnly.slnf");
    writeFileSync(filter, JSON.stringify({ solution: { path: "Fixture.slnx", projects: ["App\\App.csproj"] } }, null, 2));
    await withTimeout(consumer.openSolution(filter), 5 * MIN, "openSolution of the filter");
    assert(consumer.status().solution === filter, JSON.stringify(consumer.status()));
    await consumer.waitForStatus((s) => s.phase === "running" && !s.activity, 5 * MIN, "the filter's projects to load");
    const loaded = () => consumer.sendServerRequest("workspace/_roslyn_restorableProjects", undefined) as Promise<string[]>;
    assert(samePaths(await loaded(), [paths.app], process.platform), `loaded: ${JSON.stringify(await loaded())}`);
    // A request about a file outside the loaded projects waits for the server's on-demand load, when
    // that is on: its answer says whether the project was loaded.
    const shared = await vscode.workspace.openTextDocument(paths.shared);
    await vscode.window.showTextDocument(shared);
    const contexts = await waitFor("the project contexts of Shared.cs", 2 * MIN, () => projectContexts(consumer, shared.uri));
    assert(contexts.every((c) => c._vs_is_miscellaneous), `contexts: ${JSON.stringify(contexts)}`);
    assert(!(await loaded()).some((p) => samePath(p, path.join(path.dirname(paths.sln), "Multi", "Multi.csproj"), process.platform)), `loaded: ${JSON.stringify(await loaded())}`);
    return `${path.basename(filter)}: ${(await loaded()).map((p) => path.basename(p)).join(", ")}; Shared.cs: ${contexts.map((c) => c._vs_label).join(", ")}`;
  });

  await step("loadProjectsOnDemand (no restart): the same file now loads its project", async () => {
    const key = "csharpLanguageServer.server.loadProjectsOnDemand";
    const before = consumer.phases.length;
    const shared = vscode.workspace.textDocuments.find((d) => samePath(d.uri.fsPath, paths.shared, process.platform));
    assert(shared, "Shared.cs is not open");
    try {
      await vscode.workspace.getConfiguration().update(key, true, vscode.ConfigurationTarget.Global);
      const contexts = await waitFor("a Multi context for Shared.cs", 3 * MIN, async () => {
        const found = await projectContexts(consumer, shared.uri);
        return found?.some((c) => !c._vs_is_miscellaneous && c._vs_label.startsWith("Multi")) ? found : undefined;
      });
      assert(!consumer.phases.slice(before).includes("restarting"), `restarted: ${consumer.phases.slice(before).join(" > ")}`);
      return contexts.map((c) => c._vs_label).join(", ");
    } finally {
      await vscode.workspace.getConfiguration().update(key, undefined, vscode.ConfigurationTarget.Global);
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await withTimeout(consumer.openSolution(paths.sln), 5 * MIN, "openSolution of the solution again");
      await consumer.waitForStatus((s) => s.phase === "running" && !s.activity, 5 * MIN, "the solution to load again");
    }
  });

  await step("Microsoft's compilerDiagnosticsScope fullSolution reports the error of a file nobody opened", async () => {
    const closed = path.join(path.dirname(paths.app), "Closed.cs");
    const microsoft = "dotnet.backgroundAnalysis.compilerDiagnosticsScope";
    const cs0029 = () => vscode.languages.getDiagnostics(vscode.Uri.file(closed)).find((d) => codeOf(d) === "CS0029");
    writeFileSync(closed, "namespace App;\n\ninternal static class Closed\n{\n    internal static int Number = \"text\";\n}\n");
    try {
      assert(!cs0029(), "CS0029 before the setting");
      setUserSetting(microsoft, "fullSolution");
      const found = await waitFor("CS0029 in the closed Closed.cs", 3 * MIN, cs0029);
      return `${codeOf(found)} line ${found.range.start.line + 1}: ${found.message}`;
    } finally {
      setUserSetting(microsoft, undefined);
      rmSync(closed, { force: true });
    }
  });

  await step("copySettings copies an old setting to ours once, and refuses a setting that is not ours", async () => {
    // codeLens.* is read live by the server: no restart.
    const move = { from: "apiConsumerOld.languageServer.codeLensReferences", to: "csharpLanguageServer.server.codeLens.references" };
    const userValue = (key: string) => vscode.workspace.getConfiguration().inspect(key)?.globalValue;
    setUserSetting(move.from, false);
    try {
      await waitFor("VS Code to read the old setting", MIN, () => (userValue(move.from) === false ? true : undefined));
      const copied = await consumer.copySettings([move]);
      assert(copied.length === 1 && copied[0].scope === "user" && copied[0].value === false, JSON.stringify(copied));
      await waitFor("the new setting in settings.json", MIN, () => (userSettings()[move.to] === false ? true : undefined));
      setUserSetting(move.to, undefined);
      await waitFor("VS Code to read its removal", MIN, () => (userValue(move.to) === undefined ? true : undefined));
      const again = await consumer.copySettings([move]);
      assert(again.length === 0, `copied again: ${JSON.stringify(again)}`);
      let refused = "";
      await consumer.copySettings([{ from: "apiConsumerOld.tabSize", to: "editor.tabSize" }]).catch((err: unknown) => (refused = String(err)));
      assert(/not a setting of/.test(refused), `not refused: ${refused}`);
    } finally {
      setUserSetting(move.from, undefined);
      setUserSetting(move.to, undefined);
    }
  });

  await step("launch.json does not ask for program in a configuration another extension fills in", async () => {
    const folder = vscode.workspace.workspaceFolders![0];
    const file = path.join(folder.uri.fsPath, ".vscode", "launch.json");
    mkdirSync(path.dirname(file), { recursive: true });
    const type = consumer.debugType();
    writeFileSync(
      file,
      JSON.stringify(
        {
          version: "0.2.0",
          configurations: [
            { type, request: "launch", name: "From a project", project: "App/App.csproj" },
            // Attach still requires processId: its warning shows that launch.json was checked.
            { type, request: "attach", name: "Attach without a process" },
          ],
        },
        null,
        2,
      ),
    );
    try {
      const document = await vscode.workspace.openTextDocument(file);
      await vscode.window.showTextDocument(document);
      const diagnostics = await waitFor("launch.json to be checked (the attach lacks processId)", 2 * MIN, () => {
        const found = vscode.languages.getDiagnostics(document.uri);
        return found.some((d) => d.message.includes("processId")) ? found : undefined;
      });
      const program = diagnostics.filter((d) => d.message.includes("program"));
      assert(program.length === 0, program.map((d) => d.message).join("; "));
      return diagnostics.map((d) => d.message).join("; ");
    } finally {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      rmSync(file, { force: true });
    }
  });

  await step("one output channel for test runs after all these server restarts", async () => {
    const restarts = consumer.phases.filter((p, i) => p === "restarting" && consumer.phases[i - 1] !== "restarting").length;
    const channels = testsOutputChannels();
    assert(channels.length === 1, `${channels.length} channels after ${restarts} restarts: ${channels.join(", ")}`);
    return `${restarts} restarts`;
  });

  await step("the consumer called every member of the API", async () => {
    const missing = consumer.members().filter((m) => !consumer.called().includes(m));
    assert(missing.length === 0, `not called: ${missing.join(", ")}`);
    return consumer.called().join(", ");
  });
}

async function conflict(consumer: ConsumerExports, paths: Paths, conflictId: string): Promise<void> {
  await step(
    `it stays off while ${conflictId} is enabled, and says why`,
    async () => {
      const status = await consumer.waitForStatus((s) => s.phase === "msExtConflict", MIN, "the conflict phase");
      assert(status.conflictWith?.id === conflictId, `conflictWith: ${JSON.stringify(status.conflictWith)}`);
      assert(status.detail?.includes(conflictId) && /disabled or uninstalled/.test(status.detail), `detail: ${status.detail}`);
      return status.detail;
    },
    { critical: true },
  );

  await step(`${conflictId} activates (no command clash with ours)`, async () => {
    const other = vscode.extensions.getExtension(conflictId);
    assert(other, `${conflictId} is not loaded`);
    // Its activation registers roslyn.client.* and dotnet.test.run; it would throw had we taken them.
    await vscode.workspace.openTextDocument(paths.program).then((d) => vscode.window.showTextDocument(d));
    await withTimeout(other.activate(), 5 * MIN, `${conflictId} activation`);
    assert(other.isActive, "not active");
    // Their server's client commands come once their server runs (seconds after activation). Give
    // them the time, so a clash would show in the extension host log run.mjs scans afterwards.
    const all = await waitFor("their roslyn.client commands", 3 * MIN, async () => {
      const commands = new Set(await vscode.commands.getCommands(true));
      const present = CLIENT_COMMANDS.filter((c) => commands.has(c));
      return present.length === CLIENT_COMMANDS.length ? present : undefined;
    }).catch((): string[] => []);
    const commands = new Set(await vscode.commands.getCommands(true));
    const theirs = CLIENT_COMMANDS.filter((c) => commands.has(c));
    assert(consumer.status().phase === "msExtConflict", `our phase: ${consumer.status().phase}`);
    return `client commands present (theirs): ${theirs.join(", ") || "none"}${all.length === CLIENT_COMMANDS.length ? "" : " (not all within 3 min)"}`;
  });

  await step("the API answers while the server is off", async () => {
    await withTimeout(consumer.openSolution(paths.sln), 10_000, "openSolution while off");
    let message = "";
    try {
      await consumer.sendServerRequest("workspace/symbol", { query: "Greeter" });
    } catch (err) {
      message = String(err);
    }
    assert(new RegExp(`not running.*${conflictId.replace(".", "\\.")}`).test(message), `sendServerRequest: ${message || "resolved"}`);
    let applyRejected = false;
    await consumer.applyCodeAction({ title: "x", data: {} }).catch(() => (applyRejected = true));
    assert(applyRejected, "applyCodeAction did not reject");
  });

  await step("it is not the default formatter", async () => {
    const formatter = vscode.workspace.getConfiguration("editor", { languageId: "csharp" }).get<string>("defaultFormatter");
    assert(formatter !== SERVER, `editor.defaultFormatter for C# is ${formatter}`);
    return `editor.defaultFormatter: ${formatter ?? "(none)"}`;
  });

  await step("its debugger stays available under its own debug type", async () => {
    await withTimeout(consumer.acquireDebugger(), 5 * MIN, "acquireDebugger");
    assert(consumer.debuggerStatus().phase === "ready", JSON.stringify(consumer.debuggerStatus()));
    return consumer.debugType();
  });
}

interface BlazorApp {
  name: string;
  framework: string;
  kind: "standalone" | "webapp";
  /** The project F5 runs: the standalone app, or the Web App's server. */
  project: string;
  /** The WebAssembly project (the standalone app itself, or the Web App's .Client). */
  client: string;
}

interface Stop {
  session: vscode.DebugSession;
  threadId: number;
  reason: string;
}

interface Frame {
  id: number;
  line: number;
  source?: { path?: string; name?: string };
}

/** A port nobody listens on now. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

function listens(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

/**
 * For each app: F5 with the Blazor debug type, a breakpoint in Counter.razor's @code (the timer's
 * Tick) and one in Greeter.cs of the client project, in the browser; step over; locals; Stop ends
 * the app (its port closes), the proxy and the browser (their ports close).
 */
async function blazor(consumer: ConsumerExports, apps: BlazorApp[]): Promise<void> {
  const type = consumer.blazorWasmDebugType();
  const browser = process.env.CSLS_BROWSER || undefined;
  const stops: Stop[] = [];
  const children: vscode.DebugSession[] = [];
  const subscriptions = [
    vscode.debug.registerDebugAdapterTrackerFactory("*", {
      createDebugAdapterTracker: (session) => ({
        onDidSendMessage: (m: { type: string; event?: string; body?: { threadId: number; reason: string } }) => {
          if (m.type === "event" && m.event === "stopped" && m.body) {
            stops.push({ session, threadId: m.body.threadId, reason: m.body.reason });
          }
        },
      }),
    }),
    vscode.debug.onDidStartDebugSession((s) => children.push(s)),
  ];
  const nextStop = (after: number, ms: number): Promise<Stop> => waitFor("a stop in the browser", ms, () => stops.slice(after).find((s) => s.session.type.startsWith("pwa-")));
  const topFrame = async (stop: Stop): Promise<Frame> => {
    const trace = (await stop.session.customRequest("stackTrace", { threadId: stop.threadId, startFrame: 0, levels: 5 })) as { stackFrames: Frame[] };
    return trace.stackFrames[0];
  };
  const locals = async (stop: Stop, frame: Frame): Promise<string[]> => {
    const { scopes } = (await stop.session.customRequest("scopes", { frameId: frame.id })) as { scopes: { name: string; variablesReference: number }[] };
    const names: string[] = [];
    for (const scope of scopes.slice(0, 1)) {
      const { variables } = (await stop.session.customRequest("variables", { variablesReference: scope.variablesReference })) as {
        variables: { name: string; value: string }[];
      };
      names.push(...variables.map((v) => `${v.name}=${v.value}`));
    }
    return names;
  };
  const where = (frame: Frame | undefined): string => `${frame?.source?.path ?? frame?.source?.name ?? "?"}:${frame?.line}`;

  try {
    for (const app of apps) {
      const label = `${app.name} (${app.framework}, ${app.kind === "standalone" ? "standalone" : "Web App with WebAssembly components"})`;
      const counter = path.join(app.client, "Pages", "Counter.razor");
      const greeter = path.join(app.client, "Greeter.cs");
      const at = (file: string, line: number) => new vscode.SourceBreakpoint(new vscode.Location(vscode.Uri.file(file), new vscode.Position(line - 1, 0)));
      let parent: vscode.DebugSession | undefined;
      let appPort = 0;
      let firstStop: Stop | undefined;

      await step(`F5 (${label}): the Blazor debug type stops in Counter.razor's @code, in the browser`, async () => {
        appPort = await freePort();
        // Only http, on a port of this run: https needs a trusted development certificate.
        const settingsDir = path.join(path.dirname(app.project), "Properties");
        mkdirSync(settingsDir, { recursive: true });
        writeFileSync(
          path.join(settingsDir, "launchSettings.json"),
          JSON.stringify({ profiles: { http: { commandName: "Project", applicationUrl: `http://localhost:${appPort}`, launchUrl: "counter", environmentVariables: { ASPNETCORE_ENVIRONMENT: "Development" } } } }, null, 2),
        );
        const razorBreakpoint = at(counter, 19);
        vscode.debug.addBreakpoints([razorBreakpoint]);
        const before = stops.length;
        const started = await vscode.debug.startDebugging(vscode.workspace.workspaceFolders?.[0], {
          type,
          request: "launch",
          name: `Blazor ${app.name}`,
          project: app.project,
          // A browser profile of its own per session: a browser killed in an earlier run leaves its profile locked.
          browserConfig: {
            userDataDir: mkdtempSync(path.join(os.tmpdir(), "csls-browser-")),
            ...(browser ? { runtimeExecutable: browser, runtimeArgs: ["--no-first-run", "--no-default-browser-check", "--password-store=basic"] } : {}),
          },
        });
        assert(started, "startDebugging returned false");
        parent = vscode.debug.activeDebugSession?.parentSession ?? vscode.debug.activeDebugSession;
        parent = children.find((s) => s.type === type && s.name === `Blazor ${app.name}`) ?? parent;
        const stop = await nextStop(before, 4 * MIN);
        firstStop = stop;
        const frame = await topFrame(stop);
        vscode.debug.removeBreakpoints([razorBreakpoint]);
        assert(frame.line === 19 && /Counter\.razor$/.test(frame.source?.path ?? frame.source?.name ?? ""), `stopped at ${where(frame)} (reason ${stop.reason})`);
        return `stopped at ${where(frame)}, reason ${stop.reason}`;
      });

      await step(`${label}: a breakpoint in Greeter.cs of the client project stops; locals; step over`, async () => {
        assert(firstStop, "no first stop");
        const greeterBreakpoint = at(greeter, 7);
        vscode.debug.addBreakpoints([greeterBreakpoint]);
        try {
          const before = stops.length;
          await firstStop.session.customRequest("continue", { threadId: firstStop.threadId });
          const stop = await nextStop(before, MIN);
          const frame = await topFrame(stop);
          assert(frame.line === 7 && /Greeter\.cs$/.test(frame.source?.path ?? frame.source?.name ?? ""), `stopped at ${where(frame)}`);
          const vars = await locals(stop, frame);
          assert(vars.some((v) => v.startsWith("value=")), `locals: ${vars.join(", ")}`);
          const afterStep = stops.length;
          await stop.session.customRequest("next", { threadId: stop.threadId });
          const stepped = await nextStop(afterStep, MIN);
          const next = await topFrame(stepped);
          assert(next.line === 8 && /Greeter\.cs$/.test(next.source?.path ?? next.source?.name ?? ""), `stepped to ${where(next)}`);
          const varsAfter = await locals(stepped, next);
          const value = Number(vars.find((v) => v.startsWith("value="))?.split("=")[1]);
          assert(varsAfter.includes(`next=${value + 1}`), `locals after the step: ${varsAfter.join(", ")} (value was ${value})`);
          vscode.debug.removeBreakpoints([greeterBreakpoint]);
          await stepped.session.customRequest("continue", { threadId: stepped.threadId });
          return `locals ${vars.join(", ")}; after the step ${varsAfter.join(", ")}`;
        } finally {
          vscode.debug.removeBreakpoints([greeterBreakpoint]);
        }
      });

      await step(`${label}: Stop ends the app, the debugging proxy and the browser`, async () => {
        assert(parent, "no Blazor session");
        const session = parent;
        const browserSession = children.find((s) => s.parentSession?.id === session.id && s.type.startsWith("pwa-"));
        const devToolsPort = Number(browserSession?.configuration.port ?? 0);
        const proxyPort = Number(/:(\d+)\{/.exec(String(browserSession?.configuration.inspectUri ?? ""))?.[1] ?? 0);
        assert(devToolsPort > 0 && proxyPort > 0, `browser session ${JSON.stringify(browserSession?.configuration)}`);
        assert(await listens(appPort), "the app does not listen before Stop");
        const ended = new Promise<void>((resolve) => {
          const sub = vscode.debug.onDidTerminateDebugSession((s) => {
            if (s.id === session.id) {
              sub.dispose();
              resolve();
            }
          });
        });
        // VS Code stops the child sessions itself as well; a child's cancelled request can reject this.
        const stopError = await vscode.debug.stopDebugging(session).then(() => undefined, (err: unknown) => String(err));
        await withTimeout(ended, 30_000, "the Blazor session to end");
        const open = async (): Promise<string[]> => {
          const named: [string, number][] = [["app", appPort], ["proxy", proxyPort], ["browser", devToolsPort]];
          const result: string[] = [];
          for (const [what, port] of named) {
            if (await listens(port)) {
              result.push(`${what} ${port}`);
            }
          }
          return result;
        };
        await waitFor("the app, the proxy and the browser to stop listening", 30_000, async () => {
          const still = await open();
          if (still.length > 0) {
            throw new Error(`still listening: ${still.join(", ")}`);
          }
          return true;
        });
        await waitFor("every debug session to end", 30_000, () => (vscode.debug.activeDebugSession ? undefined : true));
        return `ports ${appPort} (app), ${proxyPort} (proxy), ${devToolsPort} (browser) closed${stopError ? `; stopDebugging: ${stopError}` : ""}`;
      });
      // A failed app leaves nothing running for the next one.
      if (vscode.debug.activeDebugSession) {
        await vscode.debug.stopDebugging();
      }
    }
  } finally {
    subscriptions.forEach((s) => s.dispose());
  }
}
