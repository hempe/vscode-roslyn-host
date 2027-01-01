// Ours. A DAP client for the suite that talks to a debugger the way VS Code does: through the
// extension's proxy (NetcoredbgProxyAdapter with the debugger's features), with VS Code's request
// shapes, and answering `runInTerminal` as VS Code does (only `shellProcessId`, never the program's
// `processId`: microsoft/vscode#61640).

import { spawn, type ChildProcess } from "node:child_process";
import { NetcoredbgProxyAdapter } from "../../../src/debug/netcoredbgProxy.js";
import { readCommFromProc } from "../../../src/debug/threadNames.js";
import type { AdapterUnderTest } from "./adapters.js";

export interface DapMessage {
  seq: number;
  type: "request" | "response" | "event";
  command?: string;
  event?: string;
  request_seq?: number;
  success?: boolean;
  message?: string;
  arguments?: Record<string, unknown>;
  body?: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
}

interface OutputChannelLike {
  append(text: string): void;
  appendLine(text: string): void;
}

export class DapClient {
  private readonly proxy: NetcoredbgProxyAdapter;
  private seq = 1;
  private readonly pending = new Map<number, (m: DapMessage) => void>();
  private readonly waiters: { pred: (m: DapMessage) => boolean; resolve: (m: DapMessage | undefined) => void }[] = [];
  readonly events: DapMessage[] = [];
  output = "";
  log = "";
  capabilities: Record<string, any> = {}; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** The shells `runInTerminal` started (like VS Code's integrated terminal). */
  readonly terminals: ChildProcess[] = [];
  /** The programs the debugger reported (`process` events). */
  readonly programs = new Set<number>();
  private ended = false;
  /** Answers the suite keeps for its messages. */
  breakpointAnswer?: DapMessage;
  functionBreakpointAnswer?: DapMessage;

  constructor(readonly adapter: AdapterUnderTest) {
    const channel: OutputChannelLike = { append: (t) => void (this.log += t), appendLine: (t) => void (this.log += `${t}\n`) };
    this.proxy = new NetcoredbgProxyAdapter(
      adapter.command,
      adapter.args,
      channel as never,
      undefined,
      undefined,
      undefined,
      readCommFromProc,
      adapter.features,
    );
    this.proxy.onDidSendMessage((m) => this.receive(m as DapMessage));
  }

  private receive(message: DapMessage): void {
    if (message.type === "response") {
      this.pending.get(message.request_seq as number)?.(message);
      this.pending.delete(message.request_seq as number);
      return;
    }
    if (message.type === "request") {
      this.reverse(message);
      return;
    }
    if (message.event === "output") {
      this.output += String(message.body?.output ?? "");
    }
    if (message.event === "process" && typeof message.body?.systemProcessId === "number") {
      this.programs.add(message.body.systemProcessId);
    }
    if (message.event === "terminated") {
      this.ended = true;
    }
    const waiter = this.waiters.find((w) => w.pred(message));
    if (waiter) {
      this.waiters.splice(this.waiters.indexOf(waiter), 1);
      waiter.resolve(message);
    } else {
      this.events.push(message);
    }
  }

  private reverse(request: DapMessage): void {
    const args = request.arguments ?? {};
    if (request.command === "runInTerminal") {
      // VS Code runs the command in a shell of a new terminal and answers with that shell's id.
      const quoted = (args.args as string[]).map((a) => `'${String(a).replace(/'/g, `'\\''`)}'`).join(" ");
      const env = Object.fromEntries(
        Object.entries((args.env as Record<string, string | null>) ?? {}).filter((e): e is [string, string] => e[1] !== null),
      );
      const shell: ChildProcess = spawn("/bin/sh", ["-c", `${quoted}; true`], { cwd: args.cwd as string, env: { ...process.env, ...env }, stdio: "ignore" });
      this.terminals.push(shell);
      this.send({ type: "response", request_seq: request.seq, command: request.command, success: true, body: { shellProcessId: shell.pid } });
      return;
    }
    this.send({ type: "response", request_seq: request.seq, command: request.command, success: false, message: "not supported" });
  }

  private send(message: Omit<DapMessage, "seq">): number {
    const seq = this.seq++;
    this.proxy.handleMessage({ seq, ...message } as never);
    return seq;
  }

  request(command: string, args: object = {}, timeoutMs = 20_000): Promise<DapMessage> {
    return new Promise((resolve) => {
      const seq = this.seq;
      const timer = setTimeout(() => {
        this.pending.delete(seq);
        resolve({ seq: 0, type: "response", command, success: false, message: `no answer to ${command} within ${timeoutMs} ms` });
      }, timeoutMs);
      this.pending.set(seq, (m) => {
        clearTimeout(timer);
        resolve(m);
      });
      this.send({ type: "request", command, arguments: args as Record<string, unknown> });
    });
  }

  /** The next event that matches (an earlier one that nobody took counts too), or undefined after the time limit. */
  event(pred: (m: DapMessage) => boolean, timeoutMs = 30_000): Promise<DapMessage | undefined> {
    const found = this.events.find(pred);
    if (found) {
      this.events.splice(this.events.indexOf(found), 1);
      return Promise.resolve(found);
    }
    return new Promise((resolve) => {
      const waiter = { pred, resolve };
      this.waiters.push(waiter);
      setTimeout(() => {
        const i = this.waiters.indexOf(waiter);
        if (i >= 0) {
          this.waiters.splice(i, 1);
          resolve(undefined);
        }
      }, timeoutMs);
    });
  }

  stopped(timeoutMs = 30_000): Promise<DapMessage | undefined> {
    return this.event((m) => m.event === "stopped", timeoutMs);
  }

  /** A stop, or the end of the session, whichever comes first. */
  stopOrEnd(timeoutMs = 30_000): Promise<DapMessage | undefined> {
    return this.event((m) => m.event === "stopped" || m.event === "terminated" || m.event === "exited", timeoutMs);
  }

  async initialize(): Promise<DapMessage> {
    const answer = await this.request("initialize", {
      clientID: "vscode",
      clientName: "Visual Studio Code",
      adapterID: "csharpLanguageServer.dotnet",
      linesStartAt1: true,
      columnsStartAt1: true,
      pathFormat: "path",
      supportsRunInTerminalRequest: true,
      supportsVariableType: true,
      supportsVariablePaging: true,
      supportsProgressReporting: true,
      supportsStartDebuggingRequest: true,
    });
    this.capabilities = answer.body ?? {};
    return answer;
  }

  async topFrame(threadId: number): Promise<{ id: number; name: string; line: number; source?: { path?: string } } | undefined> {
    const answer = await this.request("stackTrace", { threadId, startFrame: 0, levels: 20 });
    return answer.body?.stackFrames?.[0];
  }

  async frames(threadId: number): Promise<{ id: number; name: string; line: number }[]> {
    return (await this.request("stackTrace", { threadId, startFrame: 0, levels: 20 })).body?.stackFrames ?? [];
  }

  async locals(frameId: number): Promise<{ name: string; value: string; variablesReference: number }[]> {
    const scopes = (await this.request("scopes", { frameId })).body?.scopes ?? [];
    return scopes[0] ? this.variables(scopes[0].variablesReference) : [];
  }

  async variables(variablesReference: number): Promise<{ name: string; value: string; variablesReference: number }[]> {
    return variablesReference ? ((await this.request("variables", { variablesReference })).body?.variables ?? []) : [];
  }

  /** The value, or throws with the debugger's message. */
  async evaluate(frameId: number, expression: string, context = "watch"): Promise<string> {
    const answer = await this.request("evaluate", { expression, frameId, context });
    if (!answer.success) {
      throw new Error(`${expression}: ${answer.message ?? JSON.stringify(answer.body)}`);
    }
    return String(answer.body?.result);
  }

  get hasEnded(): boolean {
    return this.ended;
  }

  /** Stop, as VS Code's Stop button: the program ends too; then every process of the session is gone. */
  async end(): Promise<void> {
    if (!this.ended) {
      await this.request("disconnect", { terminateDebuggee: true }, 5_000);
      await this.event((m) => m.event === "terminated", 5_000);
    }
    this.proxy.dispose();
    for (const pid of this.programs) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Ended.
      }
    }
    for (const shell of this.terminals) {
      shell.kill("SIGKILL");
    }
  }
}
