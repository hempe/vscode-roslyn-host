// The dedicated "C# Language Server" UI: a TreeDataProvider that renders the shared server state as
// live status rows, plus a status-bar item. Both re-render on every state change. Kept intentionally
// simple and data-driven so more rows/sections (or a richer webview) can be added later.

import * as vscode from "vscode";
import { ServerStateStore, ServerStatus } from "./serverState.js";
import { buildRows, PHASE_ICON, PHASE_LABEL, type StatusRow } from "./languageServerStatusRows.js";
import { COMMANDS } from "../identity.js";

export class LanguageServerStatusView implements vscode.TreeDataProvider<StatusRow> {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;

  private status: ServerStatus;

  constructor(state: ServerStateStore) {
    this.status = state.status;
    state.onDidChange((s) => {
      this.status = s;
      this.emitter.fire();
    });
  }

  getTreeItem(row: StatusRow): vscode.TreeItem {
    const item = new vscode.TreeItem(row.label);
    if (row.value !== undefined) {
      item.description = row.value;
    }
    if (row.icon) {
      item.iconPath = new vscode.ThemeIcon(row.icon);
    }
    item.tooltip = row.tooltip ?? (row.value ? `${row.label}: ${row.value}` : row.label);
    return item;
  }

  getChildren(): StatusRow[] {
    return buildRows(this.status);
  }
}

/**
 * A compact status-bar handle that mirrors the server phase. Always visible (even when the server is
 * off) so its action menu — start/stop/restart, logs, cache, settings — is always reachable; clicking
 * opens that QuickPick.
 */
export class LanguageServerStatusBar {
  private readonly item: vscode.StatusBarItem;

  constructor(state: ServerStateStore) {
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 0);
    this.item.command = COMMANDS.showMenu;
    this.render(state.status);
    state.onDidChange((s) => this.render(s));
  }

  private render(s: ServerStatus): void {
    this.item.text = `$(${PHASE_ICON[s.phase]}) C#`;
    this.item.tooltip = s.activity ? `C# Language Server — ${s.activity}` : `C# Language Server — ${PHASE_LABEL[s.phase]}`;
    // Draw attention only when something is wrong; keep the off/idle states quiet and unstyled.
    this.item.backgroundColor =
      s.phase === "failed" ? new vscode.ThemeColor("statusBarItem.errorBackground") : undefined;
    this.item.show();
  }

  dispose(): void {
    this.item.dispose();
  }
}
