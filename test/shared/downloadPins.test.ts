import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { NETCOREDBG_OLDER_GLIBC_VERSION, NETCOREDBG_VERSION, toDebugRid } from "../../src/debug/netcoredbgPackage.js";
import { detectRid } from "../../src/languageServer/rid.js";
import { ROSLYN_LS_VERSION } from "../../src/languageServer/roslynPackage.js";
import {
  DEBUGGER_PINS,
  DEBUGGER_RIDS,
  OLDER_GLIBC_DEBUGGER_RIDS,
  SERVER_PINS,
  SERVER_RIDS,
  debuggerPin,
  serverPin,
} from "../../src/shared/downloadPins.js";

const platforms: NodeJS.Platform[] = ["win32", "linux", "darwin", "freebsd"];
const arches = ["x64", "arm64", "ia32", "arm"];
/** Every RID detectRid can return, so the table follows rid.ts, not a second list. */
const detected = [...new Set(platforms.flatMap((p) => arches.map((a) => detectRid(p, a))))].filter((r) => r !== undefined);

function assertPin(pin: { sha512: string; size?: number } | undefined, what: string): void {
  assert.ok(pin, `no pin for ${what}: run npx tsx scripts/update-download-pins.ts`);
  assert.match(pin.sha512, /^[0-9a-f]{128}$/, what);
  assert.ok(pin.size !== undefined && pin.size > 0, what);
}

describe("download pins", () => {
  it("cover every platform the language server runs on, for the pinned version", () => {
    assert.deepEqual([...detected].sort(), [...SERVER_RIDS].sort());
    for (const rid of detected) {
      assertPin(serverPin(ROSLYN_LS_VERSION, rid), `roslyn ${ROSLYN_LS_VERSION} ${rid}`);
    }
  });

  it("cover every platform netcoredbg is published for, for both pinned releases", () => {
    const debugRids = [...new Set(detected.map(toDebugRid))].filter((r) => r !== undefined);
    assert.deepEqual(debugRids.sort(), [...DEBUGGER_RIDS].sort());
    for (const rid of debugRids) {
      assertPin(debuggerPin(NETCOREDBG_VERSION, rid), `netcoredbg ${NETCOREDBG_VERSION} ${rid}`);
    }
    for (const rid of OLDER_GLIBC_DEBUGGER_RIDS) {
      assertPin(debuggerPin(NETCOREDBG_OLDER_GLIBC_VERSION, rid), `netcoredbg ${NETCOREDBG_OLDER_GLIBC_VERSION} ${rid}`);
    }
  });

  it("hold only the pinned versions (the script was run after the bump)", () => {
    assert.deepEqual(Object.keys(SERVER_PINS), [ROSLYN_LS_VERSION]);
    assert.deepEqual(Object.keys(DEBUGGER_PINS).sort(), [NETCOREDBG_OLDER_GLIBC_VERSION, NETCOREDBG_VERSION].sort());
  });

  it("know no checksum for a version nobody pinned", () => {
    assert.equal(serverPin("0.0.0-none", "linux-x64"), undefined);
    assert.equal(debuggerPin("0.0.0-none", "linux-x64"), undefined);
  });
});
