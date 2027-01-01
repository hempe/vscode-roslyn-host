// Ours. Registers the Blazor WebAssembly debug type: its adapter (blazorWasmAdapter.ts), defaults
// for a configuration, and the proxy's cache in Clear Debugger Cache's reach.

import * as path from "node:path";
import * as vscode from "vscode";
import { BLAZOR_WASM_DEBUGGER_TYPE, DEBUGGER_OUTPUT_CHANNEL } from "../../identity.js";
import { clearVersionCache } from "../../shared/versionedCache.js";
import { BlazorWasmAdapter } from "./blazorWasmAdapter.js";
import { DEBUG_PROXY_CACHE } from "./debugProxyAcquire.js";

export function registerBlazorWasmDebugger(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel(`${DEBUGGER_OUTPUT_CHANNEL}: Blazor WebAssembly`);
  context.subscriptions.push(
    output,
    vscode.debug.registerDebugAdapterDescriptorFactory(BLAZOR_WASM_DEBUGGER_TYPE, {
      createDebugAdapterDescriptor: (session) =>
        new vscode.DebugAdapterInlineImplementation(new BlazorWasmAdapter(session, context.globalStorageUri, output)),
    }),
    vscode.debug.registerDebugConfigurationProvider(BLAZOR_WASM_DEBUGGER_TYPE, {
      resolveDebugConfiguration: (folder, config) => {
        config.name ??= "Blazor WebAssembly";
        config.request ??= "launch";
        if (!config.project && !config.cwd && folder) {
          config.cwd = folder.uri.fsPath;
        }
        return config;
      },
    }),
  );
}

/** Deletes every downloaded debugging proxy (Clear Debugger Cache). */
export function clearDebugProxyCache(storageRoot: vscode.Uri): Promise<void> {
  return clearVersionCache(path.join(storageRoot.fsPath, DEBUG_PROXY_CACHE));
}
