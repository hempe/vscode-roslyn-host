// Ours (skeleton). What the host extension (a Solution Explorer) tells this extension through the API:
// the active solution or the loose projects to load. The stand-ins under src/solutionExplorer/ read
// it, so the extracted language-server files keep their imports unchanged.

import * as path from "node:path";

type Listener = () => void;

let solution: string | undefined;
let projects: readonly string[] | undefined;
const listeners = new Set<Listener>();

/** The solution file the host opened, if any (absolute path). */
export function hostSolution(): string | undefined {
  return solution;
}

/** The loose projects the host opened, if any (absolute paths). */
export function hostProjects(): readonly string[] | undefined {
  return projects;
}

export function setHostSolution(file: string | undefined): void {
  solution = file ? path.resolve(file) : undefined;
  projects = undefined;
  fire();
}

export function setHostProjects(files: readonly string[]): void {
  projects = files.map((f) => path.resolve(f));
  solution = undefined;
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
