import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";
import {
  appUrl,
  browserDebugType,
  buildBrowserLaunch,
  hostAndPort,
  hostedServerLaunch,
  inspectUriFor,
  pickLaunchProfile,
  projectFromConfig,
  standaloneCommand,
} from "../../../src/debug/blazorWasm/blazorWasmConfig.js";
import { DEBUG_TYPE } from "../../../src/debug/debugConfig.js";
import { parseLaunchSettings } from "../../../src/solutionExplorer/parsers/launchSettingsReader.js";
import type { ResolvedLaunchProfile } from "../../../src/solutionExplorer/parsers/launchSettingsReader.js";

const profile = (overrides: Partial<ResolvedLaunchProfile> = {}): ResolvedLaunchProfile => ({
  env: {},
  args: [],
  workingDirectory: undefined,
  applicationUrls: [],
  launchUrl: undefined,
  launchBrowser: true,
  suppressRunMessages: false,
  ...overrides,
});

describe("browserDebugType", () => {
  it("is js-debug's Chrome type unless Edge is asked for", () => {
    assert.equal(browserDebugType(undefined), "pwa-chrome");
    assert.equal(browserDebugType("chrome"), "pwa-chrome");
    assert.equal(browserDebugType("edge"), "pwa-msedge");
  });
});

describe("inspectUriFor", () => {
  it("sends js-debug's browser connection to the proxy, keeping the browser's own path", () => {
    assert.equal(inspectUriFor("http://127.0.0.1:43169"), "ws://127.0.0.1:43169{browserInspectUriPath}");
    assert.equal(inspectUriFor("https://127.0.0.1:43169/"), "wss://127.0.0.1:43169{browserInspectUriPath}");
  });
});

describe("appUrl", () => {
  it("takes the configuration's url first", () => {
    assert.equal(appUrl("http://localhost:1234/x", profile({ applicationUrls: ["http://localhost:5000"] })), "http://localhost:1234/x");
  });

  it("else the profile's first application URL (https first in the template's https profile)", () => {
    assert.equal(appUrl(undefined, profile({ applicationUrls: ["https://localhost:7001", "http://localhost:5001"] })), "https://localhost:7001");
  });

  it("adds the profile's launchUrl", () => {
    assert.equal(appUrl(undefined, profile({ applicationUrls: ["http://localhost:5001"], launchUrl: "counter" })), "http://localhost:5001/counter");
    assert.equal(appUrl(undefined, profile({ applicationUrls: ["http://localhost:5001/app"], launchUrl: "counter" })), "http://localhost:5001/app/counter");
  });

  it("is Kestrel's default without either", () => {
    assert.equal(appUrl(undefined, undefined), "http://localhost:5000");
  });
});

describe("buildBrowserLaunch", () => {
  const input = {
    sessionName: "Blazor",
    url: "http://localhost:5001",
    webRoot: "/app",
    devToolsPort: 9333,
    proxyUrl: "http://127.0.0.1:40000",
  };

  it("launches the browser on the proxy's DevTools port, connected through the proxy", () => {
    assert.deepEqual(buildBrowserLaunch(input), {
      type: "pwa-chrome",
      request: "launch",
      name: "Blazor: browser",
      url: "http://localhost:5001",
      webRoot: "/app",
      inspectUri: "ws://127.0.0.1:40000{browserInspectUriPath}",
      port: 9333,
      timeout: 30000,
    });
  });

  it("takes browserConfig's additions, but not over the port and inspectUri the proxy needs", () => {
    const config = buildBrowserLaunch({
      ...input,
      browser: "edge",
      timeout: 5000,
      browserConfig: { runtimeExecutable: "/usr/bin/brave", port: 1, inspectUri: "x", userDataDir: false },
    });
    assert.equal(config.type, "pwa-msedge");
    assert.equal(config.runtimeExecutable, "/usr/bin/brave");
    assert.equal(config.userDataDir, false);
    assert.equal(config.port, 9333);
    assert.equal(config.inspectUri, "ws://127.0.0.1:40000{browserInspectUriPath}");
    assert.equal(config.timeout, 5000);
  });
});

describe("standaloneCommand", () => {
  const project = path.join("/ws", "App", "App.csproj");

  it("is dotnet run of the project in Debug, in its folder", () => {
    assert.deepEqual(standaloneCommand(project, {}), {
      command: "dotnet",
      args: ["run", "--project", project, "--configuration", "Debug"],
      cwd: path.join("/ws", "App"),
      env: {},
    });
  });

  it("names the launch profile and passes the app's arguments after --", () => {
    const cmd = standaloneCommand(project, { launchSettingsProfile: "https", args: ["--x", "1"], env: { A: "1" } });
    assert.deepEqual(cmd.args, ["run", "--project", project, "--configuration", "Debug", "--launch-profile", "https", "--", "--x", "1"]);
    assert.deepEqual(cmd.env, { A: "1" });
  });
});

