import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildServerEnv, buildServerLaunch, localServerKind } from "../../src/languageServer/roslynServer.js";

describe("buildServerLaunch", () => {
  it("launches a native apphost directly over stdio", () => {
    assert.deepEqual(buildServerLaunch({ entryPath: "/srv/lsp", kind: "exe" }, "Information", "/logs"), {
      command: "/srv/lsp",
      args: ["--logLevel=Information", "--telemetryLevel", "off", "--extensionLogDirectory", "/logs", "--stdio"],
      launch: "native",
    });
  });

  it("launches a DLL via `dotnet exec`", () => {
    assert.deepEqual(buildServerLaunch({ entryPath: "/srv/lsp.dll", kind: "dll" }, "Warning", "/logs"), {
      command: "dotnet",
      args: ["exec", "/srv/lsp.dll", "--logLevel=Warning", "--telemetryLevel", "off", "--extensionLogDirectory", "/logs", "--stdio"],
      launch: "dotnet",
    });
  });

  it("runs `dotnet exec` with the muxer the runtime check found", () => {
    const launch = buildServerLaunch({ entryPath: "/srv/lsp.dll", kind: "dll", dotnetPath: "/home/me/.dotnet/dotnet" }, "Warning", "/logs");
    assert.equal(launch.command, "/home/me/.dotnet/dotnet");
    assert.equal(launch.args[0], "exec");
  });

  // Only `--csharpDesignTimePath` is passed; the Razor extension must NOT be passed via `--extension`
  // (the built-in-Razor server auto-loads it — passing it explicitly breaks the source-generator wiring).
  const razor = { csharpDesignTimePath: "/rz/Targets/CS.targets" };

  it("adds only --csharpDesignTimePath (no --extension) before --stdio", () => {
    assert.deepEqual(buildServerLaunch({ entryPath: "/srv/lsp", kind: "exe" }, "Information", "/logs", razor), {
      command: "/srv/lsp",
      args: [
        "--logLevel=Information",
        "--telemetryLevel",
        "off",
        "--extensionLogDirectory",
        "/logs",
        "--csharpDesignTimePath",
        "/rz/Targets/CS.targets",
        "--stdio",
      ],
      launch: "native",
    });
  });

  it("does not pass --extension for the Razor cohost extension", () => {
    const { args } = buildServerLaunch({ entryPath: "/srv/lsp", kind: "exe" }, "Information", "/logs", razor);
    assert.ok(!args.includes("--extension"), "the Razor extension must not be passed via --extension");
  });

  it("threads the Razor arg through the `dotnet exec` launch too", () => {
    const { args } = buildServerLaunch({ entryPath: "/srv/lsp.dll", kind: "dll" }, "Warning", "/logs", razor);
    assert.deepEqual(args, [
      "exec",
      "/srv/lsp.dll",
      "--logLevel=Warning",
      "--telemetryLevel",
      "off",
      "--extensionLogDirectory",
      "/logs",
      "--csharpDesignTimePath",
      "/rz/Targets/CS.targets",
      "--stdio",
    ]);
  });
});

describe("buildServerLaunch: telemetry and extension assemblies", () => {
  it("always tells the server to send no telemetry (its default is 'all')", () => {
    const { args } = buildServerLaunch({ entryPath: "/srv/lsp", kind: "exe" }, "Information", "/logs");
    const at = args.indexOf("--telemetryLevel");
    assert.ok(at >= 0, "--telemetryLevel missing");
    assert.equal(args[at + 1], "off");
  });

  it("passes each extension assembly with its own --extension, before --stdio", () => {
    const { args } = buildServerLaunch({ entryPath: "/srv/lsp", kind: "exe" }, "Information", "/logs", undefined, ["/a/One.dll", "/b/Two.dll"]);
    assert.deepEqual(args.slice(-5), ["--extension", "/a/One.dll", "--extension", "/b/Two.dll", "--stdio"]);
  });

  it("keeps Razor's automatic load: extension assemblies come with --csharpDesignTimePath, and Razor's own is never added", () => {
    const { args } = buildServerLaunch({ entryPath: "/srv/lsp", kind: "exe" }, "Information", "/logs", { csharpDesignTimePath: "/rz/T.targets" }, ["/a/One.dll"]);
    assert.ok(args.includes("--csharpDesignTimePath"));
    assert.deepEqual(args.filter((_, i) => args[i - 1] === "--extension"), ["/a/One.dll"]);
  });
});

describe("localServerKind", () => {
  it("treats a .dll path as a dotnet-exec launch", () => {
    assert.equal(localServerKind("/opt/Microsoft.CodeAnalysis.LanguageServer.dll"), "dll");
    assert.equal(localServerKind("/opt/Server.DLL"), "dll");
  });

  it("treats anything else as a native executable", () => {
    assert.equal(localServerKind("/opt/Microsoft.CodeAnalysis.LanguageServer"), "exe");
    assert.equal(localServerKind("C:/srv/Microsoft.CodeAnalysis.LanguageServer.exe"), "exe");
  });
});

describe("buildServerEnv", () => {
  it("adds Configuration and keeps the rest", () => {
    assert.deepEqual(buildServerEnv({ PATH: "/bin" }, "Release"), { PATH: "/bin", Configuration: "Release" });
  });

  it("replaces an inherited value however it is spelled", () => {
    assert.deepEqual(buildServerEnv({ CONFIGURATION: "Debug", configuration: "x" }, "Release"), { Configuration: "Release" });
  });

  it("points the server at the runtime the check found, over an inherited DOTNET_ROOT", () => {
    assert.deepEqual(
      buildServerEnv({ PATH: "/bin", dotnet_root: "/old" }, "Debug", { DOTNET_ROOT: "/new", DOTNET_ROOT_X64: "/new" }),
      { PATH: "/bin", DOTNET_ROOT: "/new", DOTNET_ROOT_X64: "/new", Configuration: "Debug" },
    );
  });
});
