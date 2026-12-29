// Image models on an AI Node (docs/ai.md, Image models): its own image routes, which plain OpenAI-compatible servers
// don't have (they list no image models). core/ai picks the source; nodes use this for theirs.
import { localFetch } from "./localFetch";
import { trimEnd } from "./text";

// `asker`: the member it is asked for, which the AI Node shows its owner.
export interface ImageServer { baseUrl: string; apiKey?: string; asker?: string }
export const forAsker = (path: string, asker?: string) => (asker ? `${path}?for=${encodeURIComponent(asker)}` : path);

export interface ImageModelInfo {
  sources?: string[];
  id: string;
  kind: "checkpoint" | "lora" | "upscaler" | "segmenter" | "layers";
  // An upscaler's description and how many times larger it makes pictures.
  name?: string;
  scale?: number;
  baseModel: string;
  // LoRAs go with checkpoints of the same family; null when the AI Node doesn't know it.
  family: string | null;
  // Changes a picture by instruction, taking it whole: `strength` does nothing.
  edit?: boolean;
  // The version of its family it is, or a LoRA was made for ("qwen-image-edit-2511").
  version?: string;
  trainedWords: string[];
  // The steps and CFG a checkpoint takes when a request leaves them out, or with a LoRA that speeds it up.
  steps?: number;
  cfg?: number;
  // LoRAs make this checkpoint much slower: its weights are FP8 and too large for the card as 16-bit ones.
  slowLoras?: boolean;
  // A small picture of what it makes, as a data URL.
  picture?: string;
}

export interface ImageLora { model: string; weight: number }

// Images are data URLs. `image` with `strength` (0 to 1) changes a picture, only inside `mask` (white) when given.
export interface ImageGenRequest {
  model: string;
  prompt: string;
  negativePrompt?: string;
  width: number;
  height: number;
  count?: number;
  seed?: number;
  steps?: number;
  cfgScale?: number;
  sampler?: string;
  clipSkip?: number;
  image?: string;
  mask?: string;
  strength?: number;
  loras?: ImageLora[];
}

// How far a request is: what it is doing ("sampling"), and how much of the whole request is done (0 to 1), when known.
export interface ImageProgress { stage: string; share: number | null }
export type OnImageProgress = (progress: ImageProgress) => void;
const progressMs = 700;

const base = (server: ImageServer) => trimEnd(server.baseUrl.trim(), "/");
const headers = (server: ImageServer): Record<string, string> => ({
  "Content-Type": "application/json", ...(server.apiKey ? { Authorization: `Bearer ${server.apiKey}` } : {}),
});

export async function imageModels(server: ImageServer): Promise<ImageModelInfo[]> {
  const response = await localFetch(`${base(server)}/v1/images/models?layers=1`, { headers: headers(server), signal: AbortSignal.timeout(8000) });
  if (response.status === 404) return [];
  if (!response.ok) throw new Error(`The image server answered ${response.status}.`);
  const data = await response.json() as {
    data?: { id?: unknown; kind?: unknown; name?: unknown; scale?: unknown; base_model?: unknown; family?: unknown; edit?: unknown; version?: unknown; trained_words?: unknown; steps?: unknown; cfg_scale?: unknown; slow_loras?: unknown; picture?: unknown }[];
  };
  return (Array.isArray(data.data) ? data.data : []).map((m) => ({
    id: String(m.id),
    kind: m.kind === "lora" || m.kind === "upscaler" || m.kind === "segmenter" || m.kind === "layers" ? m.kind : "checkpoint" as const,
    ...(m.kind === "upscaler" ? { name: String(m.name ?? m.id), scale: typeof m.scale === "number" ? m.scale : 4 } : {}),
    ...(m.kind === "layers" ? { name: String(m.name ?? m.id) } : {}),
    baseModel: String(m.base_model ?? ""),
    family: typeof m.family === "string" ? m.family : null,
    ...(m.edit === true ? { edit: true } : {}),
    ...(typeof m.version === "string" ? { version: m.version } : {}),
    trainedWords: Array.isArray(m.trained_words) ? m.trained_words.map(String) : [],
    ...(m.slow_loras === true ? { slowLoras: true } : {}),
    ...(typeof m.steps === "number" ? { steps: m.steps } : {}),
    ...(typeof m.cfg_scale === "number" ? { cfg: m.cfg_scale } : {}),
    ...(typeof m.picture === "string" && m.picture.startsWith("data:image/") ? { picture: m.picture } : {}),
  }));
}

