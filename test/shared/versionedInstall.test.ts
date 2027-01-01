import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { installVersioned, isInstalled } from "../../src/shared/versionedInstall.js";
import { startChild } from "../support/processes.js";

describe("installVersioned", () => {
  let root: string;
  let ridDir: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "csls-install-"));
    ridDir = path.join(root, "1.0", "linux-x64");
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  const writeServer = (tag: string) => async (tmpDir: string) => {
    await fsp.mkdir(tmpDir, { recursive: true });
    await fsp.writeFile(path.join(tmpDir, "server"), tag);
  };

  it("publishes the finished folder with its marker in one step", async () => {
    assert.equal(await installVersioned({ ridDir, entryRelPath: "server", populate: writeServer("a") }), "installed");
    assert.equal(await isInstalled(ridDir, "server"), true);
    assert.deepEqual(fs.readdirSync(path.dirname(ridDir)), ["linux-x64"]);
  });

  it("uses what is there without populating again", async () => {
    await installVersioned({ ridDir, entryRelPath: "server", populate: writeServer("a") });
    let called = false;
    const outcome = await installVersioned({
      ridDir,
      entryRelPath: "server",
      populate: async () => {
        called = true;
      },
    });
    assert.equal(outcome, "cached");
    assert.equal(called, false);
  });

  it("leaves nothing behind when populating fails, and the next try starts clean", async () => {
    await assert.rejects(
      installVersioned({
        ridDir,
        entryRelPath: "server",
        populate: async (tmpDir) => {
          await fsp.mkdir(tmpDir, { recursive: true });
          await fsp.writeFile(path.join(tmpDir, "half"), "x");
          throw new Error("network gone");
        },
      }),
      /network gone/,
    );
    assert.deepEqual(fs.readdirSync(path.dirname(ridDir)), []);
    assert.equal(await installVersioned({ ridDir, entryRelPath: "server", populate: writeServer("b") }), "installed");
  });

  it("fails when the entry point is missing, and publishes nothing", async () => {
    await assert.rejects(
      installVersioned({ ridDir, entryRelPath: "server", populate: async (tmp) => { await fsp.mkdir(tmp, { recursive: true }); } }),
      /did not contain server/,
    );
    assert.equal(fs.existsSync(ridDir), false);
  });

  it("replaces a folder an old version left without its marker", async () => {
    fs.mkdirSync(ridDir, { recursive: true });
    fs.writeFileSync(path.join(ridDir, "server"), "half");
    assert.equal(await installVersioned({ ridDir, entryRelPath: "server", populate: writeServer("new") }), "installed");
    assert.equal(fs.readFileSync(path.join(ridDir, "server"), "utf8"), "new");
    assert.deepEqual(fs.readdirSync(path.dirname(ridDir)), ["linux-x64"]);
  });

  it("two processes installing at once both succeed with one complete copy", async () => {
    const a = startChild("install", ridDir, "300", "a");
    const b = startChild("install", ridDir, "300", "b");
    const [ra, rb] = await Promise.all([a.done, b.done]);
    assert.equal(ra.code, 0, ra.stderr);
    assert.equal(rb.code, 0, rb.stderr);
    const outcomes = [ra.stdout.trim(), rb.stdout.trim()].sort();
    assert.ok(
      outcomes.join() === "installed,raced" || outcomes.join() === "cached,installed",
      outcomes.join(),
    );
    assert.equal(await isInstalled(ridDir, "server"), true);
    assert.match(fs.readFileSync(path.join(ridDir, "server"), "utf8"), /^[ab]$/);
    assert.deepEqual(fs.readdirSync(path.dirname(ridDir)), ["linux-x64"]);
  });
});
