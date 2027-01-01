// Ours. The list of extension assemblies the server loads (src/host/serverExtensions.ts): what the
// API adds, what other extensions' manifests name, and the order and duplicates.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";
import { manifestServerExtensions, ServerExtensionRegistry } from "../../src/host/serverExtensions.js";

const root = path.resolve("/exts");
const a = path.join(root, "a", "A.dll");
const b = path.join(root, "b", "B.dll");

describe("ServerExtensionRegistry", () => {
  it("lists what was added, once each, in the order added", () => {
    const registry = new ServerExtensionRegistry();
    registry.add([a, b]);
    registry.add([a]);
    assert.deepEqual(registry.paths(), [a, b]);
  });

  it("keeps an assembly while one registration still holds it", () => {
    const registry = new ServerExtensionRegistry();
    const first = registry.add([a]);
    const second = registry.add([a, b]);
    first.dispose();
    assert.deepEqual(registry.paths(), [a, b]);
    second.dispose();
    assert.deepEqual(registry.paths(), []);
  });

  it("a second dispose does not take away another registration's assembly", () => {
    const registry = new ServerExtensionRegistry();
    const first = registry.add([a]);
    registry.add([a]);
    first.dispose();
    first.dispose();
    assert.deepEqual(registry.paths(), [a]);
  });

  it("puts the manifests' assemblies after the API's, without duplicates", () => {
    const registry = new ServerExtensionRegistry();
    registry.setManifestPaths([b, a]);
    registry.add([a]);
    assert.deepEqual(registry.paths(), [a, b]);
  });

  it("tells whether the manifests' list changed", () => {
    const registry = new ServerExtensionRegistry();
    assert.equal(registry.setManifestPaths([a]), true);
    assert.equal(registry.setManifestPaths([a]), false);
    assert.equal(registry.setManifestPaths([]), true);
  });
});

describe("ServerExtensionRegistry.validate", () => {
  const exists = (file: string) => file === a;

  it("accepts an existing absolute .dll", () => {
    assert.equal(ServerExtensionRegistry.validate(a, exists), a);
  });

  it("refuses a relative path, another file type and a missing file", () => {
    assert.throws(() => ServerExtensionRegistry.validate("A.dll", exists), /absolute/);
    assert.throws(() => ServerExtensionRegistry.validate(path.join(root, "a", "A.txt"), exists), /\.dll/);
    assert.throws(() => ServerExtensionRegistry.validate(b, exists), /does not exist/);
  });
});

describe("manifestServerExtensions", () => {
  const ext = (id: string, extensionPath: string, contributes?: Record<string, unknown>) => ({ id, extensionPath, packageJSON: { contributes } });

  it("reads csharpExtensionLoadPaths, relative to each extension's folder", () => {
    const found = manifestServerExtensions([
      ext("x.one", path.join(root, "one"), { csharpExtensionLoadPaths: ["out/One.dll"] }),
      ext("x.none", path.join(root, "none"), {}),
      ext("x.two", path.join(root, "two"), { csharpExtensionLoadPaths: ["Two.dll", "sub/Three.dll"] }),
    ]);
    assert.deepEqual(found, [
      path.join(root, "one", "out", "One.dll"),
      path.join(root, "two", "Two.dll"),
      path.join(root, "two", "sub", "Three.dll"),
    ]);
  });

  it("ignores entries that are not strings, a list that is not one, and paths that leave the extension's folder", () => {
    const found = manifestServerExtensions([
      ext("x.bad", path.join(root, "bad"), { csharpExtensionLoadPaths: [42, "../elsewhere/E.dll", "ok/Ok.dll"] }),
      ext("x.worse", path.join(root, "worse"), { csharpExtensionLoadPaths: "Single.dll" }),
    ]);
    assert.deepEqual(found, [path.join(root, "bad", "ok", "Ok.dll")]);
  });

  it("skips the C# extensions' own Razor and Dev Kit assemblies (their servers are not ours)", () => {
    const found = manifestServerExtensions([
      ext("ms-dotnettools.csdevkit", path.join(root, "devkit"), { csharpExtensionLoadPaths: ["DevKit.dll"] }),
      ext("x.one", path.join(root, "one"), { csharpExtensionLoadPaths: ["One.dll"] }),
    ]);
    assert.deepEqual(found, [path.join(root, "one", "One.dll")]);
  });
});
