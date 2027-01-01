import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";
import {
  findDotnetRuntime,
  missingRuntimeMessage,
  runtimeLaunchEnv,
  type RuntimeProbe,
} from "../../src/languageServer/dotnetRuntime.js";

interface Layout {
  platform: NodeJS.Platform;
  arch?: string;
  env?: NodeJS.ProcessEnv;
  home?: string;
  /** Runtime installs: root → NETCoreApp versions. Each gets hostfxr and the muxer. */
  roots?: Record<string, string[]>;
  files?: Record<string, string>;
  links?: Record<string, string>;
  listRuntimes?: string;
  registry?: string;
  privateRoot?: string;
}

function probe(layout: Layout): RuntimeProbe {
  const p = layout.platform === "win32" ? path.win32 : path.posix;
  const norm = (x: string): string => (layout.platform === "win32" ? x.toLowerCase() : x);
  const dirs = new Map<string, Set<string>>();
  const files = new Map<string, string>();
  const addFile = (file: string, content = ""): void => {
    files.set(norm(file), content);
    let child = file;
    for (let dir = p.dirname(file); dir !== child; child = dir, dir = p.dirname(dir)) {
      const entries = dirs.get(norm(dir)) ?? new Set<string>();
      entries.add(p.basename(child));
      dirs.set(norm(dir), entries);
    }
  };
  for (const [root, versions] of Object.entries(layout.roots ?? {})) {
    addFile(p.join(root, layout.platform === "win32" ? "dotnet.exe" : "dotnet"));
    addFile(p.join(root, "host", "fxr", versions[0] ?? "1.0.0", "hostfxr"));
    for (const v of versions) {
      addFile(p.join(root, "shared", "Microsoft.NETCore.App", v, "System.Private.CoreLib.dll"));
    }
  }
  for (const [file, content] of Object.entries(layout.files ?? {})) {
    addFile(file, content);
  }
  return {
    platform: layout.platform,
    arch: layout.arch ?? "x64",
    env: layout.env ?? {},
    homedir: layout.home ?? (layout.platform === "win32" ? "C:\\Users\\me" : "/home/me"),
    listDir: async (dir) => [...(dirs.get(norm(dir)) ?? [])],
    readFile: async (file) => files.get(norm(file)),
    isFile: async (file) => files.has(norm(file)) || (layout.links ?? {})[file] !== undefined,
    realpath: async (file) => (layout.links ?? {})[file] ?? (files.has(norm(file)) ? file : undefined),
    listRuntimes: async () => layout.listRuntimes,
    registryInstallLocation: async () => layout.registry,
    privateRoot: layout.privateRoot,
  };
}

