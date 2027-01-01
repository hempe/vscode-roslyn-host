// Ours. Which debugger a session of DEBUGGER_TYPE gets, from the setting `debug.debugger`:
//
// - `sharpdbg` / `netcoredbg`: that one; a failure to get it is shown, nothing else is tried.
// - `auto` (the default): AUTO_DEBUGGER where it can run. SharpDbg runs on a .NET 11 runtime or
//   newer; without one, and when its download fails, the session gets netcoredbg (`fallback`).
//
// Pure, so the rules are unit-tested; sharpDbgDebugger.ts / extension.ts supply the facts.

export type DebuggerName = "sharpdbg" | "netcoredbg";
export type DebuggerSetting = "auto" | DebuggerName;

/** What `auto` means where it can run: the DAP suite (test/dap) decided it, README "The debugger" says why. */
export const AUTO_DEBUGGER: DebuggerName = "sharpdbg";

export function readDebuggerSetting(value: unknown): DebuggerSetting {
  return value === "sharpdbg" || value === "netcoredbg" ? value : "auto";
}

export interface ChoiceFacts {
  /** A .NET runtime SharpDbg runs on (SHARPDBG_RUNTIME_MAJOR or newer) was found. */
  sharpDbgRuntime: boolean;
  /** The user points `debug.sharpDbgPath` at a SharpDbg of their own. */
  sharpDbgPath: boolean;
}

export interface Choice {
  name: DebuggerName;
  /** Whether a failure to get it falls back to netcoredbg (only under `auto`). */
  fallback: boolean;
  /** Why `auto` did not take AUTO_DEBUGGER, for the output channel. */
  reason?: string;
}

export function chooseDebugger(setting: DebuggerSetting, facts: ChoiceFacts): Choice {
  if (setting !== "auto") {
    return { name: setting, fallback: false };
  }
  if (AUTO_DEBUGGER === "netcoredbg") {
    return { name: "netcoredbg", fallback: false };
  }
  if (!facts.sharpDbgRuntime) {
    return { name: "netcoredbg", fallback: false, reason: "SharpDbg needs a .NET 11 runtime or newer, and none was found; using netcoredbg." };
  }
  return { name: "sharpdbg", fallback: true };
}
