import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { toProtocolUri } from "../../src/languageServer/protocolUri.js";

/** A stand-in for vscode.Uri: encoded and unencoded forms differ as in VS Code. */
function uri(scheme: string, encoded: string, raw: string) {
  return { scheme, toString: (skipEncoding?: boolean) => (skipEncoding ? raw : encoded) };
}

describe("toProtocolUri", () => {
  it("sends a source-generated document's query unencoded, so Roslyn can read its identity", () => {
    const raw = "roslyn-source-generated://p/RegexGenerator.g.cs?documentId=f88b&hintName=RegexGenerator.g.cs";
    const encoded = "roslyn-source-generated://p/RegexGenerator.g.cs?documentId%3Df88b%26hintName%3DRegexGenerator.g.cs";
    assert.equal(toProtocolUri(uri("roslyn-source-generated", encoded, raw)), raw);
  });

  it("keeps the usual encoding for files, e.g. a '#' in the path", () => {
    const encoded = "file:///home/me/C%23%20Solution%20Explorer/App.cs";
    assert.equal(toProtocolUri(uri("file", encoded, "file:///home/me/C# Solution Explorer/App.cs")), encoded);
  });

  it("writes a Windows drive letter's colon as such, as Microsoft's C# extension does", () => {
    // VS Code's Uri.file("C:\\ws\\App\\Program.cs").toString(). System.Uri reads "c%3A" as a folder
    // ("/c:/ws/..."), so the server never matched the document to its project.
    const encoded = "file:///c%3A/Users/RUNNER~1/ws/App/Program.cs";
    assert.equal(toProtocolUri(uri("file", encoded, "file:///c:/Users/RUNNER~1/ws/App/Program.cs")), "file:///c:/Users/RUNNER~1/ws/App/Program.cs");
  });

  it("keeps the rest of a Windows path encoded: spaces and '#'", () => {
    const encoded = "file:///d%3A/My%20Projects/C%23%20Solution%20Explorer/App.cs";
    assert.equal(toProtocolUri(uri("file", encoded, "file:///d:/My Projects/C%23 Solution Explorer/App.cs")), "file:///d:/My%20Projects/C%23%20Solution%20Explorer/App.cs");
  });

  it("leaves a '%3A' that is not a drive letter alone", () => {
    const encoded = "file:///home/me/a%3Ab/App.cs";
    assert.equal(toProtocolUri(uri("file", encoded, "file:///home/me/a:b/App.cs")), encoded);
    const unc = "file://server/c%3A/App.cs";
    assert.equal(toProtocolUri(uri("file", unc, "file://server/c:/App.cs")), unc);
  });
});
