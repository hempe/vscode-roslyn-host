// Ours. The API other extensions get from `vscode.extensions.getExtension(id).exports` (after
// `activate()`). Its types live in api/index.ts, a module with no run-time imports that dependents copy
// or install (api/package.json); this file passes them on to the extension's own code. The
// implementation is host/apiImpl.ts; README.md, "The API", shows its use.

export * from "../api/index.js";