export interface ImageUpscaleRequest { model: string; image: string }

// Asks how far the request named `id` is until `done` is aborted. An AI Node from before progress doesn't know the
// route, which ends it.
async function followProgress(server: ImageServer, id: string, onProgress: OnImageProgress, done: AbortSignal): Promise<void> {
  while (!done.aborted) {
    await new Promise((r) => setTimeout(r, progressMs));
    if (done.aborted) return;
    const response = await localFetch(`${base(server)}/v1/images/progress?id=${id}`, { headers: headers(server), signal: done });
    if (!response.ok) return;
    const { progress } = await response.json() as { progress?: Partial<ImageProgress> | null };
    if (progress && !done.aborted) onProgress({ stage: String(progress.stage ?? ""), share: typeof progress.share === "number" ? progress.share : null });
  }
}

async function ask<T>(server: ImageServer, path: string, request: object, signal?: AbortSignal, onProgress?: OnImageProgress): Promise<T | null> {
  let response: Response;
  const id = crypto.randomUUID();
  const body = onProgress ? { ...request, progress_id: id } : request;
  const done = new AbortController();
  if (onProgress) void followProgress(server, id, onProgress, done.signal).catch(() => {});
  try {
    response = await localFetch(`${base(server)}${forAsker(path, server.asker)}`, { method: "POST", body: JSON.stringify(body), headers: headers(server), signal });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new Error(`Could not reach the image server at ${base(server)}.`, { cause: e });
  } finally {
    done.abort();
  }
  const data = await response.json().catch(() => null) as (T & { error?: { message?: string } }) | null;
  if (!response.ok) throw new Error(data?.error?.message ?? `The image server answered ${response.status}.`);
  return data;
}

async function post(server: ImageServer, path: string, request: object, signal?: AbortSignal, onProgress?: OnImageProgress): Promise<string[]> {
  const data = await ask<{ data?: { b64_json?: string }[] }>(server, path, request, signal, onProgress);
  return (data?.data ?? []).filter((d) => d.b64_json).map((d) => `data:image/png;base64,${d.b64_json}`);
}

// The picture made larger by an upscaler, as a PNG data URL.
export async function imageUpscale(server: ImageServer, request: ImageUpscaleRequest, signal?: AbortSignal, onProgress?: OnImageProgress): Promise<string> {
  const [image] = await post(server, "/v1/images/upscale", request, signal, onProgress);
  if (!image) throw new Error("The upscaler gave no picture.");
  return image;
}

// A drawn character taken apart: its layers back to front, each a PNG data URL with its place in the picture's pixels. A
// layer's own pixels can be fewer than its place takes.
export interface PictureLayer { name: string; x: number; y: number; width: number; height: number; image: string }
export interface PictureLayers { width: number; height: number; layers: PictureLayer[] }
export interface ImageLayersRequest { model: string; image: string; seed?: number }

export async function imageLayers(server: ImageServer, request: ImageLayersRequest, signal?: AbortSignal, onProgress?: OnImageProgress): Promise<PictureLayers> {
  const made = await ask<PictureLayers>(server, "/v1/images/layers", request, signal, onProgress);
  if (!made?.layers?.length) throw new Error("The picture gave no layers.");
  return made;
}

// The images as PNG data URLs.
export async function imageGenerate(server: ImageServer, request: ImageGenRequest, signal?: AbortSignal, onProgress?: OnImageProgress): Promise<string[]> {
  const body = {
    model: request.model, prompt: request.prompt, negative_prompt: request.negativePrompt, n: request.count ?? 1,
    size: `${Math.round(request.width)}x${Math.round(request.height)}`, seed: request.seed, steps: request.steps,
    cfg_scale: request.cfgScale, sampler: request.sampler, clip_skip: request.clipSkip, image: request.image, mask: request.mask,
    strength: request.strength, loras: request.loras,
  };
  return post(server, "/v1/images/generations", body, signal, onProgress);
}

// Gives an image model on an AI Node a new picture (a small data URL).
export async function setImagePicture(server: ImageServer, model: string, picture: string): Promise<void> {
  const response = await localFetch(`${base(server)}/v1/images/models/picture`, {
    method: "POST", headers: { ...headers(server), "Content-Type": "application/json" }, body: JSON.stringify({ model, picture }),
  });
  if (response.ok) return;
  const message = ((await response.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message;
  if (response.status === 404 && message === "Not found.") throw new Error("This AI Node is older than the app: restart it to update.");
  throw new Error(message ?? `The AI Node answered ${response.status}.`);
}
