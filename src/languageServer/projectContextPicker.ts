// Ours. The command and the status item for a file's project context (projectContext.ts): the
// language status item (the `{}` next to "C#" in the status bar) names the project and framework the
// file is read in, and "Change Project Context…" picks another when there are several.

import * as vscode from "vscode";
import type { LanguageClient } from "vscode-languageclient/node";
import { COMMANDS, PROJECT_CONTEXT_STATUS } from "../identity.js";
import {
  findContext,
  GET_PROJECT_CONTEXTS,
  ProjectContexts,
  REFRESH_FEATURE_PROVIDERS,
  type ProjectContextList,
} from "./projectContext.js";
import type { ServerStatus } from "./serverState.js";

interface State {
  readonly status: ServerStatus;
  readonly onDidChange: vscode.Event<ServerStatus>;
}

const isCSharp = (document: vscode.TextDocument | undefined): document is vscode.TextDocument =>
  document?.languageId === "csharp" && document.uri.scheme === "file";

export function registerProjectContext(getClient: () => LanguageClient | undefined, state: State, contexts: ProjectContexts): vscode.Disposable {
  const item = vscode.languages.createLanguageStatusItem(PROJECT_CONTEXT_STATUS, { language: "csharp" });
  item.name = "C# Project Context";
  item.text = "";

  const query = async (document: vscode.TextDocument): Promise<{ client: LanguageClient; uri: string; list: ProjectContextList } | undefined> => {
    const client = getClient();
    if (!client) {
      return undefined;
    }
    const uri = client.code2ProtocolConverter.asUri(document.uri);
    const list = await client.sendRequest<ProjectContextList>(GET_PROJECT_CONTEXTS, { _vs_textDocument: { uri } });
    return list?._vs_projectContexts?.length ? { client, uri, list } : undefined;
  };

  let refreshing = 0;
  const refresh = async (): Promise<void> => {
    const run = ++refreshing;
    const document = vscode.window.activeTextEditor?.document;
    const found = isCSharp(document) && state.status.phase === "running" ? await query(document).catch(() => undefined) : undefined;
    if (run !== refreshing) {
      return;
    }
    if (!found || !document) {
      item.text = "";
      item.detail = undefined;
      item.command = undefined;
      return;
    }
    const current = contexts.current(found.uri, found.list);
    const several = found.list._vs_projectContexts.length > 1;
    item.text = current?._vs_label ?? "";
    item.detail = current?._vs_is_miscellaneous ? "Not in a loaded project: not all language features are available." : several ? undefined : "Project context";
    item.severity = current?._vs_is_miscellaneous ? vscode.LanguageStatusSeverity.Warning : vscode.LanguageStatusSeverity.Information;
    item.command = several ? { title: "Select Context", command: COMMANDS.changeProjectContext, arguments: [document.uri] } : undefined;
  };

  /**
   * The command, as Microsoft's `csharp.changeProjectContext`: a file (Uri or document; default the
   * active editor's) and optionally `{ projectName, tfm }` to choose without asking (what a Solution
   * Explorer's framework switch passes). Returns the label of the context chosen, or undefined.
   */
  const change = async (target?: vscode.Uri | vscode.TextDocument, wanted?: { projectName: string; tfm?: string }): Promise<string | undefined> => {
    const document =
      target instanceof vscode.Uri ? await vscode.workspace.openTextDocument(target) : (target ?? vscode.window.activeTextEditor?.document);
    if (!isCSharp(document)) {
      void vscode.window.showErrorMessage("Open a C# file to change its project context.");
      return undefined;
    }
    const found = await query(document);
    if (!found) {
      void vscode.window.showErrorMessage("The C# language server is not running or does not know this file.");
      return undefined;
    }
    let context = wanted ? findContext(found.list, wanted) : undefined;
    if (!wanted) {
      const current = contexts.current(found.uri, found.list);
      const picks = found.list._vs_projectContexts
        .map((c) => ({ label: c._vs_label, description: c._vs_id === current?._vs_id ? "current" : undefined, context: c }))
        .sort((a, b) => a.label.localeCompare(b.label));
      context = (await vscode.window.showQuickPick(picks, { placeHolder: "Select the project context of this file" }))?.context;
    }
    if (!context) {
      return undefined;
    }
    contexts.choose(found.uri, found.list, context);
    // The server has the client ask again for diagnostics, semantic tokens, inlay hints...
    await found.client.sendNotification(REFRESH_FEATURE_PROVIDERS, {});
    void refresh();
    return context._vs_label;
  };

  return vscode.Disposable.from(
    item,
    vscode.commands.registerCommand(COMMANDS.changeProjectContext, change),
    vscode.window.onDidChangeActiveTextEditor(() => void refresh()),
    state.onDidChange((status) => {
      if (status.phase !== "running") {
        contexts.clear();
      }
      if (!status.activity) {
        void refresh();
      }
    }),
  );
}
