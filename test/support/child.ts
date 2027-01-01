// Runs one cache operation in its own process, standing in for a second VS Code window (each
// window has its own extension host process). Used by the cache tests:
//   lease <root> <version>            takes a lease, prints "ready", holds it until stdin closes
//   install <ridDir> <delayMs> <tag>  installs a fake version, prints the outcome
//   server <storageRoot> <rid> <version> <indexUrl> <sha512> <size>  installs the Roslyn package

import { acquireLease } from "../../src/shared/cacheLease.js";
import { installVersioned } from "../../src/shared/versionedInstall.js";
import * as fsp from "node:fs/promises";
import * as path from "node:path";

const [command, ...args] = process.argv.slice(2);

async function main(): Promise<void> {
  switch (command) {
    case "lease": {
      const [root, version] = args;
      const lease = await acquireLease(root, version);
      process.stdout.write("ready\n");
      process.stdin.resume();
      await new Promise<void>((resolve) => process.stdin.on("end", resolve));
      await lease.release();
      return;
    }
    case "install": {
      const [ridDir, delayMs, tag] = args;
      const outcome = await installVersioned({
        ridDir,
        entryRelPath: "server",
        populate: async (tmpDir) => {
          await fsp.mkdir(tmpDir, { recursive: true });
          await new Promise((resolve) => setTimeout(resolve, Number(delayMs)));
          await fsp.writeFile(path.join(tmpDir, "server"), tag);
        },
      });
      process.stdout.write(`${outcome}\n`);
      return;
    }
    case "server": {
      const { installServer } = await import("../../src/languageServer/roslynAcquire.js");
      const [storageRoot, rid, version, indexUrl, sha512, size] = args;
      const result = await installServer(storageRoot, rid as never, version, {
        feeds: [indexUrl],
        expected: { sha512, size: Number(size) },
        report: () => undefined,
      });
      process.stdout.write(`${result.entryPath}\n`);
      return;
    }
    default:
      throw new Error(`unknown command ${command}`);
  }
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.stack : String(err)}\n`);
  process.exit(1);
});
