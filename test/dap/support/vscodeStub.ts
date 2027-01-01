// Ours. The little of `vscode` the debugger proxy (src/debug/netcoredbgProxy.ts) touches, so the DAP
// suite can run it in plain Node, as the extension does in VS Code. register.cjs maps `vscode` here.

type Listener<T> = (value: T) => void;

export class EventEmitter<T> {
  private listeners: Listener<T>[] = [];
  readonly event = (listener: Listener<T>): { dispose(): void } => {
    this.listeners.push(listener);
    return { dispose: () => void (this.listeners = this.listeners.filter((l) => l !== listener)) };
  };
  fire(value: T): void {
    for (const listener of [...this.listeners]) {
      listener(value);
    }
  }
  dispose(): void {
    this.listeners = [];
  }
}

/** What the proxy showed the user, for the checks. */
export const shownErrors: string[] = [];

export const window = {
  showErrorMessage: async (message: string): Promise<undefined> => {
    shownErrors.push(message);
    return undefined;
  },
};
