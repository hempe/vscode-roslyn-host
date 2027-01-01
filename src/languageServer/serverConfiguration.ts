// What we answer when the Roslyn server pulls its options with `workspace/configuration`. The server
// asks with editorconfig-style names such as `csharp|inlay_hints.csharp_enable_inlay_hints_for_types`;
// `null` leaves the server's own default. Free of `vscode` so it is unit-tested.

import { languageServerSetting } from "../identity.js";

/** Reads `<LANGUAGE_SERVER_SECTION>.<key>` (identity.ts). */
export type ReadSetting = <T>(key: string, fallback: T) => T;

/**
 * Reads a setting by its full name only where someone set it (user, workspace or folder settings),
 * else `undefined`: settings without a default of their own, and Microsoft's names, which are not
 * contributed while that extension is not installed.
 */
export type ReadExplicit = (fullKey: string) => unknown;

const noExplicit: ReadExplicit = () => undefined;

/**
 * Setting groups the server reads again after `workspace/didChangeConfiguration`, which the client
 * sends on its own: changing them needs no restart.
 */
export const LIVE_SETTINGS = ["inlayHints", "codeLens", "navigation", "formatting"] as const;

type ParameterNames = "none" | "literals" | "all";
type Types = "none" | "var" | "all";

const parameterNames = (read: ReadSetting): ParameterNames => read<ParameterNames>("inlayHints.parameterNames", "literals");
const anyNames = (read: ReadSetting): boolean => parameterNames(read) !== "none";
const allNames = (read: ReadSetting): boolean => parameterNames(read) === "all";
const types = (read: ReadSetting): Types => read<Types>("inlayHints.types", "var");
const varTypes = (read: ReadSetting): boolean => types(read) !== "none";
const allTypes = (read: ReadSetting): boolean => types(read) === "all";
const scope = (read: ReadSetting): string => read("diagnosticsScope", "openFiles");

/**
 * One setting per inlay hint option of the server, as Microsoft's C# extension has them: `key` is ours
 * (under LANGUAGE_SERVER_SECTION, named after Microsoft's), `microsoft` the same option's setting in
 * Microsoft's extension. Either one, when set, wins over the summary settings
 * (`inlayHints.parameterNames`, `inlayHints.types`), whose value `summary` gives; ours wins over
 * Microsoft's. `null`: the server's own default.
 */
export interface InlayHintSetting {
  option: string;
  key: string;
  microsoft?: string;
  summary: (read: ReadSetting) => boolean | null;
}

const hint = (option: string, microsoft: string, summary: InlayHintSetting["summary"]): InlayHintSetting => ({
  option,
  key: `inlayHints.${microsoft.split(".").at(-1)}`,
  microsoft,
  summary,
});

export const INLAY_HINT_SETTINGS: readonly InlayHintSetting[] = [
  hint("dotnet_enable_inlay_hints_for_parameters", "dotnet.inlayHints.enableInlayHintsForParameters", anyNames),
  hint("dotnet_enable_inlay_hints_for_literal_parameters", "dotnet.inlayHints.enableInlayHintsForLiteralParameters", anyNames),
  hint("dotnet_enable_inlay_hints_for_indexer_parameters", "dotnet.inlayHints.enableInlayHintsForIndexerParameters", allNames),
  hint("dotnet_enable_inlay_hints_for_object_creation_parameters", "dotnet.inlayHints.enableInlayHintsForObjectCreationParameters", allNames),
  hint("dotnet_enable_inlay_hints_for_other_parameters", "dotnet.inlayHints.enableInlayHintsForOtherParameters", allNames),
  hint(
    "dotnet_suppress_inlay_hints_for_parameters_that_differ_only_by_suffix",
    "dotnet.inlayHints.suppressInlayHintsForParametersThatDifferOnlyBySuffix",
    () => null,
  ),
  hint(
    "dotnet_suppress_inlay_hints_for_parameters_that_match_method_intent",
    "dotnet.inlayHints.suppressInlayHintsForParametersThatMatchMethodIntent",
    () => null,
  ),
  hint(
    "dotnet_suppress_inlay_hints_for_parameters_that_match_argument_name",
    "dotnet.inlayHints.suppressInlayHintsForParametersThatMatchArgumentName",
    () => null,
  ),
  // The server's switch for type hints as a whole, then one per kind.
  hint("csharp_enable_inlay_hints_for_types", "csharp.inlayHints.enableInlayHintsForTypes", varTypes),
  hint("csharp_enable_inlay_hints_for_implicit_variable_types", "csharp.inlayHints.enableInlayHintsForImplicitVariableTypes", varTypes),
  hint("csharp_enable_inlay_hints_for_lambda_parameter_types", "csharp.inlayHints.enableInlayHintsForLambdaParameterTypes", allTypes),
  hint("csharp_enable_inlay_hints_for_implicit_object_creation", "csharp.inlayHints.enableInlayHintsForImplicitObjectCreation", allTypes),
  // Microsoft's extension has no setting for this one.
  { option: "csharp_enable_inlay_hints_for_collection_expressions", key: "inlayHints.enableInlayHintsForCollectionExpressions", summary: allTypes },
];

