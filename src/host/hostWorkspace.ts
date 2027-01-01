// Ours. What the host extension (a Solution Explorer) tells this extension through the API: the active
// solution, the loose projects to load, or that it has several solutions and none chosen yet; and the
// hooks it plugs in (registerHost). The stand-ins under src/solutionExplorer/ read it, so the
// extracted language-server files keep their imports unchanged.

import * as path from "node:path";
import type { CSharpLanguageServerHost } from "../api.js";

type Listener = () => void;

let solution: string | undefined;
let projects: readonly string[] | undefined;
let choice: readonly string[] | undefined;
let host: CSharpLanguageServerHost | undefined;
const listeners = new Set<Listener>();
/**
 * Set while a host registered with `opensWorkspace` has not said yet what to load: the loads waiting
 * for it (hostChoice). Cleared by its first call, its dispose, or the time limit.
 */
let pendingChoice: Set<(why: "told" | "timeout" | "none") => void> | undefined;

/** How long the server's load waits for a host with `opensWorkspace` to say what to load. */
export const HOST_CHOICE_TIMEOUT_MS = 30_000;

/** The solution file the host opened, if any (absolute path). */
export function hostSolution(): string | undefined {
  return solution;
}

/** The loose projects the host opened, if any (absolute paths). */
export function hostProjects(): readonly string[] | undefined {
  return projects;
}

/** The solutions the host is choosing among (nothing loads meanwhile), if it is. */
export function hostSolutionChoice(): readonly string[] | undefined {
  return choice;
}

export function setHostSolution(file: string | undefined): void {
  solution = file ? path.resolve(file) : undefined;
  projects = undefined;
  choice = undefined;
  fire();
}

export function setHostProjects(files: readonly string[]): void {
  projects = files.map((f) => path.resolve(f));
  solution = undefined;
  choice = undefined;
  fire();
}

/** Several solutions and none chosen: the server loads nothing until the host opens one. */
export function awaitHostSolutionChoice(candidates: readonly string[]): void {
  choice = candidates.map((f) => path.resolve(f));
  solution = undefined;
  projects = undefined;
  fire();
}

export function onDidChangeHostWorkspace(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function fire(): void {
  releaseChoice("told");
  for (const listener of [...listeners]) {
    listener();
  }
}

/** The hooks of the registered host, if one is registered. */
export function currentHost(): CSharpLanguageServerHost | undefined {
  return host;
}

/** Plugs a host's hooks in; one host at a time (one Solution Explorer drives the server). */
export function registerHost(next: CSharpLanguageServerHost): { dispose(): void } {
  if (host) {
    throw new Error("A host is already registered with the C# language server; dispose its registration first.");
  }
  host = next;
  // A host that spoke before it registered has nothing left to wait for.
  if (next.opensWorkspace && solution === undefined && projects === undefined && choice === undefined) {
    pendingChoice = new Set();
  }
  return {
    dispose: () => {
      if (host === next) {
        host = undefined;
        releaseChoice("none");
      }
    },
  };
}

/**
 * Waits until a host that registered with `opensWorkspace` has said what to load (openSolution,
 * openProjects, awaitSolutionChoice or closeSolution), so the server's first load is the host's choice
 * and not one it throws away again. `told`: the host spoke; `timeout`: it did not within `timeoutMs`
 * (the load goes on, and later loads do not wait again); `none`: there was nothing to wait for.
 */
export function hostChoice(timeoutMs = HOST_CHOICE_TIMEOUT_MS): Promise<"told" | "timeout" | "none"> {
  const waiters = pendingChoice;
  if (!waiters) {
    return Promise.resolve("none");
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (pendingChoice === waiters) {
        releaseChoice("timeout");
      }
    }, timeoutMs);
    waiters.add((why) => {
      clearTimeout(timer);
      resolve(why);
    });
  });
}

function releaseChoice(why: "told" | "timeout" | "none"): void {
  const waiters = pendingChoice;
  pendingChoice = undefined;
  for (const waiter of waiters ?? []) {
    waiter(why);
  }
}

/**
 * Workspace files for these globs as the host sees them: its loose projects when it opened some and
 * only project globs are asked for, else its findFiles hook, else undefined (the caller searches).
 */
export async function hostFiles(globs: readonly string[]): Promise<readonly string[] | undefined> {
  await hostChoice();
  if (projects && globs.every((glob) => /proj\}?$/.test(glob))) {
    return projects;
  }
  return host?.findFiles ? await host.findFiles(globs) : undefined;
}

/**
 * The project files a .sln, .slnx or .slnf names, resolved against the solution's folder. Enough for
 * the restore check; solution folders and other items are skipped. A solution filter (.slnf, JSON)
 * lists its projects relative to the folder of the solution it names (`solution.path`, relative to the
 * filter), as MSBuild and Roslyn read it.
 */
export function projectsInSolution(solutionFile: string, text: string): string[] {
  if (solutionFile.toLowerCase().endsWith(".slnf")) {
    return projectsInFilter(solutionFile, text);
  }
  const dir = path.dirname(solutionFile);
  const found = solutionFile.toLowerCase().endsWith(".slnx")
    ? [...text.matchAll(/<Project\b[^>]*\bPath\s*=\s*"([^"]+)"/gi)].map((m) => m[1])
    : [...text.matchAll(/^Project\([^)]*\)\s*=\s*"[^"]*"\s*,\s*"([^"]+)"/gim)].map((m) => m[1]);
  return found
    .filter((p) => /\.(cs|fs|vb)proj$/i.test(p))
    .map((p) => path.resolve(dir, p.replace(/\\/g, path.sep)));
}

function projectsInFilter(filterFile: string, text: string): string[] {
  let solution: { path?: unknown; projects?: unknown } | undefined;
  try {
    // Visual Studio writes the file with a byte order mark.
    solution = (JSON.parse(text.replace(/^\uFEFF/, "")) as { solution?: { path?: unknown; projects?: unknown } }).solution;
  } catch {
    return [];
  }
  if (typeof solution?.path !== "string" || !Array.isArray(solution.projects)) {
    return [];
  }
  const native = (p: string) => p.replace(/[\\/]/g, path.sep);
  const dir = path.dirname(path.resolve(path.dirname(filterFile), native(solution.path)));
  return solution.projects
    .filter((p): p is string => typeof p === "string" && /\.(cs|fs|vb)proj$/i.test(p))
    .map((p) => path.resolve(dir, native(p)));
}
