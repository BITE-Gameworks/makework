// The AI Node's settings, its paired devices and its models, in <data>/ai-node.json (default ~/.makework-ai).
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import type { SafeSearch } from "../core/searxng";
import type { SavedVoice } from "../core/savedVoice";
import type { AudioInstall } from "./audiocpp";
import type { GgufInfo } from "./gguf";
import type { SamplingDefaults } from "./huggingface";
import type { CardChoice } from "./imagePlacement";
import type { LlamaInstall } from "./llama";
import type { SplitMode } from "./placement";
import type { RuntimeKind } from "./runtime";
import type { SdInstall } from "./sdcpp";

// The port the app looks for an AI Node at on its own computer.
export const defaultPort = 41434;

export interface InstalledModel {
  // The name members ask for it by.
  id: string;
  repo: string;
  quant: string;
  // Paths inside <data>/models/text.
  files: string[];
  mmproj: string | null;
  size: number;
  context: number;
  embeddings: boolean;
  sampling: SamplingDefaults;
  info: GgufInfo | null;
  license: string | null;
  // Started with the AI Node.
  autostart: boolean;
  // How it spreads over several graphics cards; missing: "layer".
  splitMode?: SplitMode;
}

// A container image the AI Node runs (docs/ai.md, Docker), with the build it holds and the kind of cards it reaches.
export interface DockerImage { image: string; build: string; backend: string }

// An image model (docs/ai.md, Image models): a checkpoint, or a LoRA that goes with checkpoints of its family.
export interface ImageModel {
  // The name members ask for it by.
  id: string;
  kind: "checkpoint" | "lora";
  name: string;
  // As Civitai names it ("SDXL 1.0", "Pony"); decides the recipe and which LoRAs fit.
  baseModel: string;
  // The stable-diffusion.cpp recipe a checkpoint runs with.
  recipe: string | null;
  // The recipe of the model a LoRA was made for, where its name doesn't say it.
  madeFor?: string;
  // Path inside <data>/models/image.
  file: string;
  // The other files its recipe takes (text encoders, VAE) by slot, paths inside <data>/models/image; shared between models.
  parts?: Record<string, string>;
  size: number;
  trainedWords: string[];
  adult: boolean;
  commercialUse: string[];
  source: { site: "civitai"; modelId: number; versionId: number } | { site: "huggingface"; repo: string; choice: string };
  license?: string | null;
  // A small picture of what it makes (a data URL): Civitai's, or one a member chose.
  picture?: string;
}

// What a program's token is for, and nothing else: searching the web, or using the text models. It ends up in the
// program's settings file, where a whole token would give away the AI Node.
export const tokenUses = ["search", "models"] as const;
export type TokenUse = (typeof tokenUses)[number];

// A device, node or program that may use this AI Node; only the token's hash is kept. `only`: a program's.
export interface PairedDevice { name: string; hash: string; created: string; only?: TokenUse }

export const isProgram = (d: PairedDevice, name: string, only: TokenUse) => d.name === name && d.only === only;

// Web search (sear.ts), once it was turned on. `safe`: how much adult content is left out; missing: moderate. `pages`: a
// browser opens what it finds for devices that can't (pages.ts); `sharedPages`: for other members too.
export interface SearchConfig { on: boolean; safe?: SafeSearch; pages?: boolean; sharedPages?: boolean }

export interface AiNodeConfig {
  name: string;
  port: number;
  // Reached from other computers on the network (and announced there), not only from this one.
  lan: boolean;
  // Asked for to pair a device, new after each use.
  pairCode: string;
  devices: PairedDevice[];
  hfToken?: string;
  civitaiKey?: string;
  // Graphics memory to plan models for, in bytes, instead of what's free when one starts.
  graphicsBudget?: number;
  // Graphics cards models may not use, by their ids (hardware.ts, Gpu).
  cardsOff?: string[];
  // How several cards make pictures and videos (imagePlacement.ts). Missing: each its own.
  imageCards?: CardChoice;
  // Running models unused this long stop, freeing their memory; a request starts them again. Missing: 15; 0: never.
  idleMinutes?: number;
  llama?: LlamaInstall;
  sdcpp?: SdInstall;
  audiocpp?: AudioInstall;
  // Models run in Docker containers, from these images; missing: as programs on this computer.
  runtime?: RuntimeKind;
  llamaImage?: DockerImage;
  sdImage?: DockerImage;
  search?: SearchConfig;
  models: InstalledModel[];
  images: ImageModel[];
  // The audio models here, by their ids (audioModels.ts).
  audio: string[];
  // Voices to speak in (voices.ts).
  voices: SavedVoice[];
}

export function aiDataDir(fromArgs?: string): string {
  return fromArgs ?? process.env.MAKEWORK_AI_DATA ?? join(homedir(), ".makework-ai");
}

export const configFile = (dir: string) => join(dir, "ai-node.json");

// Eight letters and digits that can't be mixed up when typed.
export function newPairCode(): string {
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return [...randomBytes(8)].map((b) => letters[b % letters.length]).join("");
}

export const newToken = () => randomBytes(32).toString("base64url");
export const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

export async function readAiConfig(dir: string): Promise<AiNodeConfig> {
  const stored: Partial<AiNodeConfig> = await readFile(configFile(dir), "utf8").then((t) => JSON.parse(t) as Partial<AiNodeConfig>, () => ({}));
  return {
    name: stored.name || hostname(),
    port: stored.port || defaultPort,
    lan: !!stored.lan,
    pairCode: stored.pairCode || newPairCode(),
    devices: stored.devices ?? [],
    ...(stored.hfToken ? { hfToken: stored.hfToken } : {}),
    ...(stored.civitaiKey ? { civitaiKey: stored.civitaiKey } : {}),
    ...(stored.graphicsBudget ? { graphicsBudget: stored.graphicsBudget } : {}),
    ...(stored.cardsOff?.length ? { cardsOff: stored.cardsOff } : {}),
    ...(stored.imageCards ? { imageCards: stored.imageCards } : {}),
    ...(stored.idleMinutes !== undefined ? { idleMinutes: stored.idleMinutes } : {}),
    ...(stored.llama ? { llama: stored.llama } : {}),
    ...(stored.sdcpp ? { sdcpp: stored.sdcpp } : {}),
    ...(stored.audiocpp ? { audiocpp: stored.audiocpp } : {}),
    ...(stored.runtime === "docker" ? { runtime: stored.runtime } : {}),
    ...(stored.llamaImage ? { llamaImage: stored.llamaImage } : {}),
    ...(stored.sdImage ? { sdImage: stored.sdImage } : {}),
    ...(stored.search ? { search: stored.search } : {}),
    models: stored.models ?? [],
    images: stored.images ?? [],
    audio: stored.audio ?? [],
    voices: stored.voices ?? [],
  };
}

export async function writeAiConfig(dir: string, config: AiNodeConfig): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(`${configFile(dir)}.tmp`, JSON.stringify(config, null, 2), { mode: 0o600 });
  await rename(`${configFile(dir)}.tmp`, configFile(dir));
}

// Where the app on this computer finds the AI Node and a token for it, without pairing (only this computer's user can
// read the file).
export const localFile = (dir: string) => join(dir, "local.json");