const bool = (value: unknown): boolean | undefined => (typeof value === "boolean" ? value : undefined);

function inlayHintValue(setting: InlayHintSetting, read: ReadSetting, explicit: ReadExplicit): boolean | null {
  return (
    bool(explicit(languageServerSetting(setting.key))) ??
    (setting.microsoft ? bool(explicit(setting.microsoft)) : undefined) ??
    setting.summary(read)
  );
}

/** Whether the server shows the hints of this option (its own default counts as off here). */
function inlayHintOn(option: string, read: ReadSetting, explicit: ReadExplicit): boolean {
  const setting = INLAY_HINT_SETTINGS.find((s) => s.option === `inlay_hints.${option}` || s.option === option);
  return setting ? inlayHintValue(setting, read, explicit) === true : false;
}

const OPTIONS: Record<string, (read: ReadSetting) => string | boolean> = {
  "background_analysis.dotnet_analyzer_diagnostics_scope": scope,
  "background_analysis.dotnet_compiler_diagnostics_scope": scope,
  "code_lens.dotnet_enable_references_code_lens": (read) => read("codeLens.references", true),
  "code_lens.dotnet_enable_tests_code_lens": (read) => read("codeLens.tests", true),
  "formatting.dotnet_organize_imports_on_format": (read) => read("formatting.sortUsings", true),
  "navigation.dotnet_navigate_to_decompiled_sources": (read) => read("navigation.decompiledSources", true),
  "navigation.dotnet_navigate_to_source_link_and_embedded_sources": (read) => read("navigation.sourceLinkAndEmbeddedSources", true),
};

/** The value for one requested option, or `null` for the server's default. Only C# is answered. */
export function resolveServerOption(
  section: string | undefined,
  read: ReadSetting,
  explicit: ReadExplicit = noExplicit,
): string | boolean | null {
  if (!section) {
    return null;
  }
  const pipe = section.indexOf("|");
  if (pipe >= 0 && section.slice(0, pipe) !== "csharp") {
    return null;
  }
  const name = section.slice(pipe + 1);
  const inlay = INLAY_HINT_SETTINGS.find((s) => `inlay_hints.${s.option}` === name);
  if (inlay) {
    return inlayHintValue(inlay, read, explicit);
  }
  return Object.hasOwn(OPTIONS, name) ? OPTIONS[name](read) : null;
}

/** `var name`, `foreach (var name`, `out var name` or a name inside `var (a, b)`, up to the name. */
const BEFORE_VAR_NAME = /(^|[^\w@.])var(\s+|\s*\([^()=;]*)$/;
/** An argument written as a literal: a number, string or character, `true`, `false`, `null`, `default`. */
const LITERAL = /^\s*(-?\.?\d|[$@]*"|'|(true|false|null|default)\b)/;

/**
 * Whether the client shows an inlay hint of a Razor file. The server's Razor handler answers with
 * every hint, whatever the options say, so the settings are applied here, judged by the code around
 * the hint: `line` is its line in the file and `character` its column. `kind` is LSP's: 1 type,
 * 2 parameter.
 */
export function keepRazorInlayHint(
  kind: number | undefined,
  line: string,
  character: number,
  read: ReadSetting,
  explicit: ReadExplicit = noExplicit,
): boolean {
  const on = (option: string) => inlayHintOn(option, read, explicit);
  if (kind !== 2) {
    if (!on("csharp_enable_inlay_hints_for_types")) {
      return false;
    }
    if (BEFORE_VAR_NAME.test(line.slice(0, character))) {
      return on("csharp_enable_inlay_hints_for_implicit_variable_types");
    }
    // Lambda parameters, `new()` and collection expressions: the Razor handler does not say which.
    return (
      on("csharp_enable_inlay_hints_for_lambda_parameter_types") ||
      on("csharp_enable_inlay_hints_for_implicit_object_creation") ||
      on("csharp_enable_inlay_hints_for_collection_expressions")
    );
  }
  // `@page "/x"` gets a `template:` from the generated code; nobody wrote that call.
  if (/^\s*@page\b/.test(line)) {
    return false;
  }
  if (!on("dotnet_enable_inlay_hints_for_parameters")) {
    return false;
  }
  // Which kind of argument: only a literal is told apart here.
  return (
    on("dotnet_enable_inlay_hints_for_other_parameters") ||
    on("dotnet_enable_inlay_hints_for_indexer_parameters") ||
    on("dotnet_enable_inlay_hints_for_object_creation_parameters") ||
    (on("dotnet_enable_inlay_hints_for_literal_parameters") && LITERAL.test(line.slice(character)))
  );
}
