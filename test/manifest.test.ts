// Ours. The extension's own identity: every id in package.json is in its own namespace (identity.ts),
// none is taken from the C# extensions or from jomblebee's C# Solution Explorer, and it does not claim
// to be the default C# formatter. VS Code merges manifests of all installed extensions, so a shared id
// means two extensions fight over one setting, command, view or debug type.

import { SYMBOL_OPTION_SETTINGS } from "../src/debug/debuggerDefaults.js";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import {
  CLAIMS_DEFAULT_FORMATTER,
  COMMANDS,
  CONFLICTING_EXTENSIONS,
  DEBUG_SECTION,
  LANGUAGE_CLIENT_ID,
  LANGUAGE_SERVER_SECTION,
  DEBUGGER_OUTPUT_CHANNEL,
  DEBUGGER_TYPE,
  BLAZOR_WASM_DEBUGGER_TYPE,
  PRODUCT_NAME,
  STATUS_VIEW,
} from "../src/identity.js";
import { INLAY_HINT_SETTINGS } from "../src/languageServer/serverConfiguration.js";

const root = process.cwd();
const text = readFileSync(path.join(root, "package.json"), "utf8");
const manifest = JSON.parse(text) as {
  activationEvents: string[];
  contributes: {
    configuration: { properties: Record<string, unknown> }[];
    commands: { command: string }[];
    views: Record<string, { id: string }[]>;
    debuggers: { type: string; configurationAttributes: Record<string, { required?: string[] }> }[];
    configurationDefaults?: Record<string, Record<string, unknown>>;
  };
};
const NAMESPACE = "csharpLanguageServer.";

