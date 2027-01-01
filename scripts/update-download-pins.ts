// Regenerates src/shared/downloadPins.ts: the SHA-512 and size of every file the extension
// downloads, for the versions it pins. Run it after changing ROSLYN_LS_VERSION,
// NETCOREDBG_VERSION or NETCOREDBG_OLDER_GLIBC_VERSION:
//
//   npx tsx scripts/update-download-pins.ts              # hash from the primary feed and GitHub
//   npx tsx scripts/update-download-pins.ts --both-feeds # also download from the fallback feed
//                                                        # and require the same bytes there
//   npx tsx scripts/update-download-pins.ts --blazor-only # only the Blazor debugging proxy pins
//   npx tsx scripts/update-download-pins.ts --sharpdbg-only # only our SharpDbg build's pin
//
// Where the pins come from:
// - Roslyn: the Azure feeds publish no checksum (neither the registration nor the v2 API has a
//   package hash), so the script downloads each RID's .nupkg from the primary feed and hashes it.
//   It checks the size against the feed's v2 `PackageSize`, and with --both-feeds that the
//   fallback feed serves the identical file. (The .nupkg also carries Microsoft's NuGet signature;
//   we don't verify that.)
// - dotnet-install.sh / .ps1 (the private .NET runtime): raw files of dotnet/install-scripts at the
//   commit INSTALL_SCRIPTS_COMMIT (runtimeInstall.ts), which never change; bump the commit to update.
// - The Blazor WebAssembly debugging proxy (the DevServer package on nuget.org, one version per
//   .NET major, src/debug/blazorWasm/): nuget.org's catalog publishes the package's SHA-512; the
//   script downloads each version, requires that hash to match, and writes debugProxyPins.ts.
// - netcoredbg: GitHub publishes a SHA-256 `digest` for each release asset; the script downloads
//   the asset, requires that digest to match, and pins the SHA-512 of the same bytes.
// - SharpDbg (src/debug/sharpDbgPackage.ts): our build, attached to the release sharpdbg-<version> of
//   this repository by .github/workflows/sharpdbg.yml; GitHub's SHA-256 digest of the asset must
//   match the download. The build is reproducible, so `scripts/build-sharpdbg.ts --check-pin` can
//   check the pin against a build from source.
//
// The unit test test/shared/downloadPins.test.ts fails when a pinned version or a platform we
// ship has no entry, so a version bump without a run of this script can't pass CI.

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { NETCOREDBG_OLDER_GLIBC_VERSION, NETCOREDBG_VERSION, assetName, releaseAssetUrl } from "../src/debug/netcoredbgPackage.js";
import {
  ROSLYN_FEED_INDEX,
  ROSLYN_FEED_INDEX_FALLBACK,
  ROSLYN_LS_VERSION,
  nupkgUrl,
  packageId,
  parsePackageBaseAddress,
} from "../src/languageServer/roslynPackage.js";
import { DEBUGGER_RIDS, OLDER_GLIBC_DEBUGGER_RIDS, SERVER_RIDS } from "../src/shared/downloadPins.js";
import {
  DEBUG_PROXY_PACKAGE_ID,
  DEBUG_PROXY_PLATFORM,
  DEBUG_PROXY_VERSIONS,
  debugProxyNupkgUrl,
} from "../src/debug/blazorWasm/debugProxyPackage.js";
import { INSTALL_SCRIPT_NAMES, INSTALL_SCRIPTS_COMMIT, installScriptUrl } from "../src/languageServer/runtimeInstall.js";
import {
  SHARPDBG_PLATFORM,
  SHARPDBG_RELEASE_REPOSITORY,
  SHARPDBG_VERSION,
  sharpDbgAssetName,
  sharpDbgAssetUrl,
  sharpDbgReleaseTag,
} from "../src/debug/sharpDbgPackage.js";

interface Hashed {
  sha512: string;
  sha256: string;
  size: number;
}

