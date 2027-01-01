// Finds a .NET runtime the language server can run on, before it is downloaded and started, so a
// missing runtime is a clear message ("install .NET 10") instead of "failed to start".
//
// The server package targets net10.0 with `rollForward: Major`, so any Microsoft.NETCore.App 10 or
// newer will do. Where to look mirrors the .NET host:
//
// - What the native apphost (Linux, Windows) finds by itself, in its order: DOTNET_ROOT_<ARCH>,
//   DOTNET_ROOT, the registered install location (/etc/dotnet/install_location[_<arch>], the
//   Windows registry), then the default folder (/usr/share/dotnet, /usr/local/share/dotnet,
//   %ProgramFiles%\dotnet).
// - Then places it does not look: `dotnet` on PATH, dotnet-install's ~/.dotnet and
//   %LOCALAPPDATA%\Microsoft\dotnet, distribution and Homebrew folders, and last what
//   `dotnet --list-runtimes` reports.
//
// When the runtime is found somewhere the apphost would not pick, the server is started with
// DOTNET_ROOT pointing there (runtimeLaunchEnv); the `dotnet exec` launch uses that root's muxer.
//
// Pure apart from the injected probe, so every OS layout is unit-tested on any OS.

import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

/** The lowest Microsoft.NETCore.App major the pinned server runs on (its TFM is net10.0). */
export const MIN_RUNTIME_MAJOR = 10;

export const DOTNET_DOWNLOAD_URL = "https://dotnet.microsoft.com/download/dotnet/10.0";

export interface RuntimeProbe {
  platform: NodeJS.Platform;
  arch: string;
  env: NodeJS.ProcessEnv;
  homedir: string;
  /** Entry names, or [] when the folder does not exist. */
  listDir(dir: string): Promise<string[]>;
  /** Content, or undefined when the file does not exist. */
  readFile(file: string): Promise<string | undefined>;
  isFile(file: string): Promise<boolean>;
  /** The target of symlinks, or undefined when the path does not exist. */
  realpath(file: string): Promise<string | undefined>;
  /** Output of `dotnet --list-runtimes` from PATH, or undefined. */
  listRuntimes(): Promise<string | undefined>;
  /** Windows: the InstallLocation the .NET installer registered for this architecture. */
  registryInstallLocation(): Promise<string | undefined>;
  /** Where this extension installs a runtime of its own (runtimeInstall.ts); looked at after the machine's. */
  privateRoot?: string;
}

export interface FoundRuntime {
  root: string;
  /** The Microsoft.NETCore.App version the server will run on there. */
  version: string;
  /** The `dotnet` muxer in `root`, for the `dotnet exec` launch. */
  dotnetPath: string;
  /** Which setting or place it came from (for the log). */
  source: string;
  /** Whether the native apphost would use this root without help (else DOTNET_ROOT is set). */
  apphostFinds: boolean;
}

export interface RuntimeSearch {
  found?: FoundRuntime;
  /** Every root that exists, with its runtime versions (for the message when none qualifies). */
  searched: { root: string; source: string; versions: string[] }[];
  /** The places looked at, existing or not (for the log). */
  places: string[];
}

interface Candidate {
  root: string;
  source: string;
  apphost: boolean;
}

function pathFor(platform: NodeJS.Platform): path.PlatformPath {
  return platform === "win32" ? path.win32 : path.posix;
}

function archSuffix(arch: string): string {
  return arch.toUpperCase();
}

/** Reads an environment variable the way the OS does (case-insensitive on Windows). */
function envVar(probe: RuntimeProbe, name: string): string | undefined {
  if (probe.platform !== "win32") {
    return probe.env[name] || undefined;
  }
  const key = Object.keys(probe.env).find((k) => k.toLowerCase() === name.toLowerCase());
  return (key && probe.env[key]) || undefined;
}

