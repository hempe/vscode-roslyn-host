// Stand-in (skeleton, ours). In the original extension the Solution Explorer decides the active
// solution (remembered choice, setting, the only one, or ask). Here the host extension sets it through
// the API (openSolution / openProjects / awaitSolutionChoice); the shape is what src/languageServer/
// uses.

import { hostChoice, hostSolution, hostSolutionChoice, onDidChangeHostWorkspace } from "../../host/hostWorkspace.js";

export type Resolution =
  | { kind: "active"; solution: string; reason: "remembered" | "setting" | "only" }
  | { kind: "choose"; candidates: readonly string[] }
  | { kind: "none" };

export class ActiveSolutionState {
  get current(): Resolution {
    const solution = hostSolution();
    const candidates = hostSolutionChoice();
    if (solution) {
      return { kind: "active", solution, reason: "setting" };
    }
    return candidates ? { kind: "choose", candidates } : { kind: "none" };
  }

  get activeSolution(): string | undefined {
    return hostSolution();
  }

  get choicePending(): boolean {
    return this.current.kind === "choose";
  }

  /** What the handshake loads; waits first for a host that said it opens the workspace (hostChoice). */
  async refresh(): Promise<Resolution> {
    await hostChoice();
    return this.current;
  }

  onDidChange(listener: () => void): () => void {
    return onDidChangeHostWorkspace(listener);
  }
}

const state = new ActiveSolutionState();

export function getActiveSolution(): ActiveSolutionState {
  return state;
}
