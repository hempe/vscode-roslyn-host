// Ours. The API's copySettings: an extension that bundled the server copies its users' old settings to
// this extension's once (MIGRATING.md). Free of `vscode`: extension.ts passes in the two places (the
// user's settings and the workspace's) and where each remembers what it did.

import type { SettingCopied, SettingMove } from "../api.js";

/** One place settings live in (user or workspace), and what was copied there before. */
export interface SettingsPlace {
  /** The value set in this place, or undefined. */
  get(key: string): unknown;
  set(key: string, value: unknown): Promise<void>;
  /** Whether this move ran here before. */
  done(id: string): boolean;
  remember(ids: readonly string[]): Promise<void>;
}

/**
 * For each move and place that has not seen it yet: copies a value set under `from` to `to` where `to`
 * is not set, then remembers the move (also when there was nothing to copy). Throws before writing
 * anything when a `to` is not this extension's setting or a `from` is.
 */
export async function copySettings(
  moves: readonly SettingMove[],
  places: { user: SettingsPlace; workspace?: SettingsPlace },
  isOurs: (key: string) => boolean,
): Promise<SettingCopied[]> {
  for (const move of moves) {
    if (!isOurs(move.to)) {
      throw new Error(`copySettings: ${move.to} is not a setting of the C# Language Server extension.`);
    }
    if (isOurs(move.from)) {
      throw new Error(`copySettings: ${move.from} is a setting of this extension, not an old one of yours.`);
    }
  }
  const copied: SettingCopied[] = [];
  for (const [scope, place] of [["user", places.user], ["workspace", places.workspace]] as const) {
    if (!place) {
      continue;
    }
    const ran: string[] = [];
    for (const move of moves) {
      const id = `${move.from}>${move.to}`;
      if (place.done(id)) {
        continue;
      }
      const value = place.get(move.from);
      if (value !== undefined && place.get(move.to) === undefined) {
        await place.set(move.to, value);
        copied.push({ ...move, scope, value });
      }
      ran.push(id);
    }
    if (ran.length > 0) {
      await place.remember(ran);
    }
  }
  return copied;
}
