// Video models on an AI Node (docs/ai.md, Video models). A video takes minutes, so it is made as a job
// (mediaJob.ts). core/ai picks the AI Node.
import type { ImageLora, ImageServer, OnImageProgress } from "./imageGen";
import { ask, base64Of, blobOf, listModels, runMediaJob } from "./mediaJob";
import type { VideoSpec } from "./videoSpec";

export interface VideoModelInfo {
  sources?: string[];
  id: string;
  baseModel: string;
  // LoRAs (listed with the image models) go with models of the same family.
  family: string | null;
  version?: string;
  steps?: number;
  cfg?: number;
  video: VideoSpec;
}

// Pictures are data URLs. A video starts from text alone, from `first` and `last`, from `references`, or carries on
// `video`, `seconds` being how much is added.
export interface VideoGenRequest {
  model: string;
  prompt: string;
  negativePrompt?: string;
  width: number;
  height: number;
  seconds: number;
  seed?: number;
  steps?: number;
  cfgScale?: number;
  loras?: ImageLora[];
  first?: string;
  last?: string;
  references?: string[];
  video?: Blob;
}

export async function videoModels(server: ImageServer): Promise<VideoModelInfo[]> {
  type Listed = { id: string; base_model?: string; family?: string; version?: string; steps?: number; cfg_scale?: number; video?: VideoSpec };
  const list = await listModels<Listed>(server, "/v1/videos/models");
  return list.filter((m) => m.video && Array.isArray(m.video.inputs)).map((m) => ({
    id: String(m.id), baseModel: m.base_model ?? "", family: m.family ?? null, version: m.version, steps: m.steps, cfg: m.cfg_scale, video: m.video!,
  }));
}

// Gives the finished video, an MP4 where the AI Node has ffmpeg. Stopping the signal stops the work.
export async function videoGenerate(server: ImageServer, request: VideoGenRequest, signal?: AbortSignal, onProgress?: OnImageProgress): Promise<Blob> {
  const body = {
    model: request.model, prompt: request.prompt, negative_prompt: request.negativePrompt, size: `${request.width}x${request.height}`, seconds: request.seconds,
    seed: request.seed, steps: request.steps, cfg_scale: request.cfgScale, loras: request.loras, first: request.first, last: request.last, references: request.references,
    ...(request.video ? { video: await base64Of(request.video) } : {}),
  };
  return runMediaJob(server, "/v1/videos", body, async (path) => blobOf(await ask(server, `${path}/content`, { signal })), signal, onProgress);
}
