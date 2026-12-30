// Talking to an AI Node (src/ainode/, docs/ai.md): pairing with it, which makes it one of this device's sources, and
// managing its models. The types mirror src/ainode/service.ts.
import type { AudioKind } from "../audioSpec";
import { createEffect, createRoot, createSignal } from "solid-js";
import { desktop, type NodeHostStatus } from "../desktop";
import { ShownError } from "../../api/client";
import { localFetch } from "../localFetch";
import { tokenStorage } from "../secrets";
import type { SafeSearch } from "../searxng";
import { aiEnabled, aiNodeLan, hostsAiNode, holdSourceKey, newSourceId, ownSources, saveOwnSource, setSourceKey, sourceKey, type AiSource } from "./settings";

export type Fit = "gpu" | "partly" | "too-large";
// Older AI Nodes leave out `id`, `on` and `uses`. `on`: models may use it; missing for cards they never use.
export interface AiNodeGpu {
  vendor: string; name: string; memory: number; free: number | null; gfx?: string | null; id?: string; on?: boolean; uses?: AiNodeCardUse[];
}
// A part of a card's memory: a loaded model, MakeWork itself, or another program. `estimated`: reckoned, not measured.
export interface AiNodeCardUse { id: string; kind: "model" | "app" | "other"; label: string; note?: string; memory: number; estimated?: boolean }
export interface AiNodeHardware {
  platform: string;
  arch: string;
  gpus: AiNodeGpu[];
  cuda: string | null;
  ram: number;
  freeRam: number;
  cpu: { name: string; cores: number; avx2: boolean; avx512: boolean };
  freeDisk: number | null;
  programs: { name: string; memory: number }[];
}
export interface AiNodeProgress { text: string; done: number; total: number | null; error: string | null }
export interface AiNodeModel {
  id: string;
  repo: string;
  quant: string;
  size: number;
  context: number;
  embeddings: boolean;
  license: string | null;
  autostart: boolean;
  mmproj: string | null;
  info: { trainedContext: number | null } | null;
  state: "loading" | "ready" | "failed" | "stopped";
  error: string | null;
  fit: Fit | null;
  // Older AI Nodes leave these out. `cards`: llama.cpp's names of the cards it runs on (empty: the processor only).
  splitMode?: AiNodeSplitMode;
  cards?: string[];
  // Its file is an image model's, which llama.cpp can't run.
  imageModel?: boolean;
}
// How a model spreads over several cards: "layer", whole layers each, the cards taking turns; "row", sharing every layer.
export type AiNodeSplitMode = "layer" | "row";
// A graphics card as llama.cpp lists it ("Vulkan0").
export interface AiNodeDevice { name: string; label: string; memory: number; free: number }
// How an AI Node runs models: as programs on its computer, or in Docker containers.
export interface AiNodeRuntime {
  kind: "local" | "docker";
  // "Docker 27.3.1" or "Podman 6.2.1" when found; `problem`: why Docker can't be used.
  engine: string | null;
  problem: string | null;
  backend: string;
  splitModes: AiNodeSplitMode[];
  devices: AiNodeDevice[] | null;
  cardProblem: string | null;
}
// A checkpoint or LoRA for stable-diffusion.cpp, from Civitai.
export interface AiNodeImageModel {
  id: string;
  kind: "checkpoint" | "lora";
  name: string;
  baseModel: string;
  size: number;
  trainedWords: string[];
  adult: boolean;
  source: { site: "civitai"; modelId: number; versionId: number } | { site: "huggingface"; repo: string; choice: string };
  license?: string | null;
  // It makes videos.
  video?: true;
  // Its weights are FP8: run as 16-bit ones, or as they are when too large for the card so, slow with LoRAs.
  fp8?: "wide" | "slow";
}
export type ImageSite = "civitai" | "huggingface";
// An image model to download: from Civitai with its versions, or from Hugging Face with its quantizations (the best
// here first), and how each would run on the AI Node.
export interface ImageModelSummary {
  site: ImageSite;
  id: string;
  name: string;
  kind: "checkpoint" | "lora";
  // It makes videos; `terms` is what its license limits.
  video?: { terms?: { text: string; url: string } };
  creator: string | null;
  downloads: number;
  likes: number;
  image: string | null;
  page: string;
  license: string | null;
  // `unsupported`: why a version doesn't run on the AI Node yet (no family, no fit).
  // `best`: the one to take on the AI Node's computer, of a Hugging Face repo's quantizations.
  // `size`: its own file; `download`: with the text encoders and VAE it needs that the AI Node doesn't have yet;
  // `memory`: the graphics memory to run it on the card whole (0 when unknown).
  versions: { id: string; name: string; baseModel: string; family: string | null; size: number; download: number; memory: number; adult: boolean; unsupported: string | null; fit: Fit | null; best?: boolean }[];
}
// audio.cpp and the audio models it runs, those here marked (docs/ai.md, Audio models).
export interface AiNodeAudioModel { id: string; name: string; about: string; kind: AudioKind; size: number; memory: number; license: string; page: string; fit: Fit; installed: boolean }
export interface AiNodeAudio {
  audiocpp: { build: string; backend: string } | null;
  install: AiNodeProgress | null;
  state: "loading" | "ready" | "failed" | "stopped";
  error: string | null;
  running: string | null;
  models: AiNodeAudioModel[];
}
// What an AI Node works on, or did last (src/ainode/activity.ts).
export interface AiNodeActivity {
  id: string; kind: "text" | "embeddings" | "image" | "upscale" | "layers" | "video" | "audio"; model: string; who: string;
  state: "waiting" | "working" | "done" | "failed" | "stopped"; stage: string; share: number | null; card: string | null; seconds: number;
}
// How several cards make pictures and videos (src/ainode/imagePlacement.ts).
export type AiNodeCardMode = "jobs" | "parts" | "one";
export interface AiNodeStatus {
  name: string;
  version: string;
  hardware: AiNodeHardware;
  llama: { build: string | null; backend: string | null; server: string } | null;
  install: AiNodeProgress | null;
  downloads: (AiNodeProgress & { id: string })[];
  models: AiNodeModel[];
  hasHfToken: boolean;
  graphicsBudget: number | null;
  idleMinutes: number | null;
  // Older AI Nodes leave out what's below, until "others".
  sdcpp?: { build: string; backend: string } | null;
  sdInstall?: AiNodeProgress | null;
  sdState?: "loading" | "ready" | "failed" | "stopped";
  sdError?: string | null;
  imageCards?: { mode?: AiNodeCardMode; first?: string; cards: { id: string; name: string }[] };
  activity?: AiNodeActivity[];
  images?: AiNodeImageModel[];
  audio?: AiNodeAudio;
  hasCivitaiKey?: boolean;
  // Ollama and LM Studio on the AI Node's computer, when they run: their models are offered as "<id>/<model>".
  others?: { id: string; label: string; url: string; models: string[] }[];
  runtime?: AiNodeRuntime;
  search?: AiNodeSearch;
  pages?: AiNodePages;
  layers?: AiNodeLayers;
  programs?: AiNodeProgram[];
}
// Another program with a token of its own, which searches the web or uses the text models and nothing else.
export type AiNodeTokenUse = "search" | "models";
export interface AiNodeProgram { name: string; only: AiNodeTokenUse; created: string }
// Web search, a container of its own (docs/ai.md, Web search). `problem`: why it can't run there. `safe`: how much adult
// content is left out (0 none, 2 strict).
export interface AiNodeSearch {
  on: boolean;
  state: "off" | "getting" | "starting" | "ready" | "failed";
  error: string | null;
  problem: string | null;
  version: string | null;
  progress: AiNodeProgress | null;
  safe: SafeSearch;
  // Older AI Nodes leave these out: what to install for it, what allows it in a terminal, and whether its computer's user
  // has to allow running it outside a Flatpak's sandbox first.
  get?: { name: string; url: string }[];
  command?: string | null;
  asks?: boolean;
}
// A browser beside web search, for devices that can't show the pages it finds (docs/ai.md, Web pages). `shared`: other
// members may open pages in it too.
export interface AiNodePages {
  on: boolean;
  shared: boolean;
  state: "off" | "getting" | "ready" | "failed";
  error: string | null;
  problem: string | null;
  version: string | null;
  progress: AiNodeProgress | null;
}
// See-through, which takes a drawn character apart into layers (docs/ai.md, Layers). `size`: what installing it downloads.
export interface AiNodeLayers { installed: boolean; problem: string | null; size: number; install: AiNodeProgress | null }
export interface HfModel { id: string; downloads: number; likes: number; gated: boolean; pipeline: string | null; license: string | null }
// A model in a list, with the quantization that suits this AI Node's computer (an estimate until opened).
export interface ModelSummary extends HfModel { best: { quant: string; size: number; fit: Fit } | null; embeddings: boolean }
export interface HfChoice { quant: string; size: number; fit: Fit; context: number; installed: boolean }

