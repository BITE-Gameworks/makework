import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { audioModel, audioModels } from "../../src/ainode/audioModels";
import { AudioRun, audioAssetsFor, audioCards, audioNeed, placeAudio, serverConfig, taskRequest, wavInfo } from "../../src/ainode/audiocpp";
import type { Gpu, Hardware } from "../../src/ainode/hardware";
import type { Launched } from "../../src/ainode/runtime";
import { startAiServer } from "../../src/ainode/server";
import type { AiNodeConfig } from "../../src/ainode/config";
import type { AiNodeService } from "../../src/ainode/service";
import { AiNodeVoices } from "../../src/ainode/voices";
import type { SavedVoice } from "../../src/core/savedVoice";
import { audioGenerate, audioModels as offeredModels, audioVoices, removeAudioVoice } from "../../src/core/audioGen";
import { encodeWav } from "../../src/plugins/builtin/media/wav";

const listen = (server: Server) => new Promise<string>((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
const bodyOf = async (request: IncomingMessage) => {
  const parts: Buffer[] = [];
  for await (const part of request) parts.push(part as Buffer);
  return JSON.parse(String(Buffer.concat(parts)) || "{}") as Record<string, any>;
};
const wavBlob = (rate: number, seconds: number) => encodeWav({ sampleRate: rate, numberOfChannels: 1, length: rate * seconds, getChannelData: () => new Float32Array(rate * seconds) });
const wav = async (rate: number, seconds: number) => Buffer.from(await wavBlob(rate, seconds).arrayBuffer()).toString("base64");
const gb = 1024 ** 3;

describe("audio models", () => {
  it("have ids and files of their own", () => {
    expect(new Set(audioModels.map((m) => m.id)).size).toBe(audioModels.length);
    expect(new Set(audioModels.map((m) => m.file)).size).toBe(audioModels.length);
  });

  it("ask for only the options their model knows", async () => {
    const song = audioModel("ace-step-1.5-turbo")!;
    expect(taskRequest(song, { action: "make", prompt: "lo-fi", seconds: 30, seed: 7, bpm: 90 })).toMatchObject({
      model: song.id, request: { text: "lo-fi", options: { route: "text2music", lyrics: "[Instrumental]", duration_sec: 30, bpm: 90, seed: 7 } } });
    expect(taskRequest(audioModel("htdemucs")!, { action: "split", prompt: "", audio: await wav(44100, 2) }).request).toEqual({ audio_base64: expect.any(String) });
    const speech = taskRequest(audioModel("qwen3-tts-voices")!, { action: "make", prompt: "Hello", language: "en", direction: "whispering", seed: 1 });
    expect(speech.request).toEqual({ text: "Hello", language: "en", options: { voice_id: "ryan", instruct: "whispering", seed: 1 } });
  });

  it("change a part of a sound, and carry it on by remaking past its end", async () => {
    const song = audioModel("ace-step-1.5-turbo")!;
    const audio = await wav(song.spec.rate, 4);
    const options = (request: Parameters<typeof taskRequest>[1]) => (taskRequest(song, request).request as { options: Record<string, unknown> }).options;
    expect(options({ action: "redo", prompt: "drums", audio, from: 1, to: 3 })).toMatchObject({ route: "repaint", repainting_start: 1, repainting_end: 3 });
    expect(options({ action: "extend", prompt: "drums", audio, seconds: 10 })).toMatchObject({ route: "repaint", repainting_start: 4, repainting_end: 14 });
    expect(() => options({ action: "redo", prompt: "drums", audio, from: 1, to: 1.5 })).toThrow(/at least a second/);
    expect(() => options({ action: "redo", prompt: "drums", from: 1, to: 3 })).toThrow(/as a WAV/);
    const other = await wav(22050, 4);
    expect(() => options({ action: "restyle", prompt: "drums", audio: other })).toThrow(/Hz/);
  });

  it("say a recording in a saved voice, and read text in one that follows a clip", async () => {
    const rvc = audioModel("rvc")!;
    const clip = audioModel("chatterbox-q8")!;
    const audio = await wav(48000, 2);
    expect(taskRequest(rvc, { action: "revoice", prompt: "", audio, pitch: 40 }, { kind: "rvc", path: "/v.pth", index: "/v.index" })).toEqual({ model: "rvc", request: {
      audio_base64: audio, options: { voice_model_path: "/v.pth", semitone_shift: 24, retrieval_index_file: "/v.index", retrieval_blend: 0.5 } } });
    const read = taskRequest(clip, { action: "make", prompt: "Hello" }, { kind: "clip", path: "/v.wav" });
    expect(read.request).toMatchObject({ text: "Hello", voice_ref: { type: "path", path: "/v.wav" } });
    const models = serverConfig(clip, "/m.gguf", 1, "vulkan", null, 4).models as { id: string; task: string }[];
    expect(models.find((m) => m.id === read.model)?.task).toBe("clon");
    expect(() => taskRequest(rvc, { action: "revoice", prompt: "", audio })).toThrow(/Pick a voice/);
  });

  it("reads a WAV's rate and length", async () => {
    expect(wavInfo(Buffer.from(await wav(22050, 2), "base64"))).toEqual({ rate: 22050, seconds: 2 });
    expect(wavInfo(Buffer.alloc(60))).toBeNull();
  });

  it("go on the freest card that holds them whole, else on the processor", () => {
    const gpus = [{ id: "a", slot: "0000:01:00.0", name: "Small", memory: 8 * gb, free: 7 * gb }, { id: "b", slot: "0000:02:00.0", name: "Large", memory: 24 * gb, free: 20 * gb }] as unknown as Gpu[];
    const devices = ["0000:01:00.0", "0000:02:00.0"].map((pci_bus_id, index) => ({ backend: "vulkan", index, description: "card", type: "gpu", pci_bus_id, memory: { total_bytes: 1, free_bytes: 1 } }));
    const cards = audioCards(`loading\n${JSON.stringify({ devices })}\n`, "vulkan", gpus);
    const song = audioModel("ace-step-1.5-turbo")!;
    const card = placeAudio(cards, audioNeed(song));
    expect(card).toMatchObject({ index: 1, gpu: { id: "b" } });
    expect(placeAudio(cards, 30 * gb)).toBeNull();
    expect(audioCards("not json", "vulkan", gpus)).toEqual([]);
    expect(serverConfig(song, "/m.gguf", 1234, "vulkan", card, 4)).toMatchObject({ models: [{ id: song.id, path: "/m.gguf" }] });
  });

  it("picks the build for the computer's system and card", () => {
    const names = ["audio-v1-bin-ubuntu-x64-vulkan.tar.gz", "audio-v1-bin-ubuntu-x64-vulkan-portable.tar.gz", "audio-v1-bin-windows-x64-cuda13.3.zip",
      "audio-v1-cudart-windows-x64-cuda13.3.zip"];
    const computer = (platform: string, avx512 = true) =>
      ({ platform, arch: "x64", cuda: "13.4", gpus: [{ vendor: "nvidia", name: "RTX 3090", memory: 24 * gb, free: 20 * gb }], cpu: { name: "", cores: 8, avx2: true, avx512 } }) as unknown as Hardware;
    expect(audioAssetsFor(names, computer("linux"))).toEqual([names[0]]);
    expect(audioAssetsFor(names, computer("linux", false))).toEqual([names[1]]);
    expect(audioAssetsFor(names, computer("win32"))).toEqual([names[2], names[3]]);
    expect(audioAssetsFor([], computer("linux"))).toEqual([]);
  });
});

describe("making sounds on an AI Node", () => {
  const servers: Server[] = [];
  afterEach(() => servers.splice(0).forEach((s) => s.close()));

  // A stand-in for audiocpp_server, answering as its API documents.
  async function standIn(answer: (body: Record<string, any>, closed: Promise<void>) => Promise<object> | object) {
    const server = createServer((request, response) => {
      if (request.url === "/health") return void response.writeHead(200).end("{}");
      const closed = new Promise<void>((resolve) => response.on("close", resolve));
      void bodyOf(request).then((body) => answer(body, closed)).then((made) => response.end(JSON.stringify(made)));
    });
    servers.push(server);
    const { hostname, port } = new URL(await listen(server));
    return { host: hostname, port: Number(port), pid: 1, onOutput() {}, onExit() {}, stop: async () => {} } as unknown as Launched;
  }

  async function aiNode(run: AudioRun, ids: string[], voices?: AiNodeVoices) {
    const config = { name: "Box", pairCode: "ABCD2345", devices: [] } as unknown as AiNodeConfig;
    const service = {
      version: "1", settings: () => config, change: async (edit: (c: AiNodeConfig) => void) => edit(config),
      audio: { voices, installed: () => ids.map((id) => audioModel(id)!), make: (_: string, request: Parameters<AudioRun["make"]>[0], signal: AbortSignal) => run.make(request, signal) },
    } as unknown as AiNodeService;
    const server = startAiServer(service, () => {});
    servers.push(server);
    const baseUrl = await listen(server);
    const paired = await fetch(`${baseUrl}/pair`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: "ABCD2345", name: "Laptop" }) });
    return { baseUrl, apiKey: (await paired.json() as { token: string }).token };
  }

  it("lists models and gives each stem of a song", async () => {
    vi.stubGlobal("FileReader", class {
      result = "";
      onload = () => {};
      readAsDataURL(blob: Blob) {
        void blob.arrayBuffer().then((data) => {
          this.result = `data:audio/wav;base64,${Buffer.from(data).toString("base64")}`;
          this.onload();
        });
      }
    });
    const stem = await wav(44100, 1);
    const run = new AudioRun(await standIn((body) => {
      expect(body.request.audio_base64.length).toBeGreaterThan(100);
      return { named_audio_outputs: ["vocals", "drums"].map((id) => ({ id, audio: stem, sample_rate: 44100, channels: 1 })) };
    }), audioModel("htdemucs")!, null);
    await run.waitReady();
    const server = await aiNode(run, ["htdemucs"]);
    expect(await offeredModels(server)).toMatchObject([{ id: "htdemucs", audio: { kind: "split" } }]);
    const made = await audioGenerate(server, { model: "htdemucs", action: "split", prompt: "", audio: wavBlob(44100, 1) });
    vi.unstubAllGlobals();
    expect(made.map((m) => m.name)).toEqual(["vocals", "drums"]);
    expect(Buffer.from(await made[0]!.blob.arrayBuffer()).toString("base64")).toBe(stem);
  });

  it("keeps voices with their license, only when they may be used", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mw-voices-"));
    const config = { voices: [] } as unknown as AiNodeConfig;
    const voices = new AiNodeVoices({ dir, settings: () => config, change: async (edit) => edit(config) });
    const run = new AudioRun(await standIn(() => ({})), audioModel("rvc")!, null);
    const server = await aiNode(run, ["rvc"], voices);
    const about = { name: "Sailor", author: "Ann", license: "CC BY 4.0", source: "https://example.org", kind: "rvc" as const };
    const post = (body: object) => fetch(`${server.baseUrl}/v1/audio/voices`, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.apiKey}` } });
    const file = Buffer.from("PK\x03\x04 weights", "latin1");
    const refused = await post({ ...about, file: file.toString("base64") });
    expect([refused.status, await refused.text()]).toEqual([400, expect.stringMatching(/permission/)]);
    expect((await post({ ...about, allowed: true, file: Buffer.from("not a voice").toString("base64") })).status).toBe(400);
    const added = await (await post({ ...about, allowed: true, file: file.toString("base64") })).json() as SavedVoice;
    expect(await audioVoices(server)).toEqual([{ ...about, id: added.id }]);
    expect(await readFile(voices.files(added.id, "rvc").path)).toEqual(file);
    expect(() => voices.files(added.id, "clip")).toThrow(/another audio model/);
    await removeAudioVoice(server, added.id);
    expect([await audioVoices(server), await readdir(dir)]).toEqual([[], []]);
    await rm(dir, { recursive: true });
  });

  it("turns away what a model can't do, and tells what went wrong", async () => {
    const run = new AudioRun(await standIn(() => ({ error: { message: "out of memory" } })), audioModel("moss-soundeffect-v2-q8")!, null);
    const server = await aiNode(run, ["moss-soundeffect-v2-q8"]);
    const ask = (request: Partial<Parameters<typeof audioGenerate>[1]>) => audioGenerate(server, { model: "moss-soundeffect-v2-q8", action: "make", prompt: "rain", ...request });
    await expect(ask({ prompt: "" })).rejects.toThrow(/sounds like/);
    await expect(ask({ model: "nope" })).rejects.toThrow(/no audio model/);
    await expect(ask({})).rejects.toThrow(/out of memory/);
  });

  it("hangs up on audio.cpp when stopped", async () => {
    let hungUp = false;
    let asked!: () => void;
    const reached = new Promise<void>((resolve) => (asked = resolve));
    const run = new AudioRun(await standIn(async (_, closed) => {
      asked();
      await closed;
      hungUp = true;
      return {};
    }), audioModel("moss-soundeffect-v2-q8")!, null);
    const stop = new AbortController();
    const made = run.make({ action: "make", prompt: "rain" }, stop.signal);
    await reached;
    stop.abort();
    await expect(made).rejects.toThrow("Stopped.");
    await vi.waitFor(() => expect(hungUp).toBe(true));
  });

  it("offers nothing from an AI Node older than audio models", async () => {
    const old = createServer((_, response) => response.writeHead(404).end("{}"));
    servers.push(old);
    expect(await offeredModels({ baseUrl: await listen(old) })).toEqual([]);
  });
});
