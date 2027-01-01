// What the user is told when the language server can't be brought up, by the step that failed:
// finding a .NET runtime, downloading the server, or starting it. Pure, so the wording for each
// case is unit-tested; the controller shows it.

import { DownloadCancelledError } from "../shared/httpDownload.js";
import { DOTNET_DOWNLOAD_URL } from "./dotnetRuntime.js";

export type StartStep = "runtime" | "download" | "start";

/** Raised by the runtime check; its message says what to install. */
export class RuntimeMissingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RuntimeMissingError";
  }
}

export interface StartFailureNotice {
  /** For the status view. */
  detail: string;
  /** The notification, or undefined for none (a cancel the user asked for). */
  message?: string;
  /** Buttons, in order. */
  actions: ("Retry" | "Show Logs" | "Download .NET" | "Install .NET Runtime")[];
}

export function startFailureNotice(err: unknown, step: StartStep): StartFailureNotice {
  const text = err instanceof Error ? err.message : String(err);
  if (err instanceof DownloadCancelledError) {
    return { detail: "The download was cancelled. Restart the server to download it again.", actions: [] };
  }
  if (err instanceof RuntimeMissingError || step === "runtime") {
    // Install .NET Runtime: a private one for the server only (runtimeInstall.ts), after the user asks.
    return { detail: text, message: text, actions: ["Install .NET Runtime", "Download .NET", "Retry"] };
  }
  if (step === "download") {
    return {
      detail: text,
      message: `The C# language server could not be downloaded. ${text}`,
      actions: ["Retry", "Show Logs"],
    };
  }
  return { detail: text, message: `C# language server failed to start: ${text}`, actions: ["Show Logs"] };
}

export { DOTNET_DOWNLOAD_URL };
