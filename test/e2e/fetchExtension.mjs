// Fetches a published extension for this platform and unpacks it into a folder VS Code can load
// from an extensions folder: Microsoft's from the Marketplace, the Open VSX fork from Open VSX. No
// account needed. Cached: a folder that is already there is used as it is.

import { chmodSync, createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import * as path from "node:path";
import { pipeline } from "node:stream/promises";
import { gunzipSync } from "node:zlib";
import yauzl from "yauzl";

/** VS Code's target platform name for this machine (linux-x64, win32-x64, darwin-arm64, ...). */
export function targetPlatform() {
  return `${process.platform}-${process.arch}`;
}

/**
 * Unpacked `<publisher>.<name>-<version>[-<platform>]` folder under `cacheDir` for the newest version
 * that supports this platform. `source`: "marketplace" or "openvsx".
 */
export async function fetchExtension(id, source, cacheDir) {
  const platform = targetPlatform();
  const { version, url, platformSpecific } = source === "marketplace" ? await marketplaceLatest(id, platform) : await openVsxLatest(id, platform);
  const folder = path.join(cacheDir, `${id}-${version}${platformSpecific ? `-${platform}` : ""}`);
  if (existsSync(path.join(folder, "package.json"))) {
    return folder;
  }
  mkdirSync(cacheDir, { recursive: true });
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`${id} ${version}: HTTP ${response.status} from ${url}`);
  }
  let bytes = Buffer.from(await response.arrayBuffer());
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    bytes = gunzipSync(bytes); // the Marketplace serves the .vsix gzip-encoded
  }
  const partial = `${folder}.partial`;
  rmSync(partial, { recursive: true, force: true });
  await unzipExtension(bytes, partial);
  renameSync(partial, folder);
  return folder;
}

async function marketplaceLatest(id, platform) {
  const response = await fetch("https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json;api-version=3.0-preview.1" },
    body: JSON.stringify({ filters: [{ criteria: [{ filterType: 7, value: id }] }], flags: 1 }),
  });
  if (!response.ok) {
    throw new Error(`Marketplace query for ${id}: HTTP ${response.status}`);
  }
  const versions = (await response.json()).results[0].extensions[0].versions;
  const found = versions.find((v) => v.targetPlatform === platform) ?? versions.find((v) => !v.targetPlatform);
  if (!found) {
    throw new Error(`${id} has no version for ${platform} on the Marketplace`);
  }
  const [publisher, name] = id.split(".");
  const query = found.targetPlatform ? `?targetPlatform=${found.targetPlatform}` : "";
  return {
    version: found.version,
    platformSpecific: Boolean(found.targetPlatform),
    url: `https://marketplace.visualstudio.com/_apis/public/gallery/publishers/${publisher}/vsextensions/${name}/${found.version}/vspackage${query}`,
  };
}

async function openVsxLatest(id, platform) {
  const [publisher, name] = id.split(".");
  for (const target of [platform, "universal"]) {
    const response = await fetch(`https://open-vsx.org/api/${publisher}/${name}/${target}`);
    if (response.ok) {
      const info = await response.json();
      if (info.files?.download) {
        return { version: info.version, platformSpecific: target !== "universal", url: info.files.download };
      }
    }
  }
  throw new Error(`${id} has no version for ${platform} on Open VSX`);
}

/** Unpacks the `extension/` folder of a .vsix, keeping the executable bits (the server binaries). */
function unzipExtension(bytes, target) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(bytes, { lazyEntries: true }, (error, zip) => {
      if (error) {return reject(error);}
      zip.on("error", reject);
      zip.on("end", resolve);
      zip.on("entry", (entry) => {
        const name = entry.fileName;
        if (!name.startsWith("extension/") || name.endsWith("/")) {
          zip.readEntry();
          return;
        }
        const out = path.join(target, ...name.slice("extension/".length).split("/"));
        if (!out.startsWith(target + path.sep)) {
          return reject(new Error(`unsafe path in the package: ${name}`));
        }
        mkdirSync(path.dirname(out), { recursive: true });
        zip.openReadStream(entry, (err, stream) => {
          if (err) {return reject(err);}
          pipeline(stream, createWriteStream(out))
            .then(() => {
              const mode = (entry.externalFileAttributes >>> 16) & 0o777;
              if (process.platform !== "win32" && mode & 0o111) {chmodSync(out, mode);}
              zip.readEntry();
            })
            .catch(reject);
        });
      });
      zip.readEntry();
    });
  });
}

// Not used by run.mjs; here so the helper can be tried alone: node fetchExtension.mjs <id> <source> <dir>
if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1])) && process.argv.length === 5) {
  console.log(await fetchExtension(process.argv[2], process.argv[3], process.argv[4]));
}
