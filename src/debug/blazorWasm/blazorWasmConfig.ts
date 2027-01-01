// Ours. The pieces of a Blazor WebAssembly debug session, as pure functions: what runs the app, and
// the browser launch VS Code's built-in JavaScript debugger (js-debug) gets. js-debug starts the
// browser with its DevTools on a port we chose, and connects through our debugging proxy
// (`inspectUri`), which turns the .NET runtime in the page into C# breakpoints and variables.
//
// The attributes follow the C# extension's `blazorwasm` type where they mean the same (`cwd`,
// `url`, `browser`, `hosted`, `program`, `env`, `webRoot`, `timeout`, `browserConfig`), so a
// configuration written for it needs only its `type` changed.

import * as path from "node:path";
import { DEBUG_TYPE } from "../debugConfig.js";
import {
  findProfile,
  getDefaultProfile,
  resolveLaunchProfile,
  type ParsedLaunchSettings,
  type ResolvedLaunchProfile,
} from "../../solutionExplorer/parsers/launchSettingsReader.js";

export type BrowserKind = "chrome" | "edge";

/** What a user writes in launch.json. */
export interface BlazorWasmConfig {
  name: string;
  /** The project to run: the WebAssembly app, or the server of a hosted app / Web App. */
  project?: string;
  /** The project's folder, when `project` is not given (as in the C# extension). */
  cwd?: string;
  /** Whether a server project hands out the app. Unset: read from the project. */
  hosted?: boolean;
  /** Hosted: the server's assembly. Unset: what MSBuild says the project builds. */
  program?: string;
  args?: string[];
  env?: Record<string, string>;
  /** The page the browser opens. Unset: the launch profile's application URL. */
  url?: string;
  /** The launch profile in Properties/launchSettings.json. Unset: the first one `dotnet run` would take. */
  launchSettingsProfile?: string;
  browser?: BrowserKind;
  /** Passed to the browser launch as is (`runtimeExecutable`, `userDataDir`, ...). */
  browserConfig?: Record<string, unknown>;
  webRoot?: string;
  /** How long the browser may take to start, in milliseconds. */
  timeout?: number;
  /** Hosted: build the server before it starts (default true). The standalone app is built by `dotnet run`. */
  build?: boolean;
}

export const DEFAULT_BROWSER_TIMEOUT_MS = 30_000;

/** js-debug's debug type for the browser. */
export function browserDebugType(browser: BrowserKind | undefined): "pwa-chrome" | "pwa-msedge" {
  return browser === "edge" ? "pwa-msedge" : "pwa-chrome";
}

/**
 * js-debug's `inspectUri`: it connects to the browser through our proxy instead of directly. The
 * proxy takes the browser's own path (`/devtools/browser/<id>`) and forwards to the DevTools port
 * it was started with.
 */
export function inspectUriFor(proxyUrl: string): string {
  const url = new URL(proxyUrl);
  const ws = url.protocol === "https:" ? "wss:" : "ws:";
  return `${ws}//${url.host}{browserInspectUriPath}`;
}

/**
 * The page the browser opens: the configuration's `url`, else the profile's first application URL
 * with its `launchUrl`, else Kestrel's default.
 */
export function appUrl(configUrl: string | undefined, profile: ResolvedLaunchProfile | undefined): string {
  if (configUrl) {
    return configUrl;
  }
  const base = profile?.applicationUrls[0] ?? "http://localhost:5000";
  if (!profile?.launchUrl) {
    return base;
  }
  try {
    return new URL(profile.launchUrl, base.endsWith("/") ? base : `${base}/`).toString();
  } catch {
    return base;
  }
}

export interface BrowserLaunchInput {
  sessionName: string;
  url: string;
  webRoot: string;
  browser?: BrowserKind;
  devToolsPort: number;
  proxyUrl: string;
  timeout?: number;
  browserConfig?: Record<string, unknown>;
}

