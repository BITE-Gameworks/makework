import { describe, expect, it } from "vitest";
import { ApiClient } from "../../../../src/api/client";
import { MockTransport } from "../../../../src/mock/transport";
import { MockBackend } from "../../../../src/system/backend";
import { declaredManifestFromRow, declaredPlugin, resolveDeclared } from "../../../../src/system/declared";
import type { ClientPlugin } from "../../../../src/plugins/types";
import manifest from "../../../../src/plugins/builtin/sound/manifest.json";
import { applySampleEffects, encodeWav, newEffect, parseEffects } from "../../../../src/plugins/builtin/sound/effects";
import { regionColumns, toRegion } from "../../../../src/plugins/builtin/sound/model";

async function soundApi() {
  const declared = declaredManifestFromRow({ manifest: JSON.stringify(resolveDeclared({ manifest } as unknown as ClientPlugin)) });
  const backend = new MockBackend();
  backend.load(declaredPlugin(declared!));
  return new ApiClient(new MockTransport(backend)).plugin("sound");
}

describe("sound", () => {
  it("keeps source credit and file refs in the right channel", async () => {
    const api = await soundApi();
    const clip = { channel_id: 1, name: "Bird", url: "mwc:test", mime: "audio/wav", size: 84, credit: "Creator", duration: 1.5 };
    await api.insert("makework_sound_clips", clip);
    expect(await api.read("makework_sound_clips", { channel_id: 1 })).toMatchObject([clip]);
    expect(await api.read("makework_sound_clips", { channel_id: 2 })).toEqual([]);
  });

  it("stores regions with their effects", async () => {
    const api = await soundApi();
    const region = { timelineId: 1, trackId: 2, clipId: 3, start: 1.5, offset: 0.25, length: 2, gain: 0.5, fadeIn: 0.1, fadeOut: 0.2, rate: 1.25, effects: [newEffect("echo")] };
    const id = await api.insert("makework_sound_regions", { channel_id: 1, ...regionColumns(region) });
    const [row] = await api.read("makework_sound_regions", { id });
    expect(toRegion(row!)).toEqual({ id, ...region });
  });

  it("drops unknown effects and fills missing values", () => {
    expect(parseEffects('[{"type":"nope"},{"type":"echo","values":{"time":1}}]')).toEqual([
      { type: "echo", on: true, values: { ...newEffect("echo").values, time: 1 } },
    ]);
  });

  it("runs sample effects in order and leaves the source alone", () => {
    const source = [new Float32Array([0, 0.25, 0.5])];
    const out = applySampleEffects(source, [newEffect("reverse"), { ...newEffect("normalize"), values: { db: 0 } }], 8);
    expect([...out[0]!]).toEqual([1, 0.5, 0]);
    expect([...source[0]!]).toEqual([0, 0.25, 0.5]);
  });

  it("encodes 16 and 24-bit WAV", async () => {
    const data = new Float32Array([1, -1]);
    const audio = { length: 2, sampleRate: 8, numberOfChannels: 1, getChannelData: () => data };
    const wav16 = new DataView(await encodeWav(audio, 16).arrayBuffer());
    expect([wav16.getUint16(34, true), wav16.getUint32(40, true), wav16.getInt16(44, true), wav16.getInt16(46, true)]).toEqual([16, 4, 32767, -32767]);
    const wav24 = new DataView(await encodeWav(audio, 24).arrayBuffer());
    expect([wav24.getUint32(40, true), wav24.getUint8(44), wav24.getUint8(45), wav24.getUint8(46)]).toEqual([6, 255, 255, 127]);
  });
});
