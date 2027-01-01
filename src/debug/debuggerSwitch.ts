// Ours. The DotnetDebugger extension.ts registers: it asks debuggerChoice.ts per session which
// debugger to use (the setting can change between sessions) and falls back to netcoredbg under
// `auto` when SharpDbg cannot be had.

import * as vscode from "vscode";
import { DEBUG_SECTION } from "../identity.js";
import { chooseDebugger, readDebuggerSetting, type Choice } from "./debuggerChoice.js";
import { pickDebugger, type DebugAdapterCommand, type DotnetDebugger } from "./debuggers.js";
import type { SharpDbgDebugger } from "./sharpDbgDebugger.js";

export class DebuggerSwitch implements DotnetDebugger {
  readonly name = "auto";

  constructor(
    private readonly sharpDbg: SharpDbgDebugger,
    private readonly netcoredbg: DotnetDebugger,
    private readonly output: vscode.OutputChannel,
  ) {}

  private async choice(): Promise<Choice> {
    const config = vscode.workspace.getConfiguration(DEBUG_SECTION);
    const setting = readDebuggerSetting(config.get("debugger"));
    const choice = chooseDebugger(setting, {
      sharpDbgRuntime: setting === "auto" ? (await this.sharpDbg.findRuntime()) !== undefined : true,
      sharpDbgPath: (config.get<string>("sharpDbgPath") ?? "").trim() !== "",
    });
    if (choice.reason) {
      this.output.appendLine(choice.reason);
    }
    return choice;
  }

  /** Runs `use` with the chosen debugger; under `auto`, with netcoredbg when SharpDbg fails to come. */
  private async withChosen<T>(use: (d: DotnetDebugger) => Promise<T>): Promise<T> {
    const choice = await this.choice();
    const chosen = pickDebugger([this.sharpDbg, this.netcoredbg], choice.name);
    if (!choice.fallback) {
      return use(chosen);
    }
    try {
      await chosen.acquire();
    } catch (err) {
      this.output.appendLine(`SharpDbg is not available (${err instanceof Error ? err.message : String(err)}); using netcoredbg.`);
      return use(this.netcoredbg);
    }
    return use(chosen);
  }

  acquire(): Promise<DebugAdapterCommand> {
    return this.withChosen((d) => d.acquire());
  }

  createDebugAdapterDescriptor(session: vscode.DebugSession): Promise<vscode.DebugAdapterDescriptor> {
    return this.withChosen((d) => {
      this.output.appendLine(`Debugger for "${session.name}": ${d.name}.`);
      return d.createDebugAdapterDescriptor(session);
    });
  }

  dispose(): void {
    this.sharpDbg.dispose();
    this.netcoredbg.dispose();
  }
}
