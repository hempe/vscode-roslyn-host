// Ours. Something created on first use and kept for the extension's lifetime, such as the test run's
// output channel: the client commands that write to it are registered anew on every server start
// (whileRunning.ts), and creating the channel there made a new "C# Tests (Language Server)" entry in
// the Output view per start.

interface Disposable {
  dispose(): unknown;
}

export function createdOnce<T extends Disposable>(create: () => T): { get(): T; dispose(): void } {
  let made: T | undefined;
  return {
    get: () => (made ??= create()),
    dispose: () => {
      made?.dispose();
      made = undefined;
    },
  };
}
