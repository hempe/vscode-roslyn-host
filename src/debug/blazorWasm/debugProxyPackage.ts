// Ours. Where the Blazor WebAssembly debugging proxy comes from: BrowserDebugHost, in the
// `tools/BlazorDebugProxy/` folder of the Microsoft.AspNetCore.Components.WebAssembly.DevServer
// package on nuget.org (MIT). .NET 11's templates no longer reference that package (they use the
// Gateway, which has no proxy), but the package is still published, with the proxy in it. One
// version is pinned per .NET major, because the proxy speaks to the .NET runtime in the browser.
// Pure: no `vscode`, no IO.

export const DEBUG_PROXY_PACKAGE_ID = "Microsoft.AspNetCore.Components.WebAssembly.DevServer";

/** nuget.org's flat container (the PackageBaseAddress of https://api.nuget.org/v3/index.json). */
export const NUGET_FLAT_CONTAINER = "https://api.nuget.org/v3-flatcontainer";

/**
 * The package version used for an app of each .NET major. Never "latest": a bump is deliberate,
 * followed by `npx tsx scripts/update-download-pins.ts` for the SHA-512 pins (debugProxyPins.ts).
 */
export const DEBUG_PROXY_VERSIONS: Readonly<Record<number, string>> = {
  8: "8.0.34",
  9: "9.0.23",
  10: "10.0.16",
  11: "11.0.1",
};

/** The folder of the package that holds the proxy, and its entry point. */
export const DEBUG_PROXY_ARCHIVE_PREFIX = "tools/BlazorDebugProxy/";
export const DEBUG_PROXY_ENTRY = "BrowserDebugHost.dll";

/** The key of the one platform the package has (it is framework-dependent). */
export const DEBUG_PROXY_PLATFORM = "any";

export function debugProxyNupkgUrl(version: string, base = NUGET_FLAT_CONTAINER): string {
  const id = DEBUG_PROXY_PACKAGE_ID.toLowerCase();
  const v = version.toLowerCase();
  return `${base.replace(/\/$/, "")}/${id}/${v}/${id}.${v}.nupkg`;
}

/** The .NET major of a target framework: `net10.0` and `net10.0-browser` are 10; `netstandard2.1` none. */
export function frameworkMajor(targetFramework: string): number | undefined {
  const match = /^net(\d+)\.\d+/i.exec(targetFramework.trim());
  if (!match) {
    return undefined;
  }
  const major = Number(match[1]);
  // net48, net472: .NET Framework, no WebAssembly.
  return major >= 5 && major < 40 ? major : undefined;
}

export interface DebugProxyChoice {
  major: number;
  version: string;
  /** Said in the output when the app's framework has no proxy of its own. */
  note?: string;
}

/**
 * The proxy for an app of `targetFramework`: its major's, else the nearest pinned one (the newest
 * for a newer .NET, the oldest for an older one), with a note.
 */
export function debugProxyFor(targetFramework: string): DebugProxyChoice {
  const majors = Object.keys(DEBUG_PROXY_VERSIONS).map(Number).sort((a, b) => a - b);
  const newest = majors[majors.length - 1];
  const major = frameworkMajor(targetFramework);
  if (major !== undefined && DEBUG_PROXY_VERSIONS[major]) {
    return { major, version: DEBUG_PROXY_VERSIONS[major] };
  }
  const nearest = major === undefined ? newest : major > newest ? newest : (majors.find((m) => m >= major) ?? newest);
  const version = DEBUG_PROXY_VERSIONS[nearest];
  return {
    major: nearest,
    version,
    note: `There is no debugging proxy for ${targetFramework || "this target framework"}; using the one of .NET ${nearest} (${version}).`,
  };
}
