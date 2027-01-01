// Ours. Builds the SharpDbg archive this extension downloads (src/debug/sharpDbgPackage.ts says why
// we build it). Needs git and a .NET 11 SDK; used by .github/workflows/sharpdbg.yml and by hand:
//
//   npx tsx scripts/build-sharpdbg.ts                  # artifacts/sharpdbg-<version>.zip and its SHA-512
//   npx tsx scripts/build-sharpdbg.ts --check-pin      # also fail when the archive differs from the pin
//   npx tsx scripts/build-sharpdbg.ts --update-locks   # after a commit or patch change: new lock files
//   npx tsx scripts/build-sharpdbg.ts --source <clone> # fetch the commit from a local clone
//
// Steps, each checked: fetch exactly SHARPDBG_COMMIT, apply scripts/sharpdbg/patches/*.patch in name
// order, put the lock files of scripts/sharpdbg/locks next to the projects and restore in locked
// mode (every package is checked against the SHA-512 in its lock file; nuget.org only, upstream's
// nuget.config clears every other source), publish framework-dependent without the platform's
// launcher, and zip the result with sorted entries and fixed dates. The .NET build is deterministic
// (`ContinuousIntegrationBuild`), so the same SDK gives the same bytes: --check-pin compares them
// with sharpDbgPins.ts. The pin is of a build with Microsoft's SDK 11.0.101 (what the workflow
// installs); a distribution's source-built SDK of the same version compiles SharpDbg's own four
// assemblies slightly differently, so its archive differs. The unpinned inputs are the SDK (the
// workflow pins its version) and git.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";
import { SHARPDBG_COMMIT, SHARPDBG_ENTRY, SHARPDBG_REPOSITORY, SHARPDBG_VERSION, sharpDbgAssetName } from "../src/debug/sharpDbgPackage.js";
import { sharpDbgPin } from "../src/debug/sharpDbgPins.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const PATCHES = path.join(ROOT, "scripts/sharpdbg/patches");
const LOCKS = path.join(ROOT, "scripts/sharpdbg/locks");
/** The projects the CLI pulls in; each gets a lock file. */
const PROJECTS = ["SharpDbg.Cli", "SharpDbg.Application", "SharpDbg.Infrastructure", "SharpDbg.DapProtocol"];

function option(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string): boolean => process.argv.includes(name);

