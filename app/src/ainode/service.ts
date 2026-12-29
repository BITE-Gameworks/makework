// What the AI Node does (docs/ai.md, AI Node): its models from Hugging Face, downloads, llama.cpp and the servers it
// runs, as programs here or in Docker containers, sound (audio.ts), web search (sear.ts) and pages of the web (pages.ts). server.ts puts this on the network.
import { freemem } from "node:os";
import { unwatchFile, watchFile } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { civitaiVersion, downloadUrl, searchCivitai, type CivitaiSummary, familyOf as imageFamily, newestVersionId, recipeOf } from "./civitai";
import { configFile, readAiConfig, writeAiConfig, type AiNodeConfig, type ImageModel, type InstalledModel, type TokenUse } from "./config";
import { ModelUse } from "./modelUse";
import type { GgufInfo } from "./gguf";
import { cardUses, programName, type CardUse, type ModelServer } from "./cardMemory";
import { cacheBytes, cardsFor, detectHardware, fitOf, graphicsMemory, forImageModels, matchCards, pickBackend, reachedBy, usableCards, type Backend, type Fit,
  type Gpu, type Hardware, memoryNeed } from "./hardware";
import { cardAccess, containerName, dockerBackend, imageBuild, insidePath, llamaRepo, llamaVariant, modelsInside, ownLabel, ownTag, portInside,
  registryTags, sdImage } from "./containers";
import { Docker, findDocker, type ContainerPlan } from "./docker";
import { Engines } from "./engine";
import { parseDevices, placeModel, splitModes, type Device, type Placement, type SplitMode } from "./placement";
import { launchProcess, runToEnd, type Launched, type RuntimeKind } from "./runtime";
import { samplingFor } from "./families";
import { download, fileUrl, sha256Of, modelChoices, remoteGgufInfo, repoChoices, samplingDefaults, searchImageRepos, searchModels, imageRepo, isLoraRepo, searchLoraRepos, repoFiles, type HfChoice, type HfImageRepo, type HfModel } from "./huggingface";
import type { CardChoice, CardMode, ImageNeed } from "./imagePlacement";
import { modelFolders, moveToModelFolders } from "./layout";
import { hasLora, isFp8File, isImageArchitecture, isImageGguf, isLoraFile } from "./modelFiles";
import { basesOfFamily, familyOfRepo, loraFamily, makesVideos, partsFor, repoImageChoices, repoLoraChoices, repoVideoChoices, speedUpOf, variantNamed, severalFiles, severalFilesByRecipe, severalFilesOf, type PartFile, type SeveralFiles } from "./imageFamilies";
import { findFile, foundLlama, freePort, installLlama, LlamaRun, serverArgs, stableBuild, type RunSettings, type RunState } from "./llama";
import { installSd, jobRequest, sdArgs, sdBackend, SdRun, upscaleScript, weightRam, videoJobRequest, type ImageRequest, type JobProgress, type SdLora, type SdState, type VideoRequest } from "./sdcpp";
import { SdPool, type Place } from "./sdPool";
import { upscalers } from "./upscalers";
import { continueScript, minimaxOverlap } from "./continueScript";
import { continueVideo, hasFfmpeg, toMp4 } from "./videoFiles";
import { agentContext } from "../core/ai/programSettings";
import { videoFrames, type VideoSpec } from "../core/videoSpec";
import { AiNodeAudio, type AudioStatus } from "./audio";
import { AiNodeSegmenter } from "./segment";
import { AiNodeLayers, type LayersStatus } from "./layers";
import { Pages, type PagesStatus } from "./pages";
import { Sear, type SearStatus } from "./sear";

export const awayMessage = "The drive with this AI Node's models isn't connected.";

// Models hold their memory only while tasks come: one unused this long stops, and the next request starts it again.
const defaultIdleMinutes = 15;
const lowMemory = 3 * 1024 ** 3;
// What the computer's memory keeps free beside another image server.
const ramToSpare = 6 * 1024 ** 3;
// A text model unused this long gives its memory to a model that needs it.
const quietMs = 2 * 60_000;

export interface Progress { text: string; done: number; total: number | null; error: string | null }

export interface ChoiceView {
  quant: string;
  size: number;
  fit: Fit;
  // The context the fit is for: the model's own up to 32k, less when that doesn't fit on the graphics card.
  context: number;
  installed: boolean;
}

// The quantization of a model to take here, for lists of many models: sized from the files alone, so its fit is an
// estimate (opening the model reads its description for the exact one).
export interface BestChoice { quant: string; size: number; fit: Fit }
export interface ModelSummary extends HfModel { best: BestChoice | null; embeddings: boolean }

export interface ModelView extends InstalledModel {
  state: RunState | "stopped";
  error: string | null;
  fit: Fit | null;
  // The cards it runs on, as llama.cpp names them; empty on the processor only, missing while stopped or left to llama.cpp.
  cards?: string[];
  // Its file is an image model's, which llama.cpp can't run (moveToImages).
  imageModel?: boolean;
}

// How models run: as programs here, or in Docker (with the engine found, or why not). `devices`: the cards llama.cpp
// listed when a model last started; `cardProblem`: why it saw none when this computer has some.
export interface RuntimeView {
  kind: RuntimeKind;
  engine: string | null;
  problem: string | null;
  backend: Backend;
  splitModes: SplitMode[];
  devices: Device[] | null;
  cardProblem: string | null;
}

// The hardware as the app sees it: whether models may use each card, and what holds its memory.
type CardView = Omit<Gpu, "programs" | "off"> & { on?: boolean; uses: CardUse[] };
export type HardwareView = Omit<Hardware, "gpus"> & { gpus: CardView[] };

export interface Status {
  name: string;
  version: string;
  hardware: HardwareView;
  llama: { build: string | null; backend: string | null; server: string } | null;
  install: Progress | null;
  downloads: (Progress & { id: string })[];
  models: ModelView[];
  hasHfToken: boolean;
  sdcpp: { build: string; backend: string } | null;
  sdInstall: Progress | null;
  sdState: SdState | "stopped";
  sdError: string | null;
  // How several cards make pictures and videos, and the cards that can.
  imageCards: CardChoice & { cards: { id: string; name: string }[] };
  // `fp8`: its weights are FP8, run as 16-bit ones ("wide") or, when too large for a card so, as they are ("slow" with LoRAs).
  images: (ImageModel & { video?: true; fp8?: "wide" | "slow" })[];
  hasCivitaiKey: boolean;
  graphicsBudget: number | null;
  idleMinutes: number | null;
  runtime: RuntimeView;
  search: SearStatus;
  pages: PagesStatus;
  audio: AudioStatus;
  layers: LayersStatus;
  // The programs that have a token of their own.
  programs: { name: string; only: TokenUse; created: string }[];
}

const contexts = [32768, 16384, 8192, 4096];

// The largest usual context up to the model's own that keeps it on the graphics card, else the smallest.
// A smaller card puts fewer layers on it rather than taking less context than agents need.
export function defaultContext(hardware: Hardware, size: number, info: GgufInfo | null): number {
  const trained = info?.trainedContext ?? 8192;
  const least = Math.min(agentContext, trained);
  if (!info) return least;
  const options = contexts.filter((c) => c <= trained && c >= least);
  const fit = (c: number) => fitOf(hardware, size, cacheBytes(hardware, info, c));
  return options.find((c) => fit(c) === "gpu") ?? (fit(least) !== "too-large" ? least : contexts.find((c) => c < least && fit(c) !== "too-large") ?? 4096);
}

// The cache at an 8k context is about this share of a model's file (less for models with few KV heads).
const cacheShare = 0.15;
const summaryTtlMs = 6 * 60 * 60_000;
// Where recommendations come from: llama.cpp's own conversions first, then the makers and the best-known converter.
const publishers = ["ggml-org", "Qwen", "google", "mistralai", "unsloth"];
const recommendedCount = 10;

export type ImageSite = "civitai" | "huggingface";
// An image model to download, from Civitai (its versions) or Hugging Face (its quantizations, the best here first),
// with how each would run here.
export interface ImageSummary {
  site: ImageSite;
  // Civitai's model number, or the repo.
  id: string;
  name: string;
  kind: "checkpoint" | "lora";
  // It makes videos; `terms` is what its license limits.
  video?: { terms?: VideoSpec["terms"] };
  creator: string | null;
  downloads: number;
  likes: number;
  image: string | null;
  page: string;
  license: string | null;
  // `best`: the one to take on this computer, of a Hugging Face repo's quantizations.
  // `size`: its own file; `download`: with the text encoders and VAE it needs that aren't here yet; `memory`: the
  // graphics memory to run it on the card whole (0 when unknown).
  versions: { id: string; name: string; baseModel: string; family: string | null; size: number; download: number; memory: number; adult: boolean; unsupported: string | null; fit: Fit | null; best?: boolean }[];
}
const gib = 1024 ** 3;
// Working memory beside the model while making a picture at the family's own size.
const imageWork: Record<string, number> = {
  sd1: 1 * gib, sd2: 1.5 * gib, sdxl: 2 * gib, flux1: 1.5 * gib, "sd35-large": 1.5 * gib, "sd35-medium": 1.5 * gib, "z-image-turbo": 1.2 * gib,
  "minimax-h3-image": 1.5 * gib, "z-image": 1.2 * gib, "qwen-image": 2 * gib, "qwen-image-edit": 2.5 * gib, "qwen-image-21": 2 * gib,
  "flux2-klein-4b": 1.2 * gib, "flux2-klein-9b": 1.5 * gib, chroma: 1.5 * gib,
  "minimax-h3": 5 * gib,
};
// The noise levels HyperFlow was made for, as its recipe has them.
const hyperflowSigmas = [1, 0.982655942, 0.914642572, 0.674755692, 0.385223746, 0.159055337, 0];
// A model of several files reads the prompt with its text encoders first, then makes the picture with the model and
// its VAE; stable-diffusion.cpp swaps them on the card, so the larger of the two has to fit.
// With it: the graphics memory it needs to run on the card whole, and what downloading it brings, its own file and
// the text encoders and VAE of its family not here yet (paths in `have`).
export function imageNeeds(hardware: Hardware, kind: string, family: string, size: number, have = new Set<string>()): { fit: Fit; memory: number; download: number } {
  if (kind === "lora") return { fit: fitOf(hardware, size, 0), memory: memoryNeed(size, 0), download: size };
  const several = severalFiles.find((f) => f.family === family);
  const parts = several ? partsFor(hardware, several) : [];
  const sum = (folder: string) => parts.filter((p) => p.folder === folder).reduce((total, p) => total + p.file.size, 0);
  const work = imageWork[family] ?? 2 * gib;
  const picture = size + sum("vae");
  const [file, cache] = sum("text_encoders") > picture + work ? [sum("text_encoders"), 0] : [picture, work];
  const download = size + parts.filter((p) => !have.has(p.path)).reduce((total, p) => total + p.file.size, 0);
  return { fit: fitOf(hardware, file, cache), memory: memoryNeed(file, cache), download };
}
export const imageFit = (hardware: Hardware, kind: string, family: string, size: number): Fit => imageNeeds(hardware, kind, family, size).fit;
// A checkpoint whose file turned out to be a LoRA.
const asLora = (model: ImageModel, file: string): ImageModel => {
  const { parts: _parts, ...rest } = model;
  return { ...rest, kind: "lora", recipe: null, file };
};
// A picture from the web as a data URL, or null when it can't be had.
async function pictureOf(url: string): Promise<string | null> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    const type = response.headers.get("content-type") ?? "";
    if (!response.ok || !/^image\/(jpeg|png|webp)/.test(type)) return null;
    const bytes = Buffer.from(await response.arrayBuffer());
    return bytes.length <= maxPicture ? `data:${type.split(";")[0]};base64,${bytes.toString("base64")}` : null;
  } catch {
    return null;
  }
}
export const maxPicture = 200_000;

