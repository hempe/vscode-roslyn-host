import { spawn, type ChildProcess } from "node:child_process";
import * as path from "node:path";

const childScript = path.join(__dirname, "child.ts");

export interface Child {
  proc: ChildProcess;
  /** Resolves with the first stdout line. */
  firstLine: Promise<string>;
  /** Resolves with all stdout and the exit code. */
  done: Promise<{ code: number | null; stdout: string; stderr: string }>;
}

/** Starts `test/support/child.ts` in a new Node process, like a second VS Code window. */
export function startChild(...args: string[]): Child {
  const proc = spawn(process.execPath, ["--import", "tsx", childScript, ...args], { stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  let resolveLine: (line: string) => void;
  const firstLine = new Promise<string>((resolve) => (resolveLine = resolve));
  proc.stdout!.on("data", (d: Buffer) => {
    stdout += d.toString();
    const nl = stdout.indexOf("\n");
    if (nl >= 0) {
      resolveLine(stdout.slice(0, nl));
    }
  });
  proc.stderr!.on("data", (d: Buffer) => (stderr += d.toString()));
  const done = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) =>
    proc.on("exit", (code) => {
      resolveLine(stdout.split("\n")[0]);
      resolve({ code, stdout, stderr });
    }),
  );
  return { proc, firstLine, done };
}
