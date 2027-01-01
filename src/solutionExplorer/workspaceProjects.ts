// Stand-in (skeleton, ours). The original lists the active solution's projects from the Solution
// Explorer's model. Here: the host's loose projects, or the projects its solution file names, or
// every project in the workspace.

import { readFile } from "node:fs/promises";
import * as path from "node:path";
import * as vscode from "vscode";
import { hostProjects, hostSolution, projectsInSolution } from "../host/hostWorkspace.js";
import { findWorkspaceFiles } from "./solutionDiscovery.js";

export interface TargetProject {
  name: string;
  uri: vscode.Uri;
  rootDir: vscode.Uri;
}

export async function findWorkspaceProjects(): Promise<TargetProject[]> {
  let files: readonly string[] | undefined = hostProjects();
  const solution = hostSolution();
  if (!files && solution) {
    files = projectsInSolution(solution, await readFile(solution, "utf8").catch(() => ""));
  }
  if (!files) {
    files = (await findWorkspaceFiles(["**/*.csproj"])).map((u) => u.fsPath);
  }
  return files
    .map((file) => ({
      name: path.basename(file, path.extname(file)),
      uri: vscode.Uri.file(file),
      rootDir: vscode.Uri.file(path.dirname(file)),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