const unloadable = "Its files are split in pieces or in a format stable-diffusion.cpp can't load (such as MLX, NF4 or int8).";
const videoOf = (family: string | null | undefined): Pick<ImageSummary, "video"> => {
  const video = family ? severalFiles.find((f) => f.family === family)?.video : undefined;
  return video ? { video: { terms: video.terms } } : {};
};
const fromCivitai = (hardware: Hardware, m: CivitaiSummary, have: Set<string>): ImageSummary => ({
  site: "civitai", id: String(m.id), name: m.name, kind: m.kind, creator: m.creator, downloads: m.downloads, likes: m.likes, image: m.image,
  page: `https://civitai.com/models/${m.id}`, license: null,
  ...videoOf(m.kind === "checkpoint" ? m.versions.find((v) => v.family)?.family : null),
  versions: m.versions.map((v) => ({ ...v, id: String(v.id), ...(v.family ? imageNeeds(hardware, m.kind, v.family, v.size, have) : { fit: null, memory: 0, download: v.size }) })),
});
const fitRank: Record<Fit, number> = { gpu: 0, partly: 1, "too-large": 2 };
// Quantizations in the order to offer them: those on the card with the most bits first, then the largest (full precision
// after them); of the others
// 4-bit ones first, then the rest, 2- and 3-bit ones last as they lose the most, each smallest first (the closest to
// fitting).
export const byBest = (a: { name: string; size: number; fit: Fit | null }, b: { name: string; size: number; fit: Fit | null }) => {
  const full = (v: { name: string }) => Number(/^(F|BF)(16|32)$/.test(v.name));
  const rank = fitRank[a.fit ?? "too-large"] - fitRank[b.fit ?? "too-large"];
  if (rank) return rank;
  const bits = (v: { name: string }) => Number(/^I?Q(\d)/.exec(v.name)?.[1] ?? 16);
  if (a.fit === "gpu") return full(a) - full(b) || bits(b) - bits(a) || b.size - a.size;
  const order = (v: { name: string }) => (bits(v) === 4 ? 0 : bits(v) < 4 ? 2 : 1);
  return order(a) - order(b) || a.size - b.size;
};
const recommendedBases = [["SD 1.5"], ["SDXL 1.0", "Pony", "Illustrious"]];
const partlyCount = 3;

// The best quantization that fits on the graphics card (up to Q8_0: full precision is rarely worth its size), else
// a 4-bit one that runs partly on the CPU.
export function bestChoice(hardware: Hardware, choices: HfChoice[]): BestChoice | null {
  // 1- and 2-bit quantizations lose too much to recommend.
  const quantized = choices.filter((c) => !/^(FP?16|BF16|FP?32)$/.test(c.quant) && !/^I?Q[12]([_-]|$)/.test(c.quant));
  if (!quantized.length) return null;
  const fit = (c: HfChoice) => fitOf(hardware, c.size, c.size * cacheShare);
  const onCard = quantized.filter((c) => fit(c) === "gpu").at(-1);
  const pick = onCard ?? quantized.find((c) => /^I?Q4/.test(c.quant)) ?? quantized[0];
  return { quant: pick.quant, size: pick.size, fit: fit(pick) };
}

// Runs `work` on every item, a few at a time.
async function inBatches<T, R>(items: T[], work: (item: T) => Promise<R>, atOnce = 6): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await work(items[i]);
    }
  }));
  return results;
}

// "ggml-org/Qwen4-35B-A3B-GGUF" and "unsloth/Qwen4-35B-A3B-GGUF" are one model.
const familyOf = (repo: string) => repo.split("/").pop()!.toLowerCase().replace(/[-_.]gguf$/, "").replace(/-qat-q4_0$/, "");

const isEmbedding = (repo: string, pipeline: string | null) =>
  pipeline === "feature-extraction" || pipeline === "sentence-similarity" || /embed/i.test(repo);

// "Detail Tweaker XL", "v1.0" -> "detail-tweaker-xl-v1.0"
const exists = (path: string) => stat(path).then(() => true, () => false);

