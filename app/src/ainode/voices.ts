// The voices kept on the AI Node (docs/ai.md, Voices), as files next to the audio models.
import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { leastClipSeconds, mostClipSeconds, type SavedVoice, type VoiceKind } from "../core/savedVoice";
import { wavInfo } from "./audiocpp";
import type { AiNodeConfig } from "./config";

export interface VoiceFiles { kind: VoiceKind; path: string; index?: string }
interface VoiceParts { dir: string; settings(): AiNodeConfig; change(edit: (config: AiNodeConfig) => void): Promise<void> }

const isZip = (data: Buffer) => data.subarray(0, 4).equals(Buffer.from("PK\x03\x04", "latin1"));
const isIndex = (data: Buffer) => /^Iw/.test(data.toString("latin1", 0, 4));

export class AiNodeVoices {
  constructor(private readonly parts: VoiceParts) {}

  list(): SavedVoice[] {
    return this.parts.settings().voices;
  }

  private path(id: string, extension: "pth" | "wav" | "index"): string {
    return join(this.parts.dir, `${id}.${extension}`);
  }

  files(id: string | undefined, kind: VoiceKind): VoiceFiles {
    const voice = this.list().find((v) => v.id === id);
    if (!voice) throw new Error("Pick a voice.");
    if (voice.kind !== kind) throw new Error(`${voice.name} is for another audio model.`);
    return { kind, path: this.path(voice.id, kind === "rvc" ? "pth" : "wav"), ...(voice.index ? { index: this.path(voice.id, "index") } : {}) };
  }

  async add(details: Omit<SavedVoice, "id" | "index">, data: Buffer): Promise<SavedVoice> {
    if (details.kind === "rvc" && !isZip(data)) throw new Error("That isn't an RVC voice (a .pth file).");
    if (details.kind === "clip") {
      const info = wavInfo(data);
      if (!info) throw new Error("Give the voice's clip as a WAV.");
      if (info.seconds < leastClipSeconds || info.seconds > mostClipSeconds + 1) throw new Error(`Give ${leastClipSeconds} to ${mostClipSeconds} seconds of the voice.`);
    }
    const voice: SavedVoice = { ...details, id: randomUUID() };
    await mkdir(this.parts.dir, { recursive: true });
    await writeFile(this.path(voice.id, voice.kind === "rvc" ? "pth" : "wav"), data);
    await this.parts.change((c) => {
      c.voices = [...c.voices, voice];
    });
    return voice;
  }

  async addIndex(id: string, data: Buffer): Promise<void> {
    if (!this.list().some((v) => v.id === id && v.kind === "rvc")) throw new Error("There is no such RVC voice here.");
    if (!isIndex(data)) throw new Error("That isn't an RVC index file.");
    await writeFile(this.path(id, "index"), data);
    await this.parts.change((c) => {
      c.voices = c.voices.map((v) => (v.id === id ? { ...v, index: true } : v));
    });
  }

  async remove(id: string): Promise<void> {
    if (!this.list().some((v) => v.id === id)) throw new Error("There is no such voice here.");
    await this.parts.change((c) => {
      c.voices = c.voices.filter((v) => v.id !== id);
    });
    for (const extension of ["pth", "wav", "index"] as const) await rm(this.path(id, extension), { force: true, maxRetries: 5, retryDelay: 200 });
  }
}