function run(command: string, args: string[], cwd: string): string {
  console.log(`$ ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 64 * 1024 * 1024 });
  if (result.error) {
    throw result.error;
  }
  process.stdout.write(result.stdout);
  if (result.status !== 0) {
    throw new Error(`${command} ${args[0]} exited with ${result.status}`);
  }
  return result.stdout;
}

/** A ZIP of `dir` with deflate, sorted names, fixed dates and modes: the same files give the same bytes. */
export function deterministicZip(dir: string): Buffer {
  const files: string[] = [];
  const walk = (rel: string): void => {
    for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(child);
      } else if (entry.isFile()) {
        files.push(child);
      }
    }
  };
  walk("");
  files.sort();
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  const DOS_DATE = (0 << 9) | (1 << 5) | 1; // 1980-01-01
  for (const name of files) {
    const data = fs.readFileSync(path.join(dir, name));
    const packed = zlib.deflateRawSync(data, { level: 9 });
    const nameBuf = Buffer.from(name, "utf8");
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, packed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(((0o100644 << 16) >>> 0), 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + packed.length;
  }
  const centralSize = centrals.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}

/** A local clone (as an absolute path) or upstream. */
function source(): string {
  const local = option("--source");
  return local ? path.resolve(local) : SHARPDBG_REPOSITORY;
}

function main(): void {
  const work = path.resolve(option("--work") ?? fs.mkdtempSync(path.join(os.tmpdir(), "sharpdbg-build-")));
  const outDir = path.resolve(option("--out") ?? path.join(ROOT, "artifacts"));
  const src = path.join(work, "src");
  fs.mkdirSync(src, { recursive: true });

  run("git", ["init", "--quiet"], src);
  run("git", ["fetch", "--quiet", "--depth", "1", source(), SHARPDBG_COMMIT], src);
  run("git", ["-c", "advice.detachedHead=false", "checkout", "--quiet", "FETCH_HEAD"], src);
  const head = run("git", ["rev-parse", "HEAD"], src).trim();
  if (head !== SHARPDBG_COMMIT) {
    throw new Error(`Fetched ${head}, expected ${SHARPDBG_COMMIT}.`);
  }
  for (const patch of fs.readdirSync(PATCHES).filter((f) => f.endsWith(".patch")).sort()) {
    run("git", ["apply", "--whitespace=nowarn", path.join(PATCHES, patch)], src);
  }

  const projectDir = (name: string) => path.join(src, "src", name);
  const updateLocks = flag("--update-locks");
  if (!updateLocks) {
    for (const name of PROJECTS) {
      fs.copyFileSync(path.join(LOCKS, `${name}.packages.lock.json`), path.join(projectDir(name), "packages.lock.json"));
    }
  }
  const cli = path.join(projectDir("SharpDbg.Cli"), "SharpDbg.Cli.csproj");
  run("dotnet", ["restore", cli, "-p:RestorePackagesWithLockFile=true", ...(updateLocks ? ["--force-evaluate"] : ["--locked-mode"])], src);
  if (updateLocks) {
    for (const name of PROJECTS) {
      fs.copyFileSync(path.join(projectDir(name), "packages.lock.json"), path.join(LOCKS, `${name}.packages.lock.json`));
    }
    console.log(`Lock files written to ${LOCKS}.`);
  }

  const publishDir = path.join(work, "publish");
  run(
    "dotnet",
    [
      "publish", cli, "--no-restore", "-c", "Release", "-o", publishDir,
      "-p:UseAppHost=false", "-p:ContinuousIntegrationBuild=true", "-p:Deterministic=true",
      "-p:GenerateDocumentationFile=false", "-p:RestorePackagesWithLockFile=true",
    ],
    src,
  );
  if (!fs.existsSync(path.join(publishDir, SHARPDBG_ENTRY))) {
    throw new Error(`The publish folder has no ${SHARPDBG_ENTRY}.`);
  }
  // The notices travel with the binaries.
  fs.copyFileSync(path.join(src, "LICENSE.txt"), path.join(publishDir, "LICENSE.txt"));
  fs.copyFileSync(path.join(src, "THIRD-PARTY-NOTICES.txt"), path.join(publishDir, "THIRD-PARTY-NOTICES.txt"));
  fs.writeFileSync(
    path.join(publishDir, "BUILD.txt"),
    `SharpDbg ${SHARPDBG_VERSION}\nSource: ${SHARPDBG_REPOSITORY} at ${SHARPDBG_COMMIT}\nPatches: ${fs.readdirSync(PATCHES).filter((f) => f.endsWith(".patch")).sort().join(", ") || "none"}\n`,
  );

  const zip = deterministicZip(publishDir);
  fs.mkdirSync(outDir, { recursive: true });
  const archive = path.join(outDir, sharpDbgAssetName(SHARPDBG_VERSION));
  fs.writeFileSync(archive, zip);
  const sha512 = createHash("sha512").update(zip).digest("hex");
  console.log(`${archive}\nsize ${zip.length}\nsha512 ${sha512}`);

  if (flag("--check-pin")) {
    const pin = sharpDbgPin(SHARPDBG_VERSION);
    if (!pin) {
      throw new Error(`No pin for SharpDbg ${SHARPDBG_VERSION} in src/shared/downloadPins.ts.`);
    }
    if (pin.sha512 !== sha512 || pin.size !== zip.length) {
      throw new Error(
        `The build differs from the pin (${pin.size} bytes, ${pin.sha512.slice(0, 16)}…). Another SDK? ` +
          "Compare the two archives before changing the pin.",
      );
    }
    console.log("The build matches the pin.");
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("build-sharpdbg.ts")) {
  main();
}
