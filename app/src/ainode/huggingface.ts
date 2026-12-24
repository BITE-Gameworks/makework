// Hugging Face for the AI Node (docs/ai.md, Text models): searching GGUF models, the files a model can be downloaded
// as, its sampling defaults, and downloads that resume. A token (kept on the AI Node) opens gated models.
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ggufInfoFrom, type GgufInfo } from "./gguf";
import { isImageArchitecture } from "./modelFiles";

const hub = "https://huggingface.co";

export interface HfModel {
  id: string;
  downloads: number;
  likes: number;
  gated: boolean;
  pipeline: string | null;
  license: string | null;
}

// One way to download a model: a quantization, maybe in parts, with the vision projector its repo has.
export interface HfChoice {
  quant: string;
  files: string[];
  // With the vision projector.
  size: number;
  mmproj: string | null;
}

export interface SamplingDefaults { temperature?: number; topP?: number; topK?: number; minP?: number }

const auth = (token?: string | null): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {});

async function getJson(url: string, token?: string | null): Promise<any> {
  const response = await fetch(url, { headers: auth(token), signal: AbortSignal.timeout(20_000) });
  if (response.status === 401 || response.status === 403) throw new Error("Hugging Face refused: this model needs a token with access to it.");
  if (!response.ok) throw new Error(`Hugging Face answered ${response.status}.`);
  return response.json();
}

const licenseOf = (tags: unknown): string | null =>
  (Array.isArray(tags) ? tags.find((t) => typeof t === "string" && t.startsWith("license:"))?.slice(8) : null) ?? null;

// What llama-server runs: chat models, ones that see pictures, embedding models, and those that don't say.
// "any-to-any": models that also hear or see, whose text and pictures llama.cpp runs (Gemma 4 and the like).
const runnable = new Set([null, "text-generation", "text2text-generation", "image-text-to-text", "image-to-text", "any-to-any", "feature-extraction", "sentence-similarity"]);

// What lists of models answer beside a repo's id. `gguf` holds the architecture Hugging Face read from its files.
const listed = ["downloads", "likes", "gated", "pipeline_tag", "tags", "gguf"];

async function listModels(filters: Record<string, string>, limit: number, token?: string | null): Promise<any[]> {
  const url = new URL("/api/models", hub);
  for (const [name, value] of Object.entries(filters)) if (value) url.searchParams.set(name, value);
  url.searchParams.set("sort", "downloads");
  url.searchParams.set("limit", String(limit));
  for (const field of listed) url.searchParams.append("expand[]", field);
  return await getJson(url.toString(), token) as any[];
}

const architectureOf = (m: any): string | null => (typeof m.gguf?.architecture === "string" ? m.gguf.architecture : null);

// GGUF models by downloads: matching `query`, or by one `author`. Image models often carry no task, or a text one.
export async function searchModels(query: string, token?: string | null, author?: string, limit = 30): Promise<HfModel[]> {
  const list = await listModels({ filter: "gguf", search: query.trim(), author: author ?? "" }, limit, token);
  return list.filter((m) => runnable.has(m.pipeline_tag ?? null) && !isImageArchitecture(architectureOf(m))).map((m) => ({
    id: String(m.id), downloads: Number(m.downloads) || 0, likes: Number(m.likes) || 0, gated: !!m.gated,
    pipeline: m.pipeline_tag ?? null, license: licenseOf(m.tags),
  }));
}

// A Hugging Face repo of image models, with the repos it names as its base model and its GGUF files' architecture.
export interface HfImageRepo {
  id: string; downloads: number; likes: number; gated: boolean; license: string | null; baseModels: string[]; tags: string[]; architecture: string | null;
}

const toImageRepo = (m: any): HfImageRepo => ({
  id: String(m.id), downloads: Number(m.downloads) || 0, likes: Number(m.likes) || 0, gated: !!m.gated, license: licenseOf(m.tags),
  baseModels: (m.tags as string[] ?? []).filter((t) => /^base_model:[^:]+$/.test(t)).map((t) => t.slice("base_model:".length)),
  tags: (m.tags as string[] ?? []).filter((t) => !t.includes(":")),
  architecture: architectureOf(m),
});

// Models that make pictures, and those that change them. A search also takes GGUFs filed under no task or another one,
// by their architecture.
const imageTasks = ["text-to-image", "image-to-image"];
const videoTasks = ["text-to-video", "image-to-video", "image-text-to-video"];

