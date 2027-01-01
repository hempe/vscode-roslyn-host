// Ours. Rerun Source Generators, as Microsoft's C# extension has it (`csharp.rerunSourceGenerators`):
// the server runs every source generator again and updates the generated files. Free of `vscode`.

/** The server's notification (Roslyn's `workspace/_roslyn_refreshSourceGenerators`). */
export const REFRESH_SOURCE_GENERATORS = "workspace/_roslyn_refreshSourceGenerators";

interface Client {
  sendNotification(method: string, params: unknown): Promise<void>;
}

/** Sends the rerun to the running server; false when there is none. */
export async function rerunSourceGenerators(client: Client | undefined): Promise<boolean> {
  if (!client) {
    return false;
  }
  await client.sendNotification(REFRESH_SOURCE_GENERATORS, { forceRegeneration: true });
  return true;
}
