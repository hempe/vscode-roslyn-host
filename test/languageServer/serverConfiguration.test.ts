import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import {
  INLAY_HINT_SETTINGS,
  LIVE_SETTINGS,
  keepRazorInlayHint,
  resolveServerOption,
  type ReadSetting,
} from "../../src/languageServer/serverConfiguration.js";
import { LANGUAGE_SERVER_SECTION } from "../../src/identity.js";

const settings =
  (values: Record<string, unknown> = {}): ReadSetting =>
  <T>(key: string, fallback: T): T =>
    (values[key] as T | undefined) ?? fallback;

const inlay = (name: string, values?: Record<string, unknown>) =>
  resolveServerOption(`csharp|inlay_hints.${name}`, settings(values));

const type = (kind: string, values?: Record<string, unknown>) => inlay(`csharp_enable_inlay_hints_for_${kind}`, values);
const ALL_TYPE_ONLY = ["lambda_parameter_types", "implicit_object_creation", "collection_expressions"];

test("by default: names of literals, types behind var, both CodeLens kinds", () => {
  assert.equal(inlay("dotnet_enable_inlay_hints_for_parameters"), true);
  assert.equal(inlay("dotnet_enable_inlay_hints_for_literal_parameters"), true);
  assert.equal(inlay("dotnet_enable_inlay_hints_for_other_parameters"), false);
  assert.equal(type("types"), true);
  assert.equal(type("implicit_variable_types"), true);
  for (const kind of ALL_TYPE_ONLY) {
    assert.equal(type(kind), false, kind);
  }
  assert.equal(resolveServerOption("csharp|code_lens.dotnet_enable_references_code_lens", settings()), true);
  assert.equal(resolveServerOption("csharp|code_lens.dotnet_enable_tests_code_lens", settings()), true);
});

test("parameterNames chooses the kinds of argument that get a name", () => {
  const all = { "inlayHints.parameterNames": "all" };
  assert.equal(inlay("dotnet_enable_inlay_hints_for_other_parameters", all), true);
  assert.equal(inlay("dotnet_enable_inlay_hints_for_object_creation_parameters", all), true);
  assert.equal(inlay("dotnet_enable_inlay_hints_for_parameters", { "inlayHints.parameterNames": "none" }), false);
});

test("types: none turns every type hint off, all turns every one on", () => {
  for (const kind of ["types", "implicit_variable_types", ...ALL_TYPE_ONLY]) {
    assert.equal(type(kind, { "inlayHints.types": "none" }), false, kind);
    assert.equal(type(kind, { "inlayHints.types": "all" }), true, kind);
  }
});

/** `|` in the code marks where the hint stands. */
const razor = (kind: 1 | 2, code: string, values?: Record<string, unknown>) => {
  const [before, after] = code.split("|");
  return keepRazorInlayHint(kind, before + after, before.length, settings(values));
};

test("Razor: by default the type hints behind var only", () => {
  for (const code of ["var |name = x;", "foreach (var |item in list)", "int.TryParse(s, out var |n)", "var (a, |b) = pair;", "@{ var |x = 1; }"]) {
    assert.equal(razor(1, code), true, code);
  }
  for (const code of ["var x = list.Where(|t => t);", "Item |x = new();", "var x = new |();", "@foreach (var x in list.Select(|t => t))", "myvar |x"]) {
    assert.equal(razor(1, code), false, code);
  }
  assert.equal(razor(1, "list.Where(|t => t)", { "inlayHints.types": "all" }), true);
  assert.equal(razor(1, "var |name = x;", { "inlayHints.types": "none" }), false);
});

test("Razor: by default names for literals only", () => {
  for (const code of ["F(|1)", "F(|-2.5)", "F(|.5)", 'F(|"a")', 'F(|$"a{b}")', "F(|'c')", "F(|true)", "F(a, |null)", "F(|default)"]) {
    assert.equal(razor(2, code), true, code);
  }
  for (const code of ["F(|name)", "F(|trueValue)", "F(|x => x)", "F(|-x)"]) {
    assert.equal(razor(2, code), false, code);
    assert.equal(razor(2, code, { "inlayHints.parameterNames": "all" }), true, code);
  }
  assert.equal(razor(2, "F(|1)", { "inlayHints.parameterNames": "none" }), false);
});

