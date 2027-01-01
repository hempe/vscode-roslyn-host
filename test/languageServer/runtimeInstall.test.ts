// Ours. Installing a private .NET runtime for the server with Microsoft's dotnet-install script
// (src/languageServer/runtimeInstall.ts), when the machine has none new enough: which script, checked
// against which checksum, run how, and what counts as success.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";
import { INSTALL_SCRIPT_PINS } from "../../src/shared/downloadPins.js";
import {
  INSTALL_SCRIPTS_COMMIT,
  installCommand,
  installPrivateRuntime,
  installScript,
  privateRuntimeDir,
} from "../../src/languageServer/runtimeInstall.js";

describe("installScript", () => {
  it("is the shell script on Linux and macOS and the PowerShell one on Windows, from a pinned commit", () => {
    for (const [platform, name] of [["linux", "dotnet-install.sh"], ["darwin", "dotnet-install.sh"], ["win32", "dotnet-install.ps1"]] as const) {
      const script = installScript(platform);
      assert.equal(script.name, name);
      assert.equal(script.url, `https://raw.githubusercontent.com/dotnet/install-scripts/${INSTALL_SCRIPTS_COMMIT}/src/${name}`);
      assert.match(script.expected.sha512, /^[0-9a-f]{128}$/);
      assert.ok((script.expected.size ?? 0) > 10_000);
    }
  });

  it("has a pin for exactly the pinned commit", () => {
    assert.match(INSTALL_SCRIPTS_COMMIT, /^[0-9a-f]{40}$/);
    assert.deepEqual(Object.keys(INSTALL_SCRIPT_PINS), [INSTALL_SCRIPTS_COMMIT]);
  });
});

describe("installCommand", () => {
  it("installs only the .NET runtime, channel 10.0, into the folder, without touching PATH (bash)", () => {
    const { command, args } = installCommand("linux", "arm64", "/s/dotnet-install.sh", "/store/dotnet-runtime");
    assert.equal(command, "bash");
    assert.deepEqual(args, ["/s/dotnet-install.sh", "--runtime", "dotnet", "--channel", "10.0", "--architecture", "arm64", "--install-dir", "/store/dotnet-runtime", "--no-path"]);
  });

  it("runs the PowerShell script with no profile and no prompts on Windows", () => {
    const { command, args } = installCommand("win32", "x64", "C:\\s\\dotnet-install.ps1", "C:\\store\\dotnet-runtime");
    assert.equal(command, "powershell.exe");
    assert.deepEqual(args, [
      "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", "C:\\s\\dotnet-install.ps1",
      "-Runtime", "dotnet", "-Channel", "10.0", "-Architecture", "x64", "-InstallDir", "C:\\store\\dotnet-runtime", "-NoPath",
    ]);
  });
});

describe("installPrivateRuntime", () => {
  const storage = path.resolve("/store");

  function deps(outcome: { code: number; output?: string; found?: boolean }) {
    const calls: string[] = [];
    return {
      calls,
      deps: {
        platform: "linux" as NodeJS.Platform,
        arch: "x64",
        storageDir: storage,
        tempDir: path.resolve("/tmp/x"),
        download: async (url: string, dest: string, expected: { sha512: string }) => {
          calls.push(`download ${url} ${dest} ${expected.sha512.slice(0, 8)}`);
        },
        run: async (command: string, args: readonly string[]) => {
          calls.push(`run ${command} ${args.join(" ")}`);
          return { code: outcome.code, output: outcome.output ?? "" };
        },
        hasRuntime: async (dir: string) => {
          calls.push(`check ${dir}`);
          return outcome.found ?? true;
        },
      },
    };
  }

  it("downloads the pinned script, runs it into the extension's storage and checks the result", async () => {
    const { calls, deps: d } = deps({ code: 0 });
    const dir = await installPrivateRuntime(d);
    assert.equal(dir, privateRuntimeDir(storage));
    assert.equal(dir, path.join(storage, "dotnet-runtime"));
    const script = path.join(path.resolve("/tmp/x"), "dotnet-install.sh");
    assert.deepEqual(calls, [
      `download ${installScript("linux").url} ${script} ${installScript("linux").expected.sha512.slice(0, 8)}`,
      `run ${installCommand("linux", "x64", script, dir).command} ${installCommand("linux", "x64", script, dir).args.join(" ")}`,
      `check ${dir}`,
    ]);
  });

  it("fails with the script's last lines when it exits with an error", async () => {
    const { deps: d } = deps({ code: 1, output: "dotnet-install: Downloading...\\ndotnet-install: Could not find .NET Runtime with version = 10.0.x\\n" });
    await assert.rejects(installPrivateRuntime(d), /exited with code 1.*Could not find/s);
  });

  it("fails when the script succeeded but no .NET 10 runtime is there", async () => {
    const { deps: d } = deps({ code: 0, found: false });
    await assert.rejects(installPrivateRuntime(d), /no \.NET 10 runtime/);
  });
});