async function hashUrl(url: string): Promise<Hashed> {
  const res = await fetch(url, { headers: { accept: "application/octet-stream" } });
  if (!res.ok || !res.body) {
    throw new Error(`${url}: ${res.status} ${res.statusText}`);
  }
  const sha512 = createHash("sha512");
  const sha256 = createHash("sha256");
  let size = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    sha512.update(chunk);
    sha256.update(chunk);
    size += chunk.length;
  }
  return { sha512: sha512.digest("hex"), sha256: sha256.digest("hex"), size };
}

async function json(url: string): Promise<unknown> {
  const res = await fetch(url, { headers: { accept: "application/json" } });
  if (!res.ok) {
    throw new Error(`${url}: ${res.status} ${res.statusText}`);
  }
  return res.json();
}

async function feedInfo(indexUrl: string): Promise<{ flat: string; v2?: string }> {
  const index = await json(indexUrl);
  const flat = parsePackageBaseAddress(index);
  if (!flat) {
    throw new Error(`${indexUrl} advertises no PackageBaseAddress`);
  }
  const resources = (index as { resources: { "@id": string; "@type": string }[] }).resources;
  const v2 = resources.find((r) => r["@type"].startsWith("LegacyGallery"))?.["@id"];
  return { flat, v2 };
}

async function v2PackageSize(v2: string, id: string, version: string): Promise<number | undefined> {
  const res = await fetch(`${v2.replace(/\/$/, "")}/Packages(Id='${id}',Version='${version}')`);
  const match = /<d:PackageSize[^>]*>(\d+)</.exec(await res.text());
  return match ? Number(match[1]) : undefined;
}

async function roslynPins(bothFeeds: boolean): Promise<Record<string, Hashed>> {
  const primary = await feedInfo(ROSLYN_FEED_INDEX);
  const fallback = bothFeeds ? await feedInfo(ROSLYN_FEED_INDEX_FALLBACK) : undefined;
  const pins: Record<string, Hashed> = {};
  for (const rid of SERVER_RIDS) {
    process.stderr.write(`roslyn ${ROSLYN_LS_VERSION} ${rid}… `);
    const hashed = await hashUrl(nupkgUrl(primary.flat, rid, ROSLYN_LS_VERSION));
    const declared = primary.v2 ? await v2PackageSize(primary.v2, packageId(rid), ROSLYN_LS_VERSION) : undefined;
    if (declared !== undefined && declared !== hashed.size) {
      throw new Error(`${rid}: the feed declares ${declared} bytes, the download had ${hashed.size}`);
    }
    if (fallback) {
      const other = await hashUrl(nupkgUrl(fallback.flat, rid, ROSLYN_LS_VERSION));
      if (other.sha512 !== hashed.sha512) {
        throw new Error(`${rid}: the fallback feed serves a different file`);
      }
    }
    process.stderr.write(`${hashed.size} bytes${declared ? " (size as declared)" : ""}${fallback ? ", same on the fallback feed" : ""}\n`);
    pins[rid] = hashed;
  }
  return pins;
}

async function githubDigests(version: string): Promise<Map<string, string>> {
  const release = (await json(`https://api.github.com/repos/Samsung/netcoredbg/releases/tags/${version}`)) as {
    assets: { name: string; digest?: string }[];
  };
  return new Map(release.assets.filter((a) => a.digest).map((a) => [a.name, a.digest as string]));
}

async function netcoredbgPins(version: string, rids: readonly (typeof DEBUGGER_RIDS)[number][]): Promise<Record<string, Hashed>> {
  const digests = await githubDigests(version);
  const pins: Record<string, Hashed> = {};
  for (const rid of rids) {
    process.stderr.write(`netcoredbg ${version} ${rid}… `);
    const hashed = await hashUrl(releaseAssetUrl(rid, version));
    const digest = digests.get(assetName(rid));
    if (!digest) {
      throw new Error(`GitHub publishes no digest for ${assetName(rid)} of ${version}`);
    }
    if (digest !== `sha256:${hashed.sha256}`) {
      throw new Error(`${assetName(rid)}: GitHub's digest ${digest} does not match the download (sha256:${hashed.sha256})`);
    }
    process.stderr.write(`${hashed.size} bytes, GitHub's SHA-256 digest matches\n`);
    pins[rid] = hashed;
  }
  return pins;
}

