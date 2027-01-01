import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { FeedUnreachableError } from "../../src/languageServer/roslynAcquire.js";
import { RuntimeMissingError, startFailureNotice } from "../../src/languageServer/startFailure.js";
import { DownloadCancelledError, DownloadIntegrityError } from "../../src/shared/httpDownload.js";

describe("startFailureNotice", () => {
  it("offline: says the download failed and why, not 'failed to start'", () => {
    const notice = startFailureNotice(new FeedUnreachableError(new Error("ENOTFOUND")), "download");
    assert.match(notice.message!, /^The C# language server could not be downloaded\. Could not reach/);
    assert.doesNotMatch(notice.message!, /failed to start/);
    assert.deepEqual(notice.actions, ["Retry", "Show Logs"]);
  });

  it("a wrong checksum says so", () => {
    const notice = startFailureNotice(new DownloadIntegrityError("the C# language server", "http://x", "aa", "bb"), "download");
    assert.match(notice.message!, /could not be downloaded.*does not match its pinned SHA-512/);
  });

  it("a cancel the user asked for pops nothing, and the status says how to go on", () => {
    const notice = startFailureNotice(new DownloadCancelledError("the C# language server"), "download");
    assert.equal(notice.message, undefined);
    assert.match(notice.detail, /cancelled.*Restart/);
  });

  it("no runtime: the message says what to install, and offers to install one for the server (first) or download .NET", () => {
    const notice = startFailureNotice(new RuntimeMissingError("needs the .NET 10 runtime"), "runtime");
    assert.equal(notice.message, "needs the .NET 10 runtime");
    assert.deepEqual(notice.actions, ["Install .NET Runtime", "Download .NET", "Retry"]);
  });

  it("a failure after the download is a failed start", () => {
    assert.match(startFailureNotice(new Error("exit 134"), "start").message!, /^C# language server failed to start: exit 134/);
  });
});
