// Ours. Path checks of the e2e suite, free of `vscode` so they are unit-tested (paths.test.ts). Paths
// the server reports come through VS Code's Uri.fsPath, which writes a Windows drive letter in lower
// case ("d:\\a\\_temp\\ws\\App\\App.csproj" for the runner's "D:\\a\\_temp\\ws\\App\\App.csproj"):
// compare them with samePath, never with === or includes.

import { samePath } from "../../src/host/apiImpl.js";

/** Whether `list` has every one of `files`, compared as paths on `platform`. */
export function hasPaths(list: readonly string[] | undefined, files: readonly string[], platform: NodeJS.Platform): boolean {
  return files.every((file) => (list ?? []).some((entry) => samePath(entry, file, platform)));
}

/** Whether `list` is exactly `files` (any order), compared as paths on `platform`. */
export function samePaths(list: readonly string[] | undefined, files: readonly string[], platform: NodeJS.Platform): boolean {
  return (list ?? []).length === files.length && hasPaths(list, files, platform) && hasPaths(files, list ?? [], platform);
}