async function installScriptPins(): Promise<Record<string, Hashed>> {
  const pins: Record<string, Hashed> = {};
  for (const name of INSTALL_SCRIPT_NAMES) {
    process.stderr.write(`${name} at ${INSTALL_SCRIPTS_COMMIT.slice(0, 12)}… `);
    pins[name] = await hashUrl(installScriptUrl(name));
    process.stderr.write(`${pins[name].size} bytes\n`);
  }
  return pins;
}

/** nuget.org's SHA-512 of a package (base64 in its catalog entry), as hex, and its size. */
async function nugetOrgHash(id: string, version: string): Promise<{ sha512: string; size: number }> {
  const leaf = (await json(`https://api.nuget.org/v3/registration5-semver1/${id.toLowerCase()}/${version.toLowerCase()}.json`)) as {
    catalogEntry: string;
  };
  const entry = (await json(leaf.catalogEntry)) as { packageHash: string; packageHashAlgorithm: string; packageSize: number };
  if (entry.packageHashAlgorithm !== "SHA512") {
    throw new Error(`${id} ${version}: nuget.org's hash is ${entry.packageHashAlgorithm}, not SHA512`);
  }
  return { sha512: Buffer.from(entry.packageHash, "base64").toString("hex"), size: entry.packageSize };
}

async function debugProxyPins(): Promise<Record<string, Record<string, Hashed>>> {
  const pins: Record<string, Record<string, Hashed>> = {};
  for (const version of Object.values(DEBUG_PROXY_VERSIONS)) {
    process.stderr.write(`${DEBUG_PROXY_PACKAGE_ID} ${version}… `);
    const hashed = await hashUrl(debugProxyNupkgUrl(version));
    const published = await nugetOrgHash(DEBUG_PROXY_PACKAGE_ID, version);
    if (published.sha512 !== hashed.sha512 || published.size !== hashed.size) {
      throw new Error(`${DEBUG_PROXY_PACKAGE_ID} ${version}: the download does not match nuget.org's catalog hash`);
    }
    process.stderr.write(`${hashed.size} bytes, nuget.org's SHA-512 matches\n`);
    pins[version] = { [DEBUG_PROXY_PLATFORM]: hashed };
  }
  return pins;
}

/** Replaces the block between the GENERATED markers of `file`. */
function writeGenerated(file: string, generated: string): void {
  const source = fs.readFileSync(file, "utf8");
  const begin = "// BEGIN GENERATED";
  const end = "// END GENERATED";
  const from = source.indexOf(begin);
  const to = source.indexOf(end) + end.length;
  if (from < 0 || to < end.length) {
    throw new Error(`${file} has no generated block`);
  }
  fs.writeFileSync(file, source.slice(0, from) + generated + source.slice(to));
  process.stderr.write(`Wrote ${file}\n`);
}

function render(table: Record<string, Record<string, Hashed>>): string {
  const lines: string[] = [];
  for (const [version, rids] of Object.entries(table)) {
    lines.push(`  ${JSON.stringify(version)}: {`);
    for (const [rid, h] of Object.entries(rids)) {
      lines.push(`    ${JSON.stringify(rid)}: {`);
      lines.push(`      sha512: ${JSON.stringify(h.sha512)},`);
      lines.push(`      size: ${h.size},`);
      lines.push("    },");
    }
    lines.push("  },");
  }
  return lines.join("\n");
}

