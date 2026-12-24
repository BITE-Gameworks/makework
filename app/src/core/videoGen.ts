// Video models on an AI Node (docs/ai.md, Video models). A video takes minutes, so it is asked for, followed and
// fetched in requests of their own. core/ai picks the AI Node.
import { localFetch } from "./localFetch";
import { trimEnd } from "./text";
import type { ImageLora, ImageServer, OnImageProgress } from "./imageGen";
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

const followMs = 1000;
// A slow network now and then is no reason to give up on minutes of work.
const mostMisses = 20;

async function ask<T>(server: ImageServer, path: string, options: { method?: string; body?: string; signal?: AbortSignal } = {}): Promise<T> {
  const base = trimEnd(server.baseUrl.trim(), "/");
  const response = await localFetch(`${base}${path}`, {
    ...options, headers: { "Content-Type": "application/json", ...(server.apiKey ? { Authorization: `Bearer ${server.apiKey}` } : {}) },
  });
  const data = await response.json().catch(() => null) as { error?: { message?: string } } | null;
  if (!response.ok) throw new AskError(data?.error?.message ?? `The AI Node answered ${response.status}.`, response.status);
  return data as T;
}
class AskError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function videoModels(server: ImageServer): Promise<VideoModelInfo[]> {
  type Listed = { id: string; base_model?: string; family?: string; version?: string; steps?: number; cfg_scale?: number; video?: VideoSpec };
  const list = await ask<{ data?: Listed[] }>(server, "/v1/videos/models", { signal: AbortSignal.timeout(8000) }).catch((e) => {
    // Not an AI Node, or one from before video.
    if (e instanceof AskError && [404, 405].includes(e.status)) return { data: [] };
    throw e;
  });
  return (list.data ?? []).filter((m) => m.video && Array.isArray(m.video.inputs)).map((m) => ({
    id: String(m.id), baseModel: m.base_model ?? "", family: m.family ?? null, version: m.version, steps: m.steps, cfg: m.cfg_scale, video: m.video!,
  }));
}

export function dataUrlOf(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("The file could not be read."));
    reader.readAsDataURL(blob);
  });
}
const base64Of = async (blob: Blob) => (await dataUrlOf(blob)).replace(/^[^,]*,/, "");

function bytesOf(base64: string): Uint8Array<ArrayBuffer> {
  const text = atob(base64);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
}

type Job = { id: string; status: string; progress?: { stage?: string; share?: number | null } | null; error?: { message?: string } | null };

// Gives the finished video, an MP4 where the AI Node has ffmpeg. Stopping the signal stops the work.
export async function videoGenerate(server: ImageServer, request: VideoGenRequest, signal?: AbortSignal, onProgress?: OnImageProgress): Promise<Blob> {
  const body = JSON.stringify({
    model: request.model, prompt: request.prompt, negative_prompt: request.negativePrompt, size: `${request.width}x${request.height}`, seconds: request.seconds,
    seed: request.seed, steps: request.steps, cfg_scale: request.cfgScale, loras: request.loras, first: request.first, last: request.last, references: request.references,
    ...(request.video ? { video: await base64Of(request.video) } : {}),
  });
  const { id } = await ask<Job>(server, "/v1/videos", { method: "POST", body, signal });
  const path = `/v1/videos/${id}`;
  try {
    let misses = 0;
    for (;;) {
      await new Promise((r) => setTimeout(r, followMs));
      signal?.throwIfAborted();
      const job = await ask<Job>(server, path, { signal: AbortSignal.timeout(15_000) }).catch((e) => {
        if (e instanceof AskError || ++misses > mostMisses) throw e;
        return null;
      });
      signal?.throwIfAborted();
      if (!job) continue;
      misses = 0;
      if (job.status === "failed") throw new Error(job.error?.message ?? "The video failed.");
      if (job.status === "completed") break;
      if (job.progress) onProgress?.({ stage: String(job.progress.stage ?? ""), share: job.progress.share ?? null });
    }
    const made = await ask<{ mime_type: string; b64_json: string }>(server, `${path}/content`, { signal });
    return new Blob([bytesOf(made.b64_json)], { type: made.mime_type });
  } finally {
    void ask(server, path, { method: "DELETE" }).catch(() => {});
  }
}