export async function searchImageRepos(options: { query?: string; baseModel?: string; limit?: number; video?: boolean }, token?: string | null): Promise<HfImageRepo[]> {
  const limit = options.limit ?? 20;
  const search = options.query?.trim() ?? "";
  const filter = options.baseModel ? `base_model:quantized:${options.baseModel}` : "";
  const lists = await Promise.all([
    ...(options.video ? videoTasks : imageTasks).map((task) => listModels({ search, filter, pipeline_tag: task }, limit, token)),
    ...(search && !filter && !options.video ? [listModels({ search, filter: "gguf" }, limit, token).then((l) => l.filter((m) => isImageArchitecture(architectureOf(m))))] : []),
  ]);
  const byId = new Map(lists.flat().map((m) => [String(m.id), toImageRepo(m)]));
  return [...byId.values()].toSorted((a, b) => b.downloads - a.downloads).slice(0, limit * (search ? 2 : 1));
}

// Repos of LoRAs for image models: matching `query`, or made for `origin` ("Qwen/Qwen-Image-Edit-2511").
export async function searchLoraRepos(options: { query?: string; origin?: string; limit?: number }, token?: string | null): Promise<HfImageRepo[]> {
  const limit = options.limit ?? 15;
  const search = options.query?.trim() ?? "";
  // Those made for a model often name no task.
  const tasks = options.origin ? [...imageTasks, ""] : imageTasks;
  const lists = await Promise.all(tasks.map((task) =>
    listModels({ search, filter: options.origin ? `base_model:adapter:${options.origin}` : "lora", pipeline_tag: task }, limit, token)));
  const byId = new Map(lists.flat().map((m) => [String(m.id), toImageRepo(m)]));
  return [...byId.values()].filter(isLoraRepo).toSorted((a, b) => b.downloads - a.downloads).slice(0, limit);
}
export const isLoraRepo = (repo: HfImageRepo) => repo.tags.some((t) => t.toLowerCase() === "lora");

// One repo of image models, as `searchImageRepos` gives them.
export const imageRepo = async (repo: string, token?: string | null): Promise<HfImageRepo> => toImageRepo(await getJson(`${hub}/api/models/${repo}`, token));

// A repo's files with their sizes.
export async function repoFiles(repo: string, token?: string | null): Promise<{ path: string; size: number }[]> {
  const tree = await getJson(`${hub}/api/models/${repo}/tree/main?recursive=true`, token) as any[];
  return tree.filter((f) => f.type === "file").map((f) => ({ path: String(f.path), size: Number(f.lfs?.size ?? f.size) || 0 }));
}

const quantPattern = /[-_.]((?:I?Q\d[A-Z0-9_]*|BF16|FP?16|FP?32|(?:MX|NV)FP4[A-Z0-9_]*))(?:[-_.]|$)/i;
const partPattern = /-(\d{5})-of-(\d{5})\.gguf$/;

// A file's model name without its quantization, part and extension: "dflash-Qwen3.8-27B" for
// "dflash-Qwen3.8-27B-Q8_0.gguf".
function modelName(path: string): string {
  const name = path.split("/").pop()!.replace(partPattern, ".gguf").replace(/\.gguf$/i, "");
  const quant = quantPattern.exec(`${name}.`);
  return (quant ? name.slice(0, quant.index) : name).toLowerCase();
}

// Files beside the model that aren't one: importance matrices, and speculative-decoding drafts (MTP, EAGLE, DFlash
// and whatever comes next), which carry the model's name behind a prefix of their own ("mtp-Model-shared").
function helperFiles(ggufs: { path: string }[]): Set<string> {
  const names = new Set(ggufs.map((f) => modelName(f.path)));
  return new Set(ggufs.filter((f) => {
    const name = modelName(f.path);
    return name.startsWith("imatrix") || [...names].some((other) => !name.startsWith(other) && (name.includes(`-${other}`) || name.includes(`_${other}`)));
  }).map((f) => f.path));
}

// The choices in a list of files (path and size), largest quantization last.
export function choicesOf(files: { path: string; size: number }[]): HfChoice[] {
  const ggufs = files.filter((f) => f.path.toLowerCase().endsWith(".gguf"));
  const projectors = ggufs.filter((f) => /mmproj/i.test(f.path));
  const mmproj = projectors.find((f) => /f16/i.test(f.path)) ?? projectors[0] ?? null;
  const helpers = helperFiles(ggufs.filter((f) => !/mmproj/i.test(f.path)));
  const groups = new Map<string, { quant: string; files: { path: string; size: number }[] }>();
  for (const file of ggufs.filter((f) => !/mmproj/i.test(f.path) && !helpers.has(f.path))) {
    const name = file.path.split("/").pop()!;
    const quant = (quantPattern.exec(name.replace(partPattern, ".gguf"))?.[1] ?? name.replace(/\.gguf$/i, "")).toUpperCase();
    // A model in parts is one choice; so is a quantization kept in a folder of its own.
    const key = file.path.replace(partPattern, "");
    const group = groups.get(key) ?? { quant, files: [] };
    group.files.push(file);
    groups.set(key, group);
  }
  return [...groups.values()]
    .map((g) => ({
      quant: g.quant,
      files: g.files.map((f) => f.path).toSorted(),
      size: g.files.reduce((sum, f) => sum + f.size, 0) + (mmproj?.size ?? 0),
      mmproj: mmproj?.path ?? null,
    }))
    .toSorted((a, b) => a.size - b.size);
}