async function sharpDbgPins(): Promise<Record<string, Record<string, Hashed>>> {
  const repo = new URL(SHARPDBG_RELEASE_REPOSITORY).pathname.replace(/^\//, "");
  const release = (await json(`https://api.github.com/repos/${repo}/releases/tags/${sharpDbgReleaseTag(SHARPDBG_VERSION)}`)) as {
    assets: { name: string; digest?: string }[];
  };
  const digest = release.assets.find((a) => a.name === sharpDbgAssetName(SHARPDBG_VERSION))?.digest;
  process.stderr.write(`SharpDbg ${SHARPDBG_VERSION}… `);
  const hashed = await hashUrl(sharpDbgAssetUrl(SHARPDBG_VERSION));
  if (digest !== `sha256:${hashed.sha256}`) {
    throw new Error(`${sharpDbgAssetName(SHARPDBG_VERSION)}: GitHub's digest ${digest} does not match the download (sha256:${hashed.sha256})`);
  }
  process.stderr.write(`${hashed.size} bytes, GitHub's SHA-256 digest matches\n`);
  return { [SHARPDBG_VERSION]: { [SHARPDBG_PLATFORM]: hashed } };
}

async function writeSharpDbgPins(): Promise<void> {
  writeGenerated(
    path.join(import.meta.dirname, "..", "src", "debug", "sharpDbgPins.ts"),
    `// BEGIN GENERATED by scripts/update-download-pins.ts on ${new Date().toISOString().slice(0, 10)}; do not edit by hand.\n` +
      `export const SHARPDBG_PINS: PinTable = {\n${render(await sharpDbgPins())}\n};\n// END GENERATED`,
  );
}

async function main(): Promise<void> {
  if (process.argv.includes("--blazor-only")) {
    await writeDebugProxyPins();
    return;
  }
  if (process.argv.includes("--sharpdbg-only")) {
    await writeSharpDbgPins();
    return;
  }
  const bothFeeds = process.argv.includes("--both-feeds");
  const roslyn = { [ROSLYN_LS_VERSION]: await roslynPins(bothFeeds) };
  const debuggers: Record<string, Record<string, Hashed>> = {
    [NETCOREDBG_VERSION]: await netcoredbgPins(NETCOREDBG_VERSION, DEBUGGER_RIDS),
  };
  debuggers[NETCOREDBG_OLDER_GLIBC_VERSION] = await netcoredbgPins(NETCOREDBG_OLDER_GLIBC_VERSION, OLDER_GLIBC_DEBUGGER_RIDS);

  const file = path.join(import.meta.dirname, "..", "src", "shared", "downloadPins.ts");
  const source = fs.readFileSync(file, "utf8");
  const begin = "// BEGIN GENERATED";
  const end = "// END GENERATED";
  const generated =
    `${begin} by scripts/update-download-pins.ts on ${new Date().toISOString().slice(0, 10)}; do not edit by hand.\n` +
    `export const SERVER_PINS: PinTable = {\n${render(roslyn)}\n};\n\n` +
    `export const DEBUGGER_PINS: PinTable = {\n${render(debuggers)}\n};\n\n` +
    `export const INSTALL_SCRIPT_PINS: PinTable = {\n${render({ [INSTALL_SCRIPTS_COMMIT]: await installScriptPins() })}\n};\n${end}`;
  const from = source.indexOf(begin);
  const to = source.indexOf(end) + end.length;
  if (from < 0 || to < end.length) {
    throw new Error(`${file} has no generated block`);
  }
  fs.writeFileSync(file, source.slice(0, from) + generated + source.slice(to));
  process.stderr.write(`Wrote ${file}\n`);
  await writeDebugProxyPins();
}

async function writeDebugProxyPins(): Promise<void> {
  const file = path.join(import.meta.dirname, "..", "src", "debug", "blazorWasm", "debugProxyPins.ts");
  writeGenerated(
    file,
    `// BEGIN GENERATED by scripts/update-download-pins.ts on ${new Date().toISOString().slice(0, 10)}; do not edit by hand.\n` +
      `export const DEBUG_PROXY_PINS: PinTable = {\n${render(await debugProxyPins())}\n};\n// END GENERATED`,
  );
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
