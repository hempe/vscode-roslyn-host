// Ours. The debugger checklist, run over the Debug Adapter Protocol against every debugger the
// extension can use, through the extension's proxy (what a user gets), on .NET 10 and 11 programs.
// `npm run test:dap`; needs the .NET SDK (10 and 11), no VS Code. See test/dap/README.md.
//
// A check a debugger cannot pass is listed in KNOWN_GAPS with the reason: it is expected to fail and
// reported as such. A listed check that passes fails the run, so the list stays true.

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import * as http from "node:http";
import * as net from "node:net";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { childrenOf } from "../../src/debug/childProcesses.js";
import { adapter as findAdapter, type AdapterName, type AdapterUnderTest } from "./support/adapters.js";
import { DapClient, type DapMessage } from "./support/dapClient.js";

const ADAPTERS = (process.env.CSLS_DAP_ADAPTERS ?? "netcoredbg,sharpdbg").split(",") as AdapterName[];
const FRAMEWORKS = (process.env.CSLS_DAP_FRAMEWORKS ?? "net10.0,net11.0").split(",");
const WORK = path.resolve(process.env.CSLS_DAP_WORK ?? path.join(os.tmpdir(), "csls-dap"));
/** A .NET root to run a framework's programs with, e.g. CSLS_DAP_DOTNET_NET11_0=/opt/dotnet-ms. */
const dotnetRootFor = (tfm: string): string | undefined => process.env[`CSLS_DAP_DOTNET_${tfm.toUpperCase().replace(".", "_")}`];

/** Checks a debugger is known not to pass, with why. */
const KNOWN_GAPS: Record<AdapterName, Record<string, string>> = {
  netcoredbg: {
    "Nullable<T> members": "netcoredbg: \"The name 'maybe.Value' does not exist\" (it does not evaluate members of Nullable<T>)",
    "[DebuggerDisplay]": "netcoredbg ignores [DebuggerDisplay]",
    "[DebuggerTypeProxy]": "netcoredbg ignores [DebuggerTypeProxy]",
    "lambdas and LINQ in Watch": "netcoredbg's evaluator: \"Parameter / Interpolation / ArrayInitializerExpression not implemented\"",
    "Set Next Statement (gotoTargets, goto)": "netcoredbg does not announce supportsGotoTargetsRequest",
    "runInTerminal (integratedTerminal)": "netcoredbg ignores console: integratedTerminal and runs the program itself (output in the Debug Console)",
    "exceptions: all, with the message":
      "netcoredbg's \"all\" also stops at a first-chance exception inside the framework at the start (Just My Code on) and at one more rethrow",
    "exceptions: a condition names the type": "netcoredbg also stops at the framework's first-chance exception at the start",
    "step into framework code (Just My Code off): symbols and Source Link": "netcoredbg downloads no symbols and has no Source Link",
    "step into a NuGet package: nuget.org symbols and Source Link": "netcoredbg downloads no symbols and has no Source Link",
    "symbol server silent: decompiled, no hang": "netcoredbg neither downloads symbols nor decompiles",
  },
  sharpdbg: {},
};

type Check = "works" | "expected failure" | "FAILED";
const results: { adapter: string; tfm: string; check: string; result: Check; detail: string }[] = [];

const fixtureSrc = path.join(__dirname, "fixture");
const probeDir = path.join(WORK, "fixture/Probe");
const webDir = path.join(WORK, "fixture/Web");
const probeSrc = path.join(probeDir, "Program.cs");
const markers = (file: string): Record<string, number> =>
  Object.fromEntries(
    fs.readFileSync(file, "utf8").split("\n").flatMap((l, i) => {
      const m = /\/\/ L:(\w+)/.exec(l);
      return m ? [[m[1], i + 1]] : [];
    }),
  );

/** Isolated from the user's HOME and NuGet settings (AGENTS.md). */
function buildEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    HOME: path.join(WORK, "home"),
    DOTNET_CLI_HOME: path.join(WORK, "home"),
    NUGET_PACKAGES: path.join(WORK, "nuget"),
    DOTNET_CLI_TELEMETRY_OPTOUT: "1",
    DOTNET_NOLOGO: "1",
  };
}

