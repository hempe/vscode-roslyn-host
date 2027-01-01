// Ours. What the debugger proxy (src/debug/netcoredbgProxy.ts) sends as the arguments of launch and
// attach: the adapter's defaults filled in (AdapterFeatures.launchArguments), and for the
// external-terminal flow the debugger's own options kept in the attach it makes of the launch.
// The adapter is a Node script that answers every request with the arguments it got.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import * as path from "node:path";

// The proxy imports `vscode`: the DAP suite's stub stands in for it.
const loader = Module as unknown as { _resolveFilename: (request: string, ...rest: unknown[]) => string };
const resolve = loader._resolveFilename;
loader._resolveFilename = function (request: string, ...rest: unknown[]) {
  return request === "vscode" ? path.join(__dirname, "../dap/support/vscodeStub.ts") : resolve.call(this, request, ...rest);
};

const ECHO_ADAPTER = `
let buffer = Buffer.alloc(0);
process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const end = buffer.indexOf("\\r\\n\\r\\n");
    if (end < 0) return;
    const length = Number(/Content-Length: (\\d+)/.exec(buffer.subarray(0, end).toString())[1]);
    if (buffer.length < end + 4 + length) return;
    const request = JSON.parse(buffer.subarray(end + 4, end + 4 + length).toString());
    buffer = buffer.subarray(end + 4 + length);
    const body = JSON.stringify({ seq: 1000 + request.seq, type: "response", request_seq: request.seq, command: request.command, success: true, body: { received: request.arguments ?? null } });
    process.stdout.write("Content-Length: " + Buffer.byteLength(body) + "\\r\\n\\r\\n" + body);
  }
});`;

interface Answer {
  command: string;
  body: { received: Record<string, unknown> };
}

async function send(
  request: { command: string; arguments: Record<string, unknown> },
  options: { launchArguments?: (args: Record<string, unknown>) => Record<string, unknown>; externalAttach?: { processId: number; program: string } },
): Promise<Answer> {
  const { NetcoredbgProxyAdapter } = await import("../../src/debug/netcoredbgProxy.js");
  const { SHARPDBG_FEATURES } = await import("../../src/debug/sharpDbgPackage.js");
  const output = { append: () => undefined, appendLine: () => undefined };
  const proxy = new NetcoredbgProxyAdapter(
    process.execPath,
    ["-e", ECHO_ADAPTER],
    output as never,
    options.externalAttach,
    undefined,
    undefined,
    async () => undefined,
    { ...SHARPDBG_FEATURES, ...(options.launchArguments && { launchArguments: options.launchArguments }) },
  );
  try {
    return await new Promise<Answer>((done) => {
      proxy.onDidSendMessage((message) => {
        const m = message as { type?: string; request_seq?: number };
        if (m.type === "response" && m.request_seq === 7) {
          done(message as unknown as Answer);
        }
      });
      proxy.handleMessage({ seq: 7, type: "request", ...request } as never);
    });
  } finally {
    proxy.dispose();
  }
}

const defaults = (args: Record<string, unknown>) => ({
  ...args,
  justMyCode: args.justMyCode ?? false,
  symbolOptions: args.symbolOptions ?? { searchMicrosoftSymbolServer: true },
});

describe("the proxy's launch and attach arguments", () => {
  it("fills in the adapter's defaults where the configuration has none", async () => {
    const answer = await send({ command: "launch", arguments: { program: "App.dll", justMyCode: true } }, { launchArguments: defaults });
    assert.deepEqual(answer.body.received, { program: "App.dll", justMyCode: true, symbolOptions: { searchMicrosoftSymbolServer: true } });

    const attach = await send({ command: "attach", arguments: { processId: 42 } }, { launchArguments: defaults });
    assert.deepEqual(attach.body.received, { processId: 42, justMyCode: false, symbolOptions: { searchMicrosoftSymbolServer: true } });
  });

  it("leaves other requests and adapters without defaults alone", async () => {
    const other = await send({ command: "evaluate", arguments: { expression: "x" } }, { launchArguments: defaults });
    assert.deepEqual(other.body.received, { expression: "x" });
    const plain = await send({ command: "launch", arguments: { program: "App.dll" } }, {});
    assert.deepEqual(plain.body.received, { program: "App.dll" });
  });

  it("keeps Just My Code and the symbol options in the attach of the external-terminal flow", async () => {
    const answer = await send(
      {
        command: "launch",
        arguments: { program: "App.dll", args: ["x"], env: { A: "1" }, justMyCode: false, symbolOptions: { searchPaths: ["https://symbols.example"] } },
      },
      { externalAttach: { processId: 4242, program: "App.dll" } },
    );
    assert.equal(answer.command, "launch", "the answer is rewired back to the launch");
    assert.deepEqual(answer.body.received, {
      justMyCode: false,
      symbolOptions: { searchPaths: ["https://symbols.example"] },
      processId: 4242,
      program: "App.dll",
    });
  });
});