export const fitLabels: Record<Fit, string> = {
  gpu: "Fits on the graphics card",
  partly: "Runs partly on the CPU (slower)",
  "too-large": "Too large for this computer",
};

async function call<T>(url: string, token: string | null, path: string, init: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const response = await localFetch(`${url.replace(/\/+$/, "")}${path}`, {
    method: init.method ?? "GET",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body), signal: init.signal,
  }).catch(() => {
    throw new ShownError(`Could not reach the AI Node at ${url}.`);
  });
  const data = await response.json().catch(() => null);
  // An AI Node older than the app doesn't know its newer calls.
  if (response.status === 404 && data?.error?.message === "Not found.") throw new ShownError("This AI Node is older than the app: restart it to update.");
  if (!response.ok) throw new ShownError(data?.error?.message ?? `The AI Node answered ${response.status}.`);
  return data as T;
}

// The calls for one of this device's AI Node sources.
export function aiNodeApi(source: AiSource) {
  const go = async <T>(path: string, init?: { method?: string; body?: unknown; signal?: AbortSignal }) => call<T>(source.url, await sourceKey(source.id), path, init);
  return {
    status: (signal?: AbortSignal) => go<AiNodeStatus>("/api/status", { signal }),
    refreshHardware: () => go<AiNodeHardware>("/api/hardware", { method: "POST" }),
    installLlama: () => go("/api/llama/install", { method: "POST" }),
    setHfToken: (token: string) => go("/api/settings", { method: "POST", body: { hfToken: token } }),
    setCivitaiKey: (key: string) => go("/api/settings", { method: "POST", body: { civitaiKey: key } }),
    installSd: () => go("/api/sdcpp/install", { method: "POST" }),
    removeSd: () => go("/api/sdcpp/remove", { method: "POST" }),
    downloadImageModel: (model: ImageModelSummary, versionId: string) => go<{ id: string }>("/api/images", { method: "POST",
      body: model.site === "civitai" ? { versionId: Number(versionId) } : { repo: model.id, choice: versionId } }),
    // `forModel`: an installed image model's id, for only what goes with it.
    searchImages: (query: string, kind: "checkpoint" | "lora" | "video" | null, adult: boolean, sites: ImageSite[], forModel?: string) =>
      go<ImageModelSummary[]>(`/api/images/search?q=${encodeURIComponent(query)}&sites=${sites.join(",")}${kind ? `&kind=${kind}` : ""}${adult ? "&adult=1" : ""}${forModel ? `&for=${encodeURIComponent(forModel)}` : ""}`),
    recommendedImages: (adult: boolean, sites: ImageSite[]) => go<ImageModelSummary[]>(`/api/images/recommended?sites=${sites.join(",")}${adult ? "&adult=1" : ""}`),
    removeImageModel: (id: string) => go(`/api/images/${encodeURIComponent(id)}`, { method: "DELETE" }),
    installAudio: () => go("/api/audiocpp/install", { method: "POST" }),
    installLayers: () => go("/api/layers/install", { method: "POST" }),
    stopLayersInstall: () => go("/api/layers/stop", { method: "POST" }),
    removeLayers: () => go("/api/layers/remove", { method: "POST" }),
    removeAudio: () => go("/api/audiocpp/remove", { method: "POST" }),
    downloadAudioModel: (id: string) => go("/api/audio", { method: "POST", body: { id } }),
    removeAudioModel: (id: string) => go(`/api/audio/${encodeURIComponent(id)}`, { method: "DELETE" }),
    // null: back to what's free, and to never stopping.
    setMemory: (memory: { graphicsBudget?: number | null; idleMinutes?: number | null }) => go("/api/settings", { method: "POST", body: memory }),
    setCard: (card: string, on: boolean) => go("/api/settings", { method: "POST", body: { card, on } }),
    setImageCards: (imageCards: { mode?: AiNodeCardMode; first?: string | null }) => go("/api/settings", { method: "POST", body: { imageCards } }),
    stopActivity: (id: string) => go(`/api/activity/${encodeURIComponent(id)}`, { method: "DELETE" }),
    setRuntime: (runtime: AiNodeRuntime["kind"]) => go("/api/settings", { method: "POST", body: { runtime } }),
    setSearch: (search: { on?: boolean; safe?: SafeSearch }) => go("/api/search", { method: "POST", body: search }),
    updateSearch: () => go("/api/search/update", { method: "POST" }),
    setPages: (pages: { on?: boolean; shared?: boolean }) => go("/api/pages", { method: "POST", body: pages }),
    updatePages: () => go("/api/pages/update", { method: "POST" }),
    // A token for another program; one given to that name for the same use before stops working. AI Nodes up to 1.2 know
    // only the way to ask for one that searches.
    programToken: (name: string, only: AiNodeTokenUse) =>
      go<{ token: string }>(only === "search" ? "/api/search/tokens" : "/api/programs", { method: "POST", body: { name, only } }),
    forgetProgram: (name: string, only: AiNodeTokenUse) => go("/api/programs", { method: "DELETE", body: { name, only } }),
    stopAll: () => go("/api/models/stop-all", { method: "POST" }),
    search: (query: string) => go<ModelSummary[]>(`/api/hf/search?q=${encodeURIComponent(query)}`),
    recommended: () => go<ModelSummary[]>("/api/hf/recommended"),
    removeLlama: () => go("/api/llama/remove", { method: "POST" }),
    choices: (repo: string) => go<{ choices: HfChoice[]; gated: boolean; license: string | null }>(`/api/hf/choices?repo=${encodeURIComponent(repo)}`),
    download: (repo: string, quant: string) => go<{ id: string }>("/api/models", { method: "POST", body: { repo, quant } }),
    dropDownload: (id: string) => go(`/api/downloads/${encodeURIComponent(id)}`, { method: "DELETE" }),
    start: (id: string) => go(`/api/models/${encodeURIComponent(id)}/start`, { method: "POST" }),
    stop: (id: string) => go(`/api/models/${encodeURIComponent(id)}/stop`, { method: "POST" }),
    update: (id: string, change: { context?: number; autostart?: boolean; splitMode?: AiNodeSplitMode }) => go(`/api/models/${encodeURIComponent(id)}`, { method: "POST", body: change }),
    moveToImages: (id: string) => go(`/api/models/${encodeURIComponent(id)}/to-images`, { method: "POST" }),
    remove: (id: string) => go(`/api/models/${encodeURIComponent(id)}`, { method: "DELETE" }),
  };
}

