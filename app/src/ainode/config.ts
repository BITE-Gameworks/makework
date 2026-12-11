// The AI Node's settings, its paired devices and its models, in <data>/ai-node.json (default ~/.makework-ai).
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import type { GgufInfo } from "./gguf";
import type { SamplingDefaults } from "./huggingface";
import type { LlamaInstall } from "./llama";

// The port the app looks for an AI Node at on its own computer.
export const defaultPort = 41434;

export interface InstalledModel {
  // The name members ask for it by.
  id: string;
  repo: string;
  quant: string;
  // Paths inside <data>/models.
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
}

// A device or node that may use this AI Node; only the token's hash is kept.
export interface PairedDevice { name: string; hash: string; created: string }

export interface AiNodeConfig {
  name: string;
  port: number;
  // Reached from other computers on the network (and announced there), not only from this one.
  lan: boolean;
  // Asked for to pair a device, new after each use.
  pairCode: string;
  devices: PairedDevice[];
  hfToken?: string;
  // Graphics memory to plan models for, in bytes, instead of what's free when one starts.
  graphicsBudget?: number;
  // Running models unused this long stop, freeing their memory; a request starts them again. Missing: 15; 0: never.
  idleMinutes?: number;
  llama?: LlamaInstall;
  models: InstalledModel[];
}

export function aiDataDir(fromArgs?: string): string {
  return fromArgs ?? process.env.MAKEWORK_AI_DATA ?? join(homedir(), ".makework-ai");
}

const file = (dir: string) => join(dir, "ai-node.json");

// Eight letters and digits that can't be mixed up when typed.
export function newPairCode(): string {
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return [...randomBytes(8)].map((b) => letters[b % letters.length]).join("");
}

export const newToken = () => randomBytes(32).toString("base64url");
export const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

export async function readAiConfig(dir: string): Promise<AiNodeConfig> {
  const stored: Partial<AiNodeConfig> = await readFile(file(dir), "utf8").then((t) => JSON.parse(t) as Partial<AiNodeConfig>, () => ({}));
  return {
    name: stored.name || hostname(),
    port: stored.port || defaultPort,
    lan: !!stored.lan,
    pairCode: stored.pairCode || newPairCode(),
    devices: stored.devices ?? [],
    ...(stored.hfToken ? { hfToken: stored.hfToken } : {}),
    ...(stored.llama ? { llama: stored.llama } : {}),
    models: stored.models ?? [],
  };
}

export async function writeAiConfig(dir: string, config: AiNodeConfig): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(`${file(dir)}.tmp`, JSON.stringify(config, null, 2), { mode: 0o600 });
  await rename(`${file(dir)}.tmp`, file(dir));
}

// Where the app on this computer finds the AI Node and a token for it, without pairing (only this computer's user can
// read the file).
export const localFile = (dir: string) => join(dir, "local.json");