describe("findDotnetRuntime on Linux", () => {
  it("finds .NET 10 in the default folder the apphost uses itself", async () => {
    const result = await findDotnetRuntime(probe({ platform: "linux", roots: { "/usr/share/dotnet": ["8.0.34", "10.0.16"] } }));
    assert.equal(result.found?.root, "/usr/share/dotnet");
    assert.equal(result.found?.version, "10.0.16");
    assert.equal(result.found?.dotnetPath, "/usr/share/dotnet/dotnet");
    assert.equal(result.found?.apphostFinds, true);
  });

  it("follows /etc/dotnet/install_location (Ubuntu's packages in /usr/lib/dotnet)", async () => {
    const result = await findDotnetRuntime(
      probe({
        platform: "linux",
        roots: { "/usr/lib/dotnet": ["10.0.1"] },
        files: { "/etc/dotnet/install_location": "/usr/lib/dotnet\n" },
      }),
    );
    assert.equal(result.found?.root, "/usr/lib/dotnet");
    assert.equal(result.found?.apphostFinds, true);
  });

  it("prefers the architecture's install_location file", async () => {
    const result = await findDotnetRuntime(
      probe({
        platform: "linux",
        arch: "arm64",
        roots: { "/opt/arm/dotnet": ["10.0.1"], "/opt/other/dotnet": ["10.0.1"] },
        files: { "/etc/dotnet/install_location_arm64": "/opt/arm/dotnet", "/etc/dotnet/install_location": "/opt/other/dotnet" },
      }),
    );
    assert.equal(result.found?.root, "/opt/arm/dotnet");
  });

  it("finds a dotnet-install in ~/.dotnet, which the apphost does not look at", async () => {
    const result = await findDotnetRuntime(probe({ platform: "linux", roots: { "/home/me/.dotnet": ["10.0.0"] } }));
    assert.equal(result.found?.root, "/home/me/.dotnet");
    assert.equal(result.found?.apphostFinds, false);
    assert.deepEqual(runtimeLaunchEnv(result.found!, "x64"), { DOTNET_ROOT: "/home/me/.dotnet", DOTNET_ROOT_X64: "/home/me/.dotnet" });
  });

  it("finds dotnet on PATH through its symlink", async () => {
    const result = await findDotnetRuntime(
      probe({
        platform: "linux",
        env: { PATH: "/usr/local/bin:/usr/bin" },
        roots: { "/opt/dotnet": ["10.0.2"] },
        links: { "/usr/bin/dotnet": "/opt/dotnet/dotnet" },
      }),
    );
    assert.equal(result.found?.root, "/opt/dotnet");
    assert.equal(result.found?.source, "PATH");
  });

  it("uses DOTNET_ROOT when it has .NET 10, without changing the environment", async () => {
    const result = await findDotnetRuntime(
      probe({
        platform: "linux",
        env: { DOTNET_ROOT: "/custom/dotnet" },
        roots: { "/custom/dotnet": ["10.0.3"], "/usr/share/dotnet": ["10.0.1"] },
      }),
    );
    assert.equal(result.found?.root, "/custom/dotnet");
    assert.equal(result.found?.apphostFinds, true);
    assert.deepEqual(runtimeLaunchEnv(result.found!, "x64"), {});
  });

  it("looks past a DOTNET_ROOT with only older runtimes, and points the server at the right one", async () => {
    const result = await findDotnetRuntime(
      probe({
        platform: "linux",
        env: { DOTNET_ROOT: "/old/dotnet" },
        roots: { "/old/dotnet": ["8.0.1"], "/usr/share/dotnet": ["10.0.1"] },
      }),
    );
    assert.equal(result.found?.root, "/usr/share/dotnet");
    assert.equal(result.found?.apphostFinds, false);
    assert.equal(runtimeLaunchEnv(result.found!, "x64").DOTNET_ROOT, "/usr/share/dotnet");
  });

  it("honours DOTNET_ROOT_ARM64 on arm64", async () => {
    const result = await findDotnetRuntime(
      probe({ platform: "linux", arch: "arm64", env: { DOTNET_ROOT_ARM64: "/arm/dotnet" }, roots: { "/arm/dotnet": ["10.0.0"] } }),
    );
    assert.equal(result.found?.source, "DOTNET_ROOT_ARM64");
    assert.equal(result.found?.apphostFinds, true);
  });

  it("names the runtime the host picks: the lowest major from 10 up, its latest patch", async () => {
    const result = await findDotnetRuntime(
      probe({ platform: "linux", roots: { "/usr/share/dotnet": ["8.0.34", "10.0.2", "10.0.16", "11.0.1"] } }),
    );
    assert.equal(result.found?.version, "10.0.16");
  });

  it("accepts a newer major (the server rolls forward to it) and a preview", async () => {
    const only11 = await findDotnetRuntime(probe({ platform: "linux", roots: { "/usr/share/dotnet": ["11.0.1"] } }));
    assert.equal(only11.found?.version, "11.0.1");
    const preview = await findDotnetRuntime(probe({ platform: "linux", roots: { "/usr/share/dotnet": ["10.0.0-rc.2.25502.107"] } }));
    assert.equal(preview.found?.version, "10.0.0-rc.2.25502.107");
  });

  it("falls back to what `dotnet --list-runtimes` reports", async () => {
    const result = await findDotnetRuntime(
      probe({
        platform: "linux",
        roots: { "/weird/place": ["10.0.5"] },
        listRuntimes:
          "Microsoft.AspNetCore.App 10.0.5 [/weird/place/shared/Microsoft.AspNetCore.App]\n" +
          "Microsoft.NETCore.App 10.0.5 [/weird/place/shared/Microsoft.NETCore.App]\n",
      }),
    );
    assert.equal(result.found?.root, "/weird/place");
    assert.equal(result.found?.source, "dotnet --list-runtimes");
  });

  it("finds nothing when only .NET 8 is there, and says what it found", async () => {
    const result = await findDotnetRuntime(probe({ platform: "linux", roots: { "/usr/share/dotnet": ["8.0.34"] } }));
    assert.equal(result.found, undefined);
    const message = missingRuntimeMessage(result, "linux");
    assert.match(message, /needs the \.NET 10 runtime or newer/);
    assert.match(message, /8\.0\.34 in \/usr\/share\/dotnet/);
    assert.match(message, /dotnet\.microsoft\.com\/download/);
    assert.match(message, /distribution/);
  });

  it("does not count a folder without hostfxr", async () => {
    const result = await findDotnetRuntime(
      probe({ platform: "linux", files: { "/usr/share/dotnet/shared/Microsoft.NETCore.App/10.0.1/x.dll": "" } }),
    );
    assert.equal(result.found, undefined);
  });
});

