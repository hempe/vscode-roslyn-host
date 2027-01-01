#!/usr/bin/env node
// Checks a packaged .vsix: only the files the extension needs at run time, all required ones there,
// and the whole package under a size limit.
//
// Usage: node scripts/check-vsix.mjs [path/to/file.vsix]   (default: the only .vsix in artifacts/)
//
// A file that is not on ALLOWED fails the check: sources, tests, source maps or node_modules
// in the package mean .vscodeignore let something through. To ship a new kind of file, add it to
// .vscodeignore and here, in the same change.

import { readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import yauzl from "yauzl";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The whole .vsix (compressed). 0.1.0 packs to about 215 KB (the bundle is 1.1 MB before compression);
 * five times that means something slipped in, such as node_modules or a downloaded server.
 */
const MAX_VSIX_BYTES = 1024 * 1024;

/** Paths inside the .vsix that may be there. */
const ALLOWED = [
  /^\[Content_Types\]\.xml$/,
  /^extension\.vsixmanifest$/,
  /^extension\/package\.json$/,
  /^extension\/dist\/[\w.-]+\.js$/,
  /^extension\/syntaxes\/[\w.-]+\.json$/,
  /^extension\/[\w-]*language-configuration\.json$/,
  /^extension\/LICENSE(\.txt)?$/,
  /^extension\/THIRD_PARTY_NOTICES\.md$/,
  /^extension\/readme\.md$/i,
  /^extension\/changelog\.md$/i,
  /^extension\/resources\/icon\.png$/,
];

/** Paths that must be there. */
const REQUIRED = [
  "extension/package.json",
  "extension/dist/extension.js",
  "extension/syntaxes/aspnetcorerazor.tmLanguage.json",
  "extension/razor-language-configuration.json",
  "extension/THIRD_PARTY_NOTICES.md",
];
const REQUIRED_ONE_OF = [
  [/^extension\/LICENSE(\.txt)?$/, "LICENSE"],
  [/^extension\/readme\.md$/i, "README.md"],
  [/^extension\/changelog\.md$/i, "CHANGELOG.md"],
];

function findVsix() {
  const dir = join(repoRoot, "artifacts");
  const found = readdirSync(dir).filter((name) => name.endsWith(".vsix"));
  if (found.length !== 1) {
    throw new Error(`expected exactly one .vsix in ${dir}, found ${found.length}: pass the path`);
  }
  return join(dir, found[0]);
}

function listEntries(path) {
  return new Promise((resolve, reject) => {
    yauzl.open(path, { lazyEntries: true }, (error, zip) => {
      if (error) return reject(error);
      const entries = [];
      zip.on("entry", (entry) => {
        entries.push({ name: entry.fileName, size: entry.uncompressedSize });
        zip.readEntry();
      });
      zip.on("end", () => resolve(entries));
      zip.on("error", reject);
      zip.readEntry();
    });
  });
}

const path = process.argv[2] ?? findVsix();
const size = statSync(path).size;
const entries = (await listEntries(path)).filter((entry) => !entry.name.endsWith("/"));
const names = entries.map((entry) => entry.name);

const problems = [];
for (const name of names) {
  if (!ALLOWED.some((pattern) => pattern.test(name))) problems.push(`not expected in the package: ${name}`);
}
for (const name of REQUIRED) {
  if (!names.includes(name)) problems.push(`missing: ${name}`);
}
for (const [pattern, label] of REQUIRED_ONE_OF) {
  if (!names.some((name) => pattern.test(name))) problems.push(`missing: ${label}`);
}
if (size > MAX_VSIX_BYTES) {
  problems.push(`the .vsix has ${size} bytes, more than the limit of ${MAX_VSIX_BYTES}`);
}

console.log(`${path}: ${entries.length} files, ${size} bytes (limit ${MAX_VSIX_BYTES})`);
for (const entry of entries) console.log(`  ${String(entry.size).padStart(9)}  ${entry.name}`);
if (problems.length > 0) {
  console.error(problems.map((problem) => `ERROR ${problem}`).join("\n"));
  process.exit(1);
}
console.log("The package holds only the expected files.");
