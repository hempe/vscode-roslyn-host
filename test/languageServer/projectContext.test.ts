// Ours. The project context of a file (src/languageServer/projectContext.ts): a file in a
// multi-targeted project (or in several projects) is read in one of them at a time. The chosen one is
// stamped on every request about the file, as Microsoft's C# extension does.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { findContext, ProjectContexts, type ProjectContextList } from "../../src/languageServer/projectContext.js";

const net10 = { _vs_id: "p1", _vs_label: "Multi (net10.0)", _vs_kind: 1 };
const net8 = { _vs_id: "p2", _vs_label: "Multi (net8.0)", _vs_kind: 1 };
const list: ProjectContextList = { _vs_projectContexts: [net10, net8], _vs_defaultIndex: 0, _vs_key: "k1" };
const uri = "file:///ws/Multi/Shared.cs";
const sibling = "file:///ws/Multi/Other.cs";

describe("ProjectContexts", () => {
  it("is the server's default until one is chosen", () => {
    const contexts = new ProjectContexts();
    assert.deepEqual(contexts.current(uri, list), net10);
  });

  it("stamps the chosen context on requests about the file, under textDocument or _vs_textDocument", () => {
    const contexts = new ProjectContexts();
    contexts.choose(uri, list, net8);
    const a = { textDocument: { uri } } as { textDocument: { uri: string; _vs_projectContext?: unknown } };
    const b = { _vs_textDocument: { uri } } as { _vs_textDocument: { uri: string; _vs_projectContext?: unknown } };
    contexts.stamp(a);
    contexts.stamp(b);
    assert.deepEqual(a.textDocument._vs_projectContext, net8);
    assert.deepEqual(b._vs_textDocument._vs_projectContext, net8);
    assert.deepEqual(contexts.current(uri, list), net8);
  });

  it("leaves other files and requests without a document alone", () => {
    const contexts = new ProjectContexts();
    contexts.choose(uri, list, net8);
    const other = { textDocument: { uri: "file:///ws/App/Program.cs" } } as Record<string, Record<string, unknown>>;
    contexts.stamp(other);
    assert.equal(other.textDocument._vs_projectContext, undefined);
    for (const params of [undefined, null, 42, "x", { query: "Greeter" }, { textDocument: null }]) {
      contexts.stamp(params);
    }
  });

  it("applies the choice to every file of the same projects (the server's key)", () => {
    const contexts = new ProjectContexts();
    contexts.remember(sibling, list);
    contexts.choose(uri, list, net8);
    const params = { textDocument: { uri: sibling } } as Record<string, Record<string, unknown>>;
    contexts.stamp(params);
    assert.deepEqual(params.textDocument._vs_projectContext, net8);
  });

  it("falls back to the default when the chosen context is gone from the list", () => {
    const contexts = new ProjectContexts();
    contexts.choose(uri, list, { ...net8, _vs_id: "gone" });
    assert.deepEqual(contexts.current(uri, { ...list, _vs_projectContexts: [net10, net8] }), net10);
  });

  it("forgets every choice when the server restarts", () => {
    const contexts = new ProjectContexts();
    contexts.choose(uri, list, net8);
    contexts.clear();
    const params = { textDocument: { uri } } as Record<string, Record<string, unknown>>;
    contexts.stamp(params);
    assert.equal(params.textDocument._vs_projectContext, undefined);
  });
});

describe("findContext", () => {
  it("finds a context by project name and target framework, as Microsoft's command takes them", () => {
    assert.deepEqual(findContext(list, { projectName: "Multi", tfm: "net8.0" }), net8);
  });

  it("takes the project name alone when the label has no framework", () => {
    const single = { ...list, _vs_projectContexts: [{ _vs_id: "x", _vs_label: "Multi", _vs_kind: 1 }] };
    assert.equal(findContext(single, { projectName: "Multi", tfm: "net8.0" })?._vs_id, "x");
  });

  it("is undefined for a framework the file is not built for", () => {
    assert.equal(findContext(list, { projectName: "Multi", tfm: "net6.0" }), undefined);
  });
});