test("Razor: the hint the generated code puts on a @page line is dropped", () => {
  assert.equal(razor(2, '@page |"/tasks"', { "inlayHints.parameterNames": "all" }), false);
  assert.equal(razor(2, "@attribute [StreamRendering(|true)]"), true);
});

test("other languages and options without a setting keep the server's default", () => {
  assert.equal(resolveServerOption("visual_basic|code_lens.dotnet_enable_references_code_lens", settings()), null);
  assert.equal(inlay("dotnet_suppress_inlay_hints_for_parameters_that_match_method_intent"), null);
  assert.equal(resolveServerOption("projects.dotnet_binary_log_path", settings()), null);
  assert.equal(resolveServerOption("constructor", settings()), null);
  assert.equal(resolveServerOption(undefined, settings()), null);
});

test("every live setting group exists in the manifest", () => {
  const manifest = readFileSync(path.join(__dirname, "..", "..", "package.json"), "utf8");
  for (const group of LIVE_SETTINGS) {
    assert.ok(manifest.includes(`"${LANGUAGE_SERVER_SECTION}.${group}.`) || manifest.includes(`"${LANGUAGE_SERVER_SECTION}.${group}":`), group);
  }
});

test("library navigation and sorting usings are on by default", () => {
  const ask = (name: string, values?: Record<string, unknown>) => resolveServerOption(name, settings(values));
  assert.equal(ask("navigation.dotnet_navigate_to_decompiled_sources"), true);
  assert.equal(ask("navigation.dotnet_navigate_to_source_link_and_embedded_sources"), true);
  assert.equal(ask("csharp|formatting.dotnet_organize_imports_on_format"), true);
  assert.equal(ask("csharp|formatting.dotnet_organize_imports_on_format", { "formatting.sortUsings": false }), false);
});

// The server's inlay hint options, one setting each (as Microsoft's C# extension has), over the two
// summary settings. A setting counts only when someone set it; Microsoft's names are read too.

const explicit = (values: Record<string, unknown>) => (key: string) => values[key];
const ours = (name: string) => `${LANGUAGE_SERVER_SECTION}.inlayHints.${name}`;
const fine = (option: string, set: Record<string, unknown>, values?: Record<string, unknown>) =>
  resolveServerOption(`csharp|inlay_hints.${option}`, settings(values), explicit(set));

test("every inlay hint option of the server has a setting of ours, named like Microsoft's", () => {
  const serverOptions = [
    "dotnet_enable_inlay_hints_for_parameters",
    "dotnet_enable_inlay_hints_for_literal_parameters",
    "dotnet_enable_inlay_hints_for_indexer_parameters",
    "dotnet_enable_inlay_hints_for_object_creation_parameters",
    "dotnet_enable_inlay_hints_for_other_parameters",
    "dotnet_suppress_inlay_hints_for_parameters_that_differ_only_by_suffix",
    "dotnet_suppress_inlay_hints_for_parameters_that_match_method_intent",
    "dotnet_suppress_inlay_hints_for_parameters_that_match_argument_name",
    "csharp_enable_inlay_hints_for_types",
    "csharp_enable_inlay_hints_for_implicit_variable_types",
    "csharp_enable_inlay_hints_for_lambda_parameter_types",
    "csharp_enable_inlay_hints_for_implicit_object_creation",
    "csharp_enable_inlay_hints_for_collection_expressions",
  ];
  assert.deepEqual(INLAY_HINT_SETTINGS.map((s) => s.option).sort(), [...serverOptions].sort());
  for (const setting of INLAY_HINT_SETTINGS) {
    if (setting.microsoft) {
      assert.equal(setting.key, `inlayHints.${setting.microsoft.split(".").at(-1)}`, setting.option);
    }
  }
  const manifest = JSON.parse(readFileSync(path.join(__dirname, "..", "..", "package.json"), "utf8")) as {
    contributes: { configuration: { properties: Record<string, { type?: string; default?: unknown; markdownDescription?: string }> }[] };
  };
  const props = Object.assign({}, ...manifest.contributes.configuration.map((c) => c.properties)) as Record<string, { type?: string; default?: unknown; markdownDescription?: string }>;
  for (const setting of INLAY_HINT_SETTINGS) {
    const prop = props[`${LANGUAGE_SERVER_SECTION}.${setting.key}`];
    assert.ok(prop, setting.key);
    assert.equal(prop.type, "boolean", setting.key);
    // No default: unset means "follow the summary setting" (or Microsoft's).
    assert.equal(prop.default, undefined, setting.key);
    assert.ok(prop.markdownDescription?.length, setting.key);
  }
});

