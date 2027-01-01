// Ours. Starts the Blazor WebAssembly debugging proxy (BrowserDebugHost) for one debug session. The
// proxy sits between VS Code's JavaScript debugger and the browser: it talks the Chrome DevTools
// protocol with both and turns the .NET runtime's debugging messages in the browser into
// breakpoints, stacks and variables of C# code. It is told where the browser's DevTools endpoint
// will be (`--DevToolsUrl`) and quits with the process that owns it (`--OwnerPid`). It prints the
// address it listens on ("Now listening on: http://127.0.0.1:<port>").

import { spawn, type ChildProcess } from "node:child_process";
import { detachedSpawnOptions, killTree } from "../../shared/killProcess.js";

export interface ProxyCommand {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

/**
 * Variables that would move the proxy off its own address or inject code into it (a development
 * server or `dotnet watch` sets them for the app, and VS Code's process may have them too).
 */
const UNWANTED_ENV = [
  "ASPNETCORE_URLS",
  "ASPNETCORE_HTTP_PORTS",
  "ASPNETCORE_HTTPS_PORTS",
  "DOTNET_URLS",
  "ASPNETCORE_ENVIRONMENT",
  "DOTNET_ENVIRONMENT",
  "DOTNET_STARTUP_HOOKS",
  "DOTNET_MODIFIABLE_ASSEMBLIES",
  "ASPNETCORE_HOSTINGSTARTUPASSEMBLIES",
];

export function debugProxyCommand(
  dotnet: string,
  entryPath: string,
  devToolsPort: number,
  ownerPid: number,
  env: NodeJS.ProcessEnv = process.env,
): ProxyCommand {
  const clean: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (!UNWANTED_ENV.includes(key.toUpperCase())) {
      clean[key] = value;
    }
  }
  return {
    command: dotnet,
    args: ["exec", entryPath, "--OwnerPid", String(ownerPid), "--DevToolsUrl", `http://127.0.0.1:${devToolsPort}`],
    env: clean,
  };
}

/** The address in the proxy's "Now listening on: http://127.0.0.1:<port>" line. */
export function listeningUrl(output: string): string | undefined {
  return /Now listening on:\s*(https?:\/\/\S+)/i.exec(output)?.[1];
}

export interface RunningProxy {
  /** `http://127.0.0.1:<port>`. */
  readonly url: string;
  readonly process: ChildProcess;
  stop(): void;
}

export class DebugProxyStartError extends Error {
  constructor(reason: string, output: string) {
    const tail = output.trim().split(/\r?\n/).slice(-8).join("\n");
    super(`The Blazor WebAssembly debugging proxy did not start: ${reason}${tail ? `\n${tail}` : ""}`);
    this.name = "DebugProxyStartError";
  }
}

/** Starts the proxy and resolves once it listens; rejects when it ends or stays silent for `timeoutMs`. */
export function startDebugProxy(command: ProxyCommand, options: { timeoutMs?: number; log?: (text: string) => void } = {}): Promise<RunningProxy> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  return new Promise((resolve, reject) => {
    const child = spawn(command.command, command.args, {
      env: command.env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      ...detachedSpawnOptions,
    });
    let output = "";
    let settled = false;
    const stop = (): void => {
      if (child.exitCode === null && child.signalCode === null) {
        killTree(child);
      }
    };
    const fail = (reason: string): void => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        stop();
        reject(new DebugProxyStartError(reason, output));
      }
    };
    const timer = setTimeout(() => fail(`it did not say where it listens within ${Math.round(timeoutMs / 1000)} seconds.`), timeoutMs);
    const onData = (text: string): void => {
      output += text;
      options.log?.(text);
      const url = listeningUrl(output);
      if (url && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ url, process: child, stop });
      }
    };
    child.stdout.setEncoding("utf8").on("data", onData);
    child.stderr.setEncoding("utf8").on("data", onData);
    child.on("error", (err) => fail(err.message));
    child.on("close", (code) => fail(`it ended with exit code ${code ?? "unknown"}.`));
  });
}
