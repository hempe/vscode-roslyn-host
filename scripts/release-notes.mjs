#!/usr/bin/env node
// Prints the CHANGELOG.md section of a version, for the GitHub release's notes.
// Fails when the section is missing or still says "unreleased": the Marketplace shows CHANGELOG.md
// too, so a release without its entry (or with a stale heading) would show the wrong history.
//
// Usage: node scripts/release-notes.mjs 1.2.3 > release-notes.md
// Sections look like "## 1.2.3 (2027-02-01)"; before the release "## 1.2.3 (unreleased)".

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const version = process.argv[2];
if (!version) {
  console.error("Usage: node scripts/release-notes.mjs <version>");
  process.exit(1);
}

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const lines = readFileSync(join(repoRoot, "CHANGELOG.md"), "utf8").split("\n");
const escaped = version.replace(/\./g, "\\.");
const start = lines.findIndex((line) => new RegExp(`^## \\[?${escaped}\\]?(\\s|$)`).test(line));
if (start === -1) {
  console.error(`CHANGELOG.md has no section "## ${version}".`);
  process.exit(1);
}
if (/unreleased/i.test(lines[start])) {
  console.error(`CHANGELOG.md: "${lines[start]}" still says unreleased; put the release date there.`);
  process.exit(1);
}
let end = lines.findIndex((line, index) => index > start && line.startsWith("## "));
if (end === -1) end = lines.length;
const body = lines.slice(start + 1, end).join("\n").trim();
if (!body) {
  console.error(`CHANGELOG.md: the section "${lines[start]}" is empty.`);
  process.exit(1);
}
console.log(body);
