#!/usr/bin/env node
// Packages the extension into artifacts/<name>-<version>.vsix with vsce (the locked devDependency).
//
// Usage: node scripts/package-vsix.mjs [--version 1.2.3] [--pre-release]
//   --version      package with this version instead of package.json's; package.json is not changed
//                  (the release workflow passes the tag's version)
//   --pre-release  mark the package as a pre-release (the stores then offer it only to users who opt in)
//
// vsce runs the `vscode:prepublish` script (the esbuild bundle) first. Dependencies are bundled into
// dist/extension.js, so node_modules is not packed (--no-dependencies). Prints the path of the .vsix
// as the last line; CI reads it from there.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));

const args = process.argv.slice(2);
const versionIndex = args.indexOf("--version");
const version = versionIndex >= 0 ? args[versionIndex + 1] : manifest.version;
if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
  console.error(`The version must look like 1.2.3, not "${version ?? ""}".`);
  process.exit(1);
}
const preRelease = args.includes("--pre-release");

const outDir = join(repoRoot, "artifacts");
mkdirSync(outDir, { recursive: true });
const out = join(outDir, `${manifest.name}-${version}.vsix`);

const vsceArgs = ["package", "--no-dependencies", "--out", out];
if (version !== manifest.version) {
  vsceArgs.splice(1, 0, version, "--no-git-tag-version", "--no-update-package-json");
}
if (preRelease) vsceArgs.push("--pre-release");

// The vsce bin is a Node script; running it with this Node works the same on Windows, where
// node_modules/.bin/vsce is a .cmd shim that execFileSync cannot start without a shell.
const vsce = join(repoRoot, "node_modules", "@vscode", "vsce", "vsce");
execFileSync(process.execPath, [vsce, ...vsceArgs], { cwd: repoRoot, stdio: "inherit" });
console.log(out);