const deviceName = () => `MakeWork ${desktop ? `desktop (${desktop.platform})` : "in a browser"}`;

// The key goes first: whatever shows the source asks the AI Node with it right away.
async function addSource(url: string, name: string, token: string, keep: (id: string, token: string) => Promise<void>): Promise<AiSource> {
  const existing = ownSources().find((s) => s.aiNode && s.url === url);
  const source: AiSource = { id: existing?.id ?? newSourceId(), label: existing?.label || name, kind: "openai", url, aiNode: true };
  await keep(source.id, token);
  saveOwnSource(source);
  return source;
}

// Pairs with the AI Node at `url` using the code it shows, and adds it as a source.
export async function pairAiNode(url: string, code: string): Promise<AiSource> {
  // Each code works once, so not spent on a token that would be lost.
  if (await tokenStorage() === "none") throw new ShownError("This system has no keychain, so the AI Node's token can't be kept here.");
  const address = /^https?:\/\//.test(url.trim()) ? url.trim().replace(/\/+$/, "") : `http://${url.trim().replace(/\/+$/, "")}`;
  const paired = await call<{ token: string; name: string }>(address, null, "/pair", { method: "POST", body: { code, name: deviceName() } });
  return addSource(address, paired.name, paired.token, setSourceKey);
}