/** The browser's launch configuration for js-debug. */
export function buildBrowserLaunch(input: BrowserLaunchInput): Record<string, unknown> {
  return {
    ...input.browserConfig,
    type: browserDebugType(input.browser),
    request: "launch",
    name: `${input.sessionName}: browser`,
    url: input.url,
    webRoot: input.webRoot,
    inspectUri: inspectUriFor(input.proxyUrl),
    // The port the proxy was told (--DevToolsUrl); without it js-debug picks one or uses a pipe.
    port: input.devToolsPort,
    timeout: input.timeout ?? DEFAULT_BROWSER_TIMEOUT_MS,
  };
}

export interface AppCommand {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

/**
 * The standalone app: `dotnet run` builds it and starts its development server (the DevServer in
 * .NET 8 and 10, the Gateway in .NET 11) with the launch profile, as on the command line.
 */
export function standaloneCommand(project: string, config: Pick<BlazorWasmConfig, "launchSettingsProfile" | "args" | "env">): AppCommand {
  const args = ["run", "--project", project, "--configuration", "Debug"];
  if (config.launchSettingsProfile) {
    args.push("--launch-profile", config.launchSettingsProfile);
  }
  if (config.args && config.args.length > 0) {
    args.push("--", ...config.args);
  }
  return { command: "dotnet", args, cwd: path.dirname(project), env: { ...config.env } };
}

/** The hosted app's server, as a session of the .NET debug type: its C# can be debugged too. */
export function hostedServerLaunch(input: {
  sessionName: string;
  program: string;
  cwd: string;
  url: string | undefined;
  profile: ResolvedLaunchProfile | undefined;
  config: Pick<BlazorWasmConfig, "args" | "env">;
}): Record<string, unknown> {
  const env: Record<string, string> = { ASPNETCORE_ENVIRONMENT: "Development", ...input.profile?.env, ...input.config.env };
  if (env.ASPNETCORE_URLS === undefined && input.url) {
    // No launch profile says where to listen: listen where the browser goes.
    env.ASPNETCORE_URLS = new URL(input.url).origin;
  }
  return {
    type: DEBUG_TYPE,
    request: "launch",
    name: `${input.sessionName}: server`,
    program: input.program,
    args: input.config.args ?? input.profile?.args ?? [],
    cwd: input.cwd,
    env,
    stopAtEntry: false,
    console: "internalConsole",
  };
}

/** `host:port` of a URL, for waiting until something listens there. */
export function hostAndPort(url: string): { host: string; port: number } {
  const parsed = new URL(url);
  const port = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80;
  // Kestrel's "localhost" listens on the loopback addresses; connect to one it surely has.
  const host = parsed.hostname === "localhost" ? "127.0.0.1" : parsed.hostname.replace(/^\[|\]$/g, "");
  return { host, port };
}

/** The project file a configuration names: `project`, else the one .csproj in `cwd`. */
export function projectFromConfig(config: Pick<BlazorWasmConfig, "project" | "cwd">, listDir: (dir: string) => string[]): string {
  if (config.project) {
    return config.project;
  }
  if (!config.cwd) {
    throw new Error("The configuration names no project: set \"project\" to the .csproj (or \"cwd\" to its folder).");
  }
  const projects = listDir(config.cwd).filter((name) => name.toLowerCase().endsWith(".csproj"));
  if (projects.length !== 1) {
    throw new Error(
      projects.length === 0
        ? `There is no .csproj in ${config.cwd}. Set "project" to the Blazor WebAssembly project (or its server).`
        : `There are several projects in ${config.cwd} (${projects.join(", ")}). Set "project" to the one to run.`,
    );
  }
  return path.join(config.cwd, projects[0]);
}

/**
 * The launch profile to use: the named one (an error when it is not there), else the first one
 * `dotnet run` would take; `undefined` without launch settings.
 */
export function pickLaunchProfile(settings: ParsedLaunchSettings | undefined, name: string | undefined): ResolvedLaunchProfile | undefined {
  if (name) {
    const found = settings ? findProfile(settings, name) : undefined;
    if (!found) {
      throw new Error(`There is no launch profile "${name}" in Properties/launchSettings.json.`);
    }
    return resolveLaunchProfile(found);
  }
  const first = settings ? getDefaultProfile(settings) : undefined;
  return first ? resolveLaunchProfile(first) : undefined;
}
