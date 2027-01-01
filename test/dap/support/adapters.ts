// Ours. The debuggers the DAP suite runs, found or fetched the way the extension does (pinned
// SHA-512), each with the proxy features the extension gives it.
//
// - netcoredbg: CSLS_DAP_NETCOREDBG (the executable), else the pinned release into the cache.
// - SharpDbg: CSLS_DAP_SHARPDBG (SharpDbg.Cli.dll), else artifacts/sharpdbg-<version>.zip from
//   scripts/build-sharpdbg.ts (checked against the pin), else the pinned release asset. It runs on
//   the .NET 11+ runtime the extension would find.

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { installDebugger } from "../../../src/debug/netcoredbgAcquire.js";
import { buildAdapterExecutable, NETCOREDBG_VERSION, toDebugRid } from "../../../src/debug/netcoredbgPackage.js";
import { NETCOREDBG_FEATURES, type AdapterFeatures } from "../../../src/debug/netcoredbgProxy.js";
import { installSharpDbg } from "../../../src/debug/sharpDbgAcquire.js";
import { SHARPDBG_FEATURES, SHARPDBG_RUNTIME_MAJOR, SHARPDBG_VERSION, sharpDbgAssetName, sharpDbgCommand } from "../../../src/debug/sharpDbgPackage.js";
import { sharpDbgPin } from "../../../src/debug/sharpDbgPins.js";
import { findDotnetRuntime, nodeRuntimeProbe } from "../../../src/languageServer/dotnetRuntime.js";
import { detectRid } from "../../../src/languageServer/rid.js";
import { debuggerPin } from "../../../src/shared/downloadPins.js";

export type AdapterName = "netcoredbg" | "sharpdbg";

export interface AdapterUnderTest {
  name: AdapterName;
  command: string;
  args: string[];
  features: AdapterFeatures;
  /** Where it came from, for the report. */
  origin: string;
}

const ROOT = path.resolve(__dirname, "../../..");
const quiet = (): void => undefined;

async function netcoredbg(cache: string): Promise<AdapterUnderTest> {
  const given = process.env.CSLS_DAP_NETCOREDBG;
  if (given) {
    return { name: "netcoredbg", ...buildAdapterExecutable(given), features: NETCOREDBG_FEATURES, origin: given };
  }
  const rid = toDebugRid(detectRid());
  if (!rid) {
    throw new Error("No netcoredbg build for this platform; set CSLS_DAP_NETCOREDBG.");
  }
  const installed = await installDebugger(cache, rid, NETCOREDBG_VERSION, { expected: debuggerPin(NETCOREDBG_VERSION, rid), report: quiet });
  return { name: "netcoredbg", ...buildAdapterExecutable(installed.binaryPath), features: NETCOREDBG_FEATURES, origin: `netcoredbg ${NETCOREDBG_VERSION} (pinned release)` };
}

async function sharpDbg(cache: string): Promise<AdapterUnderTest> {
  const runtime = (await findDotnetRuntime(nodeRuntimeProbe(), SHARPDBG_RUNTIME_MAJOR)).found;
  if (!runtime) {
    throw new Error(`SharpDbg needs a .NET ${SHARPDBG_RUNTIME_MAJOR} runtime; none found.`);
  }
  let entry = process.env.CSLS_DAP_SHARPDBG;
  let origin = entry ?? "";
  if (!entry) {
    const built = path.join(ROOT, "artifacts", sharpDbgAssetName(SHARPDBG_VERSION));
    const pin = sharpDbgPin(SHARPDBG_VERSION);
    if (fs.existsSync(built)) {
      const sha512 = createHash("sha512").update(fs.readFileSync(built)).digest("hex");
      if (sha512 !== pin?.sha512) {
        throw new Error(`${built} does not match the pin of ${SHARPDBG_VERSION}; rebuild it or delete it.`);
      }
      entry = await installFromFile(cache, built);
      origin = `SharpDbg ${SHARPDBG_VERSION} (local build, same bytes as the pin)`;
    } else {
      entry = (await installSharpDbg(cache, SHARPDBG_VERSION, { expected: pin, report: quiet })).entryPath;
      origin = `SharpDbg ${SHARPDBG_VERSION} (pinned release asset)`;
    }
  }
  return { name: "sharpdbg", ...sharpDbgCommand(runtime.dotnetPath, entry), features: SHARPDBG_FEATURES, origin: `${origin}, on .NET ${runtime.version}` };
}

/** Unpacks a local build (fetch has no file: URLs) the way the download would. */
async function installFromFile(cache: string, zip: string): Promise<string> {
  const { extractZipPrefix } = await import("../../../src/shared/archive.js");
  const dir = path.join(cache, "sharpdbg-local", SHARPDBG_VERSION);
  const entry = path.join(dir, "SharpDbg.Cli.dll");
  if (!fs.existsSync(entry)) {
    fs.rmSync(dir, { recursive: true, force: true });
    await extractZipPrefix(zip, "", dir);
  }
  return entry;
}

export async function adapter(name: AdapterName, cache: string): Promise<AdapterUnderTest> {
  return name === "netcoredbg" ? netcoredbg(cache) : sharpDbg(cache);
}