test("a setting of ours wins over the summary settings", () => {
  assert.equal(fine("dotnet_enable_inlay_hints_for_other_parameters", { [ours("enableInlayHintsForOtherParameters")]: true }), true);
  assert.equal(fine("dotnet_enable_inlay_hints_for_literal_parameters", { [ours("enableInlayHintsForLiteralParameters")]: false }), false);
  assert.equal(
    fine("csharp_enable_inlay_hints_for_types", { [ours("enableInlayHintsForTypes")]: true }, { "inlayHints.types": "none" }),
    true,
  );
});

test("Microsoft's setting of the same option counts when ours is not set", () => {
  assert.equal(fine("dotnet_enable_inlay_hints_for_other_parameters", { "dotnet.inlayHints.enableInlayHintsForOtherParameters": true }), true);
  assert.equal(fine("csharp_enable_inlay_hints_for_lambda_parameter_types", { "csharp.inlayHints.enableInlayHintsForLambdaParameterTypes": true }), true);
  assert.equal(
    fine(
      "dotnet_enable_inlay_hints_for_other_parameters",
      { "dotnet.inlayHints.enableInlayHintsForOtherParameters": true, [ours("enableInlayHintsForOtherParameters")]: false },
    ),
    false,
  );
});

test("the suppress options go to the server when set, else it keeps its own default", () => {
  const option = "dotnet_suppress_inlay_hints_for_parameters_that_match_argument_name";
  assert.equal(fine(option, {}), null);
  assert.equal(fine(option, { [ours("suppressInlayHintsForParametersThatMatchArgumentName")]: false }), false);
  assert.equal(fine(option, { "dotnet.inlayHints.suppressInlayHintsForParametersThatMatchArgumentName": true }), true);
});

test("a value that is not true or false does not count", () => {
  assert.equal(fine("dotnet_enable_inlay_hints_for_other_parameters", { [ours("enableInlayHintsForOtherParameters")]: "yes" }), false);
});

test("Razor follows the single settings too", () => {
  const set = (values: Record<string, unknown>) => explicit(values);
  const code = "list.Where(|t => t)";
  const [before, after] = code.split("|");
  assert.equal(keepRazorInlayHint(1, before + after, before.length, settings(), set({})), false);
  assert.equal(keepRazorInlayHint(1, before + after, before.length, settings(), set({ [ours("enableInlayHintsForLambdaParameterTypes")]: true })), true);
  const name = "F(|name)";
  const [b2, a2] = name.split("|");
  assert.equal(keepRazorInlayHint(2, b2 + a2, b2.length, settings(), set({ "dotnet.inlayHints.enableInlayHintsForOtherParameters": true })), true);
  assert.equal(keepRazorInlayHint(2, "F(1)", 2, settings(), set({ [ours("enableInlayHintsForParameters")]: false })), false);
});

// Diagnostics scope: the server has one for analyzers and one for the compiler. Ours sets both;
// Microsoft's two names count each for its own when ours is not set. Never fullSolution by default.

const scopeOf = (kind: "analyzer" | "compiler", set: Record<string, unknown> = {}, values?: Record<string, unknown>) =>
  resolveServerOption(`csharp|background_analysis.dotnet_${kind}_diagnostics_scope`, settings(values), explicit(set));
const OURS_SCOPE = `${LANGUAGE_SERVER_SECTION}.diagnosticsScope`;
const MS_ANALYZER = "dotnet.backgroundAnalysis.analyzerDiagnosticsScope";
const MS_COMPILER = "dotnet.backgroundAnalysis.compilerDiagnosticsScope";

test("diagnostics scope: open files by default, for analyzers and the compiler", () => {
  assert.equal(scopeOf("analyzer"), "openFiles");
  assert.equal(scopeOf("compiler"), "openFiles");
});