async function candidates(probe: RuntimeProbe): Promise<Candidate[]> {
  const p = pathFor(probe.platform);
  const list: Candidate[] = [];
  const add = (root: string | undefined, source: string, apphost: boolean): void => {
    if (root && root.trim()) {
      list.push({ root: p.resolve(root.trim()), source, apphost });
    }
  };
  const arch = archSuffix(probe.arch);
  // What the apphost finds by itself, in its order.
  add(envVar(probe, `DOTNET_ROOT_${arch}`), `DOTNET_ROOT_${arch}`, true);
  add(envVar(probe, "DOTNET_ROOT"), "DOTNET_ROOT", true);
  if (probe.platform === "win32") {
    add(await probe.registryInstallLocation(), "registry", true);
    add(p.join(envVar(probe, "ProgramFiles") ?? "C:\\Program Files", "dotnet"), "default", true);
  } else {
    for (const file of [`/etc/dotnet/install_location_${probe.arch}`, "/etc/dotnet/install_location"]) {
      const content = await probe.readFile(file);
      add(content?.split(/\r?\n/)[0], file, true);
    }
    add(probe.platform === "darwin" || probe.platform === "freebsd" ? "/usr/local/share/dotnet" : "/usr/share/dotnet", "default", true);
  }
  // Places it does not look.
  const pathVar = envVar(probe, "PATH") ?? "";
  const exe = probe.platform === "win32" ? "dotnet.exe" : "dotnet";
  for (const dir of pathVar.split(probe.platform === "win32" ? ";" : ":").filter(Boolean)) {
    const candidate = p.join(dir, exe);
    if (await probe.isFile(candidate)) {
      const real = (await probe.realpath(candidate)) ?? candidate;
      add(p.dirname(real), "PATH", false);
      break;
    }
  }
  add(p.join(probe.homedir, ".dotnet"), "~/.dotnet", false);
  if (probe.platform === "win32") {
    const local = envVar(probe, "LOCALAPPDATA");
    add(local && p.join(local, "Microsoft", "dotnet"), "%LOCALAPPDATA%", false);
  } else if (probe.platform === "darwin") {
    add("/opt/homebrew/opt/dotnet/libexec", "Homebrew", false);
    add("/usr/local/opt/dotnet/libexec", "Homebrew", false);
  } else {
    add("/usr/lib/dotnet", "distribution", false);
    add("/usr/lib64/dotnet", "distribution", false);
    add("/snap/dotnet-sdk/current", "snap", false);
  }
  return list;
}

/** Parses `Microsoft.NETCore.App 10.0.1 [/usr/share/dotnet/shared/Microsoft.NETCore.App]` lines. */
function rootsFromListRuntimes(output: string, p: path.PlatformPath): string[] {
  const roots: string[] = [];
  for (const line of output.split(/\r?\n/)) {
    const match = /^Microsoft\.NETCore\.App\s+\S+\s+\[(.+)\]\s*$/.exec(line.trim());
    if (match) {
      roots.push(p.dirname(p.dirname(match[1])));
    }
  }
  return roots;
}

function major(version: string): number {
  return Number(/^(\d+)\./.exec(version)?.[1] ?? NaN);
}

/** Compares runtime versions by their numbers (10.0.10 after 10.0.2); a preview before its release. */
function compareVersions(a: string, b: string): number {
  const parse = (v: string): [number[], string] => {
    const [main, pre = ""] = v.split("-", 2);
    return [main.split(".").map(Number), pre];
  };
  const [am, ap] = parse(a);
  const [bm, bp] = parse(b);
  for (let i = 0; i < Math.max(am.length, bm.length); i++) {
    const d = (am[i] ?? 0) - (bm[i] ?? 0);
    if (d !== 0) {
      return d;
    }
  }
  if (ap === bp) {
    return 0;
  }
  return ap === "" ? 1 : bp === "" ? -1 : ap < bp ? -1 : 1;
}

