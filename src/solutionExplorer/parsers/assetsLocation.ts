// Stand-in (skeleton, ours). The host's answer when it registered an assetsFile hook (the original
// also finds assets files moved by MSBuildProjectExtensionsPath, BaseIntermediateOutputPath or
// UseArtifactsOutput, and picks among per-environment intermediate folders); else the default place,
// obj/project.assets.json next to the project.

import * as path from "node:path";
import { currentHost } from "../../host/hostWorkspace.js";

export async function resolveAssetsFilePath(projectFile: string): Promise<string> {
  const fromHost = await currentHost()?.assetsFile?.(projectFile);
  return fromHost ?? path.join(path.dirname(projectFile), "obj", "project.assets.json");
}
