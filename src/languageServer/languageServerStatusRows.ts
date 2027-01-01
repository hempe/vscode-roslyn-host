// The rows of the status view, computed from the server state. Pure (no `vscode`), so what the view
// says in each phase is unit-tested; languageServerStatusView.ts renders them.

import * as path from "node:path";
import type { ServerPhase, ServerStatus } from "./serverState.js";

export interface StatusRow {
  label: string;
  value?: string;
  icon?: string;
  tooltip?: string;
}

export const PHASE_LABEL: Record<ServerPhase, string> = {
  disabled: "Disabled",
  msExtConflict: "Off — another C# extension is active",
  downloading: "Downloading server…",
  starting: "Starting…",
  running: "Running",
  restarting: "Restarting…",
  stopped: "Stopped",
  failed: "Failed",
};

export const PHASE_ICON: Record<ServerPhase, string> = {
  disabled: "circle-slash",
  msExtConflict: "warning",
  downloading: "cloud-download",
  starting: "loading~spin",
  running: "pass-filled",
  restarting: "loading~spin",
  stopped: "primitive-square",
  failed: "error",
};

export function buildRows(s: ServerStatus): StatusRow[] {
  const rows: StatusRow[] = [{ label: PHASE_LABEL[s.phase], icon: PHASE_ICON[s.phase] }];

  if (s.activity) {
    rows.push({ label: s.activity, icon: "loading~spin" });
  }
  if (s.version) {
    rows.push({ label: "Version", value: s.version, icon: "tag" });
  }
  if (s.rid) {
    rows.push({ label: "Platform", value: s.launch ? `${s.rid} (${s.launch})` : s.rid, icon: "device-desktop" });
  }
  if (s.solution) {
    rows.push({ label: "Solution", value: path.basename(s.solution), icon: "file-code", tooltip: s.solution });
  } else if (s.projects && s.projects.length > 0) {
    rows.push({ label: "Projects", value: String(s.projects.length), icon: "folder-library" });
  }
  if (s.razor) {
    rows.push(
      s.razor.loaded
        ? {
            label: "Razor",
            value: s.razor.version ? `cohosting (${s.razor.version})` : "cohosting",
            icon: "pass-filled",
            tooltip: "Razor cohosting is running inside this server.",
          }
        : {
            label: "Razor",
            value: "highlighting only",
            icon: "info",
            tooltip: s.razor.detail ?? "Razor cohosting is not available.",
          },
    );
  }
  if (s.detail && (s.phase === "failed" || s.phase === "msExtConflict" || s.phase === "disabled")) {
    rows.push({ label: s.detail, icon: s.phase === "failed" ? "error" : "info" });
  }
  return rows;
}
