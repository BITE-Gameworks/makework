// Audio models on an AI Node (docs/ai.md, Audio models): music, sound effects and speech, changes to a sound, and songs
// split into stems. core/ai picks the AI Node.
import type { AudioAction, AudioSpec } from "./audioSpec";
import type { ImageServer, OnImageProgress } from "./imageGen";
import { ask, base64Of, blobOf, listModels, runMediaJob } from "./mediaJob";
import { mostVoiceBytes, type NewVoice, type SavedVoice } from "./savedVoice";

export interface AudioModelInfo {
  sources?: string[];
  id: string;
  name: string;
  license: string;
  audio: AudioSpec;
}

// `audio` is the sound to change, a WAV at the model's rate; times are seconds in it.
export interface AudioGenRequest {
  model: string;
  action: AudioAction;
  // What it sounds like, or what is said.
  prompt: string;
  negativePrompt?: string;
  lyrics?: string;
  // How long it is, or how much is added.
  seconds?: number;
  seed?: number;
  steps?: number;
  bpm?: number;
  key?: string;
  voice?: string;
  // How speech is said, or the voice to make for it.
  direction?: string;
  language?: string;
  audio?: Blob;
  // The part to make anew.
  from?: number;
  to?: number;
  // How much of the tune a restyle keeps, 0 to 1.
  keep?: number;
  // The instrument to add.
  layer?: string;
  // The voice to say it in, by its id on the AI Node, and semitones to move it by.
  savedVoice?: string;
  pitch?: number;
}

// `name`: the stem it is, empty for a single sound.
export interface MadeAudio { name: string; blob: Blob }

export async function audioModels(server: ImageServer): Promise<AudioModelInfo[]> {
  type Listed = { id: string; name?: string; license?: string; audio?: AudioSpec };
  return (await listModels<Listed>(server, "/v1/audio/models")).filter((m) => m.audio && Array.isArray(m.audio.edits))
    .map((m) => ({ id: String(m.id), name: m.name ?? String(m.id), license: m.license ?? "", audio: m.audio! }));
}

export async function audioGenerate(server: ImageServer, request: AudioGenRequest, signal?: AbortSignal, onProgress?: OnImageProgress): Promise<MadeAudio[]> {
  const { negativePrompt, audio, ...rest } = request;
  const body = { ...rest, negative_prompt: negativePrompt, ...(audio ? { audio: await base64Of(audio) } : {}) };
  return runMediaJob(server, "/v1/audio/jobs", body, async (path) => {
    const { files } = await ask<{ files: { name: string }[] }>(server, `${path}/files`, { signal });
    const made: MadeAudio[] = [];
    for (const [i, { name }] of files.entries()) made.push({ name, blob: blobOf(await ask(server, `${path}/files/${i}`, { signal })) });
    return made;
  }, signal, onProgress);
}

export const audioVoices = (server: ImageServer): Promise<SavedVoice[]> => listModels<SavedVoice>(server, "/v1/audio/voices");

// Whoever adds a voice has said they may use it (generate/VoicePicker.tsx).
export async function addAudioVoice(server: ImageServer, { file, index, ...details }: NewVoice): Promise<SavedVoice> {
  for (const part of [file, index]) if (part && part.size > mostVoiceBytes) throw new Error(`An AI Node takes voice files up to ${mostVoiceBytes / 1024 ** 2} MB.`);
  const post = async <T>(path: string, body: Record<string, unknown>) => ask<T>(server, path, { method: "POST", body: JSON.stringify(body) });
  const voice = await post<SavedVoice>("/v1/audio/voices", { ...details, allowed: true, file: await base64Of(file) });
  if (!index) return voice;
  try {
    await post(`/v1/audio/voices/${voice.id}/index`, { file: await base64Of(index) });
  } catch (e) {
    await removeAudioVoice(server, voice.id).catch(() => {});
    throw e;
  }
  return { ...voice, index: true };
}

export const removeAudioVoice = (server: ImageServer, id: string) => ask(server, `/v1/audio/voices/${encodeURIComponent(id)}`, { method: "DELETE" });