// Whether two addresses name the same server on this computer (localhost, 127.0.0.1 and ::1 alike).
export function sameServer(a: string, b: string): boolean {
  try {
    const [x, y] = [new URL(a), new URL(b)];
    const local = (host: string) => ["localhost", "127.0.0.1", "[::1]"].includes(host);
    return x.port === y.port && (x.hostname === y.hostname || (local(x.hostname) && local(y.hostname)));
  } catch {
    return false;
  }
}

// The AI Node on this computer (desktop app only), with the token it leaves for this computer's user.
export async function localAiNode(): Promise<{ url: string; name: string; token: string | null } | null> {
  return (await desktop?.aiNode?.local().catch(() => null)) ?? null;
}

export async function connectLocalAiNode(found: { url: string; name: string; token: string | null }): Promise<AiSource> {
  if (!found.token) throw new Error("The AI Node on this computer left no token. Restart it.");
  return addSource(found.url, found.name, found.token, (id, token) => setSourceKey(id, token).catch((e) => {
    console.warn("The AI Node's token is kept only while the app runs:", e);
    holdSourceKey(id, token);
  }));
}

export async function findAiNodes(): Promise<{ url: string; name: string }[]> {
  return (await desktop?.aiNode?.find().catch(() => [])) ?? [];
}