export function imageId(name: string, version: string, taken: string[]): string {
  const base = `${name}-${version}`.toLowerCase().replace(/[^a-z0-9._]+/g, "-").replace(/^-+|-+$/g, "") || "image";
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

// "unsloth/Qwen3-8B-GGUF", "Q4_K_M" -> "qwen3-8b-q4_k_m"
export function modelId(repo: string, quant: string, taken: string[]): string {
  const base = `${repo.split("/").pop()!.replace(/[-_.]?gguf$/i, "")}-${quant}`.toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

export class AiNodeService {
  private config!: AiNodeConfig;
  private hardware!: Hardware;
  private readonly runs = new Map<string, LlamaRun>();
  private readonly downloads = new Map<string, Progress & { stop: AbortController }>();
  private install: (Progress & { stop: AbortController }) | null = null;
  private sdInstall: (Progress & { stop: AbortController }) | null = null;
  private readonly upscalerDownloads = new Map<string, Promise<void>>();
  readonly segmenter: AiNodeSegmenter;
  readonly audio: AiNodeAudio;
  readonly layers: AiNodeLayers;
  // Web search, in a container whether or not models run in them.
  readonly engines = new Engines();
  readonly sear: Sear;
  readonly pages: Pages;
  private readonly sd = new SdPool({
    choice: () => this.imageCards(),
    gpus: async () => {
      this.hardware = await this.detect();
      return this.sdGpus();
    },
    hasRam: (bytes) => freemem() - bytes > ramToSpare,
    start: (name, place) => this.launchSd(name, place),
  });
  private found: string | null = null;
  private readonly infos = new Map<string, Promise<GgufInfo | null>>();
  private readonly pipelines = new Map<string, string | null>();
  private saving = Promise.resolve();
  private readonly fileLists = new Map<string, { at: number; choices: Promise<HfChoice[]> }>();
  private recommendations: { at: number; list: Promise<ModelSummary[]> } | null = null;
  private imageRecommendations = new Map<boolean, { at: number; list: Promise<{ models: ImageSummary[]; loras: ImageSummary[] }> }>();
  private hfImageRecommended: { at: number; list: Promise<ImageSummary[]> } | null = null;
  // Text encoders and VAEs on their way, by path: models that share one wait for the same download.
  private partDownloads = new Map<string, Promise<void>>();
  readonly use = new ModelUse();
  private idleTimer: ReturnType<typeof setInterval> | null = null;

  private readonly folders: ReturnType<typeof modelFolders>;
  // Docker, when models run in containers; else why it can't be used.
  private docker: Docker | null = null;
  private dockerProblem: string | null = null;
  // This AI Node's containers carry this label value.
  private readonly tag: string;
  private devices: Device[] | null = null;
  private cardProblem: string | null = null;
  private readonly starting = new Map<string, Promise<void>>();
  // The ids of the cards each text model was placed on, in its placement's order.
  private readonly runCards = new Map<string, string[]>();
  // Text models whose file is an image model's.
  private readonly imageModels = new Set<string>();
  // The bytes each FP8 image model takes run as a 16-bit one.
  private readonly fp8Needs = new Map<string, number>();

  constructor(readonly dir: string, readonly version: string) {
    this.tag = ownTag(dir);
    this.folders = modelFolders(dir);
    this.segmenter = new AiNodeSegmenter(this.folders.segment, (job) => this.downloads.set("segment-anything", job), () => this.downloads.delete("segment-anything"));
    const parts = { dir, tag: this.tag, engines: this.engines, settings: () => this.config, change: (edit: (c: AiNodeConfig) => void) => this.change(edit) };
    this.sear = new Sear(parts);
    this.pages = new Pages(parts);
    this.audio = new AiNodeAudio({
      dir, models: this.folders.audio, settings: parts.settings, change: parts.change,
      hardware: async () => (this.hardware = await this.detect()),
      makeRoom: () => this.makeRoom(),
      track: (id, job) => this.downloads.set(id, job),
      untrack: (id) => this.downloads.delete(id),
      tracked: (id) => this.downloads.has(id) && !this.downloads.get(id)!.error,
    });
    this.layers = new AiNodeLayers({
      dir, models: this.folders.layers,
      hardware: async () => (this.hardware = await this.detect()),
      known: () => this.hardware,
      makeRoom: async () => {
        await this.makeRoom();
        if (!this.audio.busy) await this.audio.stop();
      },
      busy: () => this.sd.busy,
      token: () => this.config.hfToken,
    });
  }

  async open(): Promise<void> {
    await moveToModelFolders(this.dir);
    this.config = await readAiConfig(this.dir);
    // The programs are kept by their whole path, which changes when the data folder moves to another drive.
    for (const [installed, folder] of [[this.config.llama, "llama.cpp"], [this.config.sdcpp, "sd.cpp"]] as const) {
      if (!installed || await exists(installed.server)) continue;
      const found = await findFile(join(this.dir, folder, `${installed.build}-${installed.backend}`), basename(installed.server)).catch(() => null);
      if (found) installed.server = found;
    }
    await this.audio.open();
    await this.layers.open();
    await writeAiConfig(this.dir, this.config);
    // `forget` and `code --new` change the file while the AI Node runs.
    watchFile(join(this.dir, "ai-node.json"), { interval: 2000 }, () => {
      // A missing file would read as one with no devices.
      void exists(configFile(this.dir)).then((there) => (there && !this.away ? readAiConfig(this.dir) : Promise.reject(new Error("away")))).then((stored) => {
        this.config.devices = stored.devices;
        this.config.pairCode = stored.pairCode;
      }, () => {});
    });
    this.hardware = await this.detect();
    this.found = await foundLlama();
    await this.connectRuntime();
    await this.sortFiles().catch(() => {});
    this.sear.open();
    void this.pages.open();
    for (const model of this.config.models.filter((m) => m.autostart && !this.imageModels.has(m.id))) await this.start(model.id).catch(() => {});
    this.idleTimer = setInterval(() => this.stopIdle(), 30_000);
  }

  private async noteFp8(model: ImageModel): Promise<void> {
    const need = await this.imageNeed(model);
    if (need.fp8) this.fp8Needs.set(model.id, need.text + need.picture + need.work + need.fp8);
  }

  // How an FP8 image model runs; nothing for others.
  fp8Runs(id: string): { fp8?: "wide" | "slow" } {
    const need = this.fp8Needs.get(id);
    if (!need) return {};
    return { fp8: need <= Math.max(0, ...this.hardware.gpus.filter((g) => !g.off).map((g) => g.memory)) ? "wide" : "slow" };
  }

  // Finds models kept as another kind than their file is: LoRAs that a site lists as checkpoints become LoRAs, and
  // image models among the text ones are marked.
  private async sortFiles(): Promise<void> {
    for (const model of this.config.models)
      if (await isImageGguf(join(this.folders.text, model.files[0] ?? "")).catch(() => false)) this.imageModels.add(model.id);
    for (const { id, kind, file } of this.config.images) {
      if (kind !== "checkpoint" || !await isLoraFile(join(this.folders.image, file)).catch(() => false)) continue;
      const lora = await this.toLoras(file);
      await this.change((c) => {
        c.images = c.images.map((m) => (m.id === id ? asLora(m, lora) : m));
      });
    }
    for (const model of this.config.images) if (model.kind === "checkpoint") await this.noteFp8(model);
  }

  // Moves a file to where sd-server looks for LoRAs; gives its new path.
  private async toLoras(file: string): Promise<string> {
    const lora = `loras/${basename(file)}`;
    await mkdir(join(this.folders.image, "loras"), { recursive: true });
    await rename(join(this.folders.image, file), join(this.folders.image, lora));
    return lora;
  }

  // Finds Docker when models run in containers, and removes the containers an AI Node that stopped left behind.
  private async connectRuntime(): Promise<void> {
    this.docker = null;
    this.dockerProblem = null;
    this.devices = null;
    this.cardProblem = null;
    if (this.config.runtime !== "docker") return;
    const { engine, problem } = await findDocker();
    if (!engine) {
      this.dockerProblem = problem;
      return;
    }
    this.docker = new Docker(engine);
    for (const id of await this.docker.containers(ownLabel, this.tag).catch((): string[] => [])) await this.docker.remove(id).catch(() => {});
  }

  private needDocker(): Docker {
    if (!this.docker) throw new Error(this.dockerProblem ?? "Docker isn't reachable.");
    return this.docker;
  }

  // This computer's hardware, with the cards turned off for models marked.
  private async detect(): Promise<Hardware> {
    const hardware = await detectHardware(this.dir);
    return { ...hardware, gpus: hardware.gpus.map((g) => ({ ...g, off: this.config.cardsOff?.includes(g.id!) })) };
  }

  // Lets models use a card or not, from their next start.
  async setCard(id: string, on: boolean): Promise<void> {
    if (!this.hardware.gpus.some((g) => g.id === id)) throw new Error("There is no such graphics card.");
    await this.change((c) => {
      c.cardsOff = [...(c.cardsOff ?? []).filter((off) => off !== id), ...(on ? [] : [id])];
    });
    this.hardware = await this.detect();
    this.sd.cardsChanged();
    // Picked for the memory there was.
    this.recommendations = null;
    this.hfImageRecommended = null;
    this.imageRecommendations.clear();
  }

  // What each running server should take on each card, for systems that don't tell.
  private servers(): ModelServer[] {
    const servers: ModelServer[] = [];
    for (const [id, run] of this.runs) {
      const need = memoryNeed(run.settings.size, run.settings.info ? cacheBytes(this.hardware, run.settings.info, run.settings.context) : 0);
      const { placement } = run;
      const cards = this.runCards.get(id) ?? [];
      const all = placement?.split.reduce((sum, part) => sum + part, 0) || 1;
      const onCards = placement ? Math.min(1, placement.layers / ((run.settings.info?.layers ?? 0) + 1)) : 0;
      servers.push({ label: id, pid: run.pid, estimate: Object.fromEntries(cards.map((card, i) => [card, need * onCards * ((placement?.split[i] ?? 0) / all)])) });
    }
    servers.push(...this.sd.servers());
    const audio = this.audio.server();
    if (audio) servers.push(audio);
    const layers = this.layers.server();
    if (layers) servers.push(layers);
    return servers;
  }

  private hardwareView(): HardwareView {
    const servers = this.servers();
    const own = process.versions.electron ? programName(process.execPath) : "makework";
    const isApp = (program: string) => program === own || /^makework/i.test(program);
    const usable = new Set(usableCards(this.hardware));
    return { ...this.hardware, gpus: this.hardware.gpus.map((gpu) => {
      const { programs: _programs, off, ...card } = gpu;
      return { ...card, ...(usable.has(gpu) ? { on: !off } : {}), uses: cardUses(gpu, servers, isApp) };
    }) };
  }

  // The build text models run with: the image's in Docker, else the installed release's (a llama-server found on the
  // PATH: the one llama.cpp's releases would give this computer).
  private backend(): Backend {
    if (this.config.runtime === "docker") return (this.config.llamaImage?.backend as Backend | undefined) ?? dockerBackend(this.hardware);
    const installed = this.config.llama?.backend ?? "";
    if (/cuda/.test(installed)) return "cuda";
    if (/vulkan/.test(installed)) return "vulkan";
    if (/macos-arm64/.test(installed)) return "metal";
    return installed ? "cpu" : pickBackend(this.hardware);
  }

  // The same for image models.
  private imageBackend(): Backend {
    if (this.config.runtime === "docker") return (this.config.sdImage?.backend as Backend | undefined) ?? sdImage(this.hardware).backend;
    const backend = this.config.sdcpp?.backend ?? sdBackend(this.hardware);
    return backend.startsWith("cuda") ? "cuda" : backend === "metal" ? "metal" : backend === "vulkan" ? "vulkan" : "cpu";
  }

  // The hardware to plan models against, with the cards their build reaches: with graphics memory set aside, that
  // less what running models take.
  private planned(): Hardware {
    const hardware = { ...this.hardware, backend: this.backend() };
    const budget = this.config.graphicsBudget;
    if (!budget) return hardware;
    const running = [...this.runs.values()].reduce((sum, r) =>
      sum + memoryNeed(r.settings.size, r.settings.info ? cacheBytes(hardware, r.settings.info, r.settings.context) : 0), 0);
    const most = cardsFor(hardware, hardware.backend).reduce((sum, g) => sum + (g.memory || Infinity), 0);
    return { ...hardware, aiMemory: Math.max(0, Math.min(budget, most) - running) };
  }

  // The hardware to start a model with: the budget, but never more than the cards have free now (other programs use it too).
  private launching(): Hardware {
    const planned = this.planned();
    if (planned.aiMemory === undefined) return planned;
    return { ...planned, aiMemory: Math.min(planned.aiMemory, graphicsMemory({ ...this.hardware, backend: planned.backend })) };
  }

  // The hardware image models are planned against: the cards that stable-diffusion.cpp reaches.
  private forImages(): Hardware {
    return forImageModels({ ...this.planned(), backend: this.imageBackend() });
  }

  private stopIdle(): void {
    if (this.away) return;
    const minutes = this.config.idleMinutes ?? defaultIdleMinutes;
    if (!minutes) return;
    for (const [id, run] of this.runs) {
      if (run.state !== "ready") continue;
      if (this.use.unusedFor(id, minutes * 60_000)) void this.stop(id);
    }
    // Its weights can take most of the memory: they go sooner when other programs need it.
    const sdMinutes = freemem() < lowMemory ? Math.min(0.5, minutes) : minutes;
    this.sd.stopUnused(sdMinutes * 60_000);
    if (this.audio.loaded && !this.audio.busy && Date.now() - this.audio.used > sdMinutes * 60_000) void this.audio.stop();
    if (this.segmenter.loaded && Date.now() - this.segmenter.used > minutes * 60_000) this.segmenter.unload();
  }

  // The running server for `id`, started first when it's installed but stopped (stopped when idle, say).
  async ensure(id: string): Promise<LlamaRun | null> {
    if (!this.config.models.some((m) => m.id === id)) return null;
    this.use.used(id);
    if (!this.ready(id)) await this.start(id);
    const run = this.runs.get(id);
    while (run?.state === "loading") await new Promise((done) => setTimeout(done, 300));
    if (run?.state === "failed") throw new Error(run.error ?? `${id} failed to start.`);
    return this.ready(id);
  }

  setMemory(change: { graphicsBudget?: number | null; idleMinutes?: number | null }): Promise<void> {
    // Recommendations were picked for the old amount.
    this.recommendations = null;
    return this.change((c) => {
      if (change.graphicsBudget !== undefined) {
        if (change.graphicsBudget && change.graphicsBudget > 0) c.graphicsBudget = Math.round(change.graphicsBudget);
        else delete c.graphicsBudget;
      }
      if (change.idleMinutes !== undefined) {
        c.idleMinutes = change.idleMinutes && change.idleMinutes > 0 ? Math.round(change.idleMinutes) : 0;
      }
    });
  }

  stopAll(): Promise<void> {
    const stopping = [...this.runs.keys()].map((id) => this.stop(id));
    stopping.push(this.stopSd(), this.audio.stop());
    this.segmenter.unload();
    return Promise.all(stopping).then(() => {});
  }

  // Runs models as programs here or in Docker containers; the running ones stop first.
  async setRuntime(kind: RuntimeKind): Promise<void> {
    if (kind === (this.config.runtime ?? "local")) return;
    await this.stopAll();
    await this.change((c) => {
      if (kind === "docker") c.runtime = "docker";
      else delete c.runtime;
    });
    this.recommendations = null;
    await this.connectRuntime();
  }

  settings(): AiNodeConfig {
    return this.config;
  }

  // Paired devices and the code come from the file first: the command line changes them while the AI Node runs.
  // One at a time, so two changes don't write over each other.
  change(edit: (config: AiNodeConfig) => void): Promise<void> {
    const next = this.saving.then(async () => {
      if (this.away) throw new Error(awayMessage);
      const stored = await readAiConfig(this.dir);
      this.config.devices = stored.devices;
      this.config.pairCode = stored.pairCode;
      edit(this.config);
      await writeAiConfig(this.dir, this.config);
    });
    this.saving = next.catch(() => {});
    return next;
  }

  async setSearch(on: boolean): Promise<void> {
    await this.sear.setOn(on);
    await this.pages.follow();
    if (!on) await this.engines.close();
  }

  // Whether the drive with this AI Node's data is disconnected: nothing runs or is written until it is back.
  away = false;
  setAway(away: boolean): void {
    this.away = away;
    if (!away) {
      this.sear.open();
      void this.pages.open();
      return;
    }
    void this.sear.stop();
    void this.pages.stop();
    for (const d of this.downloads.values()) d.stop.abort();
    this.install?.stop.abort();
    this.sdInstall?.stop.abort();
    void this.audio.close();
    void this.layers.stop();
    void this.stopAll();
  }

  // Stops everything it runs; containers are given a few seconds to go.
  async close(): Promise<void> {
    unwatchFile(join(this.dir, "ai-node.json"));
    if (this.idleTimer) clearInterval(this.idleTimer);
    for (const d of this.downloads.values()) d.stop.abort();
    this.install?.stop.abort();
    this.sdInstall?.stop.abort();
    const stopping = Promise.all([...[...this.runs.values()].map((run) => run.stop()), this.sd.stop(), this.audio.close(), this.layers.stop(), this.sear.stop(), this.pages.stop()])
      .then(() => this.engines.close());
    await Promise.race([stopping, new Promise((done) => setTimeout(done, 10_000))]);
  }

  // Stops image models nobody waits for, and text models nothing was asked of lately, for a model that needs the card.
  private async makeRoom(): Promise<void> {
    await this.sd.stopIdle();
    await Promise.all([...this.runs].filter(([id, run]) => run.state === "ready" && this.use.unusedFor(id, quietMs)).map(([id]) => this.stop(id)));
  }

  private llamaServer(): string | null {
    return this.config.llama?.server ?? this.found;
  }

  // Free memory and the programs holding it change all the time; read again while someone looks.
  private hardwareAt = 0;
  private refreshSoon(): void {
    if (Date.now() - this.hardwareAt < 10_000) return;
    this.hardwareAt = Date.now();
    void this.detect().then((hardware) => (this.hardware = hardware), () => {});
  }

  status(): Status {
    if (!this.away) this.refreshSoon();
    const docker = this.config.runtime === "docker";
    const image = (i: { image: string; build: string; backend: string } | undefined) => (i ? { build: i.build, backend: `${i.backend}, in Docker`, server: i.image } : null);
    const llama = docker ? image(this.config.llamaImage) : this.config.llama ?? (this.found ? { build: null, backend: null, server: this.found } : null);
    return {
      name: this.config.name,
      version: this.version,
      hardware: this.hardwareView(),
      llama,
      install: this.install && { text: this.install.text, done: this.install.done, total: this.install.total, error: this.install.error },
      downloads: [...this.downloads].map(([id, d]) => ({ id, text: d.text, done: d.done, total: d.total, error: d.error })),
      models: this.config.models.map((m) => {
        const run = this.runs.get(m.id);
        return {
          ...m,
          state: run?.state ?? "stopped",
          error: run?.error ?? null,
          // A running model's memory already counts as taken.
          fit: m.info && !run ? fitOf(this.planned(), m.size, cacheBytes(this.planned(), m.info, m.context)) : null,
          ...(this.imageModels.has(m.id) ? { imageModel: true } : {}),
          ...(run?.placement !== undefined ? { cards: run.placement?.devices.map((d) => d.name) ?? [] } : {}),
        };
      }),
      hasHfToken: !!this.config.hfToken,
      sdcpp: docker ? image(this.config.sdImage) : this.config.sdcpp ? { build: this.config.sdcpp.build, backend: this.config.sdcpp.backend } : null,
      sdInstall: this.sdInstall && { text: this.sdInstall.text, done: this.sdInstall.done, total: this.sdInstall.total, error: this.sdInstall.error },
      sdState: this.sd.state,
      sdError: this.sd.error,
      imageCards: { ...this.imageCards(), cards: this.sdGpus().flatMap((g) => (g.id && !g.off ? [{ id: g.id, name: this.cardNames([g.id])! }] : [])) },
      images: this.config.images.map((m) => (m.kind === "checkpoint" && severalFilesByRecipe(m.recipe ?? "")?.video ? { ...m, video: true as const } : { ...m, ...this.fp8Runs(m.id) })),
      hasCivitaiKey: !!this.config.civitaiKey,
      graphicsBudget: this.config.graphicsBudget ?? null,
      idleMinutes: this.config.idleMinutes ?? defaultIdleMinutes,
      runtime: {
        kind: docker ? "docker" : "local",
        engine: this.docker ? `${this.docker.engine.engine === "podman" ? "Podman" : "Docker"} ${this.docker.engine.version}`.trim() : null,
        problem: docker ? this.dockerProblem : null,
        backend: this.backend(),
        splitModes: splitModes(this.backend()),
        devices: this.devices,
        cardProblem: this.cardProblem,
      },
      search: this.sear.status(),
      pages: this.pages.status(),
      audio: this.audio.status(this.planned()),
      layers: this.layers.status(),
      programs: this.config.devices.flatMap(({ name, only, created }) => (only ? [{ name, only, created }] : [])),
    };
  }

  async refreshHardware(): Promise<HardwareView> {
    this.hardware = await this.detect();
    return this.hardwareView();
  }

  startInstall(): void {
    if (this.install && !this.install.error) return;
    const job = { text: "Looking for the newest llama.cpp", done: 0, total: null as number | null, error: null as string | null, stop: new AbortController() };
    this.install = job;
    const onProgress = (text: string, done: number, total: number | null) => Object.assign(job, { text, done, total });
    const installing = this.config.runtime === "docker"
      ? this.pullLlama(onProgress, job.stop.signal)
      : installLlama(this.dir, this.hardware, onProgress, job.stop.signal).then((llama) => this.change((c) => {
        c.llama = llama;
      }));
    void installing.then(() => {
      if (this.install === job) this.install = null;
    }, (e: Error) => {
      job.error = job.stop.signal.aborted ? "Stopped." : e.message;
    });
  }

  // Gets llama.cpp's image for this computer's cards: the newest made up to its stable version. The image it replaces
  // goes, unless a running model still uses it.
  private async pullLlama(onProgress: (text: string, done: number, total: number | null) => void, signal: AbortSignal): Promise<void> {
    const docker = this.needDocker();
    const backend = dockerBackend(this.hardware);
    const variant = llamaVariant(backend, this.hardware);
    const build = imageBuild(await registryTags(`${variant}-b`), variant, await stableBuild());
    if (!build) throw new Error(`llama.cpp has no ${variant} image.`);
    const image = `${llamaRepo}:${variant}-${build}`;
    await docker.pull(image, (done, total) => onProgress(`llama.cpp ${variant}-${build}`, done, total), signal);
    const old = this.config.llamaImage;
    await this.change((c) => {
      c.llamaImage = { image, build, backend };
    });
    if (old && old.image !== image) await docker.removeImage(old.image).catch(() => {});
  }

  private filesOf(repo: string): Promise<HfChoice[]> {
    const cached = this.fileLists.get(repo);
    if (cached && Date.now() - cached.at < summaryTtlMs) return cached.choices;
    const choices = repoChoices(repo, this.config.hfToken);
    choices.catch(() => this.fileLists.delete(repo));
    this.fileLists.set(repo, { at: Date.now(), choices });
    return choices;
  }

  private summarize(models: HfModel[]): Promise<ModelSummary[]> {
    for (const m of models) this.pipelines.set(m.id, m.pipeline);
    return inBatches(models, async (m) => ({
      ...m,
      best: bestChoice(this.planned(), await this.filesOf(m.id).catch((): HfChoice[] => [])),
      embeddings: isEmbedding(m.id, m.pipeline),
    }));
  }

  // The ways to download a Hugging Face repo's image model, the best here first; with why it doesn't run here instead
  // when it doesn't.
  private async hfImageChoices(repo: HfImageRepo) {
    const family = familyOfRepo(repo.id, repo.baseModels, repo.tags, repo.architecture);
    const several = family && "several" in family ? family.several : null;
    const one = family && "one" in family ? family.one : null;
    const files = family ? await repoFiles(repo.id, this.config.hfToken).catch((): { path: string; size: number }[] => []) : [];
    const choices = several?.main === "diffusion_model" || one ? (several?.video ? repoVideoChoices(files) : repoImageChoices(files, !!one)) : [];
    const helper = repo.tags.includes("controlnet") || /controlnet|ip-adapter|t2i-adapter/i.test(repo.id) ? "A ControlNet or adapter, not a model that makes pictures by itself."
      : null;
    const unsupported = helper ? helper
      : !family ? `${repo.baseModels[0] ?? "Its base"} models don't run on the AI Node yet.`
      : several?.main === "model" ? `${several.bases[0]} models come from Civitai.`
      : choices.length ? null
      : one && files.some((f) => /\/diffusion_pytorch_model[^/]*\.safetensors$/.test(f.path))
        ? "Only in diffusers' folders; it needs a checkpoint in one file (often on Civitai)."
        : unloadable;
    return { family: several ?? one, main: several ? several.main : "model" as const, choices, unsupported };
  }

  // The LoRAs in a Hugging Face repo, each with the family and version it is for.
  private async hfLoraChoices(repo: HfImageRepo) {
    const found = familyOfRepo(repo.id, repo.baseModels, repo.tags, repo.architecture);
    const files = found ? await repoFiles(repo.id, this.config.hfToken).catch((): { path: string; size: number }[] => []) : [];
    const choices = found ? repoLoraChoices(files).map((c) => ({ ...c, family: "several" in found ? loraFamily(found.several, c.path) : found.one })) : [];
    const unsupported = !found ? `LoRAs for ${repo.baseModels[0] ?? "its base"} don't run on the AI Node yet.` : choices.length ? null : "It has no LoRA in a safetensors file.";
    return { choices, unsupported };
  }

  private async loraFromHuggingFace(repo: HfImageRepo): Promise<ImageSummary> {
    const hardware = this.forImages();
    const { choices, unsupported } = await this.hfLoraChoices(repo);
    return {
      site: "huggingface", id: repo.id, name: repo.id, kind: "lora", creator: repo.id.split("/")[0] ?? null, downloads: repo.downloads,
      likes: repo.likes, image: null, page: `https://huggingface.co/${repo.id}`, license: repo.license,
      versions: unsupported ? [{ id: "", name: "", baseModel: repo.baseModels[0] ?? "", family: null, size: 0, download: 0, memory: 0, adult: false, unsupported, fit: null }]
        : choices.map((c) => ({ id: c.id, name: c.id.replace(/\.safetensors$/i, ""), baseModel: c.family.bases[0]!, family: c.family.family, size: c.size, adult: false,
          unsupported: null, ...imageNeeds(hardware, "lora", c.family.family, c.size) })),
    };
  }

  // The text encoders and VAEs on this AI Node already, by path.
  private async partsHere(): Promise<Set<string>> {
    const paths = [...new Set(severalFiles.flatMap((f) => partsFor(this.forImages(), f).map((p) => p.path)))];
    const here = await Promise.all(paths.map((path) => exists(join(this.folders.image, path))));
    return new Set(paths.filter((_, i) => here[i]));
  }

  private async fromHuggingFace(repo: HfImageRepo, have: Set<string>): Promise<ImageSummary> {
    const hardware = this.forImages();
    const { family, choices, unsupported } = await this.hfImageChoices(repo);
    const base = family?.bases[0] ?? repo.baseModels[0] ?? "";
    const versions = unsupported || !family
      ? [{ id: "", name: "", baseModel: base, family: null, size: 0, download: 0, memory: 0, adult: false, unsupported: unsupported ?? unloadable, fit: null }]
      : choices.map((c) => ({ id: c.id, name: c.id, baseModel: base, family: family.family, size: c.size, adult: false, unsupported: null,
        ...imageNeeds(hardware, "checkpoint", family.family, c.size, have) as { fit: Fit | null; memory: number; download: number } })).toSorted(byBest)
        // A video repo's variant that makes videos from text and frames comes before those for reference pictures.
        .toSorted((a, b) => (makesVideos(family.family) ? Number(/ref2v/i.test(a.name)) - Number(/ref2v/i.test(b.name)) : 0))
        .map((v, i) => (i === 0 && choices.length > 1 && v.fit !== "too-large" ? { ...v, best: true } : v));
    return {
      site: "huggingface", id: repo.id, name: repo.id, kind: "checkpoint", creator: repo.id.split("/")[0] ?? null, downloads: repo.downloads,
      likes: repo.likes, image: null, page: `https://huggingface.co/${repo.id}`, license: repo.license, ...videoOf(family?.family), versions,
    };
  }

  // `forModel`: only what goes with that installed image model, its family's on Civitai (popular ones without a query).
  async searchImages(query: string, kind: "checkpoint" | "lora" | "video" | null, adult: boolean, sites: ImageSite[], forModel?: string): Promise<ImageSummary[]> {
    const target = forModel ? this.config.images.find((m) => m.id === forModel) : undefined;
    if (forModel && !target) throw new Error(`There is no image model ${forModel}.`);
    const family = target ? (target.recipe && severalFilesByRecipe(target.recipe)?.family) || imageFamily(target.baseModel) : null;
    if (target && !family) throw new Error(`${target.name} has no family LoRAs could be found for.`);
    const baseModels = family ? basesOfFamily(family) : undefined;
    const hub = sites.includes("huggingface");
    // For a model, the LoRAs made for its own version of the family.
    const origin = target?.recipe ? severalFilesByRecipe(target.recipe)?.origins[0] : undefined;
    const checkpoints = (video: boolean) => searchImageRepos({ query, video }, this.config.hfToken).then((found) => found.filter((r) => !isLoraRepo(r)));
    const [civitai, huggingface, hubVideos, hubLoras] = await Promise.all([
      sites.includes("civitai") ? searchCivitai({ query, kind: kind === "video" ? "checkpoint" : kind, adult,
        baseModels: kind === "video" ? severalFiles.flatMap((f) => (f.video ? f.bases : [])) : baseModels }, this.config.civitaiKey) : [],
      hub && (!kind || kind === "checkpoint") && !family ? checkpoints(false) : [],
      hub && (!kind || kind === "video") && !family ? checkpoints(true) : [],
      hub && (!kind || kind === "lora") && (!target || origin) ? searchLoraRepos({ query, origin }, this.config.hfToken) : [],
    ]);
    const parts = await this.partsHere();
    const hf = await Promise.all([...huggingface, ...hubVideos].map((r) => this.fromHuggingFace(r, parts)));
    // Those that run here first, each site's in its own order.
    const runs = (m: ImageSummary) => Number(m.versions.some((v) => !v.unsupported));
    const have = await this.partsHere();
    const loras = await Promise.all(hubLoras.map((r) => this.loraFromHuggingFace(r)));
    const found = [...civitai.map((m) => fromCivitai(this.forImages(), m, have)), ...hf, ...loras];
    // A Civitai model has versions for other bases too: only those for the family's bases stay.
    const fitting = baseModels
      ? found.map((m) => ({ ...m, versions: m.versions.filter((v) => baseModels.includes(v.baseModel)) })).filter((m) => m.versions.length)
      : found;
    return fitting.toSorted((a, b) => runs(b) - runs(a));
  }

  // The most downloaded GGUFs of each family of several files on Hugging Face, those that run here.
  private async recommendedFromHuggingFace(): Promise<ImageSummary[]> {
    const origins = [...new Set(severalFiles.filter((f) => f.main === "diffusion_model" && f.origins.length).map((f) => f.origins[0]!))];
    const found = await Promise.all(origins.map((baseModel) => searchImageRepos({ baseModel, limit: 1, video: severalFiles.some((f) => f.video && f.origins.includes(baseModel)) }, this.config.hfToken).catch((): HfImageRepo[] => [])));
    const have = await this.partsHere();
    const summaries = await Promise.all(found.flat().map((r) => this.fromHuggingFace(r, have)));
    return summaries.filter((m) => m.versions[0]?.fit && m.versions[0].fit !== "too-large")
      .toSorted((a, b) => fitRank[a.versions[0]!.fit!] - fitRank[b.versions[0]!.fit!] || b.downloads - a.downloads);
  }

  // Popular checkpoints of each family that runs here, those that fit on the graphics card first, then popular LoRAs
  // for them. Asked again every few hours.
  async recommendedImages(adult: boolean, sites: ImageSite[]): Promise<ImageSummary[]> {
    const [civitai, huggingface] = await Promise.all([
      sites.includes("civitai") ? this.recommendedFromCivitai(adult) : { models: [], loras: [] },
      sites.includes("huggingface") ? this.hfImageRecommendations() : [],
    ]);
    return [...civitai.models, ...huggingface, ...civitai.loras];
  }

  private hfImageRecommendations(): Promise<ImageSummary[]> {
    const cached = this.hfImageRecommended;
    if (cached && Date.now() - cached.at < summaryTtlMs) return cached.list;
    const list = this.recommendedFromHuggingFace();
    list.catch(() => (this.hfImageRecommended = null));
    this.hfImageRecommended = { at: Date.now(), list };
    return list;
  }

  private recommendedFromCivitai(adult: boolean): Promise<{ models: ImageSummary[]; loras: ImageSummary[] }> {
    const cached = this.imageRecommendations.get(adult);
    if (cached && Date.now() - cached.at < summaryTtlMs) return cached.list;
    const list = (async () => {
      const ask = (kind: "checkpoint" | "lora", baseModels: string[]) =>
        searchCivitai({ kind, adult, baseModels, limit: 12 }, this.config.civitaiKey).catch((): CivitaiSummary[] => []);
      const [checkpoints, loras] = await Promise.all([
        Promise.all(recommendedBases.map((bases) => ask("checkpoint", bases))),
        Promise.all(recommendedBases.map((bases) => ask("lora", bases))),
      ]);
      const hardware = this.forImages();
      const runs = (m: ImageSummary) => m.versions.some((v) => v.fit && v.fit !== "too-large");
      const onCard = (m: ImageSummary) => m.versions.some((v) => v.fit === "gpu");
      const have = await this.partsHere();
      const fitting = checkpoints.flat().map((m) => fromCivitai(hardware, m, have)).filter(runs).toSorted((a, b) => Number(onCard(b)) - Number(onCard(a)));
      const loraList = loras.flat().map((m) => fromCivitai(hardware, m, have)).filter((m) => m.versions.some((v) => v.fit));
      return { models: fitting.slice(0, 10), loras: loraList.toSorted((a, b) => b.downloads - a.downloads).slice(0, 8) };
    })();
    list.catch(() => this.imageRecommendations.delete(adult));
    this.imageRecommendations.set(adult, { at: Date.now(), list });
    return list;
  }

  async search(query: string): Promise<ModelSummary[]> {
    return this.summarize(await searchModels(query, this.config.hfToken));
  }

  // Popular models from known publishers that run well here: those that fit on the graphics card first, and an
  // embedding model or two. Asked again every few hours.
  recommended(): Promise<ModelSummary[]> {
    if (this.recommendations && Date.now() - this.recommendations.at < summaryTtlMs) return this.recommendations.list;
    const list = (async () => {
      const lists = await Promise.all(publishers.map((author) => searchModels("", this.config.hfToken, author, 20).catch((): HfModel[] => [])));
      const seen = new Set<string>();
      // Conversions are named "...-GGUF"; that leaves out a publisher's other repos.
      const candidates = lists.flat().filter((m) => {
        if (!/gguf$/i.test(m.id)) return false;
        const family = familyOf(m.id);
        if (seen.has(family)) return false;
        seen.add(family);
        return true;
      }).toSorted((a, b) => b.downloads - a.downloads).slice(0, 40);
      const summaries = (await this.summarize(candidates)).filter((m) => m.best && m.best.fit !== "too-large");
      const chat = summaries.filter((m) => !m.embeddings);
      // Of those that fit on the card the largest, which answer best; then popular ones that run partly on the CPU.
      const onCard = chat.filter((m) => m.best!.fit === "gpu").toSorted((a, b) => b.best!.size - a.best!.size);
      const partly = chat.filter((m) => m.best!.fit === "partly");
      const picked = [...onCard.slice(0, recommendedCount - partlyCount), ...partly.slice(0, partlyCount)];
      return [...picked, ...summaries.filter((m) => m.embeddings).slice(0, 2)];
    })();
    list.catch(() => (this.recommendations = null));
    this.recommendations = { at: Date.now(), list };
    return list;
  }

  // Removes the llama.cpp this AI Node installed (one found on the PATH stays), or its image in Docker, stopping the
  // models it runs.
  async removeLlama(): Promise<void> {
    if (this.config.runtime === "docker") {
      const image = this.config.llamaImage;
      if (!image) return;
      await Promise.all([...this.runs.keys()].map((id) => this.stop(id)));
      await this.change((c) => {
        delete c.llamaImage;
      });
      await this.needDocker().removeImage(image.image);
      return;
    }
    const llama = this.config.llama;
    if (!llama) return;
    await Promise.all([...this.runs.keys()].map((id) => this.stop(id)));
    const folder = join(this.dir, "llama.cpp", `${llama.build}-${llama.backend}`);
    await this.change((c) => {
      delete c.llama;
    });
    await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }

  // A model's size and layout are the same in every quantization, so one file's description serves all.
  private remoteInfo(repo: string, file: string): Promise<GgufInfo | null> {
    let known = this.infos.get(repo);
    if (!known) {
      known = remoteGgufInfo(repo, file, this.config.hfToken).catch(() => null);
      this.infos.set(repo, known);
    }
    return known;
  }

  async choices(repo: string): Promise<{ choices: ChoiceView[]; gated: boolean; license: string | null }> {
    const found = await modelChoices(repo, this.config.hfToken);
    const info = found.choices.length ? await this.remoteInfo(repo, found.choices[0].files[0]) : null;
    return {
      gated: found.gated,
      license: found.license,
      choices: found.choices.map((c) => {
        const context = defaultContext(this.planned(), c.size, info);
        return {
          quant: c.quant,
          size: c.size,
          context,
          fit: info ? fitOf(this.planned(), c.size, cacheBytes(this.planned(), info, context)) : fitOf(this.planned(), c.size, 0),
          installed: this.config.models.some((m) => m.repo === repo && m.quant === c.quant),
        };
      }),
    };
  }

  // Downloads a quantization of a model, with its vision projector and sampling defaults, and adds it.
  async startDownload(repo: string, quant: string): Promise<string> {
    const found = await modelChoices(repo, this.config.hfToken);
    if (isImageArchitecture(found.architecture)) throw new Error(`${repo} is an image model: search for it under the image models.`);
    const choice = found.choices.find((c) => c.quant === quant);
    if (!choice) throw new Error(`${repo} has no ${quant}.`);
    const id = modelId(repo, quant, [...this.config.models.map((m) => m.id), ...this.downloads.keys()]);
    const job = { text: `${repo} ${quant}`, done: 0, total: choice.size as number | null, error: null as string | null, stop: new AbortController() };
    this.downloads.set(id, job);
    const modelsDir = this.folders.text;
    const paths = [...choice.files, ...(choice.mmproj ? [choice.mmproj] : [])];
    void (async () => {
      let before = 0;
      for (const path of paths) {
        const target = join(modelsDir, repo, path);
        await download(fileUrl(repo, path), target, (done) => {
          job.done = before + done;
        }, job.stop.signal, this.config.hfToken);
        before = job.done;
      }
      const info = await this.remoteInfo(repo, choice.files[0]);
      const sampling = await samplingDefaults([repo, found.baseModel], this.config.hfToken);
      const pipeline = this.pipelines.get(repo) ?? null;
      const model: InstalledModel = {
        id, repo, quant,
        files: choice.files.map((f) => relative(modelsDir, join(modelsDir, repo, f))),
        mmproj: choice.mmproj ? relative(modelsDir, join(modelsDir, repo, choice.mmproj)) : null,
        size: choice.size,
        context: defaultContext(this.planned(), choice.size, info),
        embeddings: isEmbedding(repo, pipeline),
        sampling, info, license: found.license, autostart: false,
      };
      await this.change((c) => {
        c.models.push(model);
      });
      this.downloads.delete(id);
    })().catch((e: Error) => {
      job.error = job.stop.signal.aborted ? "Stopped." : e.message;
    });
    return id;
  }

  // Stops a download, or forgets a failed one; the part downloaded stays to carry on from.
  dropDownload(id: string): void {
    const job = this.downloads.get(id);
    job?.stop.abort();
    this.downloads.delete(id);
  }

  private model(id: string): InstalledModel {
    const model = this.config.models.find((m) => m.id === id);
    if (!model) throw new Error(`There is no model ${id}.`);
    return model;
  }

  // Starts a model's server on the cards its build reaches (docs/ai.md, Several graphics cards). Two requests for a
  // model that is starting wait for the same start.
  start(id: string): Promise<void> {
    const running = this.starting.get(id);
    if (running) return running;
    const starting = this.launch(id).finally(() => this.starting.delete(id));
    this.starting.set(id, starting);
    return starting;
  }

  private async launch(id: string): Promise<void> {
    const model = this.model(id);
    const current = this.runs.get(id);
    if (current && current.state !== "failed") return;
    await current?.stop();
    // One started by hand or with the AI Node counts as used too, or it would stop again at once.
    this.use.used(id);
    const docker = this.config.runtime === "docker";
    const binary = docker ? null : this.llamaServer();
    if (docker && !this.config.llamaImage) throw new Error("Get llama.cpp's image first.");
    if (!docker && !binary) throw new Error("Install llama.cpp first.");
    // Layers go to the cards by what's free now, not when the AI Node started.
    this.hardware = await this.detect();
    const hardware = this.launching();
    const settings = (path: (file: string) => string): RunSettings => ({
      id, files: model.files.map(path), mmproj: model.mmproj ? path(model.mmproj) : null, context: model.context, embeddings: model.embeddings,
      sampling: samplingFor([model.sampling, model.info?.sampling], model.repo, model.info?.name), info: model.info, size: model.size,
    });
    const access = cardAccess(cardsFor(hardware, hardware.backend!), hardware.backend!);
    const plan = (name: string, cmd: string[], port: number | null): ContainerPlan => ({
      name, image: this.config.llamaImage!.image, cmd, env: access.env, labels: { [ownLabel]: this.tag }, mounts: [[this.folders.text, modelsInside]],
      nvidia: access.nvidia, devices: access.devices, port, containerPort: portInside,
    });
    const listed = docker
      ? await this.needDocker().runToEnd(plan(containerName(this.tag, `${id}-cards`), ["--list-devices"], null))
      : await runToEnd(binary!, ["--list-devices"]);
    const placement = this.place(listed, model, hardware);
    const port = await freePort();
    let server: Launched;
    if (docker) {
      const args = serverArgs(settings(insidePath), hardware, { host: "0.0.0.0", port: portInside, placement });
      server = await this.needDocker().launch(plan(containerName(this.tag, id), args, port));
    } else {
      const args = serverArgs(settings((f) => join(this.folders.text, f)), hardware, { host: "127.0.0.1", port, placement });
      server = launchProcess(binary!, args, port);
    }
    this.runs.set(id, new LlamaRun(server, settings((f) => f), placement, () => {}));
  }

  // Where a model goes on the cards llama.cpp listed (`--list-devices` output): undefined when this build can't list
  // them, so llama.cpp places it itself.
  private place(listed: string, model: InstalledModel, hardware: Hardware): Placement | null | undefined {
    if (!/Available devices/.test(listed)) return undefined;
    const seen = parseDevices(listed);
    // A container is given only the cards that are on.
    const gpus = this.config.runtime === "docker" ? cardsFor(hardware, hardware.backend!) : reachedBy(hardware, hardware.backend!);
    const cards = matchCards(seen, gpus);
    const devices = seen.filter((_, i) => !cards[i]?.off);
    this.devices = devices;
    const reached = cardsFor(hardware, hardware.backend!).length;
    this.cardProblem = reached && !seen.length
      ? hardware.backend === "cuda" || cardsFor(hardware, "vulkan").some((g) => g.vendor === "nvidia")
        ? "llama.cpp sees none of the graphics cards, so models run on the processor. In Docker, NVIDIA cards need the NVIDIA Container Toolkit."
        : "llama.cpp sees none of the graphics cards, so models run on the processor."
      : null;
    const mode = model.splitMode === "row" && splitModes(hardware.backend!).includes("row") ? "row" : "layer";
    const cache = model.info ? cacheBytes(hardware, model.info, model.context) : 0;
    const placement = placeModel(devices, { fileBytes: model.size, cacheBytes: cache, layers: model.info?.layers ?? 0 },
      { budget: hardware.aiMemory ?? null, mode });
    this.runCards.set(model.id, (placement?.devices ?? []).map((d) => cards[seen.indexOf(d)]?.id ?? ""));
    return placement;
  }

  stop(id: string): Promise<void> {
    const run = this.runs.get(id);
    this.runs.delete(id);
    this.use.forget(id);
    return run?.stop() ?? Promise.resolve();
  }

  async update(id: string, change: { context?: number; autostart?: boolean; splitMode?: SplitMode }): Promise<void> {
    const model = this.model(id);
    await this.change(() => {
      if (change.context !== undefined) model.context = Math.max(512, Math.min(1_048_576, Math.round(change.context)));
      if (change.autostart !== undefined) model.autostart = change.autostart;
      if (change.splitMode === "row") model.splitMode = "row";
      else if (change.splitMode === "layer") delete model.splitMode;
    });
  }

  async remove(id: string): Promise<void> {
    const model = this.model(id);
    await this.stop(id);
    await this.change((c) => {
      c.models = c.models.filter((m) => m.id !== id);
    });
    // Files another installed model still uses (a shared vision projector) stay.
    const used = new Set(this.config.models.flatMap((m) => [...m.files, ...(m.mmproj ? [m.mmproj] : [])]));
    for (const f of [...model.files, ...(model.mmproj ? [model.mmproj] : [])])
      if (!used.has(f)) await rm(join(this.folders.text, f), { force: true });
  }

  // Makes a text model whose file is an image model's an image model: its file moves, and what its family needs beside
  // it is downloaded.
  async moveToImages(id: string): Promise<void> {
    const model = this.model(id);
    const inRepo = (model.files[0] ?? "").split(/[\\/]/).join("/").slice(model.repo.length + 1);
    const { choices, unsupported } = await this.hfImageChoices(await imageRepo(model.repo, this.config.hfToken));
    const choice = choices.find((c) => c.path === inRepo);
    if (unsupported || !choice) throw new Error(unsupported ?? `${id} isn't a whole image model. Remove it, and look for the model under the image models.`);
    await this.stop(id);
    const from = join(this.folders.text, model.files[0]!);
    const to = join(this.folders.image, "diffusion_models", model.repo.replace("/", "--"), basename(from));
    await mkdir(dirname(to), { recursive: true });
    await rename(from, to);
    try {
      await this.startHfImageDownload(model.repo, choice.id);
    } catch (e) {
      await rename(to, from);
      throw e;
    }
    this.imageModels.delete(id);
    await this.change((c) => {
      c.models = c.models.filter((m) => m.id !== id);
    });
  }

  // The server a request for `model` goes to.
  ready(model: string): LlamaRun | null {
    const run = this.runs.get(model);
    return run?.state === "ready" ? run : null;
  }

  readyRuns(): LlamaRun[] {
    return [...this.runs.values()].filter((r) => r.state === "ready");
  }

  // Image models (docs/ai.md, Image models).

  startSdInstall(): void {
    if (this.sdInstall && !this.sdInstall.error) return;
    const job = { text: "Looking for the newest stable-diffusion.cpp", done: 0, total: null as number | null, error: null as string | null, stop: new AbortController() };
    this.sdInstall = job;
    if (this.config.runtime === "docker") {
      void this.pullSd((text, done, total) => Object.assign(job, { text, done, total }), job.stop.signal).then(() => {
        if (this.sdInstall === job) this.sdInstall = null;
      }, (e: Error) => {
        job.error = job.stop.signal.aborted ? "Stopped." : e.message;
      });
      return;
    }
    void installSd(this.dir, this.hardware, (text, done, total) => Object.assign(job, { text, done, total }), job.stop.signal, this.config.sdcpp ?? null)
      .then(async (sdcpp) => {
        await this.stopSd();
        const old = this.config.sdcpp;
        await this.change((c) => {
          c.sdcpp = sdcpp;
        });
        if (old && `${old.build}-${old.backend}` !== `${sdcpp.build}-${sdcpp.backend}`)
          await rm(join(this.dir, "sd.cpp", `${old.build}-${old.backend}`), { recursive: true, force: true });
        if (this.sdInstall === job) this.sdInstall = null;
      }, (e: Error) => {
        job.error = e.message;
      });
  }

  // Gets stable-diffusion.cpp's image for this computer's cards. Its images follow its main branch, so the build is the
  // image's own id.
  private async pullSd(onProgress: (text: string, done: number, total: number | null) => void, signal: AbortSignal): Promise<void> {
    const docker = this.needDocker();
    const { backend, image } = sdImage(this.hardware);
    await docker.pull(image, (done, total) => onProgress(`stable-diffusion.cpp ${image.split(":").pop()}`, done, total), signal);
    const id = await docker.imageId(image);
    await this.stopSd();
    await this.change((c) => {
      c.sdImage = { image, build: (id ?? "").replace(/^sha256:/, "").slice(0, 12), backend };
    });
  }

  async removeSd(): Promise<void> {
    if (this.config.runtime === "docker") {
      const image = this.config.sdImage;
      if (!image) return;
      await this.stopSd();
      await this.change((c) => {
        delete c.sdImage;
      });
      await this.needDocker().removeImage(image.image);
      return;
    }
    const sdcpp = this.config.sdcpp;
    if (!sdcpp) return;
    await this.stopSd();
    await this.change((c) => {
      delete c.sdcpp;
    });
    await rm(join(this.dir, "sd.cpp", `${sdcpp.build}-${sdcpp.backend}`), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }

  stopSd(): Promise<void> {
    return this.sd.stop();
  }

  private imageCards(): CardChoice {
    return { mode: "jobs", ...this.config.imageCards };
  }

  // `first`: a card's id, or null for whichever has the most free memory.
  async setImageCards({ mode, first }: { mode?: CardMode; first?: string | null }): Promise<void> {
    if (first && !this.hardware.gpus.some((g) => g.id === first)) throw new Error("There is no such graphics card.");
    await this.change((c) => {
      c.imageCards = { ...c.imageCards, ...(mode && { mode }), ...(first !== undefined && { first: first ?? undefined }) };
    });
    this.sd.cardsChanged();
  }

  // The cards by the names people know them by, twins numbered.
  cardNames(ids: string[]): string | undefined {
    const names = ids.flatMap((id) => {
      const gpu = this.hardware.gpus.find((g) => g.id === id);
      if (!gpu) return [];
      const twins = this.hardware.gpus.filter((g) => g.name === gpu.name);
      return [twins.length > 1 ? `${gpu.name} (${twins.indexOf(gpu) + 1})` : gpu.name];
    });
    return names.join(" + ") || undefined;
  }

  // The cards a running text model is on.
  textCards = (id: string) => this.cardNames(this.runCards.get(id) ?? []);

  private sdGpus(): Gpu[] {
    return this.config.runtime === "docker" ? cardsFor(this.hardware, this.imageBackend()) : reachedBy(this.hardware, this.imageBackend());
  }

  // The bytes a model's files take on the cards.
  private async imageNeed(model: ImageModel): Promise<ImageNeed> {
    const fp8 = await isFp8File(join(this.folders.image, model.file)).catch(() => false);
    const need: ImageNeed = { ...(fp8 ? { fp8: model.size } : {}), text: 0, picture: model.size, work: imageWork[severalFilesByRecipe(model.recipe ?? "")?.family ?? ""] ?? 2 * gib };
    for (const path of Object.values(model.parts ?? {})) {
      const size = (await stat(join(this.folders.image, path)).catch(() => null))?.size ?? 0;
      if (path.startsWith("text_encoders/")) need.text += size;
      else need.picture += size;
    }
    return need;
  }

  private async launchSd(name: string, place: Place): Promise<SdRun> {
    const port = await freePort();
    this.hardware = await this.detect();
    if (this.config.runtime !== "docker") {
      const binary = this.config.sdcpp?.server;
      if (!binary) throw new Error("Install stable-diffusion.cpp first.");
      const { backend, wide } = place(await runToEnd(binary, ["--list-devices"]), this.sdGpus());
      return new SdRun(launchProcess(binary, sdArgs("127.0.0.1", port, this.folders.image, backend, weightRam(freemem()), wide), port, { cwd: dirname(binary) }), this.folders.image, () => {});
    }
    const image = this.config.sdImage;
    if (!image) throw new Error("Get stable-diffusion.cpp's image first.");
    const access = cardAccess(this.sdGpus(), image.backend as Backend);
    const plan = (container: string, cmd: string[], published: number | null): ContainerPlan => ({
      name: containerName(this.tag, container), image: image.image, entrypoint: ["/sd-server"], cmd, env: access.env, labels: { [ownLabel]: this.tag },
      mounts: [[this.folders.image, modelsInside]], nvidia: access.nvidia, devices: access.devices, port: published, containerPort: portInside,
    });
    const { backend, wide } = place(await this.needDocker().runToEnd(plan(`${name}-cards`, ["--list-devices"], null)), this.sdGpus());
    const server = await this.needDocker().launch(plan(name, sdArgs("0.0.0.0", portInside, modelsInside, backend, weightRam(freemem()), wide), port));
    return new SdRun(server, modelsInside, () => {});
  }

  setCivitaiKey(key: string): Promise<void> {
    return this.change((c) => {
      if (key.trim()) c.civitaiKey = key.trim();
      else delete c.civitaiKey;
    });
  }

  // Downloads a checkpoint or LoRA from Civitai and adds it, with the files a model of several files needs.
  async startImageDownload(named: { versionId: number } | { modelId: number }): Promise<string> {
    const versionId = "versionId" in named ? named.versionId : await newestVersionId(named.modelId, this.config.civitaiKey);
    const version = await civitaiVersion(versionId, this.config.civitaiKey);
    if (this.config.images.some((m) => m.source.site === "civitai" && m.source.versionId === versionId)) throw new Error(`${version.modelName} ${version.name} is here already.`);
    if (!version.kind) throw new Error(`${version.modelName} is not a checkpoint or a LoRA.`);
    const fullName = `${version.modelName} ${version.name}`;
    const picture = version.image ? await pictureOf(version.image) : null;
    const recipe = version.kind === "checkpoint" ? recipeOf(version.baseModel, fullName) : null;
    if (version.kind === "checkpoint" ? !recipe : !imageFamily(version.baseModel))
      throw new Error(`${version.baseModel} models don't run here yet.`);
    if (!version.file) throw new Error(`${version.modelName} ${version.name} has no file stable-diffusion.cpp can load.`);
    const file = version.file;
    const several = version.kind === "checkpoint" ? severalFilesOf(version.baseModel, fullName) : null;
    const folder = version.kind === "lora" ? "loras" : several?.main === "diffusion_model" ? "diffusion_models" : "checkpoints";
    const name = `${version.modelName} ${version.name}`;
    return this.downloadImage(imageId(version.modelName, version.name, this.takenIds()), name,
      { url: downloadUrl(file, this.config.civitaiKey), path: `${folder}/${versionId}-${file.name.replace(/[^\w.-]+/g, "_")}`, size: file.size, sha256: file.sha256,
        refused: "Civitai refused: this model needs a Civitai key." },
      several,
      (path, parts) => ({
        id: "", kind: version.kind!, name, baseModel: version.baseModel, recipe, file: path, ...(parts ? { parts } : {}),
        size: file.size, trainedWords: version.trainedWords, adult: version.adult, commercialUse: version.commercialUse,
        source: { site: "civitai", modelId: version.modelId, versionId }, ...(picture ? { picture } : {}),
      }));
  }

  // Downloads a checkpoint or GGUF from a Hugging Face repo of image models, with the files its family needs.
  async startHfImageDownload(repo: string, choiceId: string): Promise<string> {
    if (this.config.images.some((m) => m.source.site === "huggingface" && m.source.repo === repo && m.source.choice === choiceId))
      throw new Error(`${repo} ${choiceId} is here already.`);
    const info = await imageRepo(repo, this.config.hfToken);
    if (isLoraRepo(info)) return this.startHfLoraDownload(info, choiceId);
    const { family, main, choices, unsupported } = await this.hfImageChoices(info);
    if (!family || unsupported) throw new Error(unsupported ?? `${repo} doesn't run here yet.`);
    const choice = choices.find((c) => c.id === choiceId);
    if (!choice) throw new Error(`${repo} has no ${choiceId}.`);
    // A repo can hold its family's variants side by side (Turbo, Base): the file's name says which.
    const several = "parts" in family ? variantNamed(family, family.video ? `${repo}/${choice.path}` : choice.path) : null;
    const recipe = several?.recipe ?? family.recipe;
    const name = `${repo.split("/").pop()!.replace(/-GGUF$/i, "")} ${choiceId.replace(/\.(safetensors|gguf)$/i, "")}`;
    const folder = main === "diffusion_model" ? "diffusion_models" : "checkpoints";
    return this.downloadImage(imageId(name, "", this.takenIds()), name,
      { url: fileUrl(repo, choice.path), path: `${folder}/${repo.replace("/", "--")}/${choice.path.split("/").pop()}`, size: choice.size, sha256: null, token: this.config.hfToken },
      several,
      (file, parts) => ({
        id: "", kind: "checkpoint", name, baseModel: (several ?? family).bases[0] ?? family.bases[0]!, recipe, file, ...(parts ? { parts } : {}), size: choice.size,
        trainedWords: [], adult: false, commercialUse: [], license: info.license, source: { site: "huggingface", repo, choice: choiceId },
      }));
  }

  private async startHfLoraDownload(repo: HfImageRepo, choiceId: string): Promise<string> {
    const { choices, unsupported } = await this.hfLoraChoices(repo);
    const choice = choices.find((c) => c.id === choiceId);
    if (!choice) throw new Error(unsupported ?? `${repo.id} has no ${choiceId}.`);
    const file = choice.path.split("/").pop()!;
    const name = file.replace(/\.safetensors$/i, "");
    return this.downloadImage(imageId(name, "", this.takenIds()), name,
      { url: fileUrl(repo.id, choice.path), path: `loras/${repo.id.replace("/", "--")}-${file}`, size: choice.size, sha256: null, token: this.config.hfToken },
      null,
      (path) => ({
        id: "", kind: "lora", name, baseModel: choice.family.bases[0]!, recipe: null, madeFor: choice.family.recipe, file: path, size: choice.size, trainedWords: [],
        adult: false, commercialUse: [], license: repo.license, source: { site: "huggingface", repo: repo.id, choice: choiceId },
      }));
  }

  private takenIds(): string[] {
    return [...this.config.images.map((m) => m.id), ...this.downloads.keys()];
  }

  // Downloads a model's file and the parts of its family not here yet, shown as one download, then adds it.
  private downloadImage(id: string, text: string,
    main: { url: string; path: string; size: number; sha256: string | null; token?: string | null; refused?: string },
    several: SeveralFiles | null, make: (path: string, parts: Record<string, string> | null) => ImageModel): string {
    const parts = several ? partsFor(this.forImages(), several) : [];
    const job = { text, done: 0, total: main.size as number | null, error: null as string | null, stop: new AbortController() };
    this.downloads.set(id, job);
    void (async () => {
      const missing = [];
      for (const part of parts) if (!await exists(join(this.folders.image, part.path))) missing.push(part);
      job.total = main.size + missing.reduce((sum, p) => sum + p.file.size, 0);
      let before = 0;
      const target = join(this.folders.image, main.path);
      if ((await stat(target).catch(() => null))?.size !== main.size)
        await download(main.url, target, (done) => (job.done = before + done), job.stop.signal, main.token, main.refused);
      before = job.done = main.size;
      if (main.sha256) {
        job.text = `Checking ${text}`;
        if (await sha256Of(target) !== main.sha256) {
          await rm(target, { force: true });
          throw new Error("The downloaded file is damaged. Try again.");
        }
      }
      if (!main.path.startsWith("loras/") && await isLoraFile(target)) {
        const lora = await this.toLoras(main.path);
        await this.change((c) => {
          c.images.push({ ...asLora(make(lora, null), lora), id });
        });
        this.downloads.delete(id);
        return;
      }
      if (main.path.startsWith("loras/") && !await hasLora(target)) {
        await rm(target, { force: true });
        throw new Error(`${basename(target)} isn't a LoRA stable-diffusion.cpp can load.`);
      }
      for (const part of missing) {
        job.text = `${text}: ${part.file.file.split("/").pop()}`;
        await this.fetchPart(part.path, part.file, (done) => (job.done = before + done), job.stop.signal);
        before += part.file.size;
      }
      const model = { ...make(main.path, parts.length ? Object.fromEntries(parts.map((p) => [p.slot, p.path])) : null), id };
      await this.change((c) => {
        c.images.push(model);
      });
      await this.noteFp8(model);
      this.downloads.delete(id);
    })().catch((e: Error) => {
      job.error = job.stop.signal.aborted ? "Stopped." : e.message;
    });
    return id;
  }

  // A text encoder or VAE, checked against its SHA-256; models that need the same one wait for one download.
  private fetchPart(path: string, file: PartFile, onBytes: (done: number) => void, signal: AbortSignal): Promise<void> {
    const running = this.partDownloads.get(path);
    if (running) return running;
    const target = join(this.folders.image, path);
    const part = `${target}.download`;
    const fetching = (async () => {
      await download(fileUrl(file.repo, file.file), part, onBytes, signal, this.config.hfToken);
      if (await sha256Of(part) !== file.sha256) {
        await rm(part, { force: true });
        throw new Error(`${file.file} is damaged. Try again.`);
      }
      await rename(part, target);
    })().finally(() => this.partDownloads.delete(path));
    this.partDownloads.set(path, fetching);
    return fetching;
  }

  // A picture for an image model: a data URL of a small JPEG, PNG or WebP.
  async setImagePicture(id: string, picture: string): Promise<void> {
    if (!this.config.images.some((m) => m.id === id)) throw new Error(`There is no image model ${id}.`);
    await this.change((c) => {
      c.images = c.images.map((m) => (m.id === id ? { ...m, picture } : m));
    });
  }

  async removeImage(id: string): Promise<void> {
    const model = this.config.images.find((m) => m.id === id);
    if (!model) throw new Error(`There is no image model ${id}.`);
    await this.change((c) => {
      c.images = c.images.filter((m) => m.id !== id);
    });
    await rm(join(this.folders.image, model.file), { force: true });
    // Its text encoders and VAE go too, unless another model uses them.
    const used = new Set(this.config.images.flatMap((m) => Object.values(m.parts ?? {})));
    for (const path of Object.values(model.parts ?? {})) if (!used.has(path)) await rm(join(this.folders.image, path), { force: true });
  }

  // A checkpoint and the LoRAs to run with it, checked to be here and of one family. `sampling`: the steps and CFG of a
  // speed-up, added as a LoRA or merged into the model, which the recipe knows nothing of.
  private picked(modelId: string, loras: { model: string; weight: number }[]) {
    const checkpoint = this.config.images.find((m) => m.id === modelId && m.kind === "checkpoint");
    if (!checkpoint?.recipe) throw new Error(`There is no image model ${modelId} on this AI Node.`);
    const family = imageFamily(checkpoint.baseModel);
    const files = loras.map(({ model, weight }) => {
      const lora = this.config.images.find((m) => m.id === model && m.kind === "lora");
      if (!lora) throw new Error(`There is no LoRA ${model} on this AI Node.`);
      if (imageFamily(lora.baseModel) !== family) throw new Error(`${lora.name} is made for ${lora.baseModel}, not ${checkpoint.baseModel}.`);
      return { name: lora.name, file: lora.file, weight };
    });
    const several = severalFilesByRecipe(checkpoint.recipe);
    return {
      checkpoint, several, files,
      // sd-server names LoRAs by their path inside its loras folder.
      loras: files.map((l): SdLora => ({ path: l.file.replace(/^loras\//, ""), weight: l.weight })),
      model: { recipe: checkpoint.recipe, files: { [several?.main ?? "model"]: checkpoint.file, ...checkpoint.parts }, edit: several?.edit },
      sampling: files.map((l) => speedUpOf(l.name)).find(Boolean) ?? speedUpOf(checkpoint.name),
    };
  }

  // Runs a job of `checkpoint` on an sd-server, started where the model fits best.
  private async withSd<T>(checkpoint: ImageModel, signal: AbortSignal, onProgress: ((progress: JobProgress) => void) | undefined,
    work: (run: SdRun, backend: string | null) => Promise<T>, pictures = 1): Promise<T> {
    return this.sd.use({ need: await this.imageNeed(checkpoint), model: checkpoint.id, pictures, signal, onProgress }, (run, { backend, cards }) => {
      onProgress?.({ stage: "loading", share: null, card: this.cardNames(cards) });
      return work(run, backend);
    });
  }

  // Makes images with a checkpoint and any LoRAs of its family; gives them as base64 PNGs.
  async generate(modelId: string, loras: { model: string; weight: number }[], request: ImageRequest, signal: AbortSignal,
    onProgress?: (progress: JobProgress) => void): Promise<string[]> {
    const { checkpoint, several, model, loras: picked, sampling } = this.picked(modelId, loras);
    if (several?.video) throw new Error(`There is no image model ${modelId} on this AI Node: it makes videos.`);
    const wanted = { ...request, steps: request.steps ?? sampling?.steps, cfgScale: request.cfgScale ?? sampling?.cfg };
    return this.withSd(checkpoint, signal, onProgress, (run) => run.generate(jobRequest(wanted, model, picked), signal, onProgress), request.count);
  }

  // Makes a video, or carries one on: an MP4, or an AVI on a computer without ffmpeg, which the app converts.
  async video(modelId: string, loras: { model: string; weight: number }[], request: Omit<VideoRequest, "frames"> & { seconds: number }, signal: AbortSignal,
    onProgress?: (progress: JobProgress) => void): Promise<{ type: string; data: Buffer }> {
    const { checkpoint, several, model, files, loras: picked, sampling } = this.picked(modelId, loras);
    const spec = several?.video;
    if (!spec) throw new Error(`There is no video model ${modelId} on this AI Node.`);
    if ((request.first && !spec.inputs.includes("first")) || (request.last && !spec.inputs.includes("last"))) throw new Error(`${checkpoint.name} can't start or end at a picture.`);
    if (request.references?.length && !spec.inputs.includes("references")) throw new Error(`${checkpoint.name} takes no reference pictures.`);
    if (request.video && !spec.continues) throw new Error(`${checkpoint.name} can't carry on a video.`);
    const side = (length: number) => Math.max(spec.sizeStep * 8, Math.round(length / spec.sizeStep) * spec.sizeStep);
    const seconds = Math.max(1, Math.min(spec.mostSeconds, request.seconds));
    const wanted: VideoRequest = {
      ...request, width: side(request.width), height: side(request.height), frames: videoFrames(spec, seconds),
      steps: spec.fixedSteps ? undefined : request.steps ?? sampling?.steps, cfgScale: spec.fixedSteps ? undefined : request.cfgScale ?? sampling?.cfg,
    };
    const converts = await hasFfmpeg();
    if (!request.video) {
      const made = Buffer.from(await this.withSd(checkpoint, signal, onProgress, (run) => run.video("vid_gen", videoJobRequest(wanted, model, picked), signal, onProgress)), "base64");
      return converts ? { type: "video/mp4", data: await toMp4(made, signal) } : { type: "video/x-msvideo", data: made };
    }
    if (!converts) throw new Error("Carrying on a video needs ffmpeg on the AI Node's computer. Install it and try again.");
    const data = await continueVideo(Buffer.from(request.video, "base64"), { width: wanted.width, height: wanted.height, fps: spec.fps, overlap: minimaxOverlap }, (tail) =>
      this.withSd(checkpoint, signal, onProgress, async (run, backend) => {
        const inside = (path: string | undefined) => {
          if (!path) throw new Error(`${checkpoint.name} is missing one of its files. Download it again.`);
          return run.inside(path);
        };
        const script = continueScript({
          model: inside(checkpoint.file), text: inside(checkpoint.parts?.llm), vae: inside(checkpoint.parts?.vae), audioVae: inside(checkpoint.parts?.audio_vae),
          backend, loras: files.map((l) => ({ path: run.inside(l.file), weight: l.weight })),
          width: wanted.width, height: wanted.height, fps: spec.fps, overlap: minimaxOverlap, frames: videoFrames(spec, seconds + minimaxOverlap / spec.fps),
          seed: request.seed ?? Math.floor(Math.random() * 2 ** 31), sigmas: spec.fixedSteps ? hyperflowSigmas : null, steps: wanted.steps ?? 20,
        });
        const inputs = { tail: { type: "bytes", value: tail.toString("base64") }, prompt: { type: "string", value: request.prompt } };
        return Buffer.from(await run.video("dgl/jobs", { source: script, inputs }, signal, onProgress), "base64");
      }), signal);
    return { type: "video/mp4", data };
  }

  // An upscaler's file, downloaded the first time it's asked for (shown with the downloads).
  private async upscalerFile(id: string, signal: AbortSignal): Promise<string> {
    const upscaler = upscalers.find((u) => u.id === id);
    if (!upscaler) throw new Error(`There is no upscaler ${id}.`);
    const target = join(this.folders.image, "upscale_models", upscaler.file);
    if (await stat(target).then(() => true, () => false)) return target;
    let job = this.downloads.get(id);
    if (!job || job.error) {
      job = { text: upscaler.label, done: 0, total: upscaler.size, error: null, stop: new AbortController() };
      this.downloads.set(id, job);
      const mine = job;
      const part = `${target}.download`;
      const downloading = (async () => {
        await download(upscaler.url, part, (done, total) => Object.assign(mine, { done, total }), mine.stop.signal);
        if (await sha256Of(part) !== upscaler.sha256) {
          await rm(part, { force: true });
          throw new Error("The downloaded upscaler is damaged. Try again.");
        }
        await rename(part, target);
        this.downloads.delete(id);
      })().catch((e: Error) => {
        mine.error = mine.stop.signal.aborted ? "Stopped." : e.message;
        throw e;
      });
      downloading.catch(() => {});
      this.upscalerDownloads.set(id, downloading);
    }
    await Promise.race([this.upscalerDownloads.get(id), new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("Stopped.")), { once: true }))]);
    return target;
  }

  // Makes a picture (base64) four times as wide and high with an upscaler; gives it as a base64 PNG.
  async upscale(id: string, image: string, signal: AbortSignal, onProgress?: (progress: JobProgress) => void): Promise<string> {
    const file = await this.upscalerFile(id, signal);
    return this.sd.use({ need: null, model: null, signal, onProgress }, async (run, { cards }) => {
      onProgress?.({ stage: "loading", share: null, card: this.cardNames(cards) });
      const [out] = await run.script(upscaleScript(run.inside(relative(this.folders.image, file))), { input: image }, signal, onProgress);
      if (!out) throw new Error("The upscaler gave no picture.");
      return out;
    });
  }
}
