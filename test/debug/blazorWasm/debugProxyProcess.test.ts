import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  DebugProxyStartError,
  debugProxyCommand,
  listeningUrl,
  startDebugProxy,
  type RunningProxy,
} from "../../../src/debug/blazorWasm/debugProxyProcess.js";

describe("debugProxyCommand", () => {
  it("runs BrowserDebugHost with dotnet exec, the browser's DevTools address and its owner", () => {
    const cmd = debugProxyCommand("/usr/bin/dotnet", "/cache/BrowserDebugHost.dll", 9333, 42, {});
    assert.equal(cmd.command, "/usr/bin/dotnet");
    assert.deepEqual(cmd.args, ["exec", "/cache/BrowserDebugHost.dll", "--OwnerPid", "42", "--DevToolsUrl", "http://127.0.0.1:9333"]);
  });

  it("leaves out the variables that would move it or inject code into it, and keeps the rest", () => {
    const { env } = debugProxyCommand("dotnet", "x.dll", 1, 1, {
      PATH: "/bin",
      DOTNET_ROOT: "/dotnet",
      ASPNETCORE_URLS: "http://localhost:5000",
      aspnetcore_environment: "Development",
      DOTNET_STARTUP_HOOKS: "hook.dll",
      ASPNETCORE_HTTPS_PORTS: "7000",
    });
    assert.deepEqual(env, { PATH: "/bin", DOTNET_ROOT: "/dotnet" });
  });
});

describe("listeningUrl", () => {
  it("reads the address from the proxy's output", () => {
    assert.equal(listeningUrl("info: x\nNow listening on: http://127.0.0.1:43169\nApplication started."), "http://127.0.0.1:43169");
    assert.equal(listeningUrl("Application started."), undefined);
  });
});

describe("startDebugProxy", () => {
  const started: RunningProxy[] = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "csls-proxy-proc-"));
  const script = (name: string, body: string): string => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, body);
    return file;
  };
  afterEach(() => {
    for (const p of started.splice(0)) {
      p.stop();
    }
  });

  it("resolves with the address once the proxy says where it listens", async () => {
    const fake = script("ok.js", "setTimeout(() => console.log('Now listening on: http://127.0.0.1:41234'), 50); setInterval(() => {}, 1000);");
    const proxy = await startDebugProxy({ command: process.execPath, args: [fake], env: process.env });
    started.push(proxy);
    assert.equal(proxy.url, "http://127.0.0.1:41234");
    const ended = new Promise((resolve) => proxy.process.on("close", resolve));
    proxy.stop();
    await ended;
  });

  it("rejects with the proxy's output when it ends first (a missing runtime)", async () => {
    const fake = script("fail.js", "console.error('You must install or update .NET to run this application.'); process.exit(150);");
    await assert.rejects(
      startDebugProxy({ command: process.execPath, args: [fake], env: process.env }),
      (err: unknown) => err instanceof DebugProxyStartError && /exit code 150/.test(err.message) && /install or update \.NET/.test(err.message),
    );
  });

  it("rejects and stops it when it stays silent", async () => {
    const fake = script("silent.js", "setInterval(() => {}, 1000);");
    await assert.rejects(startDebugProxy({ command: process.execPath, args: [fake], env: process.env }, { timeoutMs: 300 }), /did not say where it listens/);
  });

  it("rejects when the command does not exist", async () => {
    await assert.rejects(startDebugProxy({ command: path.join(dir, "no-such-dotnet"), args: [], env: process.env }), DebugProxyStartError);
  });
});