test("diagnostics scope: Microsoft's two settings count, each for its own scope", () => {
  assert.equal(scopeOf("analyzer", { [MS_ANALYZER]: "fullSolution" }), "fullSolution");
  assert.equal(scopeOf("compiler", { [MS_ANALYZER]: "fullSolution" }), "openFiles");
  assert.equal(scopeOf("compiler", { [MS_COMPILER]: "none" }), "none");
  assert.equal(scopeOf("analyzer", { [MS_COMPILER]: "none" }), "openFiles");
});

test("diagnostics scope: ours, where set, wins over Microsoft's for both", () => {
  const set = { [OURS_SCOPE]: "openFiles", [MS_ANALYZER]: "fullSolution", [MS_COMPILER]: "fullSolution" };
  assert.equal(scopeOf("analyzer", set, { diagnosticsScope: "openFiles" }), "openFiles");
  assert.equal(scopeOf("compiler", set, { diagnosticsScope: "openFiles" }), "openFiles");
  assert.equal(scopeOf("compiler", { [OURS_SCOPE]: "none" }, { diagnosticsScope: "none" }), "none");
});

test("diagnostics scope: a value the server does not know does not count", () => {
  assert.equal(scopeOf("analyzer", { [MS_ANALYZER]: "everything" }), "openFiles");
  assert.equal(scopeOf("compiler", { [MS_COMPILER]: 3 }), "openFiles");
  assert.equal(scopeOf("compiler", { [OURS_SCOPE]: "default", [MS_COMPILER]: "none" }), "none");
});

// Projects loaded on demand: the server (5.15) loads the project of any file it opens that no loaded
// project has, walking up from the file's folder (OnDemandProjectLoader), unless told otherwise. Its
// own default is on; Microsoft's C# extension answers off (`dotnet.projects.loadOnDemand`). Off here
// too: a project the host left out (unloaded, or outside a solution filter) stays out.

const onDemand = (set: Record<string, unknown> = {}, values?: Record<string, unknown>) =>
  resolveServerOption("projects.dotnet_load_on_demand", settings(values), explicit(set));

test("projects are not loaded on demand by default", () => {
  assert.equal(onDemand(), false);
  assert.equal(onDemand({}, { loadMode: "solution" }), false);
});

test("loadMode openProjects loads the projects of files opened later on demand", () => {
  assert.equal(onDemand({}, { loadMode: "openProjects" }), true);
});

test("on-demand loading: ours where set, else Microsoft's name", () => {
  assert.equal(onDemand({ [`${LANGUAGE_SERVER_SECTION}.loadProjectsOnDemand`]: true }), true);
  assert.equal(onDemand({ "dotnet.projects.loadOnDemand": true }), true);
  assert.equal(onDemand({ [`${LANGUAGE_SERVER_SECTION}.loadProjectsOnDemand`]: false, "dotnet.projects.loadOnDemand": true }), false);
  assert.equal(onDemand({ [`${LANGUAGE_SERVER_SECTION}.loadProjectsOnDemand`]: false }, { loadMode: "openProjects" }), false);
  assert.equal(onDemand({ "dotnet.projects.loadOnDemand": "yes" }), false);
});

test("loose files get no semantic errors when it is unclear they are a program, as with Microsoft's defaults", () => {
  const ambiguous = (set: Record<string, unknown> = {}) =>
    resolveServerOption("projects.dotnet_enable_file_based_programs_when_ambiguous", settings(), explicit(set));
  assert.equal(ambiguous(), false);
  assert.equal(ambiguous({ "dotnet.projects.enableFileBasedProgramsWhenAmbiguous": true }), true);
});

test("the on-demand setting is in the manifest, with no default (unset follows loadMode)", () => {
  const manifest = JSON.parse(readFileSync(path.join(__dirname, "..", "..", "package.json"), "utf8")) as {
    contributes: { configuration: { properties: Record<string, { type?: string; default?: unknown }> }[] };
  };
  const props = Object.assign({}, ...manifest.contributes.configuration.map((c) => c.properties)) as Record<string, { type?: string; default?: unknown }>;
  const prop = props[`${LANGUAGE_SERVER_SECTION}.loadProjectsOnDemand`];
  assert.equal(prop?.type, "boolean");
  assert.equal(prop.default, undefined);
  assert.equal(props[`${LANGUAGE_SERVER_SECTION}.diagnosticsScope`]?.default, "openFiles");
});
