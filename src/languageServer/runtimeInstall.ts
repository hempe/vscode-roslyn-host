// Ours. A .NET runtime of the server's own, for a machine without .NET 10 or newer (one with only
// .NET 8, say): Microsoft's dotnet-install script, at a pinned commit and checked against its pinned
// SHA-512 (downloadPins.ts), installs the runtime alone into this extension's global storage. Nothing
// outside that folder changes (no PATH, no registry); the runtime check (dotnetRuntime.ts) looks there
// after the machine's own places. The user asks for it with a button on the "no runtime" message.
// Free of `vscode`: the controller passes in the download and the process runner.

import * as path from "node:path";
import { installScriptPin } from "../shared/downloadPins.js";
import type { ExpectedFile } from "../shared/httpDownload.js";
import { MIN_RUNTIME_MAJOR } from "./dotnetRuntime.js";

/** A commit of github.com/dotnet/install-scripts; scripts/update-download-pins.ts hashes its scripts. */
export const INSTALL_SCRIPTS_COMMIT = "ee83f9c42135205be4e0503bd472b6f99c9b7d51";
export const INSTALL_SCRIPT_NAMES = ["dotnet-install.sh", "dotnet-install.ps1"] as const;

export const installScriptUrl = (name: string): string =>
  `https://raw.githubusercontent.com/dotnet/install-scripts/${INSTALL_SCRIPTS_COMMIT}/src/${name}`;

export function installScript(platform: NodeJS.Platform): { name: string; url: string; expected: ExpectedFile } {
  const name = platform === "win32" ? "dotnet-install.ps1" : "dotnet-install.sh";
  const expected = installScriptPin(INSTALL_SCRIPTS_COMMIT, name);
  if (!expected) {
    throw new Error(`No pinned checksum for ${name} at ${INSTALL_SCRIPTS_COMMIT}: run npx tsx scripts/update-download-pins.ts.`);
  }
  return { name, url: installScriptUrl(name), expected };
}

/** The folder the runtime goes into, inside the extension's global storage. */
export function privateRuntimeDir(storageDir: string): string {
  return path.join(storageDir, "dotnet-runtime");
}

/** The script's command line: the runtime only (not the SDK), the server's major, this architecture. */
export function installCommand(platform: NodeJS.Platform, arch: string, script: string, dir: string): { command: string; args: string[] } {
  const channel = `${MIN_RUNTIME_MAJOR}.0`;
  if (platform === "win32") {
    return {
      command: "powershell.exe",
      args: [
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script,
        "-Runtime", "dotnet", "-Channel", channel, "-Architecture", arch, "-InstallDir", dir, "-NoPath",
      ],
    };
  }
  return { command: "bash", args: [script, "--runtime", "dotnet", "--channel", channel, "--architecture", arch, "--install-dir", dir, "--no-path"] };
}

export interface InstallDeps {
  platform: NodeJS.Platform;
  arch: string;
  /** The extension's global storage. */
  storageDir: string;
  /** A fresh folder for the script. */
  tempDir: string;
  /** Downloads and checks the file (httpDownload.downloadFile); throws on a mismatch. */
  download(url: string, dest: string, expected: ExpectedFile): Promise<void>;
  /** Runs the command; its exit code and output (stdout and stderr). */
  run(command: string, args: readonly string[]): Promise<{ code: number; output: string }>;
  /** Whether the folder now holds a runtime the server can use (dotnetRuntime.findDotnetRuntime). */
  hasRuntime(dir: string): Promise<boolean>;
}

/** Installs the runtime; resolves with its folder, or throws with what went wrong. */
export async function installPrivateRuntime(deps: InstallDeps): Promise<string> {
  const script = installScript(deps.platform);
  const scriptPath = path.join(deps.tempDir, script.name);
  await deps.download(script.url, scriptPath, script.expected);
  const dir = privateRuntimeDir(deps.storageDir);
  const { command, args } = installCommand(deps.platform, deps.arch, scriptPath, dir);
  const { code, output } = await deps.run(command, args);
  if (code !== 0) {
    const tail = output.trim().split(/\r?\n/).slice(-3).join(" ");
    throw new Error(`dotnet-install exited with code ${code}: ${tail}`);
  }
  if (!(await deps.hasRuntime(dir))) {
    throw new Error(`dotnet-install finished, but there is no .NET ${MIN_RUNTIME_MAJOR} runtime in ${dir}.`);
  }
  return dir;
}
