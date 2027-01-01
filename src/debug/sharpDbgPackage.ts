// Ours. What SharpDbg is and where it comes from: the build this extension pins, the archive it is
// downloaded as, and the command line that starts it. Pure: no `vscode`, no IO.
//
// SharpDbg (github.com/MattParkerDev/SharpDbg, MIT, Matt Parker) is a .NET debugger written in C#
// that speaks the Debug Adapter Protocol. Upstream publishes no binaries besides a NuGet tool, so we
// build it ourselves: scripts/build-sharpdbg.ts checks out SHARPDBG_COMMIT, applies our patches
// (scripts/sharpdbg/patches, each one sent upstream), restores with the locked package hashes
// (scripts/sharpdbg/locks) and publishes it framework-dependent. That one archive runs on every
// platform (the native dbgshim of each is inside it) on a .NET SHARPDBG_RUNTIME_MAJOR runtime or
// newer. The workflow .github/workflows/sharpdbg.yml attaches it to a release of this repository,
// and sharpDbgPins.ts pins its SHA-512 like every other download.

import { DEBUGGER_OUTPUT_CHANNEL, debugSetting } from "../identity.js";
import type { AdapterFeatures } from "./netcoredbgProxy.js";

/** The upstream repository. */
export const SHARPDBG_REPOSITORY = "https://github.com/MattParkerDev/SharpDbg";

/** The upstream commit the build starts from (SharpDbg.Cli 0.1.22, 2026-12-16). */
export const SHARPDBG_COMMIT = "c4a7c53c4435cce9bc47d6842ea51bb9268d8a23";

/**
 * The name of our build: upstream's package version, the commit, and `p<n>` counting our patch sets
 * on that commit. Bump `p<n>` whenever scripts/sharpdbg/patches or the locks change: a new name is a
 * new release asset and a new pin.
 */
export const SHARPDBG_VERSION = "0.1.22-c4a7c53-p2";

/** The lowest Microsoft.NETCore.App major the build runs on (its TFM is net11.0, `rollForward: Major`). */
export const SHARPDBG_RUNTIME_MAJOR = 11;

/** This repository, whose releases carry the builds. */
export const SHARPDBG_RELEASE_REPOSITORY = "https://github.com/hempe/vscode-roslyn-host";

/** One archive for every platform: the build is framework-dependent. */
export const SHARPDBG_PLATFORM = "any";

export function sharpDbgReleaseTag(version: string): string {
  return `sharpdbg-${version}`;
}

export function sharpDbgAssetName(version: string): string {
  return `sharpdbg-${version}.zip`;
}

export function sharpDbgAssetUrl(version: string): string {
  return `${SHARPDBG_RELEASE_REPOSITORY}/releases/download/${sharpDbgReleaseTag(version)}/${sharpDbgAssetName(version)}`;
}

/** The entry assembly, relative to the unpacked folder (the archive has no wrapper folder). */
export const SHARPDBG_ENTRY = "SharpDbg.Cli.dll";

/**
 * The adapter's command line: the `dotnet` muxer of a .NET 11+ runtime runs the entry assembly.
 * `--engineLogging=<file>` writes SharpDbg's own log when the logging setting is on.
 */
export function sharpDbgCommand(dotnetPath: string, entryPath: string, logFile?: string): { command: string; args: string[] } {
  const args = [entryPath, "--interpreter=vscode"];
  if (logFile) {
    args.push(`--engineLogging=${logFile}`);
  }
  return { command: dotnetPath, args };
}

/** What to tell the user when SharpDbg ended before it answered anything. */
export function sharpDbgStartFailureMessage(reason: string): string {
  const line = reason.split("\n").find((l) => l.trim() !== "")?.trim();
  return (
    `SharpDbg could not start${line ? `: ${line.replace(/\.$/, "")}` : ""}. ` +
    `See the '${DEBUGGER_OUTPUT_CHANNEL}' output for details; '${debugSetting("debugger")}' set to netcoredbg uses the other debugger.`
  );
}

/**
 * What the debugger proxy adds around SharpDbg: nothing of netcoredbg's emulation. SharpDbg has
 * logpoints and hit counts, and shows collections, [DebuggerDisplay] and [DebuggerTypeProxy] itself.
 */
export const SHARPDBG_FEATURES: AdapterFeatures = {
  emulateLogpointsAndHitCounts: false,
  readableValues: false,
  // SharpDbg waits for the program as long as it takes; a failure is its own, with its own message.
  configurationDoneFailureIsSlowStart: false,
  startFailureMessage: (reason) => sharpDbgStartFailureMessage(reason),
};
