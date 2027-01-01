// Keeps a registration alive only while the server's phase is "running". The client commands the
// Roslyn server points its code actions, completions and CodeLens at (`roslyn.client.*`,
// `dotnet.test.run`) use it: the C# extensions register the same ids, and VS Code throws "command
// already exists" at whoever registers second, so holding them while our server is off (for instance
// because one of those extensions is enabled) breaks the other extension.

import type { ServerPhase } from "./serverState.js";

interface Disposable {
  dispose(): unknown;
}

interface StateLike {
  readonly status: { phase: ServerPhase };
  onDidChange(listener: (status: { phase: ServerPhase }) => void): Disposable;
}

export function whileRunning(state: StateLike, register: () => Disposable): Disposable {
  let registration: Disposable | undefined;
  const sync = (phase: ServerPhase): void => {
    if (phase === "running" && !registration) {
      registration = register();
    } else if (phase !== "running" && registration) {
      registration.dispose();
      registration = undefined;
    }
  };
  sync(state.status.phase);
  const listening = state.onDidChange((status) => sync(status.phase));
  return {
    dispose: () => {
      listening.dispose();
      registration?.dispose();
      registration = undefined;
    },
  };
}