describe("the extension's own identity", () => {
  it("keeps every setting under its own sections", () => {
    const keys = manifest.contributes.configuration.flatMap((c) => Object.keys(c.properties));
    assert.ok(keys.length > 0);
    const foreign = keys.filter((k) => !k.startsWith(`${LANGUAGE_SERVER_SECTION}.`) && !k.startsWith(`${DEBUG_SECTION}.`));
    assert.deepEqual(foreign, []);
    assert.ok(LANGUAGE_SERVER_SECTION.startsWith(NAMESPACE) && DEBUG_SECTION.startsWith(NAMESPACE));
  });

  it("contributes the settings the code reads, and no others", () => {
    const keys = manifest.contributes.configuration.flatMap((c) => Object.keys(c.properties)).sort();
    const server = [
      "enabled", "version", "serverPath", "logLevel", "loadMode", "loadProjectsOnDemand", "restoreForeignProjects", "diagnosticsScope",
      "reportInformationAsHint", "inlayHints.parameterNames", "inlayHints.types", ...INLAY_HINT_SETTINGS.map((s) => s.key),
      "codeLens.references", "codeLens.tests",
      "navigation.decompiledSources", "navigation.sourceLinkAndEmbeddedSources", "formatting.sortUsings", "razor.enabled",
    ].map((k) => `${LANGUAGE_SERVER_SECTION}.${k}`);
    const debug = ["debugger", "sharpDbgPath", "version", "debuggerPath", "logging", "justMyCode", ...SYMBOL_OPTION_SETTINGS.map((k) => `symbolOptions.${k}`)].map(
      (k) => `${DEBUG_SECTION}.${k}`,
    );
    assert.deepEqual(keys, [...server, ...debug].sort());
  });

  it("does not analyse the whole solution by default (heavy on big solutions)", () => {
    const props = Object.assign({}, ...manifest.contributes.configuration.map((c) => c.properties)) as Record<string, { default?: unknown }>;
    assert.equal(props[`${LANGUAGE_SERVER_SECTION}.diagnosticsScope`].default, "openFiles");
  });

  it("keeps every command in its namespace and contributes the palette commands the code registers", () => {
    const ids = manifest.contributes.commands.map((c) => c.command);
    assert.deepEqual(ids.filter((id) => !id.startsWith(NAMESPACE)), []);
    const palette = Object.entries(COMMANDS)
      .filter(([key]) => !["status", "applyNestedCodeAction", "openSettings"].includes(key))
      .map(([, id]) => id);
    assert.deepEqual(palette.filter((id) => !ids.includes(id)), []);
    for (const id of Object.values(COMMANDS)) {
      assert.ok(id.startsWith(NAMESPACE), id);
    }
  });

  it("contributes its status view under its own id", () => {
    const views = Object.values(manifest.contributes.views).flat().map((v) => v.id);
    assert.deepEqual(views, [STATUS_VIEW]);
    assert.ok(STATUS_VIEW.startsWith(NAMESPACE));
  });

  it("registers the debuggers under their own types, which activate the extension", () => {
    assert.deepEqual(manifest.contributes.debuggers.map((d) => d.type), [DEBUGGER_TYPE, BLAZOR_WASM_DEBUGGER_TYPE]);
    for (const type of [DEBUGGER_TYPE, BLAZOR_WASM_DEBUGGER_TYPE]) {
      assert.ok(manifest.activationEvents.includes(`onDebugResolve:${type}`), type);
      assert.ok(type.startsWith(NAMESPACE));
      // The C# extensions' types.
      assert.ok(!["coreclr", "clr", "dotnet", "monovsdbg", "blazorwasm", "monovsdbg_wasm"].includes(type));
    }
  });

  it("does not tie the debug type to one debugger (netcoredbg is only the current one)", () => {
    assert.doesNotMatch(DEBUGGER_TYPE, /netcoredbg/i);
    assert.doesNotMatch(JSON.stringify(manifest.contributes.debuggers), /netcoredbg/i);
  });

  it("does not require program in a launch configuration: a dependent's provider may fill it in", () => {
    // VS Code merges every extension's `debuggers` entry for a type, so a `required` here would be asked
    // of a dependent's project-based configurations too (launchProblem says so when the session starts).
    const [debuggerEntry] = manifest.contributes.debuggers;
    assert.ok(!(debuggerEntry.configurationAttributes.launch.required ?? []).includes("program"));
    assert.deepEqual(debuggerEntry.configurationAttributes.attach.required, ["processId"]);
  });

  it("names its debugger output so it is not taken for a dependent's own (which may be 'C# Debugger')", () => {
    assert.notEqual(DEBUGGER_OUTPUT_CHANNEL, "C# Debugger");
    assert.ok(DEBUGGER_OUTPUT_CHANNEL.startsWith(PRODUCT_NAME), DEBUGGER_OUTPUT_CHANNEL);
  });

  it("names its language client in its namespace (VS Code reads <id>.trace.server)", () => {
    assert.ok(LANGUAGE_CLIENT_ID.startsWith(NAMESPACE));
  });

  it("uses no id of jomblebee's extension or the C# extensions anywhere in the manifest", () => {
    for (const taken of ["csharpSolutionExplorer", "csharp-netcoredbg", "roslyn.client", "dotnet.test.run", '"coreclr"']) {
      assert.ok(!text.includes(taken), `package.json mentions ${taken}`);
    }
  });

  it("is not the default formatter: it formats only while its server runs", () => {
    assert.equal(CLAIMS_DEFAULT_FORMATTER, false);
    const claims = Object.values(manifest.contributes.configurationDefaults ?? {}).filter(
      (block) => typeof block === "object" && block !== null && "editor.defaultFormatter" in block,
    );
    assert.deepEqual(claims, []);
  });

  it("stays off for both C# extensions and for jomblebee's C# Solution Explorer", () => {
    assert.deepEqual(
      CONFLICTING_EXTENSIONS.map((e) => e.id).sort(),
      ["jomblebee.jomblebee-csharp-solution-explorer", "ms-dotnettools.csharp", "muhammad-sammy.csharp"],
    );
  });
});

describe("the README", () => {
  const readme = readFileSync(path.join(root, "README.md"), "utf8");
  it("lists the new names", () => {
    for (const name of [LANGUAGE_SERVER_SECTION, DEBUG_SECTION, DEBUGGER_TYPE, BLAZOR_WASM_DEBUGGER_TYPE, STATUS_VIEW, COMMANDS.restart]) {
      assert.ok(readme.includes(name), `README.md does not name ${name}`);
    }
  });
});
