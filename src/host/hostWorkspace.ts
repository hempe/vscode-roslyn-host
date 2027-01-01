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
  return {
    dispose: () => {
      if (host === next) {
        host = undefined;
      }
    },
  };
}

/**
 * Workspace files for these globs as the host sees them: its loose projects when it opened some and
 * only project globs are asked for, else its findFiles hook, else undefined (the caller searches).
 */
export async function hostFiles(globs: readonly string[]): Promise<readonly string[] | undefined> {
  if (projects && globs.every((glob) => /proj\}?$/.test(glob))) {
    return projects;
  }
  return host?.findFiles ? await host.findFiles(globs) : undefined;
}

/**
 * The project files a .sln or .slnx names, resolved against the solution's folder. Enough for the
 * restore check; solution folders and other items are skipped.
 */
export function projectsInSolution(solutionFile: string, text: string): string[] {
  const dir = path.dirname(solutionFile);
  const found = solutionFile.toLowerCase().endsWith(".slnx")
    ? [...text.matchAll(/<Project\b[^>]*\bPath\s*=\s*"([^"]+)"/gi)].map((m) => m[1])
    : [...text.matchAll(/^Project\([^)]*\)\s*=\s*"[^"]*"\s*,\s*"([^"]+)"/gim)].map((m) => m[1]);
  return found
    .filter((p) => /\.(cs|fs|vb)proj$/i.test(p))
    .map((p) => path.resolve(dir, p.replace(/\\/g, path.sep)));
}
