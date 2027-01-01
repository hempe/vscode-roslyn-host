// Installs one version of a downloaded tool into the shared cache (`<root>/<version>/<rid>/`) so
// that no window ever sees a half-installed copy:
//
// - Everything is built in a temp folder next to the target, the `.complete` marker included, and
//   then renamed into place in one step.
// - Two windows installing the same version at once both succeed: the second rename fails, finds a
//   complete copy, and drops its own.
// - A folder without the marker (left by an older version of this code) is moved aside and
//   replaced.
// - Temp folders and downloads of processes that died are cleaned up on the next install.

import { randomBytes } from "node:crypto";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { processAlive } from "./cacheLease.js";

export const COMPLETE_MARKER = ".complete";

/** Leftovers of a dead process are removed only after this long, in case the pid was reused. */
const LEFTOVER_AGE_MS = 60 * 60 * 1000;

export interface InstallSpec {
  /** `<root>/<version>/<rid>`. */
  ridDir: string;
  /** The file that must exist for the copy to be usable, relative to `ridDir`. */
  entryRelPath: string;
  /**
   * Fills `tmpDir` (which it must create) with the tool. `scratch` is a unique file path next to
   * it for the download. Throws on any failure; nothing of it is kept then.
   */
  populate(tmpDir: string, scratch: string): Promise<void>;
}

export type InstallOutcome = "cached" | "installed" | "raced";

export async function isInstalled(ridDir: string, entryRelPath: string): Promise<boolean> {
  const present = (p: string): Promise<boolean> => fsp.access(p).then(() => true, () => false);
  return (await present(path.join(ridDir, COMPLETE_MARKER))) && (await present(path.join(ridDir, entryRelPath)));
}

export async function installVersioned(spec: InstallSpec): Promise<InstallOutcome> {
  const { ridDir, entryRelPath } = spec;
  if (await isInstalled(ridDir, entryRelPath)) {
    return "cached";
  }
  const parent = path.dirname(ridDir);
  await fsp.mkdir(parent, { recursive: true });
  await removeLeftovers(parent, path.basename(ridDir));

  const unique = `${process.pid}-${randomBytes(4).toString("hex")}`;
  const tmpDir = `${ridDir}.tmp-${unique}`;
  const scratch = `${ridDir}.download-${unique}`;
  try {
    await spec.populate(tmpDir, scratch);
    if (!(await fsp.access(path.join(tmpDir, entryRelPath)).then(() => true, () => false))) {
      throw new Error(`The download did not contain ${entryRelPath}.`);
    }
    await fsp.writeFile(path.join(tmpDir, COMPLETE_MARKER), `${path.basename(parent)}\n`);
    return await publish(tmpDir, ridDir, entryRelPath, unique);
  } finally {
    await fsp.rm(scratch, { force: true });
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
}

async function publish(tmpDir: string, ridDir: string, entryRelPath: string, unique: string): Promise<InstallOutcome> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fsp.rename(tmpDir, ridDir);
      return "installed";
    } catch (err) {
      if (await isInstalled(ridDir, entryRelPath)) {
        // Another window finished first; its copy is as good as ours.
        return "raced";
      }
      if (attempt > 0 || !(await fsp.access(ridDir).then(() => true, () => false))) {
        throw err;
      }
      // An incomplete folder is in the way: move it aside (atomic), then delete it.
      const aside = `${ridDir}.broken-${unique}`;
      await fsp.rename(ridDir, aside).catch(() => undefined);
      await fsp.rm(aside, { recursive: true, force: true });
    }
  }
}

/** Removes `<rid>.tmp-<pid>-*` and `<rid>.download-<pid>-*` of processes that are gone. */
async function removeLeftovers(parent: string, rid: string): Promise<void> {
  const names = await fsp.readdir(parent).catch(() => [] as string[]);
  const pattern = new RegExp(`^${rid.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.(tmp|download|broken)-(\\d+)-[0-9a-f]+(\\.raw)?$`);
  for (const name of names) {
    const match = pattern.exec(name);
    if (!match || processAlive(Number(match[2]))) {
      continue;
    }
    const full = path.join(parent, name);
    const stat = await fsp.stat(full).catch(() => undefined);
    if (stat && Date.now() - stat.mtimeMs > LEFTOVER_AGE_MS) {
      await fsp.rm(full, { recursive: true, force: true });
    }
  }
}