before(() => {
  fs.mkdirSync(path.join(WORK, "home"), { recursive: true });
  fs.rmSync(path.join(WORK, "fixture"), { recursive: true, force: true });
  fs.cpSync(fixtureSrc, path.join(WORK, "fixture"), { recursive: true });
  for (const project of [probeDir, webDir]) {
    execFileSync("dotnet", ["build", project, "-c", "Debug", "-nologo", "-v", "q"], { env: buildEnv(), stdio: ["ignore", "ignore", "inherit"] });
  }
});

after(() => {
  const table = ["| Check | " + ADAPTERS.flatMap((a) => FRAMEWORKS.map((f) => `${a} ${f}`)).join(" | ") + " |"];
  table.push(`|---|${ADAPTERS.flatMap(() => FRAMEWORKS.map(() => "---")).join("|")}|`);
  for (const check of [...new Set(results.map((r) => r.check))]) {
    const cells = ADAPTERS.flatMap((a) => FRAMEWORKS.map((f) => results.find((r) => r.adapter === a && r.tfm === f && r.check === check)?.result ?? "-"));
    table.push(`| ${check} | ${cells.join(" | ")} |`);
  }
  fs.writeFileSync(path.join(WORK, "results.md"), `${table.join("\n")}\n`);
  fs.writeFileSync(path.join(WORK, "results.json"), JSON.stringify(results, null, 1));
  console.log(`\n${table.join("\n")}\n(${path.join(WORK, "results.md")})`);
});

