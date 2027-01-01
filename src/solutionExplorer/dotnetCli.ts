// Stand-in (skeleton, ours). Only `restore`, the one function src/languageServer/ uses: the host's
// restore when it registered one (so the restore shows in its UI), else the original's behaviour
// (dotnet restore with the shared MSBuild environment).

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { currentHost } from "../host/hostWorkspace.js";
import { msbuildEnv } from "../shared/msbuild.js";

const execFileAsync = promisify(execFile);

export async function restore(projectFsPath: string, options: { force?: boolean } = {}): Promise<void> {
  const hostRestore = currentHost()?.restore;
  if (hostRestore) {
    await hostRestore(projectFsPath, { force: options.force === true });
    return;
  }
  const args = ["restore", projectFsPath, ...(options.force ? ["--force"] : [])];
  try {
    await execFileAsync("dotnet", args, { windowsHide: true, env: msbuildEnv() });
  } catch (err) {
    if ((err as { code?: unknown }).code === "ENOENT") {
      throw new Error("The 'dotnet' CLI was not found on PATH. Install the .NET SDK.");
    }
    const stderr = (err as { stderr?: string }).stderr?.trim();
    throw new Error(stderr || (err instanceof Error ? err.message : String(err)));
  }
}
