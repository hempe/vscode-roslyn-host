// Ours. The restore the Roslyn server runs by itself: a project that was never restored, or the
// solution when several projects need it (`dotnet_enable_automatic_restore`). The server says so only
// through work-done progress it creates itself, and its restore is the only one it creates with
// `cancellable: true` (Roslyn 5.15, RestoreHandler.RestoreAsync): begin "Restore" / "Restore started",
// a report "Restoring <file name>" per file (again with every line `dotnet restore` writes), end
// "Restore complete". The texts come in the language VS Code asked for, so they are not matched; the
// file name in a report is looked up among the files the server loaded. Free of `vscode` so it is
// unit-tested; languageServerController.ts feeds it from the client's progress middleware.

import { readFile } from "node:fs/promises";
import * as path from "node:path";
import { hostProjects, hostSolution, projectsInSolution } from "../host/hostWorkspace.js";

/** LSP's WorkDoneProgressBegin / Report / End, the fields read here. */
export interface WorkDoneValue {
  kind: "begin" | "report" | "end";
  title?: string;
  message?: string;
  cancellable?: boolean;
}

/**
 * What the status gets: `restoring` the files the server restores right now (absolute paths where
 * known, else the file name as the server wrote it; empty until it names one), undefined when it
 * restores nothing; `activity` the server's own text.
 */
export interface RestoreUpdate {
  restoring: string[] | undefined;
  activity: string | undefined;
}

const NAME_CHAR = /[\p{L}\p{N}_.+-]/u;

/**
 * The file among `candidates` whose name the message holds as a whole name, not as part of a longer one
 * ("App.csproj" is not in "Restoring MyApp.csproj"); the longest such name wins.
 */
export function matchRestoredFile(message: string, candidates: readonly string[]): string | undefined {
  let best: string | undefined;
  for (const candidate of candidates) {
    const name = path.basename(candidate);
    if (name && containsName(message, name) && (!best || name.length > path.basename(best).length)) {
      best = candidate;
    }
  }
  return best;
}

function containsName(message: string, name: string): boolean {
  for (let at = message.indexOf(name); at >= 0; at = message.indexOf(name, at + 1)) {
    const before = message[at - 1];
    const after = message[at + name.length];
    // A letter before it may be a language without spaces ("正在还原Shop.Core.csproj"): only ASCII
    // name characters join the name.
    const joinsBefore = before !== undefined && /[A-Za-z0-9_.+-]/.test(before);
    const joinsAfter = after !== undefined && NAME_CHAR.test(after);
    if (!joinsBefore && !joinsAfter) {
      return true;
    }
  }
  return false;
}

/** A file name with a project, solution or C# file extension in the message, for one no candidate matched. */
function fileNameIn(message: string): string | undefined {
  return /[A-Za-z0-9_.+-]+\.(?:sln|slnx|slnf|csproj|vbproj|fsproj|cs)(?![A-Za-z0-9])/i.exec(message)?.[0];
}

export class RestoreProgress {
  /** Per progress token of a restore under way: the file it restores, once named. */
  private readonly restores = new Map<string | number, { message?: string; file?: string }>();
  private readonly resolved = new Map<string, Promise<string>>();
  private activity: string | undefined;

  constructor(
    private readonly update: (update: RestoreUpdate) => void,
    /** The absolute path of the file a report names, if this side knows it. */
    private readonly resolve: (message: string) => Promise<string | undefined>,
  ) {}

  handle(token: string | number, value: WorkDoneValue): void {
    if (value.kind === "begin") {
      if (value.cancellable !== true) {
        return;
      }
      this.restores.set(token, {});
      this.activity = value.message || value.title;
      this.emit();
      return;
    }
    const restore = this.restores.get(token);
    if (!restore) {
      return;
    }
    if (value.kind === "end") {
      this.restores.delete(token);
      if (this.restores.size === 0) {
        this.activity = undefined;
      }
      this.emit();
      return;
    }
    const message = value.message;
    if (!message || message === restore.message) {
      return;
    }
    restore.message = message;
    let file = this.resolved.get(message);
    if (!file) {
      file = this.resolve(message).then(
        (found) => found ?? fileNameIn(message) ?? message,
        () => fileNameIn(message) ?? message,
      );
      this.resolved.set(message, file);
    }
    void file.then((name) => {
      if (this.restores.get(token) === restore && restore.message === message) {
        restore.file = name;
        this.activity = message;
        this.emit();
      }
    });
  }

  /** The server stopped: its restores are gone with it (the status is replaced anyway). */
  reset(): void {
    this.restores.clear();
    this.resolved.clear();
    this.activity = undefined;
  }

  private emit(): void {
    if (this.restores.size === 0) {
      this.update({ restoring: undefined, activity: undefined });
      return;
    }
    const files = [...new Set([...this.restores.values()].flatMap((r) => (r.file ? [r.file] : [])))];
    this.update({ restoring: files, activity: this.activity });
  }
}

interface StatusLike {
  readonly status: { solution?: string; projects?: string[]; activity?: string };
  update(patch: { restoring?: string[]; activity?: string }): void;
}

interface ClientLike {
  sendRequest(method: string): Promise<unknown>;
}

/**
 * Wires a RestoreProgress to the server's status: `restoring` and `activity` follow the server's own
 * restore. The file a report names is looked up among the loaded solution and projects, the host's
 * (the projects its solution file names), and last the projects the server has loaded
 * (`workspace/_roslyn_restorableProjects`). `current` is false once the client was replaced.
 */
export function followServerRestores(
  state: StatusLike,
  client: () => ClientLike | undefined,
  current: () => boolean,
  hostCandidates: () => Promise<readonly string[]>,
): RestoreProgress {
  let ours: string | undefined;
  return new RestoreProgress(
    ({ restoring, activity }) => {
      if (!current()) {
        return;
      }
      // The activity is the restore's only while it is the one this set: loading may have replaced it.
      const patch: { restoring?: string[]; activity?: string } = { restoring };
      if (activity !== undefined) {
        patch.activity = activity;
      } else if (ours !== undefined && state.status.activity === ours) {
        patch.activity = undefined;
      }
      ours = activity;
      state.update(patch);
    },
    async (message) => {
      const { solution, projects } = state.status;
      const known = [...(solution ? [solution] : []), ...(projects ?? []), ...(await hostCandidates().catch(() => []))];
      const found = matchRestoredFile(message, known);
      if (found) {
        return found;
      }
      const loaded = await client()?.sendRequest("workspace/_roslyn_restorableProjects").catch(() => undefined);
      return Array.isArray(loaded) ? matchRestoredFile(message, loaded.filter((p): p is string => typeof p === "string")) : undefined;
    },
  );
}

/** The host's projects: the loose ones it opened, or the ones its solution file names. */
export async function hostRestoreCandidates(): Promise<readonly string[]> {
  const solution = hostSolution();
  const fromSolution = solution ? projectsInSolution(solution, await readFile(solution, "utf8").catch(() => "")) : [];
  return [...(hostProjects() ?? []), ...fromSolution];
}
