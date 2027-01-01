// Ours. SharpDbg as a DotnetDebugger: our build (sharpDbgPackage.ts) downloaded on first use, run by
// the `dotnet` of a .NET 11+ runtime, behind the same proxy and session handling as netcoredbg
// (NetcoredbgDescriptorFactory with a DebugEngine). What the proxy adds for netcoredbg and SharpDbg
// does itself (logpoints, hit counts, readable values) is left to SharpDbg: SHARPDBG_FEATURES.

import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { findDotnetRuntime, nodeRuntimeProbe, type FoundRuntime } from "../languageServer/dotnetRuntime.js";
import { privateRuntimeDir } from "../languageServer/runtimeInstall.js";
import { acquireLease, type Lease } from "../shared/cacheLease.js";
import { makeReporter } from "../shared/httpDownload.js";
import { clearVersionCache, pruneVersionCache } from "../shared/versionedCache.js";
import { DEBUG_SECTION, DEBUGGER_OUTPUT_CHANNEL, debugSetting } from "../identity.js";
import type { DebugAdapterCommand, DotnetDebugger } from "./debuggers.js";
import type { DebuggerStateStore } from "./debugState.js";
import { NetcoredbgDescriptorFactory } from "./netcoredbgAdapter.js";
import type { AdapterFeatures } from "./netcoredbgProxy.js";
import { cachedSharpDbg, installSharpDbg, sharpDbgCacheRoot } from "./sharpDbgAcquire.js";
import { SHARPDBG_ENTRY, SHARPDBG_RUNTIME_MAJOR, SHARPDBG_VERSION, sharpDbgCommand } from "./sharpDbgPackage.js";
import { sharpDbgPin } from "./sharpDbgPins.js";

/** No .NET runtime SharpDbg can run on. */
export class SharpDbgRuntimeMissingError extends Error {
  constructor() {
    super(
      `SharpDbg needs the .NET ${SHARPDBG_RUNTIME_MAJOR} runtime or newer, and none was found. ` +
        `Install it (https://dotnet.microsoft.com/download/dotnet/${SHARPDBG_RUNTIME_MAJOR}.0), ` +
        `or set '${debugSetting("debugger")}' to netcoredbg or auto.`,
    );
    this.name = "SharpDbgRuntimeMissingError";
  }
}

/** What to tell the user when SharpDbg ended before it answered anything. */
export function sharpDbgStartFailureMessage(reason: string): string {
  const line = reason.split("\n").find((l) => l.trim() !== "")?.trim();
  return (
    `SharpDbg could not start${line ? `: ${line.replace(/\.$/, "")}` : ""}. ` +
    `See the '${DEBUGGER_OUTPUT_CHANNEL}' output for details; '${debugSetting("debugger")}' set to netcoredbg uses the other debugger.`
  );
}

export const SHARPDBG_FEATURES: AdapterFeatures = {
  emulateLogpointsAndHitCounts: false,
  readableValues: false,
  startFailureMessage: (reason) => sharpDbgStartFailureMessage(reason),
};

/** A configured SharpDbg: the entry assembly, or the folder that holds it. */
export function sharpDbgPathEntry(setting: string): string {
  return setting.toLowerCase().endsWith(".dll") ? setting : path.join(setting, SHARPDBG_ENTRY);
}

export class SharpDbgDebugger implements DotnetDebugger {
  readonly name = "sharpdbg";
  private readonly factory: NetcoredbgDescriptorFactory;
  private lease: Lease | undefined;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly state: DebuggerStateStore,
    private readonly output: vscode.OutputChannel,
    onRestart: (session: vscode.DebugSession, config: vscode.DebugConfiguration, slowStart?: boolean) => void,
  ) {
    this.factory = new NetcoredbgDescriptorFactory(context, state, output, onRestart, {
      acquire: () => this.acquire(),
      features: SHARPDBG_FEATURES,
    });
  }

  /** The .NET runtime SharpDbg runs on, or undefined. */
  async findRuntime(): Promise<FoundRuntime | undefined> {
    const search = await findDotnetRuntime(nodeRuntimeProbe(privateRuntimeDir(this.context.globalStorageUri.fsPath)), SHARPDBG_RUNTIME_MAJOR);
    return search.found;
  }

  async acquire(): Promise<DebugAdapterCommand> {
    const runtime = await this.findRuntime();
    if (!runtime) {
      this.state.set({ phase: "failed", name: this.name, detail: new SharpDbgRuntimeMissingError().message });
      throw new SharpDbgRuntimeMissingError();
    }
    const config = vscode.workspace.getConfiguration(DEBUG_SECTION);
    const entry = await this.resolveEntry(config.get<string>("sharpDbgPath")?.trim() ?? "");
    const logFile = config.get<boolean>("logging", false)
      ? path.join(this.context.logUri.fsPath, `sharpdbg-${Date.now()}.log`)
      : undefined;
    this.output.appendLine(`SharpDbg runs on .NET ${runtime.version} in ${runtime.root} (${runtime.source}).`);
    return sharpDbgCommand(runtime.dotnetPath, entry, logFile);
  }

  private async resolveEntry(configured: string): Promise<string> {
    if (configured) {
      const entry = sharpDbgPathEntry(configured);
      if (!fs.existsSync(entry)) {
        throw new Error(`No SharpDbg was found at '${entry}' (from the ${debugSetting("sharpDbgPath")} setting).`);
      }
      this.state.set({ phase: "ready", name: this.name, version: "configured" });
      return entry;
    }
    const storage = this.context.globalStorageUri.fsPath;
    const version = SHARPDBG_VERSION;
    if (this.lease?.version !== version) {
      const previous = this.lease;
      this.lease = await acquireLease(sharpDbgCacheRoot(storage), version);
      void previous?.release();
    }
    const cached = await cachedSharpDbg(storage, version);
    if (cached) {
      this.state.set({ phase: "ready", name: this.name, version });
      return cached.entryPath;
    }
    this.state.set({ phase: "downloading", name: this.name, version, activity: "Downloading SharpDbg…" });
    try {
      const installed = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `Downloading the .NET debugger SharpDbg ${version}`, cancellable: true },
        async (progress, token) => {
          const controller = new AbortController();
          const subscription = token.onCancellationRequested(() => controller.abort());
          try {
            return await installSharpDbg(storage, version, {
              expected: sharpDbgPin(version),
              report: makeReporter(progress),
              signal: controller.signal,
            });
          } finally {
            subscription.dispose();
          }
        },
      );
      this.state.set({ phase: "ready", name: this.name, version });
      void pruneVersionCache(sharpDbgCacheRoot(storage), version).then((removed) => {
        if (removed.length > 0) {
          this.output.appendLine(`Removed cached SharpDbg versions: ${removed.join(", ")}`);
        }
      });
      return installed.entryPath;
    } catch (err) {
      this.state.set({ phase: "failed", name: this.name, version, detail: err instanceof Error ? err.message : String(err) });
      throw err;
    }
  }

  createDebugAdapterDescriptor(session: vscode.DebugSession): Promise<vscode.DebugAdapterDescriptor> {
    return this.factory.createDebugAdapterDescriptor(session);
  }

  dispose(): void {
    void this.lease?.release();
    this.lease = undefined;
    this.factory.dispose();
  }
}

export function clearSharpDbgCache(storageRoot: vscode.Uri): Promise<void> {
  return clearVersionCache(sharpDbgCacheRoot(storageRoot.fsPath));
}