export async function findDotnetRuntime(probe: RuntimeProbe, minMajor = MIN_RUNTIME_MAJOR): Promise<RuntimeSearch> {
  const p = pathFor(probe.platform);
  const same = (a: string, b: string): boolean => (probe.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
  const search: RuntimeSearch = { searched: [], places: [] };
  const seen: string[] = [];
  /** The root the apphost would actually use: its first candidate that has a host. */
  let apphostRoot: string | undefined;

  const examine = async (candidate: Candidate): Promise<FoundRuntime | undefined> => {
    if (seen.some((s) => same(s, candidate.root))) {
      return undefined;
    }
    seen.push(candidate.root);
    search.places.push(candidate.root);
    const hostfxr = await probe.listDir(p.join(candidate.root, "host", "fxr"));
    if (hostfxr.length === 0) {
      return undefined;
    }
    if (candidate.apphost && apphostRoot === undefined) {
      apphostRoot = candidate.root;
    }
    const versions = (await probe.listDir(p.join(candidate.root, "shared", "Microsoft.NETCore.App")))
      .filter((v) => /^\d+\.\d+\.\d+/.test(v))
      .sort(compareVersions);
    search.searched.push({ root: candidate.root, source: candidate.source, versions });
    // What the host picks under `rollForward: Major`: the lowest major from minMajor up, and
    // within it the latest patch.
    const qualifying = versions.filter((v) => major(v) >= minMajor);
    const lowestMajor = Math.min(...qualifying.map(major));
    const best = qualifying.filter((v) => major(v) === lowestMajor).at(-1);
    if (!best) {
      return undefined;
    }
    return {
      root: candidate.root,
      version: best,
      dotnetPath: p.join(candidate.root, probe.platform === "win32" ? "dotnet.exe" : "dotnet"),
      source: candidate.source,
      apphostFinds: apphostRoot !== undefined && same(apphostRoot, candidate.root),
    };
  };

  for (const candidate of await candidates(probe)) {
    const found = await examine(candidate);
    if (found) {
      search.found = found;
      return search;
    }
  }
  const listed = await probe.listRuntimes().catch(() => undefined);
  for (const root of listed ? rootsFromListRuntimes(listed, p) : []) {
    const found = await examine({ root, source: "dotnet --list-runtimes", apphost: false });
    if (found) {
      search.found = found;
      return search;
    }
  }
  if (probe.privateRoot) {
    const found = await examine({ root: p.resolve(probe.privateRoot), source: "installed by this extension", apphost: false });
    if (found) {
      search.found = found;
    }
  }
  return search;
}

/**
 * The environment the server needs to run on `found`: nothing when the apphost finds it by itself,
 * else DOTNET_ROOT (and the architecture's variant, which would win over it) pointing there.
 */
export function runtimeLaunchEnv(found: FoundRuntime, arch: string): Record<string, string> {
  if (found.apphostFinds) {
    return {};
  }
  return { DOTNET_ROOT: found.root, [`DOTNET_ROOT_${archSuffix(arch)}`]: found.root };
}

/** What to tell the user when no runtime qualifies: what is needed, what was found, how to install. */
export function missingRuntimeMessage(search: RuntimeSearch, platform: NodeJS.Platform, minMajor = MIN_RUNTIME_MAJOR): string {
  const older = search.searched
    .filter((s) => s.versions.length > 0)
    .map((s) => `${s.versions.join(", ")} in ${s.root}`);
  const foundText = older.length > 0 ? ` Found only: ${older.join("; ")}.` : "";
  const how =
    platform === "win32"
      ? `Install it with 'winget install Microsoft.DotNet.Runtime.${minMajor}' or from ${DOTNET_DOWNLOAD_URL}`
      : platform === "darwin"
        ? `Install it with the installer from ${DOTNET_DOWNLOAD_URL}`
        : `Install it from your distribution's packages (dotnet-runtime-${minMajor}.0 or the SDK) or from ${DOTNET_DOWNLOAD_URL}`;
  return (
    `The C# language server needs the .NET ${minMajor} runtime or newer, and none was found.${foundText} ` +
    `${how} (the .NET ${minMajor} SDK includes it), then restart the server. ` +
    "If it is installed somewhere else, set DOTNET_ROOT to that folder. " +
    "Or let Install .NET Runtime put one into this extension's storage, for the server only."
  );
}

/** The probe for this machine. */
export function nodeRuntimeProbe(privateRoot?: string): RuntimeProbe {
  const platform = process.platform;
  return {
    privateRoot,
    platform,
    arch: process.arch,
    env: process.env,
    homedir: os.homedir(),
    listDir: (dir) => fs.readdir(dir).catch(() => []),
    readFile: (file) => fs.readFile(file, "utf8").catch(() => undefined),
    isFile: (file) => fs.stat(file).then((s) => s.isFile(), () => false),
    realpath: (file) => fs.realpath(file).catch(() => undefined),
    listRuntimes: () => run("dotnet", ["--list-runtimes"]),
    registryInstallLocation: async () => {
      if (platform !== "win32") {
        return undefined;
      }
      const out = await run("reg", ["query", `HKLM\\SOFTWARE\\dotnet\\Setup\\InstalledVersions\\${process.arch}`, "/v", "InstallLocation", "/reg:32"]);
      return out ? /InstallLocation\s+REG_SZ\s+(.+)/.exec(out)?.[1]?.trim() : undefined;
    },
  };
}

function run(command: string, args: string[]): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: 10_000, windowsHide: true }, (err, stdout) => resolve(err ? undefined : stdout));
  });
}
