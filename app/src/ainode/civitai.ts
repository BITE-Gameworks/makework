// Civitai for the AI Node's image models (docs/ai.md, Image models): model versions with the base model they were
// made for, which decides the stable-diffusion.cpp recipe a checkpoint runs with and which LoRAs go with it.
import { loadableFormat, oneFile as families, severalFilesOf } from "./imageFamilies";

const api = "https://civitai.com/api/v1";

export type CivitaiKind = "checkpoint" | "lora";

export function familyOf(baseModel: string, name = ""): string | null {
  return families.find((f) => f.bases.includes(baseModel))?.family ?? severalFilesOf(baseModel, name)?.family ?? null;
}

// The recipe a checkpoint of this base model runs with, or null for base models that don't run here yet. Some take
// more files than the checkpoint (imageFamilies.ts).
export function recipeOf(baseModel: string, name = ""): string | null {
  return families.find((f) => f.bases.includes(baseModel))?.recipe ?? severalFilesOf(baseModel, name)?.recipe ?? null;
}

export interface CivitaiFile { name: string; size: number; url: string; sha256: string | null }

export interface CivitaiVersion {
  versionId: number;
  modelId: number;
  name: string;
  modelName: string;
  kind: CivitaiKind | null;
  baseModel: string;
  trainedWords: string[];
  adult: boolean;
  file: CivitaiFile | null;
  // What the license lets people do with what they make ("Image", "Sell", ...), as Civitai lists it.
  commercialUse: string[];
  // A small copy of its first picture that isn't adult.
  image: string | null;
}

const auth = (key?: string | null): Record<string, string> => (key ? { Authorization: `Bearer ${key}` } : {});

async function getJson<T>(url: string, key?: string | null): Promise<T> {
  const response = await fetch(url, { headers: auth(key), signal: AbortSignal.timeout(20_000) });
  if (response.status === 401 || response.status === 403) throw new Error("Civitai refused: this needs a Civitai key.");
  if (!response.ok) throw new Error(`Civitai answered ${response.status}.`);
  return response.json() as Promise<T>;
}

interface RawFile { name: string; sizeKB: number; downloadUrl: string; primary?: boolean; type?: string; hashes?: { SHA256?: string }; metadata?: { format?: string; fp?: string } }
interface RawVersion {
  id: number; modelId: number; name: string; baseModel: string; trainedWords?: string[]; nsfwLevel?: number; files?: RawFile[];
  model?: { name?: string; type?: string; nsfw?: boolean; allowCommercialUse?: string[] };
  images?: RawImage[];
}

const kinds: Record<string, CivitaiKind> = { Checkpoint: "checkpoint", LORA: "lora", LoCon: "lora", DoRA: "lora" };

// The file to take: safetensors only (pickled files can run code when loaded), the primary one first. Models of several
// files take their diffusion model alone, also as GGUF, in a format stable-diffusion.cpp loads.
export function pickFile(files: RawFile[], baseModel = ""): CivitaiFile | null {
  const several = !!severalFilesOf(baseModel);
  const safe = several
    ? files.filter((f) => (f.type === "Model" || f.type === "Diffusion Model") && loadableFormat(f.metadata?.format, f.metadata?.fp, f.name))
    : files.filter((f) => f.type === "Model" && (f.metadata?.format === "SafeTensor" || /\.safetensors$/i.test(f.name)));
  const file = safe.find((f) => f.primary) ?? safe[0];
  if (!file) return null;
  return { name: file.name, size: Math.round(file.sizeKB * 1024), url: file.downloadUrl, sha256: file.hashes?.SHA256?.toLowerCase() ?? null };
}

