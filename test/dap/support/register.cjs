// Ours. `node --require ./test/dap/support/register.cjs`: `vscode` resolves to vscodeStub.ts, so the
// extension's debugger proxy runs in plain Node for the DAP suite.
const Module = require("node:module");
const stub = require("node:path").join(__dirname, "vscodeStub.ts");
const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  return request === "vscode" ? stub : resolve.call(this, request, ...rest);
};