const [hostStatus, setHostStatus] = createSignal<NodeHostStatus | null>(null);
// The state of the AI Node this desktop app runs itself, for Settings > AI.
export { hostStatus as hostedAiNodeStatus };

// Once it runs (or one started by hand already did), it becomes one of this device's sources. One that already is gets
// its token again when the kept one is gone or old (a new keychain, the AI Node's data deleted).
async function connectWhenUp(status: NodeHostStatus): Promise<void> {
  if (!status.running && !status.external) return;
  const found = await localAiNode();
  if (!found?.token) return;
  const source = ownSources().find((s) => s.aiNode && s.url === found.url);
  if (!source || await sourceKey(source.id) !== found.token) await connectLocalAiNode(found);
}

let hosting = false;

// Keeps the AI Node the desktop app runs going while "Run AI on this computer" and "Use AI features" are both on,
// from the app's start. Main window only.
export function keepHostedAiNode(): void {
  const bridge = desktop?.aiNode;
  if (hosting || !bridge?.host) return;
  hosting = true;
  bridge.onHostStatus((status) => {
    setHostStatus(status);
    void connectWhenUp(status);
  });
  createRoot(() => {
    createEffect(() => {
      const on = aiEnabled() && hostsAiNode();
      void bridge.host(on, on ? aiNodeLan() : undefined).then((status) => {
        setHostStatus(status);
        void connectWhenUp(status);
      }, () => {});
    });
  });
}
