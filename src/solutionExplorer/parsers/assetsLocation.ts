// Stand-in (skeleton, ours). The original also finds assets files moved by
// MSBuildProjectExtensionsPath, BaseIntermediateOutputPath or UseArtifactsOutput; this one only knows
// the default place, obj/project.assets.json next to the project.

import * as path from "node:path";

export async function resolveAssetsFilePath(projectFile: string): Promise<string> {
  return path.join(path.dirname(projectFile), "obj", "project.assets.json");
}
