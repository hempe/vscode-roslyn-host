// Ours. The settings debuggerDefaults.ts reads, as VS Code has them, and the proxy features that fill
// them into launch and attach requests.

import * as vscode from "vscode";
import { applyDebuggerDefaults, readDebuggerDefaults } from "./debuggerDefaults.js";
import type { AdapterFeatures } from "./netcoredbgProxy.js";

const explicit = (fullKey: string): unknown => {
  const found = vscode.workspace.getConfiguration().inspect(fullKey);
  return found?.workspaceFolderValue ?? found?.workspaceValue ?? found?.globalValue;
};
const withDefault = (fullKey: string): unknown => vscode.workspace.getConfiguration().get(fullKey);

/** The features with the settings' justMyCode (and symbolOptions, for a debugger that reads them) filled in. */
export function withDebuggerSettings(features: AdapterFeatures, options: { symbolOptions: boolean }): AdapterFeatures {
  return {
    ...features,
    launchArguments: (args) => applyDebuggerDefaults(args, readDebuggerDefaults(explicit, withDefault), options),
  };
}
