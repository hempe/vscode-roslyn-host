// Download, checksum and install of the Roslyn language server package, without `vscode`, so the
// whole path (feeds, fallback, checksum, atomic install, two processes at once) runs in unit tests
// against a local fake feed. `roslynDownloader.ts` wraps it in VS Code's progress notification.

import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { extractZipPrefix } from "../shared/archive.js";
import {
  DEFAULT_STALL_TIMEOUT_MS,
  DownloadCancelledError,
  DownloadHttpError,
  DownloadIntegrityError,
  DownloadStalledError,
  DownloadUnreachableError,
  downloadFile,
  type ExpectedFile,
  type Reporter,
} from "../shared/httpDownload.js";
import { installVersioned } from "../shared/versionedInstall.js";
import { Rid } from "./rid.js";
import {
  ROSLYN_FEED_INDEX,
  ROSLYN_FEED_INDEX_FALLBACK,
  nupkgUrl,
  packageContentPrefix,
  parsePackageBaseAddress,
  serverEntry,
} from "./roslynPackage.js";
import { languageServerSetting } from "../identity.js";

export interface ResolvedServer {
  rid: Rid;
  version: string;
  /** Absolute path to the extracted RID directory. */
  dir: string;
  /** Absolute path to the server executable/DLL. */
  entryPath: string;
  /** How to launch it: native apphost ("exe") or DLL via `dotnet exec` ("dll"). */
  kind: "exe" | "dll";
  /** The `dotnet` muxer for the "dll" launch, when a runtime check found one (else `dotnet` from PATH). */
  dotnetPath?: string;
  /** Added to the server's environment (DOTNET_ROOT when the runtime is where the apphost won't look). */
  runtimeEnv?: Record<string, string>;
}

/** Raised when no feed can be reached (offline/proxy) so callers can show an actionable message. */
export class FeedUnreachableError extends Error {
  constructor(cause: unknown) {
    super(
      "Could not reach the C# language server feed. Check your internet connection or proxy " +
        "(VS Code's 'http.proxy' setting or the HTTPS_PROXY environment variable), " +
        `or set '${languageServerSetting("serverPath")}' to a locally installed server.`,
    );
    this.name = "FeedUnreachableError";
    this.cause = cause;
  }
}

export interface ServerInstallOptions {
  /** NuGet v3 service indexes, tried in order. Default: the primary feed, then the fallback. */
  feeds?: readonly string[];
  /** The pinned checksum; `undefined` installs unverified (only for an unpinned version override). */
  expected: ExpectedFile | undefined;
  report: Reporter;
  signal?: AbortSignal;
  stallTimeoutMs?: number;
  /** Lines for the output channel (which feed failed and why). */
  log?: (line: string) => void;
}

const LABEL = "the C# language server";

/** The cache folder of one server version and RID: `<storageRoot>/roslyn/<version>/<rid>`. */
export function serverDir(storageRoot: string, version: string, rid: Rid): string {
  return path.join(storageRoot, "roslyn", version, rid);
}

/**
 * Ensures `version` for `rid` is installed under `storageRoot`, downloading it on a cache miss.
 * Each feed is tried in turn for the whole download, so a feed that is down, does not carry the
 * package (404), breaks off or serves a file with the wrong checksum falls through to the next.
 * A cancel stops at once.
 */
export async function installServer(
  storageRoot: string,
  rid: Rid,
  version: string,
  options: ServerInstallOptions,
): Promise<ResolvedServer> {
  const entry = serverEntry(rid);
  const ridDir = serverDir(storageRoot, version, rid);
  await installVersioned({
    ridDir,
    entryRelPath: entry.relPath,
    populate: async (tmpDir, nupkgPath) => {
      await downloadFromFeeds(options.feeds ?? [ROSLYN_FEED_INDEX, ROSLYN_FEED_INDEX_FALLBACK], rid, version, nupkgPath, options);
      options.report("Extracting…");
      await extractZipPrefix(nupkgPath, packageContentPrefix(rid), tmpDir);
      const tmpEntry = path.join(tmpDir, entry.relPath);
      if (entry.kind === "exe" && (await fsp.access(tmpEntry).then(() => true, () => false))) {
        // Extraction does not always preserve the executable bit on the native apphost.
        await fsp.chmod(tmpEntry, 0o755);
      }
    },
  });
  return { rid, version, dir: ridDir, entryPath: path.join(ridDir, entry.relPath), kind: entry.kind };
}

async function downloadFromFeeds(
  feeds: readonly string[],
  rid: Rid,
  version: string,
  dest: string,
  options: ServerInstallOptions,
): Promise<void> {
  const failures: { feed: string; error: unknown }[] = [];
  for (const feed of feeds) {
    try {
      const base = await fetchBaseAddress(feed, options);
      await downloadFile(nupkgUrl(base, rid, version), dest, options.report, LABEL, {
        signal: options.signal,
        stallTimeoutMs: options.stallTimeoutMs,
        expected: options.expected,
      });
      if (failures.length > 0) {
        options.log?.(`[download] Downloaded from ${feed} instead.`);
      }
      return;
    } catch (error) {
      if (error instanceof DownloadCancelledError) {
        throw error;
      }
      options.log?.(`[download] ${feed}: ${error instanceof Error ? error.message : String(error)}`);
      failures.push({ feed, error });
    }
  }
  throw summarize(failures, rid, version);
}

/**
 * The error to show when every feed failed. A wrong checksum wins (it is the one that matters);
 * when no feed could be reached at all it is the offline message; otherwise the first feed's error.
 */
function summarize(failures: readonly { feed: string; error: unknown }[], rid: Rid, version: string): Error {
  const errors = failures.map((f) => f.error);
  const integrity = errors.find((e) => e instanceof DownloadIntegrityError);
  if (integrity) {
    return integrity as Error;
  }
  const network = (e: unknown): boolean => e instanceof DownloadUnreachableError || e instanceof DownloadStalledError;
  if (errors.length === 0 || errors.every(network)) {
    return new FeedUnreachableError(errors[0]);
  }
  if (errors.every((e) => e instanceof DownloadHttpError && e.status === 404)) {
    return new Error(
      `The C# language server ${version} for ${rid} was not found on its feeds. ` +
        `Check the '${languageServerSetting("version")}' setting.`,
    );
  }
  const first = errors.find((e) => !network(e)) ?? errors[0];
  return first instanceof Error ? first : new Error(String(first));
}

/** Reads the PackageBaseAddress from a service index, with the same timeout and cancel as the download. */
async function fetchBaseAddress(indexUrl: string, options: ServerInstallOptions): Promise<string> {
  const stallMs = options.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS;
  const timeout = AbortSignal.timeout(stallMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  let res: Response;
  try {
    res = await fetch(indexUrl, { headers: { accept: "application/json" }, signal });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new DownloadHttpError("the feed index", res.status, res.statusText);
    }
    const base = parsePackageBaseAddress(await res.json());
    if (!base) {
      throw new Error("The C# language server feed did not advertise a package base address.");
    }
    return base;
  } catch (err) {
    if (options.signal?.aborted) {
      throw new DownloadCancelledError(LABEL);
    }
    if (timeout.aborted) {
      throw new DownloadStalledError("the feed index", Math.round(stallMs / 1000));
    }
    if (err instanceof TypeError) {
      // fetch's "fetch failed": DNS, refused, TLS, proxy.
      throw new DownloadUnreachableError("Could not reach the C# language server feed.", err);
    }
    throw err;
  }
}
