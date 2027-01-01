// While another extension with its own C# language server is enabled, ours stays off: two Roslyn
// servers mean every diagnostic, completion and CodeLens twice, and both register the same
// `roslyn.client.*` and `dotnet.test.run` commands, where the second registration throws.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { conflictChanged, conflictDetail, dependsOn, findConflict } from "../../src/languageServer/conflicts.js";
import { CONFLICTING_EXTENSIONS } from "../../src/identity.js";

const enabled = (...ids: string[]) => (id: string) => ids.includes(id);

describe("findConflict", () => {
  it("finds nothing when no C# extension is enabled", () => {
    assert.equal(findConflict(enabled()), undefined);
  });

  it("finds Microsoft's C# extension", () => {
    assert.equal(findConflict(enabled("ms-dotnettools.csharp"))?.id, "ms-dotnettools.csharp");
  });

  it("finds the Open VSX C# extension (muhammad-sammy.csharp), which runs its own Roslyn server too", () => {
    assert.equal(findConflict(enabled("muhammad-sammy.csharp"))?.id, "muhammad-sammy.csharp");
  });

  it("ignores unrelated extensions", () => {
    assert.equal(findConflict(enabled("redhat.vscode-xml", "ms-dotnettools.vscode-dotnet-runtime")), undefined);
  });

  it("takes the first of the list when several are enabled", () => {
    const first = CONFLICTING_EXTENSIONS[0].id;
    const ids = CONFLICTING_EXTENSIONS.map((e) => e.id).reverse();
    assert.equal(findConflict(enabled(...ids))?.id, first);
  });
});

describe("dependsOn", () => {
  // An extension that lists this one in extensionDependencies uses our server instead of its own
  // (jomblebee's extension after the switch), so it is no conflict.
  const ours = "placeholder.csharp-language-server";

  it("is true when extensionDependencies names this extension, in any case", () => {
    assert.equal(dependsOn({ extensionDependencies: [ours] }, ours), true);
    assert.equal(dependsOn({ extensionDependencies: ["Placeholder.CSharp-Language-Server"] }, ours), true);
  });

  it("is false without the dependency, or without a usable manifest", () => {
    assert.equal(dependsOn({ extensionDependencies: ["ms-dotnettools.vscode-dotnet-runtime"] }, ours), false);
    assert.equal(dependsOn({}, ours), false);
    assert.equal(dependsOn(undefined, ours), false);
    assert.equal(dependsOn({ extensionDependencies: "not a list" }, ours), false);
  });

  it("lets findConflict skip an extension that depends on this one", () => {
    const jomblebee = "jomblebee.jomblebee-csharp-solution-explorer";
    const manifests: Record<string, unknown> = { [jomblebee]: { extensionDependencies: [ours] } };
    const isConflict = (id: string) => id === jomblebee && !dependsOn(manifests[id], ours);
    assert.equal(findConflict(isConflict), undefined);
  });
});

describe("conflictDetail", () => {
  it("names the extension and its id, and says when the server comes on", () => {
    const detail = conflictDetail({ id: "muhammad-sammy.csharp", name: "C# extension (Open VSX)" });
    assert.match(detail, /C# extension \(Open VSX\)/);
    assert.match(detail, /muhammad-sammy\.csharp/);
    assert.match(detail, /disabled or uninstalled/);
  });
});

describe("conflictChanged", () => {
  const ms = { id: "ms-dotnettools.csharp", name: "Microsoft C# extension" };
  const fork = { id: "muhammad-sammy.csharp", name: "C# extension (Open VSX)" };

  it("is false while the same extension stays", () => {
    assert.equal(conflictChanged(ms, { ...ms }), false);
    assert.equal(conflictChanged(undefined, undefined), false);
  });

  it("is true when one appears, goes away or is replaced by another", () => {
    assert.equal(conflictChanged(undefined, ms), true);
    assert.equal(conflictChanged(ms, undefined), true);
    assert.equal(conflictChanged(ms, fork), true);
  });
});