describe("findDotnetRuntime on macOS", () => {
  it("finds the installer's /usr/local/share/dotnet", async () => {
    const result = await findDotnetRuntime(probe({ platform: "darwin", arch: "arm64", roots: { "/usr/local/share/dotnet": ["10.0.1"] } }));
    assert.equal(result.found?.dotnetPath, "/usr/local/share/dotnet/dotnet");
    assert.equal(result.found?.apphostFinds, true);
  });

  it("finds Homebrew's dotnet", async () => {
    const result = await findDotnetRuntime(
      probe({ platform: "darwin", arch: "arm64", roots: { "/opt/homebrew/opt/dotnet/libexec": ["10.0.1"] } }),
    );
    assert.equal(result.found?.root, "/opt/homebrew/opt/dotnet/libexec");
  });

  it("names the installer when nothing is found", async () => {
    const message = missingRuntimeMessage(await findDotnetRuntime(probe({ platform: "darwin" })), "darwin");
    assert.match(message, /none was found/);
    assert.match(message, /installer/);
  });
});

describe("findDotnetRuntime on Windows", () => {
  it("finds C:\\Program Files\\dotnet", async () => {
    const result = await findDotnetRuntime(
      probe({ platform: "win32", env: { ProgramFiles: "C:\\Program Files" }, roots: { "C:\\Program Files\\dotnet": ["10.0.1"] } }),
    );
    assert.equal(result.found?.dotnetPath, "C:\\Program Files\\dotnet\\dotnet.exe");
    assert.equal(result.found?.apphostFinds, true);
  });

  it("uses the install location in the registry", async () => {
    const result = await findDotnetRuntime(
      probe({ platform: "win32", env: { ProgramFiles: "C:\\Program Files" }, registry: "D:\\dotnet", roots: { "D:\\dotnet": ["10.0.1"] } }),
    );
    assert.equal(result.found?.root, "D:\\dotnet");
    assert.equal(result.found?.apphostFinds, true);
  });

  it("finds a dotnet-install under %LOCALAPPDATA%", async () => {
    const result = await findDotnetRuntime(
      probe({
        platform: "win32",
        env: { LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" },
        roots: { "C:\\Users\\me\\AppData\\Local\\Microsoft\\dotnet": ["10.0.1"] },
      }),
    );
    assert.equal(result.found?.root, "C:\\Users\\me\\AppData\\Local\\Microsoft\\dotnet");
    assert.equal(result.found?.apphostFinds, false);
  });

  it("finds dotnet.exe on a Path variable spelled the Windows way", async () => {
    const result = await findDotnetRuntime(
      probe({ platform: "win32", env: { Path: "C:\\Windows;E:\\tools\\dotnet" }, roots: { "E:\\tools\\dotnet": ["10.0.1"] } }),
    );
    assert.equal(result.found?.root, "E:\\tools\\dotnet");
  });

  it("names winget when nothing is found", async () => {
    const message = missingRuntimeMessage(await findDotnetRuntime(probe({ platform: "win32" })), "win32");
    assert.match(message, /winget install Microsoft\.DotNet\.Runtime\.10/);
  });
});

describe("the runtime this extension installed itself", () => {
  const privateRoot = "/home/me/.config/Code/User/globalStorage/x/dotnet-runtime";

  it("is found when nothing else has .NET 10, and the server gets DOTNET_ROOT for it", async () => {
    const search = await findDotnetRuntime(probe({ platform: "linux", roots: { "/usr/share/dotnet": ["8.0.11"], [privateRoot]: ["10.0.1"] }, privateRoot }));
    assert.equal(search.found?.root, privateRoot);
    assert.equal(search.found?.source, "installed by this extension");
    assert.equal(search.found?.apphostFinds, false);
  });

  it("comes after every runtime of the machine", async () => {
    const search = await findDotnetRuntime(
      probe({ platform: "linux", roots: { [privateRoot]: ["10.0.1"] }, listRuntimes: "Microsoft.NETCore.App 10.0.2 [/opt/dn/shared/Microsoft.NETCore.App]", privateRoot }),
    );
    // --list-runtimes names /opt/dn, which has no files in this fake: the private one is the only real one.
    assert.equal(search.found?.root, privateRoot);
    const machine = await findDotnetRuntime(probe({ platform: "linux", roots: { "/usr/share/dotnet": ["10.0.3"], [privateRoot]: ["10.0.1"] }, privateRoot }));
    assert.equal(machine.found?.root, "/usr/share/dotnet");
  });
});