// The choices from a repo's file list alone (no description), for listing many models.
export async function repoChoices(repo: string, token?: string | null): Promise<HfChoice[]> {
  const tree = await getJson(`${hub}/api/models/${repo}/tree/main?recursive=true`, token) as any[];
  return choicesOf(tree.filter((f) => f.type === "file").map((f) => ({ path: String(f.path), size: Number(f.lfs?.size ?? f.size) || 0 })));
}

export async function modelChoices(repo: string, token?: string | null): Promise<{ choices: HfChoice[]; gated: boolean; license: string | null; baseModel: string | null; architecture: string | null }> {
  const [choices, info] = await Promise.all([
    repoChoices(repo, token),
    getJson(`${hub}/api/models/${repo}?expand[]=cardData&expand[]=gated&expand[]=tags&expand[]=gguf`, token),
  ]);
  const base = info.cardData?.base_model;
  return {
    choices,
    gated: !!info.gated,
    license: info.cardData?.license ?? licenseOf(info.tags),
    baseModel: (Array.isArray(base) ? base[0] : base) ?? null,
    architecture: architectureOf(info),
  };
}

export const fileUrl = (repo: string, path: string, revision = "main") => `${hub}/${repo}/resolve/${revision}/${path.split("/").map(encodeURIComponent).join("/")}`;

export function remoteGgufInfo(repo: string, path: string, token?: string | null): Promise<GgufInfo> {
  return ggufInfoFrom(async (start, end) => {
    const response = await fetch(fileUrl(repo, path), { headers: { ...auth(token), Range: `bytes=${start}-${end}` }, signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`Hugging Face answered ${response.status} for ${path}.`);
    return new Uint8Array(await response.arrayBuffer());
  });
}

// The sampling settings a model ships with (its own or its base model's generation_config.json).
export async function samplingDefaults(repos: (string | null)[], token?: string | null): Promise<SamplingDefaults> {
  for (const repo of repos) {
    if (!repo) continue;
    const config = await getJson(fileUrl(repo, "generation_config.json"), token).catch(() => null);
    if (!config) continue;
    const num = (v: unknown) => (typeof v === "number" ? v : undefined);
    return { temperature: num(config.temperature), topP: num(config.top_p), topK: num(config.top_k), minP: num(config.min_p) };
  }
  return {};
}

// Downloads `url` to `target`, carrying on from a `.part` file left by an earlier try.
export function sha256Of(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(path).on("data", (chunk) => hash.update(chunk)).on("end", () => resolve(hash.digest("hex"))).on("error", reject);
  });
}

export async function download(url: string, target: string, onBytes: (done: number, total: number | null) => void,
  signal: AbortSignal, token?: string | null, refused = "Hugging Face refused: this model needs a token with access to it."): Promise<void> {
  const part = `${target}.part`;
  await mkdir(dirname(target), { recursive: true });
  const have = (await stat(part).catch(() => null))?.size ?? 0;
  const response = await fetch(url, { headers: { ...auth(token), ...(have ? { Range: `bytes=${have}-` } : {}) }, signal });
  if (response.status === 416) {
    await rename(part, target);
    return;
  }
  if (response.status === 401 || response.status === 403) throw new Error(refused);
  if (!response.ok || !response.body) throw new Error(`The download failed (${response.status}).`);
  const resumed = response.status === 206;
  const start = resumed ? have : 0;
  // A compressed answer's length is the compressed size: the bytes written are more.
  const length = response.headers.get("content-encoding") ? 0 : Number(response.headers.get("content-length")) || 0;
  const total = length ? start + length : null;
  let done = start;
  onBytes(done, total);
  const body = Readable.fromWeb(response.body as import("node:stream/web").ReadableStream);
  body.on("data", (chunk: Buffer) => {
    done += chunk.length;
    onBytes(done, total);
  });
  await pipeline(body, createWriteStream(part, { flags: resumed ? "a" : "w" }), { signal });
  if (total !== null && done !== total) throw new Error("The download stopped early.");
  await rename(part, target);
}