export function toVersion(raw: RawVersion, model?: RawVersion["model"]): CivitaiVersion {
  const m = raw.model ?? model ?? {};
  return {
    versionId: raw.id,
    modelId: raw.modelId,
    name: raw.name,
    modelName: m.name ?? "",
    kind: kinds[m.type ?? ""] ?? null,
    baseModel: raw.baseModel,
    trainedWords: raw.trainedWords ?? [],
    // Civitai rates each version as flags: 1 PG and 2 PG-13; 4 (R) and above are adult.
    adult: !!m.nsfw || ((raw.nsfwLevel ?? 1) & ~3) !== 0,
    file: pickFile(raw.files ?? [], raw.baseModel),
    commercialUse: m.allowCommercialUse ?? [],
    image: (raw.images ?? []).find((i) => i.url && i.type !== "video" && ((i.nsfwLevel ?? 1) & ~3) === 0)?.url?.replace(/\/original=true\//, "/width=160/") ?? null,
  };
}

export async function civitaiVersion(versionId: number, key?: string | null): Promise<CivitaiVersion> {
  return toVersion(await getJson<RawVersion>(`${api}/model-versions/${versionId}`, key));
}

// A model in a list (search or recommended): one checkpoint file of a known family, or a LoRA for one, runs here;
// other versions are listed with the reason they don't. Adult versions only when asked for.
export interface CivitaiSummary {
  id: number;
  name: string;
  kind: CivitaiKind;
  creator: string | null;
  downloads: number;
  likes: number;
  // A small picture from the model's page (never an adult one unless asked for).
  image: string | null;
  // `unsupported` says why a version can't run here yet; those have no family.
  versions: { id: number; name: string; baseModel: string; family: string | null; size: number; adult: boolean; unsupported: string | null }[];
}

interface RawImage { url?: string; nsfwLevel?: number; type?: string }
interface RawModel {
  id: number; name: string; type: string; nsfw?: boolean; creator?: { username?: string };
  stats?: { downloadCount?: number; thumbsUpCount?: number };
  modelVersions?: (RawVersion & { images?: RawImage[] })[];
}

const adultLevel = (level: number | undefined) => ((level ?? 1) & ~3) !== 0;
// Civitai's image addresses take a width in place of "original=true".
const thumbnail = (url: string) => url.replace(/\/original=true\//, "/width=320/");

export function summarize(raw: RawModel, adult: boolean): CivitaiSummary | null {
  const kind = kinds[raw.type];
  if (!kind) return null;
  const kept = (raw.modelVersions ?? []).filter((v) => adult || !(raw.nsfw || adultLevel(v.nsfwLevel)));
  if (!kept.length) return null;
  const unsupported = (v: RawVersion) => {
    const runs = kind === "checkpoint" ? !!recipeOf(v.baseModel) : !!familyOf(v.baseModel);
    if (!runs) return `${v.baseModel} models don't run on the AI Node yet.`;
    if (pickFile(v.files ?? [], v.baseModel)) return null;
    return severalFilesOf(v.baseModel) ? "Its files are in a format stable-diffusion.cpp can't load (such as NF4, int8 or int4)." : "No safetensors file of the model.";
  };
  const image = kept.flatMap((v) => v.images ?? []).find((i) => i.url && i.type !== "video" && (adult || !adultLevel(i.nsfwLevel)));
  return {
    id: raw.id, name: raw.name, kind, creator: raw.creator?.username ?? null,
    downloads: raw.stats?.downloadCount ?? 0, likes: raw.stats?.thumbsUpCount ?? 0, image: image?.url ? thumbnail(image.url) : null,
    versions: kept.map((v) => {
      const why = unsupported(v);
      const size = pickFile(v.files ?? [], v.baseModel)?.size ?? (v.files ?? []).reduce((sum, f) => sum + Math.round(f.sizeKB * 1024), 0);
      return { id: v.id, name: v.name, baseModel: v.baseModel, family: why ? null : familyOf(v.baseModel, `${raw.name} ${v.name}`), size, adult: adultLevel(v.nsfwLevel), unsupported: why };
    }).toSorted((a, b) => Number(!!a.unsupported) - Number(!!b.unsupported)),
  };
}

const typesOf = (kind: CivitaiKind | null) => (kind === "checkpoint" ? ["Checkpoint"] : kind === "lora" ? ["LORA", "LoCon", "DoRA"] : ["Checkpoint", "LORA", "LoCon", "DoRA"]);

// Models on Civitai: a search (a Civitai link finds that model), or the most downloaded of `baseModels`.
export async function searchCivitai(options: { query?: string; kind?: CivitaiKind | null; adult?: boolean; baseModels?: string[]; limit?: number },
  key?: string | null): Promise<CivitaiSummary[]> {
  const adult = options.adult === true;
  const named = options.query ? civitaiLink(options.query) : null;
  if (named && (options.query!.includes("civitai") || "modelId" in named)) {
    const modelId = "modelId" in named ? named.modelId : (await getJson<RawVersion>(`${api}/model-versions/${named.versionId}`, key)).modelId;
    const found = summarize(await getJson<RawModel>(`${api}/models/${modelId}`, key), adult);
    return found ? [found] : [];
  }
  const params = new URLSearchParams({ limit: String(options.limit ?? 30), nsfw: String(adult) });
  if (options.query?.trim()) params.set("query", options.query.trim());
  else params.set("sort", "Most Downloaded");
  for (const type of typesOf(options.kind ?? null)) params.append("types", type);
  for (const base of options.baseModels ?? []) params.append("baseModels", base);
  const { items } = await getJson<{ items?: RawModel[] }>(`${api}/models?${params}`, key);
  return (items ?? []).map((m) => summarize(m, adult)).filter((m): m is CivitaiSummary => m !== null);
}

// What a Civitai link or number names: a version ("?modelVersionId=", "/model-versions/", or a plain number), else a
// model, whose newest version is meant.
export function civitaiLink(text: string): { versionId: number } | { modelId: number } | null {
  const t = text.trim();
  if (/^\d+$/.test(t)) return { versionId: Number(t) };
  const version = /(?:modelVersionId=|\/model-versions\/)(\d+)/.exec(t);
  if (version) return { versionId: Number(version[1]) };
  const model = /civitai\.(?:com|green)\/models\/(\d+)/.exec(t);
  return model ? { modelId: Number(model[1]) } : null;
}

export async function newestVersionId(modelId: number, key?: string | null): Promise<number> {
  const model = await getJson<{ modelVersions?: { id: number }[] }>(`${api}/models/${modelId}`, key);
  const id = model.modelVersions?.[0]?.id;
  if (!id) throw new Error("That Civitai model has no versions.");
  return id;
}

// The download link with the key, which Civitai takes as a query parameter on its redirects too.
export function downloadUrl(file: CivitaiFile, key?: string | null): string {
  if (!key) return file.url;
  const url = new URL(file.url);
  url.searchParams.set("token", key);
  return url.toString();
}
