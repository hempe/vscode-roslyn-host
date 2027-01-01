#!/usr/bin/env node
// Lists the values still to be decided before the first release (RELEASING.md, "Placeholders to fill
// before the first release") and fails while one is left. The release workflow runs it first, so no
// release goes out with a placeholder; CI runs it with --report, which only lists them.
//
// Usage: node scripts/check-placeholders.mjs [--report]
//
// A placeholder is written as angle brackets around at least two words, e.g. `<display name>` or
// `<icon: 128x128 PNG>`. Where a file format allows no such text (the publisher id must be a valid
// id for vsce), the check knows the stand-in value instead.

import { appendFileSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFileSync(join(repoRoot, file), "utf8");
const manifest = JSON.parse(read("package.json"));

/** Angle brackets around two or more words; not HTML (no `=`, quotes or slashes inside). */
const MARKER = /<[a-z][a-z0-9]*(?:[ :][^<>="'/\n]+)+>/g;

/** Files that ship in the .vsix or describe it on the stores. */
const SHIPPED_TEXT = ["package.json", "README.md", "CHANGELOG.md", "LICENSE", "THIRD_PARTY_NOTICES.md"];

const found = [];

for (const file of SHIPPED_TEXT) {
  if (!existsSync(join(repoRoot, file))) continue;
  read(file)
    .split("\n")
    .forEach((line, index) => {
      for (const [marker] of line.matchAll(MARKER)) found.push(`${file}:${index + 1}: ${marker}`);
    });
}

if (manifest.publisher === "placeholder") {
  found.push('package.json: "publisher": "placeholder" (the Marketplace / Open VSX publisher id)');
}
// The full extension id spelled out in the code (the API module, the formatter contribution, the identity module),
// in the test extension that depends on it and the checks that look it up, and in the README's example.
const idFiles = ["api", "src", "test"].flatMap((dir) =>
  readdirSync(join(repoRoot, dir), { recursive: true, withFileTypes: true }).filter(
    (entry) => entry.isFile() && /\.(ts|mjs|json)$/.test(entry.name) && !/[\\/](dist|node_modules|fixture)([\\/]|$)/.test(entry.parentPath),
  ),
);
idFiles.push({ parentPath: repoRoot, name: "README.md", isFile: () => true });
for (const entry of idFiles) {
  const file = join(entry.parentPath, entry.name).slice(repoRoot.length + 1).replaceAll("\\", "/");
  read(file)
    .split("\n")
    .forEach((line, index) => {
      if (/["'`]placeholder\./.test(line)) found.push(`${file}:${index + 1}: the extension id with publisher "placeholder"`);
    });
}
if (manifest.name === "csharp-language-server") {
  found.push('package.json: "name": "csharp-language-server" is the working name; decide the extension id (RELEASING.md)');
}
if (/^DRAFT\b/.test(manifest.description ?? "")) {
  found.push('package.json: "description" still starts with "DRAFT"');
}
if (!manifest.icon) {
  found.push('package.json: no "icon" (see resources/icon.PLACEHOLDER.txt)');
}
if (existsSync(join(repoRoot, "resources", "icon.PLACEHOLDER.txt"))) {
  found.push("resources/icon.PLACEHOLDER.txt: the icon is not there yet");
}

const report = process.argv.includes("--report");
const summary = process.env.GITHUB_STEP_SUMMARY;

if (found.length === 0) {
  console.log("No placeholders left.");
  if (summary) appendFileSync(summary, "No placeholders left.\n");
  process.exit(0);
}

const text = `${found.length} placeholder(s) still to fill (RELEASING.md, "Placeholders to fill before the first release"):\n${found.map((item) => `- ${item}`).join("\n")}\n`;
if (summary) appendFileSync(summary, `### Placeholders\n\n${text}\n`);
if (report) {
  console.log(text);
  process.exit(0);
}
console.error(`${text}\nA release must not carry placeholders. Fill them in, then tag again.`);
process.exit(1);