describe("hostedServerLaunch", () => {
  const base = { sessionName: "Blazor", program: "/ws/Server/bin/Debug/net10.0/Server.dll", cwd: "/ws/Server", url: undefined, profile: undefined, config: {} };

  it("runs the server under the .NET debug type in Development", () => {
    assert.deepEqual(hostedServerLaunch(base), {
      type: DEBUG_TYPE,
      request: "launch",
      name: "Blazor: server",
      program: "/ws/Server/bin/Debug/net10.0/Server.dll",
      args: [],
      cwd: "/ws/Server",
      env: { ASPNETCORE_ENVIRONMENT: "Development" },
      stopAtEntry: false,
      console: "internalConsole",
    });
  });

  it("takes the profile's variables and URLs; the configuration's env wins", () => {
    const launch = hostedServerLaunch({
      ...base,
      profile: profile({ env: { ASPNETCORE_ENVIRONMENT: "Staging", ASPNETCORE_URLS: "http://localhost:5100", X: "p" }, args: ["--p"] }),
      config: { env: { X: "c" } },
    });
    assert.deepEqual(launch.env, { ASPNETCORE_ENVIRONMENT: "Staging", ASPNETCORE_URLS: "http://localhost:5100", X: "c" });
    assert.deepEqual(launch.args, ["--p"]);
  });

  it("listens where the browser goes when no profile says where", () => {
    const launch = hostedServerLaunch({ ...base, url: "http://localhost:5200/counter" });
    assert.equal((launch.env as Record<string, string>).ASPNETCORE_URLS, "http://localhost:5200");
  });
});

describe("hostAndPort", () => {
  it("connects to the loopback address for localhost, and knows the default ports", () => {
    assert.deepEqual(hostAndPort("http://localhost:5001/x"), { host: "127.0.0.1", port: 5001 });
    assert.deepEqual(hostAndPort("https://example.test/"), { host: "example.test", port: 443 });
    assert.deepEqual(hostAndPort("http://[::1]:8080"), { host: "::1", port: 8080 });
  });
});

describe("projectFromConfig", () => {
  it("takes project, else the one .csproj in cwd", () => {
    assert.equal(projectFromConfig({ project: "/a/A.csproj", cwd: "/b" }, () => []), "/a/A.csproj");
    assert.equal(projectFromConfig({ cwd: "/b" }, () => ["Program.cs", "B.csproj"]), path.join("/b", "B.csproj"));
  });

  it("says what to set when cwd has none or several", () => {
    assert.throws(() => projectFromConfig({ cwd: "/b" }, () => []), /no \.csproj/);
    assert.throws(() => projectFromConfig({ cwd: "/b" }, () => ["A.csproj", "B.csproj"]), /several projects.*A\.csproj, B\.csproj/);
    assert.throws(() => projectFromConfig({}, () => []), /names no project/);
  });
});

describe("pickLaunchProfile", () => {
  const settings = parseLaunchSettings(
    JSON.stringify({
      profiles: {
        http: { commandName: "Project", applicationUrl: "http://localhost:5001", environmentVariables: { ASPNETCORE_ENVIRONMENT: "Development" } },
        https: { commandName: "Project", applicationUrl: "https://localhost:7001;http://localhost:5001" },
      },
    }),
  );

  it("takes the first profile, as dotnet run does, with its URL as ASPNETCORE_URLS", () => {
    const profile = pickLaunchProfile(settings, undefined);
    assert.deepEqual(profile?.applicationUrls, ["http://localhost:5001"]);
    assert.equal(profile?.env.ASPNETCORE_URLS, "http://localhost:5001");
  });

  it("takes the named one, and says when it is missing", () => {
    assert.deepEqual(pickLaunchProfile(settings, "HTTPS")?.applicationUrls, ["https://localhost:7001", "http://localhost:5001"]);
    assert.throws(() => pickLaunchProfile(settings, "nope"), /no launch profile "nope"/);
    assert.throws(() => pickLaunchProfile(undefined, "nope"), /no launch profile "nope"/);
  });

  it("is none without launch settings", () => {
    assert.equal(pickLaunchProfile(undefined, undefined), undefined);
  });
});
