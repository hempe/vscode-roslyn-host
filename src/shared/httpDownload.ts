// Streaming HTTP download with VS Code progress reporting. Shared by the language server and the
// debugger downloads — both fetch a single archive over plain HTTP and want byte-level progress.

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import type * as vscode from "vscode";

export type Reporter = (message?: string, fraction?: number) => void;

/** Turns absolute-fraction reports into the delta `increment`s VS Code's progress API expects. */
export function makeReporter(progress: vscode.Progress<{ message?: string; increment?: number }>): Reporter {
  let lastPct = 0;
  return (message, fraction) => {
    const update: { message?: string; increment?: number } = {};
    if (message !== undefined) {
      update.message = message;
    }
    if (typeof fraction === "number") {
      const pct = Math.max(0, Math.min(100, fraction * 100));
      update.increment = Math.max(0, pct - lastPct);
      lastPct = pct;
    }
    progress.report(update);
  };
}

/** Raised when a host can't be reached at all (offline/proxy), as opposed to an HTTP error status. */
export class DownloadUnreachableError extends Error {
  constructor(message: string, cause: unknown) {
    super(message);
    this.name = "DownloadUnreachableError";
    this.cause = cause;
  }
}

/** The host answered with an error status (404 when a feed does not carry the package). */
export class DownloadHttpError extends Error {
  constructor(
    label: string,
    readonly status: number,
    statusText: string,
  ) {
    super(`Failed to download ${label} (${status}${statusText ? ` ${statusText}` : ""}).`);
    this.name = "DownloadHttpError";
  }
}

/** No data arrived for `stallTimeoutMs` (no answer at all, or the transfer stopped). */
export class DownloadStalledError extends Error {
  constructor(label: string, seconds: number) {
    super(`The download of ${label} stopped: no data for ${seconds} seconds. What was downloaded was deleted.`);
    this.name = "DownloadStalledError";
  }
}

/** The user cancelled the download. */
export class DownloadCancelledError extends Error {
  constructor(label: string) {
    super(`The download of ${label} was cancelled.`);
    this.name = "DownloadCancelledError";
  }
}

/** The connection ended before the whole file arrived. */
export class DownloadIncompleteError extends Error {
  constructor(label: string, received: number, total: number, cause?: unknown) {
    super(
      `The download of ${label} broke off after ${mb(received)} of ${total > 0 ? `${mb(total)} ` : ""}MB. ` +
        "The incomplete file was deleted.",
    );
    this.name = "DownloadIncompleteError";
    this.cause = cause;
  }
}

/** The file arrived but is not the one pinned: another size or another SHA-512. */
export class DownloadIntegrityError extends Error {
  constructor(
    label: string,
    url: string,
    readonly expected: string,
    readonly actual: string,
  ) {
    super(
      `The downloaded file for ${label} does not match its pinned SHA-512 checksum, so it was deleted and not used. ` +
        `It may have been changed on the way or on the server (${url}). Expected ${expected}, got ${actual}.`,
    );
    this.name = "DownloadIntegrityError";
  }
}

/** What the downloaded file must be. `sha512` is hex; `size`, when known, lets a wrong file fail early. */
export interface ExpectedFile {
  sha512: string;
  size?: number;
}

export interface DownloadOptions {
  /** Cancels the download (the progress notification's Cancel). */
  signal?: AbortSignal;
  /** Give up when no data arrives for this long, the answer included. Default 30 seconds. */
  stallTimeoutMs?: number;
  /** Checked before the file is handed back; a mismatch deletes it. */
  expected?: ExpectedFile;
}

export const DEFAULT_STALL_TIMEOUT_MS = 30_000;

/**
 * Downloads `url` to `dest`, reporting progress from `content-length` when the server sends it.
 * `label` names the artifact in error messages (e.g. "the C# language server"). Redirects are
 * followed by `fetch` itself, which matters for GitHub release assets. The proxy is VS Code's:
 * in the extension host `fetch` follows `http.proxy` and the proxy environment variables.
 *
 * `dest` exists only after a complete download that matches `options.expected`; on any failure
 * (cancelled, stalled, cut off, wrong checksum, HTTP error) it is deleted.
 */
export async function downloadFile(
  url: string,
  dest: string,
  report: Reporter,
  label: string,
  options: DownloadOptions = {},
): Promise<void> {
  const { signal, expected } = options;
  const stallMs = options.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS;
  if (signal?.aborted) {
    throw new DownloadCancelledError(label);
  }
  const controller = new AbortController();
  let stalled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      stalled = true;
      controller.abort();
    }, stallMs);
  };
  const onCancel = (): void => controller.abort();
  signal?.addEventListener("abort", onCancel, { once: true });
  // Cancelled and stalled are our own aborts; anything else is the network's.
  const ours = (): Error | undefined =>
    signal?.aborted
      ? new DownloadCancelledError(label)
      : stalled
        ? new DownloadStalledError(label, Math.round(stallMs / 1000))
        : undefined;

  let received = 0;
  let total = 0;
  try {
    arm();
    let res: Response;
    try {
      res = await fetch(url, { headers: { accept: "application/octet-stream" }, signal: controller.signal });
    } catch (err) {
      throw ours() ?? new DownloadUnreachableError(`Could not reach the server hosting ${label}.`, err);
    }
    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => undefined);
      throw new DownloadHttpError(label, res.status, res.statusText);
    }
    // A compressed answer's content-length counts the compressed bytes; fetch hands us them unpacked.
    const encoding = res.headers.get("content-encoding");
    const encoded = encoding !== null && encoding.toLowerCase() !== "identity";
    total = encoded ? 0 : Number(res.headers.get("content-length")) || 0;
    if (expected?.size !== undefined && total > 0 && total !== expected.size) {
      await res.body.cancel().catch(() => undefined);
      throw new DownloadIntegrityError(label, url, `${expected.size} bytes`, `${total} bytes`);
    }
    const hash = createHash("sha512");
    const source = Readable.fromWeb(res.body as WebReadableStream<Uint8Array>);
    source.on("data", (chunk: Buffer) => {
      arm();
      received += chunk.length;
      hash.update(chunk);
      if (total > 0) {
        report(`Downloading… ${mb(received)} / ${mb(total)} MB`, received / total);
      } else {
        report(`Downloading… ${mb(received)} MB`);
      }
    });
    try {
      await pipeline(source, fs.createWriteStream(dest));
    } catch (err) {
      throw ours() ?? new DownloadIncompleteError(label, received, total, err);
    }
    if (total > 0 && received !== total) {
      throw new DownloadIncompleteError(label, received, total);
    }
    if (expected) {
      if (expected.size !== undefined && received !== expected.size) {
        throw new DownloadIntegrityError(label, url, `${expected.size} bytes`, `${received} bytes`);
      }
      const actual = hash.digest("hex");
      if (actual !== expected.sha512.toLowerCase()) {
        throw new DownloadIntegrityError(label, url, expected.sha512.toLowerCase(), actual);
      }
    }
  } catch (err) {
    await fsp.rm(dest, { force: true });
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onCancel);
  }
}

const mb = (bytes: number): string => (bytes / 1_000_000).toFixed(0);

export async function exists(p: string): Promise<boolean> {
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
}