for (const name of ADAPTERS) {
  describe(name, () => {
    let dbg: AdapterUnderTest;

    for (const tfm of FRAMEWORKS) {
      describe(tfm, () => {
        const root = dotnetRootFor(tfm);
        const saved = { PATH: process.env.PATH, DOTNET_ROOT: process.env.DOTNET_ROOT };
        before(async () => {
          // The debuggers start a .dll with the `dotnet` on PATH; DOTNET_ROOT for an apphost.
          if (root) {
            process.env.PATH = `${root}${path.delimiter}${saved.PATH}`;
            process.env.DOTNET_ROOT = root;
          }
          // Found with this environment, as the extension would find it: SharpDbg then runs on the same
          // .NET as the programs (on this machine a source-built runtime can't debug Microsoft's).
          dbg = await findAdapter(name, path.join(WORK, "cache"));
          console.log(`${name} ${tfm}: ${dbg.origin}`);
        });
        after(() => {
          for (const [key, value] of Object.entries(saved)) {
            if (value === undefined) {
              delete process.env[key];
            } else {
              process.env[key] = value;
            }
          }
        });
        const L = () => markers(probeSrc);
        const probeDll = () => path.join(probeDir, `bin/Debug/${tfm}/Probe.dll`);
        const launchConfig = (extra: object = {}) => ({
          name: "Probe",
          type: "csharpLanguageServer.dotnet",
          request: "launch",
          program: probeDll(),
          cwd: probeDir,
          args: [],
          env: {},
          console: "internalConsole",
          stopAtEntry: false,
          justMyCode: true,
          ...extra,
        });

        /** Starts a session the way VS Code does: initialize, launch, breakpoints, exceptions, configurationDone. */
        async function start(options: {
          launch?: object;
          file?: string;
          breakpoints?: object[];
          functionBreakpoints?: object[];
          exceptions?: object;
        } = {}): Promise<DapClient> {
          const client = new DapClient(dbg);
          sessions.push(client);
          const init = await client.initialize();
          assert.ok(init.success, `initialize: ${init.message}`);
          const launched = client.request("launch", options.launch ?? launchConfig(), 60_000);
          const initialized = await client.event((m) => m.event === "initialized", 60_000);
          assert.ok(initialized, `no initialized event; ${client.log.slice(-400)}`);
          const bps = await client.request("setBreakpoints", {
            source: { path: options.file ?? probeSrc },
            breakpoints: options.breakpoints ?? [],
          });
          client.breakpointAnswer = bps;
          if (options.functionBreakpoints) {
            client.functionBreakpointAnswer = await client.request("setFunctionBreakpoints", { breakpoints: options.functionBreakpoints });
          }
          await client.request("setExceptionBreakpoints", options.exceptions ?? { filters: [] });
          await client.request("configurationDone");
          const answer = await launched;
          assert.ok(answer.success, `launch: ${answer.message}`);
          return client;
        }

        const sessions: DapClient[] = [];
        async function endAll(): Promise<void> {
          for (const client of sessions.splice(0)) {
            const shells = client.terminals.map((t) => t.pid).filter((p): p is number => p !== undefined);
            const programs = (await Promise.all(shells.map((p) => childrenOf(p)))).flat();
            await client.end().catch(() => undefined);
            for (const pid of programs) {
              try {
                process.kill(pid, "SIGKILL");
              } catch {
                // Ended.
              }
            }
          }
        }

        /** One check: passes, or fails as KNOWN_GAPS expects. */
        function check(id: string, fn: () => Promise<string | void>, timeoutMs = 120_000): void {
          it(id, { timeout: timeoutMs }, async (t) => {
            const gap = KNOWN_GAPS[name][id];
            let failure: unknown;
            let detail = "";
            try {
              detail = (await fn()) ?? "";
            } catch (err) {
              failure = err;
            } finally {
              await endAll();
            }
            const record = (result: Check, text: string) => results.push({ adapter: name, tfm, check: id, result, detail: text });
            if (failure && gap) {
              record("expected failure", gap);
              t.diagnostic(`expected failure (${gap}): ${failure instanceof Error ? failure.message : String(failure)}`);
              return;
            }
            if (failure) {
              record("FAILED", failure instanceof Error ? failure.message : String(failure));
              throw failure;
            }
            if (gap) {
              record("FAILED", `passes now; remove it from KNOWN_GAPS (${gap})`);
              assert.fail(`"${id}" passes with ${name} now: remove it from KNOWN_GAPS (${gap}). ${detail}`);
            }
            record("works", detail);
            if (detail) {
              t.diagnostic(detail);
            }
          });
        }

        async function stopAt(client: DapClient, line: number, what = `line ${line}`): Promise<{ threadId: number; frameId: number }> {
          const stop = await client.stopped(60_000);
          assert.ok(stop, `no stop at ${what}; output: ${client.output.slice(-300)}`);
          const threadId = stop.body?.threadId as number;
          const frame = await client.topFrame(threadId);
          assert.equal(frame?.line, line, `stopped at ${frame?.name}:${frame?.line}, expected ${what}`);
          return { threadId, frameId: frame.id };
        }

        // --- launch and breakpoints ---------------------------------------------------------------

        check("launch: stops at a line breakpoint", async () => {
          const started = Date.now();
          const client = await start({ breakpoints: [{ line: L().first }] });
          await stopAt(client, L().first);
          return `${Date.now() - started} ms from the adapter's start to the stop`;
        });

        check("conditional breakpoint", async () => {
          const client = await start({ breakpoints: [{ line: L().loop, condition: "i == 7" }] });
          const { frameId } = await stopAt(client, L().loop);
          assert.equal(await client.evaluate(frameId, "i"), "7");
        });

        for (const [hitCondition, expected] of [["3", ["2"]], [">= 3", ["2", "3", "4"]], ["% 4", ["3", "7"]]] as const) {
          check(`hit count "${hitCondition}"`, async () => {
            const client = await start({ breakpoints: [{ line: L().loop, hitCondition }, { line: L().aftertotal }] });
            const seen: string[] = [];
            for (let k = 0; k < 12; k++) {
              const stop = await client.stopped(30_000);
              assert.ok(stop, "no stop");
              const frame = await client.topFrame(stop.body?.threadId);
              if (frame?.line !== L().loop) {
                break;
              }
              seen.push(await client.evaluate(frame.id, "i"));
              if (seen.length === expected.length) {
                break;
              }
              await client.request("continue", { threadId: stop.body?.threadId });
            }
            assert.deepEqual(seen, [...expected]);
          });
        }

        check("logpoint", async () => {
          const client = await start({ breakpoints: [{ line: L().loop, logMessage: "LOGPOINT i={i} text={text}" }, { line: L().aftertotal }] });
          await stopAt(client, L().aftertotal, "after the loop (a logpoint never stops)");
          const lines = client.output.split("\n").filter((l) => l.includes("LOGPOINT"));
          assert.equal(lines.length, 10, client.output.slice(-500));
          assert.match(lines[9], /i=9 text="?hello"?/);
          return lines[9];
        });

        check("function breakpoint", async () => {
          const client = await start({ functionBreakpoints: [{ name: "Probe.Program.Add" }] });
          const stop = await client.stopped(60_000);
          assert.ok(stop, `no stop; answer: ${JSON.stringify(client.functionBreakpointAnswer?.body ?? client.functionBreakpointAnswer?.message)}`);
          const frame = await client.topFrame(stop.body?.threadId);
          assert.match(frame?.name ?? "", /Add/);
          return `stopped in ${frame?.name}:${frame?.line}`;
        });

        // --- stepping -----------------------------------------------------------------------------

        check("step in, over, out", async () => {
          const client = await start({ breakpoints: [{ line: L().stepin }] });
          let { threadId } = await stopAt(client, L().stepin);
          const step = async (command: string): Promise<{ name: string; line: number }> => {
            await client.request(command, { threadId });
            const stop = await client.stopped(20_000);
            assert.ok(stop, `no stop after ${command}`);
            threadId = stop.body?.threadId;
            const frame = await client.topFrame(threadId);
            return { name: frame?.name ?? "", line: frame?.line ?? 0 };
          };
          const into = await step("stepIn");
          assert.match(into.name, /Add/);
          assert.ok([L().inadd, L().inadd - 1].includes(into.line), `stepIn at ${into.line}`);
          const over = await step("next");
          assert.match(over.name, /Add/);
          const out = await step("stepOut");
          assert.ok([L().stepin, L().afterstep].includes(out.line), `stepOut at ${out.line}`);
          const next = await step("next");
          assert.ok([L().afterstep, L().afterstep + 1].includes(next.line), `next at ${next.line}`);
          return `in ${into.line}, over ${over.line}, out ${out.line}, over ${next.line}`;
        });

        check("step over await", async () => {
          const client = await start({ breakpoints: [{ line: L().inasync }] });
          let { threadId } = await stopAt(client, L().inasync);
          const lines: number[] = [];
          for (let k = 0; k < 2; k++) {
            await client.request("next", { threadId });
            const stop = await client.stopped(20_000);
            assert.ok(stop, "no stop after next");
            threadId = stop.body?.threadId;
            lines.push((await client.topFrame(threadId))?.line ?? 0);
          }
          assert.ok(lines.includes(L().afteryield), `lines ${lines.join(", ")}, expected ${L().afteryield} (after await Task.Yield())`);
          return `lines ${lines.join(", ")}`;
        });

        // --- values -------------------------------------------------------------------------------

        async function atLocals(): Promise<{ client: DapClient; frameId: number; vars: { name: string; value: string; variablesReference: number }[] }> {
          const client = await start({ breakpoints: [{ line: L().locals }] });
          const { frameId } = await stopAt(client, L().locals);
          return { client, frameId, vars: await client.locals(frameId) };
        }
        const byName = (vars: { name: string; value: string; variablesReference: number }[], name: string) =>
          vars.find((v) => v.name === name || v.name.startsWith(`${name} `));

        check("locals", async () => {
          const { vars } = await atLocals();
          assert.equal(byName(vars, "text")?.value, '"hello"');
          assert.equal(byName(vars, "maybe")?.value, "5");
          assert.equal(byName(vars, "none")?.value, "null");
        });

        check("Nullable<T> members", async () => {
          const { client, frameId } = await atLocals();
          assert.equal(await client.evaluate(frameId, "maybe.Value"), "5");
          assert.equal(await client.evaluate(frameId, "none.HasValue"), "false");
        });

        check("string members", async () => {
          const { client, frameId } = await atLocals();
          assert.equal(await client.evaluate(frameId, "text.Length"), "5");
          assert.equal(await client.evaluate(frameId, "text.ToUpper()"), '"HELLO"');
        });

        check("statics", async () => {
          const { client, frameId } = await atLocals();
          assert.equal(await client.evaluate(frameId, "Counter.Instances"), "3");
          assert.equal(await client.evaluate(frameId, "Probe.Counter.Label"), '"static-label"');
        });

        check("[DebuggerDisplay]", async () => {
          const { vars } = await atLocals();
          assert.match(byName(vars, "order")?.value ?? "", /Order 42 \(4 lines\)/);
        });

        check("[DebuggerTypeProxy]", async () => {
          const { client, vars } = await atLocals();
          const children = await client.variables(byName(vars, "basket")?.variablesReference ?? 0);
          assert.ok(children.some((v) => v.name.startsWith("ProxyCount")), children.map((v) => v.name).join(", "));
        });

        check("collections as items", async () => {
          const { client, vars } = await atLocals();
          const order = await client.variables(byName(vars, "order")?.variablesReference ?? 0);
          const lines = await client.variables(byName(order, "Lines")?.variablesReference ?? 0);
          assert.deepEqual(lines.slice(0, 2).map((v) => `${v.name}=${v.value}`), ["[0]=1", "[1]=2"]);
          const prices = await client.variables(byName(vars, "prices")?.variablesReference ?? 0);
          const shown = prices.map((v) => `${v.name}=${v.value}`).join(", ");
          assert.match(shown, /apple/, shown);
          return `prices: ${shown.slice(0, 120)}`;
        });

        check("dates readable", async () => {
          const { vars } = await atLocals();
          const when = byName(vars, "when")?.value ?? "";
          assert.match(when, /2026/, when);
          return when;
        });

        check("lambdas and LINQ in Watch", async () => {
          const { client, frameId } = await atLocals();
          assert.equal(await client.evaluate(frameId, "order.Lines.Where(x => x > 2).Count()"), "2");
          assert.equal(await client.evaluate(frameId, '$"{order.Id}-{text}"'), '"42-hello"');
        });

        check("set variable", async () => {
          const { client, frameId } = await atLocals();
          const scopes = (await client.request("scopes", { frameId })).body?.scopes ?? [];
          const answer = await client.request("setVariable", { variablesReference: scopes[0].variablesReference, name: "text", value: '"changed"' });
          assert.ok(answer.success, answer.message);
          assert.equal(await client.evaluate(frameId, "text"), '"changed"');
        });

        check("thread names", async () => {
          const { client } = await atLocals();
          const threads: { id: number; name: string }[] = (await client.request("threads")).body?.threads ?? [];
          const unnamed = threads.filter((t) => /^<No name>$/i.test(t.name) || t.name.trim() === "");
          if (process.platform === "linux") {
            assert.deepEqual(unnamed, [], threads.map((t) => t.name).join(", "));
          }
          return threads.map((t) => t.name).join(", ");
        });

        // --- exceptions ---------------------------------------------------------------------------

        /** Runs the program to its end with these exception settings; the markers of the stops, with their messages. */
        async function exceptionStops(exceptions: (filters: string[]) => object, args: string[] = []): Promise<{ mark: string; message: string }[]> {
          const caps = new DapClient(dbg);
          const filters = ((await caps.initialize()).body?.exceptionBreakpointFilters ?? []).map((f: { filter: string }) => f.filter);
          await caps.end();
          const client = await start({ launch: launchConfig({ args }), exceptions: exceptions(filters) });
          const stops: { mark: string; message: string }[] = [];
          for (let k = 0; k < 8; k++) {
            const stop = await client.stopOrEnd(30_000);
            if (!stop || stop.event !== "stopped") {
              break;
            }
            const info = await client.request("exceptionInfo", { threadId: stop.body?.threadId });
            const text = `${info.body?.description ?? ""} ${info.body?.details?.message ?? ""} ${stop.body?.text ?? ""}`;
            stops.push({ mark: /(\w+-MARK)/.exec(text)?.[1] ?? "?", message: String(info.body?.details?.message ?? info.body?.description ?? "") });
            await client.request("continue", { threadId: stop.body?.threadId });
          }
          return stops;
        }
        const allFilter = (filters: string[]) => filters.find((f) => /^all$/i.test(f)) ?? "all";
        const unhandledFilter = (filters: string[]) => filters.find((f) => /user-?unhandled/i.test(f)) ?? "user-unhandled";

        check("exceptions: all, with the message", async () => {
          const stops = await exceptionStops((filters) => ({ filters: [allFilter(filters)] }));
          const marks = stops.map((s) => s.mark);
          // ORDER-MARK twice: thrown in the lambda, and again by the await (Visual Studio stops twice too).
          assert.deepEqual(marks, ["IOE-MARK", "ARG-MARK", "ORDER-MARK", "ORDER-MARK"]);
          assert.match(stops[0].message, /IOE-MARK caught in user code/);
          return stops[0].message;
        });

        check("exceptions: user-unhandled", async () => {
          const stops = await exceptionStops((filters) => ({ filters: [unhandledFilter(filters)] }));
          assert.deepEqual(stops.map((s) => s.mark), ["ORDER-MARK"]);
        });

        check("exceptions: a condition names the type", async () => {
          const stops = await exceptionStops((filters) => ({ filters: [], filterOptions: [{ filterId: allFilter(filters), condition: "System.ArgumentException" }] }));
          assert.deepEqual(stops.map((s) => s.mark), ["ARG-MARK"]);
        });

        check("exceptions: unhandled stops, with the message", async () => {
          const stops = await exceptionStops(() => ({ filters: [] }), ["crash"]);
          assert.equal(stops[0]?.mark, "NSE-MARK", JSON.stringify(stops));
          return stops[0].message;
        });

        // --- Set Next Statement, terminal, attach -------------------------------------------------

        check("Set Next Statement (gotoTargets, goto)", async () => {
          const client = await start({ breakpoints: [{ line: L().cursor }] });
          const { threadId } = await stopAt(client, L().cursor);
          assert.ok(client.capabilities.supportsGotoTargetsRequest, "supportsGotoTargetsRequest not announced");
          const targets = await client.request("gotoTargets", { source: { path: probeSrc }, line: L().aftertotal });
          const target = targets.body?.targets?.[0];
          assert.ok(target, `no target: ${targets.message}`);
          const moved = await client.request("goto", { threadId, targetId: target.id });
          assert.ok(moved.success, moved.message);
          await client.stopped(10_000);
          assert.equal((await client.topFrame(threadId))?.line, L().aftertotal);
        });

        check("runInTerminal (integratedTerminal)", async () => {
          const client = await start({ launch: launchConfig({ console: "integratedTerminal" }), breakpoints: [{ line: L().locals }] });
          const stop = await client.stopOrEnd(30_000);
          assert.ok(client.terminals.length > 0, "the debugger did not ask for a terminal (runInTerminal)");
          assert.equal(stop?.event, "stopped", `no stop: ${stop?.event}; output: ${client.output.slice(-300)}`);
          assert.equal((await client.topFrame(stop.body?.threadId))?.line, L().locals);
        });

        check("attach, pause, disconnect leaves the program running", async () => {
          const program = spawn("dotnet", [probeDll(), "wait"], { stdio: ["ignore", "pipe", "ignore"] });
          try {
            let out = "";
            program.stdout.on("data", (chunk: Buffer) => void (out += chunk.toString()));
            const deadline = Date.now() + 20_000;
            while (!out.includes("DONE") && !out.includes("total=") && Date.now() < deadline) {
              await new Promise((r) => setTimeout(r, 100));
            }
            const client = new DapClient(dbg);
            sessions.push(client);
            await client.initialize();
            const attached = client.request("attach", { name: "Attach", type: "csharpLanguageServer.dotnet", request: "attach", processId: program.pid }, 30_000);
            await client.event((m) => m.event === "initialized", 30_000);
            await client.request("setBreakpoints", { source: { path: probeSrc }, breakpoints: [] });
            await client.request("setExceptionBreakpoints", { filters: [] });
            await client.request("configurationDone");
            const answer = await attached;
            assert.ok(answer.success, answer.message);
            let threads: { id: number }[] = [];
            for (let k = 0; k < 40 && threads.length === 0; k++) {
              threads = (await client.request("threads")).body?.threads ?? [];
              if (threads.length === 0) {
                await new Promise((r) => setTimeout(r, 250));
              }
            }
            assert.ok(threads.length > 0, "no threads after the attach");
            const paused = await client.request("pause", { threadId: threads[0].id });
            const stop = await client.stopped(10_000);
            assert.ok(stop, `no stop after pause (${paused.success ? "accepted" : paused.message}); threads ${JSON.stringify(threads)}`);
            await client.request("disconnect", { terminateDebuggee: false });
            await client.event((m: DapMessage) => m.event === "terminated", 5_000);
            await new Promise((r) => setTimeout(r, 500));
            assert.equal(program.exitCode, null, "the program ended with the disconnect");
            client.programs.clear();
          } finally {
            program.kill("SIGKILL");
          }
        });

        // --- stepping into .NET and NuGet code (symbol servers, Source Link) -----------------------

        /** A fresh symbol cache for one check, so the download itself is checked. */
        const freshCache = (label: string): string => {
          const dir = path.join(WORK, "symbolcache", `${name}-${tfm}-${label}`);
          fs.rmSync(dir, { recursive: true, force: true });
          return dir;
        };

        interface Frame {
          id: number;
          name: string;
          line: number;
          source?: { path?: string; name?: string; sourceReference?: number; origin?: string; checksums?: { algorithm: string; checksum: string }[] };
        }

        /** Steps into the call on `line` with these launch options; the top frame, and the text the editor would get for it. */
        async function stepInto(line: number, launch: object, stopWithinMs = 60_000): Promise<{ client: DapClient; frame: Frame; content: string; ms: number }> {
          const client = await start({ launch: launchConfig(launch), breakpoints: [{ line }] });
          const { threadId } = await stopAt(client, line);
          const started = Date.now();
          await client.request("stepIn", { threadId });
          const stop = await client.stopped(stopWithinMs);
          assert.ok(stop, `no stop within ${stopWithinMs} ms after stepIn; output: ${client.output.slice(-400)}`);
          const ms = Date.now() - started;
          const frame = (await client.topFrame(stop.body?.threadId)) as Frame;
          const reference = frame.source?.sourceReference ?? 0;
          assert.ok(reference > 0, `no source reference for ${frame.name} (${JSON.stringify(frame.source)}); output: ${client.output.slice(-400)}`);
          const answer = await client.request("source", { source: frame.source, sourceReference: reference }, 60_000);
          assert.ok(answer.success, `source: ${answer.message}`);
          return { client, frame, content: String(answer.body?.content ?? ""), ms };
        }

        /** The downloaded file in the cache, checked against the checksum the symbols record for it. */
        function checkDownloaded(cache: string, frame: Frame): string {
          const checksum = frame.source?.checksums?.[0];
          assert.equal(checksum?.algorithm, "SHA256", JSON.stringify(frame.source));
          const fileName = path.basename((frame.source?.path ?? "").replace(/\\/g, "/"));
          const files = fs.readdirSync(path.join(cache, "src"), { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && f.name === fileName);
          assert.equal(files.length, 1, `${fileName} in ${cache}/src`);
          const bytes = fs.readFileSync(path.join(files[0].parentPath, files[0].name));
          assert.equal(createHash("sha256").update(bytes).digest("hex"), checksum?.checksum.toLowerCase(), "the downloaded source matches the symbols");
          return path.relative(cache, path.join(files[0].parentPath, files[0].name));
        }

        check("step into framework code (Just My Code off): symbols and Source Link", async () => {
          const cache = freshCache("framework");
          const { client, frame, content, ms } = await stepInto(L().listadd, {
            justMyCode: false,
            symbolOptions: { searchMicrosoftSymbolServer: true, searchNuGetOrgSymbolServer: true, cachePath: cache },
          });
          assert.match(frame.name, /List<int>\.Add\(/);
          assert.match(frame.source?.path ?? "", /System[/\\]Collections[/\\]Generic[/\\]List\.cs$/);
          assert.match(frame.source?.origin ?? "", /^Source Link: https:\/\//);
          assert.match(content, /public void Add\(T item\)/);
          assert.match(content.split("\n")[frame.line - 1] ?? "", /\S/, "the stop is on a line with code");
          assert.match(client.output, /Loaded symbols for 'System\.Private\.CoreLib\.dll' from https:\/\/msdl\.microsoft\.com/);
          const file = checkDownloaded(cache, frame);
          return `${frame.name} line ${frame.line} after ${ms} ms; ${file}`;
        });

        check("step into a NuGet package: nuget.org symbols and Source Link", async () => {
          const cache = freshCache("package");
          const { client, frame, content, ms } = await stepInto(L().jsonadd, {
            justMyCode: false,
            symbolOptions: { searchMicrosoftSymbolServer: true, searchNuGetOrgSymbolServer: true, cachePath: cache },
          });
          assert.match(frame.name, /Newtonsoft\.Json\.dll!Newtonsoft\.Json\.JsonConvert\.SerializeObject\(/);
          assert.match(frame.source?.origin ?? "", /^Source Link: https:\/\/raw\.githubusercontent\.com\/JamesNK\/Newtonsoft\.Json\//);
          assert.match(content, /public static string SerializeObject\(object\? value\)/);
          assert.match(client.output, /Loaded symbols for 'Newtonsoft\.Json\.dll' from https:\/\/symbols\.nuget\.org/);
          const file = checkDownloaded(cache, frame);
          return `${frame.name} line ${frame.line} after ${ms} ms; ${file}`;
        });

        check("symbol server silent: decompiled, no hang", async () => {
          // Takes connections and never answers, like a server behind a dead proxy.
          const sockets: net.Socket[] = [];
          const silent = net.createServer((socket) => void sockets.push(socket));
          await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
          try {
            const url = `http://127.0.0.1:${(silent.address() as net.AddressInfo).port}`;
            const { client, frame, content, ms } = await stepInto(L().jsonadd, {
              justMyCode: false,
              symbolOptions: { searchPaths: [url], searchMicrosoftSymbolServer: false, searchNuGetOrgSymbolServer: false, cachePath: freshCache("silent") },
            });
            assert.equal(frame.source?.origin, "decompiled");
            assert.match(frame.name, /JsonConvert\.SerializeObject\(/);
            assert.match(content, /SerializeObject/);
            assert.match(client.output, /The symbols for 'Newtonsoft\.Json\.dll' are still downloading/);
            assert.ok(ms < 45_000, `the stop took ${ms} ms`);
            return `decompiled ${frame.source?.path} after ${ms} ms`;
          } finally {
            sockets.forEach((s) => s.destroy());
            silent.close();
          }
        }, 180_000);

        check("Just My Code on: no symbol search, the step stays in user code", async () => {
          let requests = 0;
          const server = http.createServer((_, response) => {
            requests++;
            response.writeHead(404).end();
          });
          await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
          try {
            const url = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
            const client = await start({
              launch: launchConfig({ justMyCode: true, symbolOptions: { searchPaths: [url], cachePath: freshCache("jmc") } }),
              breakpoints: [{ line: L().listadd }],
            });
            const { threadId } = await stopAt(client, L().listadd);
            await client.request("stepIn", { threadId });
            await stopAt(client, L().jsonadd, "the next line of Main");
            assert.equal(requests, 0, "a symbol server was asked");
          } finally {
            server.close();
          }
        });

        // --- Razor --------------------------------------------------------------------------------

        async function webBreakpoint(file: string, urlPath: string): Promise<string> {
          const line = markers(file)[path.basename(file).endsWith(".razor") ? "razor" : "cshtml"];
          const port = 52_000 + Math.floor(Math.random() * 5_000);
          const client = await start({
            launch: launchConfig({
              program: path.join(webDir, `bin/Debug/${tfm}/Web.dll`),
              cwd: webDir,
              env: { ASPNETCORE_URLS: `http://127.0.0.1:${port}`, ASPNETCORE_ENVIRONMENT: "Development" },
            }),
            file,
            breakpoints: [{ line }],
          });
          const deadline = Date.now() + 60_000;
          while (!client.output.includes("WEB-READY") && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 200));
          }
          assert.ok(client.output.includes("WEB-READY"), `the app did not start: ${client.output.slice(-400)}`);
          const request = fetch(`http://127.0.0.1:${port}${urlPath}`).catch(() => undefined);
          const stop = await client.stopped(30_000);
          assert.ok(stop, "no stop");
          const frame = await client.topFrame(stop.body?.threadId);
          assert.equal(frame?.line, line, `stopped at ${frame?.source?.path}:${frame?.line}`);
          assert.equal(path.basename(frame?.source?.path ?? ""), path.basename(file));
          // A web app has runtime threads (thread pool, timers): on Linux none is left without a name.
          const threads: { name: string }[] = (await client.request("threads")).body?.threads ?? [];
          const unnamed = threads.filter((t) => /^<No name>$/i.test(t.name) || t.name.trim() === "");
          if (process.platform === "linux") {
            assert.deepEqual(unnamed, [], `threads without a name: ${threads.map((t) => t.name).join(", ")}`);
          }
          await client.request("continue", { threadId: stop.body?.threadId });
          await request;
          return `${frame?.name}; ${threads.length} threads: ${threads.map((t) => t.name).slice(0, 6).join(", ")}`;
        }

        check("breakpoint in a .cshtml (Razor Pages)", () => webBreakpoint(path.join(webDir, "Pages/Index.cshtml"), "/"));
        check("breakpoint in a .razor component", () => webBreakpoint(path.join(webDir, "Components/Hello.razor"), "/hello"));
      });
    }
  });
}
