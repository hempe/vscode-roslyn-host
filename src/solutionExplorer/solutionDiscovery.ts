// Stand-in (skeleton, ours). The original honours the Solution Explorer's exclude and .gitignore
// settings. Here: the host's loose projects when it set them, else the host's findFiles hook (its
// discovery, with its excludes), else a plain search that skips build output.

import * as vscode from "vscode";
import { currentHost, hostProjects } from "../host/hostWorkspace.js";

const EXCLUDE = "**/{bin,obj,node_modules,.git}/**";

export async function findWorkspaceFiles(globs: readonly string[]): Promise<vscode.Uri[]> {
  const projects = hostProjects();
  if (projects && globs.every((g) => /proj\}?$/.test(g))) {
    return projects.map((p) => vscode.Uri.file(p));
  }
  const hostFind = currentHost()?.findFiles;
  if (hostFind) {
    return (await hostFind(globs)).map((p) => vscode.Uri.file(p));
  }
  const found = await Promise.all(globs.map((glob) => vscode.workspace.findFiles(glob, EXCLUDE)));
  const seen = new Map<string, vscode.Uri>();
  for (const uri of found.flat()) {
    seen.set(uri.toString(), uri);
  }
  return [...seen.values()];
}
