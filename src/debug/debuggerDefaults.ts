// Ours. What the debugger gets from the settings when the launch or attach configuration does not say:
// `justMyCode`, and for SharpDbg `symbolOptions` (where the symbols of framework and NuGet modules are
// downloaded from, so that stepping into them with Just My Code off shows their real source). Each
// value: ours where set (DEBUG_SECTION), else Microsoft's C# extension's of the same name
// (`csharp.debug.*`, read even while that extension is not installed), else our default. Pure: no
// `vscode`, so it is unit-tested; sharpDbgDebugger.ts and netcoredbgDebugger.ts read the settings.

import { debugSetting } from "../identity.js";

/** vsdbg's and SharpDbg's `symbolOptions` launch option. */
export interface SymbolOptions {
  searchPaths?: string[];
  searchMicrosoftSymbolServer?: boolean;
  searchNuGetOrgSymbolServer?: boolean;
  cachePath?: string;
  moduleFilter?: { mode?: string; excludedModules?: string[]; includedModules?: string[] };
}

export interface DebuggerDefaults {
  justMyCode: boolean;
  symbolOptions: SymbolOptions;
}

/** A setting's value where someone set it (folder, workspace or user), else undefined. */
export type ReadExplicit = (fullKey: string) => unknown;
/** A setting's value, with the default package.json gives it. */
export type ReadWithDefault = (fullKey: string) => unknown;

/** The prefix of Microsoft's settings of the same names. */
export const MICROSOFT_DEBUG_SECTION = "csharp.debug";

/** The settings under `<DEBUG_SECTION>.symbolOptions.` (and Microsoft's `csharp.debug.symbolOptions.`). */
export const SYMBOL_OPTION_SETTINGS = [
  "searchPaths",
  "searchMicrosoftSymbolServer",
  "searchNuGetOrgSymbolServer",
  "cachePath",
  "moduleFilter.mode",
  "moduleFilter.excludedModules",
  "moduleFilter.includedModules",
] as const;

export function readDebuggerDefaults(explicit: ReadExplicit, withDefault: ReadWithDefault): DebuggerDefaults {
  const read = (key: string): unknown =>
    explicit(debugSetting(key)) ?? explicit(`${MICROSOFT_DEBUG_SECTION}.${key}`) ?? withDefault(debugSetting(key));
  const strings = (value: unknown): string[] | undefined =>
    Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.trim() !== "") : undefined;
  const bool = (value: unknown, fallback: boolean): boolean => (typeof value === "boolean" ? value : fallback);

  const symbolOptions: SymbolOptions = {
    searchPaths: strings(read("symbolOptions.searchPaths")) ?? [],
    searchMicrosoftSymbolServer: bool(read("symbolOptions.searchMicrosoftSymbolServer"), true),
    searchNuGetOrgSymbolServer: bool(read("symbolOptions.searchNuGetOrgSymbolServer"), true),
  };
  const cachePath = read("symbolOptions.cachePath");
  if (typeof cachePath === "string" && cachePath.trim() !== "") {
    symbolOptions.cachePath = cachePath.trim();
  }
  const mode = read("symbolOptions.moduleFilter.mode");
  const excludedModules = strings(read("symbolOptions.moduleFilter.excludedModules")) ?? [];
  const includedModules = strings(read("symbolOptions.moduleFilter.includedModules")) ?? [];
  if (mode === "loadOnlyIncluded" || excludedModules.length > 0) {
    symbolOptions.moduleFilter = {
      mode: mode === "loadOnlyIncluded" ? "loadOnlyIncluded" : "loadAllButExcluded",
      ...(excludedModules.length > 0 && { excludedModules }),
      ...(includedModules.length > 0 && { includedModules }),
    };
  }
  return { justMyCode: bool(read("justMyCode"), true), symbolOptions };
}

/**
 * The launch or attach arguments with the defaults filled in where they are missing: a value written in
 * launch.json (or given by the extension that started the session) wins. `symbolOptions` only for a
 * debugger that reads them.
 */
export function applyDebuggerDefaults(
  args: Record<string, unknown>,
  defaults: DebuggerDefaults,
  options: { symbolOptions: boolean },
): Record<string, unknown> {
  return {
    ...args,
    ...(args.justMyCode === undefined && { justMyCode: defaults.justMyCode }),
    ...(options.symbolOptions && args.symbolOptions === undefined && { symbolOptions: defaults.symbolOptions }),
  };
}
