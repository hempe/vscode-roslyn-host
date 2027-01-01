// Ours. The project context of a file: a file of a multi-targeted project (or one that several
// projects include) is read by the server in one of them at a time, which decides what `#if NET8_0`
// means for IntelliSense and diagnostics. The chosen context is stamped on every request about the
// file (`_vs_projectContext`), as Microsoft's C# extension does (its `csharp.changeProjectContext`).
// Free of `vscode`; the command and the status item are in projectContextPicker.ts.
//
// Ported from the probe on Shinobi .NET Studio's branch probe/own-roslyn-ls (ownRoslynServer.ts).

/** One project (and target framework) a file is in, as `textDocument/_vs_getProjectContexts` lists it. */
export interface ProjectContext {
  _vs_id: string;
  /** "Multi (net8.0)", or the project name alone. */
  _vs_label: string;
  _vs_kind: number;
  _vs_is_miscellaneous?: boolean;
}

export interface ProjectContextList {
  _vs_projectContexts: ProjectContext[];
  _vs_defaultIndex: number;
  /** The same for every file of the same projects: a choice holds for all of them. */
  _vs_key: string;
}

export const GET_PROJECT_CONTEXTS = "textDocument/_vs_getProjectContexts";
/** Tells the server to have the client ask again (diagnostics, semantic tokens) after a switch. */
export const REFRESH_FEATURE_PROVIDERS = "workspace/featureProviders/_vs_refresh";

interface DocumentRef {
  uri?: unknown;
  _vs_projectContext?: unknown;
}

export class ProjectContexts {
  /** The server's key of a file's projects → the context chosen for them. */
  private readonly chosen = new Map<string, ProjectContext>();
  /** A file (its URI as the server sees it) → the key of its projects. */
  private readonly keys = new Map<string, string>();

  /** Notes which projects a file is in (from a context list the server sent for it). */
  remember(uri: string, list: ProjectContextList): void {
    this.keys.set(uri, list._vs_key);
  }

  choose(uri: string, list: ProjectContextList, context: ProjectContext): void {
    this.remember(uri, list);
    this.chosen.set(list._vs_key, context);
  }

  /** The context the file is read in: the chosen one while the server still lists it, else its default. */
  current(uri: string, list: ProjectContextList): ProjectContext | undefined {
    this.remember(uri, list);
    const chosen = this.chosen.get(list._vs_key);
    return list._vs_projectContexts.find((c) => c._vs_id === chosen?._vs_id) ?? list._vs_projectContexts[list._vs_defaultIndex];
  }

  /** Adds the chosen context to a request's document (`textDocument` or `_vs_textDocument`), if any. */
  stamp(params: unknown): void {
    if (typeof params !== "object" || params === null) {
      return;
    }
    const p = params as { textDocument?: DocumentRef | null; _vs_textDocument?: DocumentRef | null };
    const doc = p.textDocument ?? p._vs_textDocument;
    if (!doc || typeof doc.uri !== "string") {
      return;
    }
    const key = this.keys.get(doc.uri);
    const context = key === undefined ? undefined : this.chosen.get(key);
    if (context) {
      doc._vs_projectContext = context;
    }
  }

  /** A restarted server has new ids: every file starts from its default again. */
  clear(): void {
    this.chosen.clear();
    this.keys.clear();
  }
}

/** The context for a project and framework, the arguments Microsoft's command takes from Solution Explorers. */
export function findContext(list: ProjectContextList, wanted: { projectName: string; tfm?: string }): ProjectContext | undefined {
  const full = wanted.tfm ? `${wanted.projectName} (${wanted.tfm})` : undefined;
  return (
    (full ? list._vs_projectContexts.find((c) => c._vs_label === full) : undefined) ??
    list._vs_projectContexts.find((c) => c._vs_label === wanted.projectName)
  );
}
