// Ours. The API module dependents copy or install (api/index.ts, api/package.json): no run-time imports,
// its own status types that the extension's internal ones fit, the extension id and API version as
// constants that match the manifest and the implementation.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { RequestType } from "vscode-jsonrpc";
import * as publicApi from "../../api/index.js";
import type { CSharpLanguageServerApi } from "../../api/index.js";
import type * as internalServer from "../../src/languageServer/serverState.js";
import type * as internalDebugger from "../../src/debug/debugState.js";
import { EXTENSION_ID as FORMATTER_EXTENSION_ID } from "../../src/languageServer/formatterContribution.js";
import { BLAZOR_WASM_DEBUGGER_TYPE } from "../../src/identity.js";

const root = process.cwd();
const manifest = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { publisher: string; name: string };

// Compile time (npx tsc --noEmit): what the extension hands out fits what dependents are told.
type Equal<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const samePhases: Equal<internalServer.ServerPhase, publicApi.ServerPhase> = true;
const sameDebuggerPhases: Equal<internalDebugger.DebuggerPhase, publicApi.DebuggerPhase> = true;
const serverStatusFits = (status: internalServer.ServerStatus): publicApi.ServerStatus => status;
const debuggerStatusFits = (status: internalDebugger.DebuggerStatus): publicApi.DebuggerStatus => status;
// vscode-jsonrpc's RequestType (which vscode-languageclient passes on) fits sendServerRequest, and its result type comes through.
const typedRequest = (api: CSharpLanguageServerApi): Promise<number> =>
  api.sendServerRequest(new RequestType<{ query: string }, number, void>("x/y"), { query: "q" });
void [samePhases, sameDebuggerPhases, serverStatusFits, debuggerStatusFits, typedRequest];

describe("the API module (api/)", () => {
  const source = readFileSync(path.join(root, "api", "index.ts"), "utf8");

  it("imports nothing at run time: only vscode's types", () => {
    const imports = [...source.matchAll(/^\s*(import|export)\b[^;]*\bfrom\s+["']([^"']+)["']/gm)].map((m) => m[0].trim());
    assert.deepEqual(imports, ['import type * as vscode from "vscode"']);
    assert.doesNotMatch(source, /\brequire\(|\bimport\(/);
  });

  it("builds on its own, to JavaScript that requires nothing, with its declarations", () => {
    const out = mkdtempSync(path.join(os.tmpdir(), "csls-api-"));
    try {
      execFileSync(process.execPath, [path.join(root, "node_modules", "typescript", "bin", "tsc"), "-p", path.join(root, "api"), "--outDir", out]);
      const js = readFileSync(path.join(out, "index.js"), "utf8");
      assert.doesNotMatch(js, /require\(/);
      assert.match(readFileSync(path.join(out, "index.d.ts"), "utf8"), /export interface CSharpLanguageServerApi/);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  it("names the extension's id as the manifest does, in one constant the code uses too", () => {
    assert.equal(publicApi.EXTENSION_ID, `${manifest.publisher}.${manifest.name}`);
    assert.equal(FORMATTER_EXTENSION_ID, publicApi.EXTENSION_ID);
  });

  it("documents the Blazor WebAssembly debug type the extension registers", () => {
    assert.match(source, /readonly blazorWasmDebugType: string;/);
    const manifestTypes = (JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { contributes: { debuggers: { type: string }[] } }).contributes.debuggers.map((d) => d.type);
    assert.ok(manifestTypes.includes(BLAZOR_WASM_DEBUGGER_TYPE));
  });

  it("is API version 1, and its package.json points at the built files", () => {
    assert.equal(publicApi.API_VERSION, 1);
    const pkg = JSON.parse(readFileSync(path.join(root, "api", "package.json"), "utf8")) as { main: string; types: string; dependencies?: unknown };
    assert.equal(pkg.main, "./dist/index.js");
    assert.equal(pkg.types, "./dist/index.d.ts");
    assert.equal(pkg.dependencies, undefined);
  });
});
