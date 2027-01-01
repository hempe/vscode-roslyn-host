// Which other extension runs its own C# language server, so ours stays off. Pure: the caller passes
// whether an extension is enabled (`vscode.extensions.getExtension(id) !== undefined`, which lists
// only enabled extensions).

import { CONFLICTING_EXTENSIONS } from "../identity.js";

export interface Conflict {
  id: string;
  name: string;
}

/** The first enabled extension of `list` (identity.ts), or undefined. */
export function findConflict(
  isEnabled: (id: string) => boolean,
  list: readonly Conflict[] = CONFLICTING_EXTENSIONS,
): Conflict | undefined {
  const found = list.find((extension) => isEnabled(extension.id));
  return found ? { id: found.id, name: found.name } : undefined;
}

/** What the status view and menu say while the server stays off for `conflict`. */
export function conflictDetail(conflict: Conflict): string {
  return (
    `The ${conflict.name} (${conflict.id}) is enabled and runs its own C# language server, so this one ` +
    "stays off to avoid running two. It starts when that extension is disabled or uninstalled."
  );
}

/** Whether the conflicting extension appeared, went away or changed (then the server restarts). */
export function conflictChanged(previous: Conflict | undefined, next: Conflict | undefined): boolean {
  return previous?.id !== next?.id;
}
