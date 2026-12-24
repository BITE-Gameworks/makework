import { describe, expect, it } from "vitest";
import { ApiClient } from "../../src/api/client";
import type { Credit } from "../../src/core/credits";
import { MockTransport } from "../../src/mock/transport";
import { designCredits } from "../../src/plugins/builtin/design/credits";
import { addNodes } from "../../src/plugins/builtin/design/data";
import { defaultProps } from "../../src/plugins/builtin/design/model";
import { creditValues, paintCredits } from "../../src/plugins/builtin/paint/credits";
import { addLayer, addProject, setLayer } from "../../src/plugins/builtin/paint/data";
import paintManifest from "../../src/plugins/builtin/paint/manifest.json";
import soundManifest from "../../src/plugins/builtin/sound/manifest.json";
import { creditColumns, tables as soundTables, toClip } from "../../src/plugins/builtin/sound/model";
import { soundCredits } from "../../src/plugins/builtin/sound/source";
import videoManifest from "../../src/plugins/builtin/video/manifest.json";
import { tables as videoTables } from "../../src/plugins/builtin/video/model";
import { videoCredits } from "../../src/plugins/builtin/video/source";
import type { ClientPlugin, CreditSource } from "../../src/plugins/types";
import { MockBackend } from "../../src/system/backend";
import { design } from "../../src/system/design";
import { declaredManifestFromRow, declaredPlugin, resolveDeclared } from "../../src/system/declared";

function setup(manifest: object, type: string) {
  const backend = new MockBackend();
  backend.load(declaredPlugin(declaredManifestFromRow({ manifest: JSON.stringify(resolveDeclared({ manifest } as unknown as ClientPlugin)) })!));
  return new ApiClient(new MockTransport(backend, 0)).plugin(type);
}
const read = (source: CreditSource, api: ReturnType<typeof setup>, items: number[] | null = null, all = false): Promise<Credit[]> =>
  source.list({ api, channel: { id: 1 } } as unknown as Parameters<CreditSource["list"]>[0], { items, all });
const ann: Credit = { author: "Ann", license: "CC BY 4.0" };

describe("what each channel type credits", () => {
  it("Audio: the sounds of a timeline, or all it keeps", async () => {
    const api = setup(soundManifest, "sound");
    const mix = [{ title: "Rain", ...ann }, { title: "Wind", link: { channelId: 2, itemId: 3 } }];
    const add = (name: string, credits: Credit[]) => api.insert(soundTables.clips, { channel_id: 1, name, url: "mwc:x", ...creditColumns(credits) });
    const used = await add("Bird", [ann]);
    const mixed = await add("Mix", mix);
    await add("Spare", []);
    const region = (timeline_id: number, clip_id: number) => api.insert(soundTables.regions, { channel_id: 1, timeline_id, track_id: 1, clip_id });
    await region(10, used);
    await region(11, mixed);
    expect(await read(soundCredits, api, [10])).toEqual([{ title: "Bird", ...ann }]);
    expect(await read(soundCredits, api)).toEqual([{ title: "Bird", ...ann }, ...mix]);
    expect(await read(soundCredits, api, null, true)).toHaveLength(4);
    expect(toClip((await api.read(soundTables.clips, { id: mixed }))[0] as never).credits).toEqual(mix);
  });

  it("Video: generated clips by their model, linked ones by their channel, also inside other timelines", async () => {
    const api = setup(videoManifest, "video");
    const timeline = (name: string) => api.insert(videoTables.timelines, { channel_id: 1, name, width: 100, height: 100, fps: 30 });
    const [outer, inner] = [await timeline("Film"), await timeline("Intro")];
    const clip = (name: string, values: object) => api.insert(videoTables.clips, { channel_id: 1, name, kind: "video", url: "mwc:x", ...values });
    const generated = await clip("Fire", { made: JSON.stringify({ prompt: "fire", model: "Wan" }) });
    const linked = await clip("Song", { kind: "audio", link_channel: 2, link_item: 3 });
    const nested = await clip("Intro", { kind: "timeline", made: JSON.stringify({ timelineId: inner }) });
    const region = (timeline_id: number, clip_id: number) => api.insert(videoTables.regions, { channel_id: 1, timeline_id, track_id: 1, clip_id, kind: "clip", start: 0, length: 1 });
    await region(outer, nested);
    await region(outer, linked);
    await region(inner, generated);
    const fire = { title: "Fire", made: "Made with Wan" };
    const song = { title: "Song", link: { channelId: 2, itemId: 3 } };
    expect(await read(videoCredits, api, [outer])).toEqual(expect.arrayContaining([fire, song]));
    expect(await read(videoCredits, api, [outer])).toHaveLength(2);
    expect(await read(videoCredits, api, [inner])).toEqual([fire]);
  });

  it("Image: photos, models and placed pictures, and nothing for what was painted", async () => {
    const api = setup(paintManifest, "paint");
    const size = { parentId: null, width: 8, height: 8, scale: 1, background: "", pixelArt: false };
    const { id, layer_id } = await addProject(api, 1, { ...size, name: "Hero", ...creditValues([{ title: "photo.png" }]) });
    await addProject(api, 1, { ...size, name: "Painted" });
    const placed = { type: "picture", name: "Logo", url: "mwc:x", link: { channelId: 5, itemId: 6, locked: false }, x: 0, y: 0, w: 1, h: 1, angle: 0, flipX: false, flipY: false };
    await addLayer(api, id, "Logo", 2, undefined, { object: JSON.stringify(placed) });
    const logo = { title: "Logo", link: { channelId: 5, itemId: 6 } };
    expect(await read(paintCredits, api)).toEqual([{ title: "photo.png" }, logo]);
    await setLayer(api, layer_id, creditValues([ann]));
    expect(await read(paintCredits, api, [id])).toEqual([{ title: "Hero", ...ann }, logo]);
  });

  it("Image: keeps the work in a workspace with an older plugin, without the credits", async () => {
    const old = JSON.parse(JSON.stringify(paintManifest)) as typeof paintManifest;
    delete (old.data.tables.makework_paint_layers.columns as Partial<Record<string, string>>).credits;
    const api = setup(old, "paint");
    const { id, layer_id } = await addProject(api, 1, { parentId: null, name: "Hero", width: 8, height: 8, scale: 1, background: "", pixelArt: false, ...creditValues([ann]) });
    await addLayer(api, id, "Photo", 2, undefined, creditValues([ann]));
    expect(await read(paintCredits, api)).toEqual([]);
    await expect(setLayer(api, layer_id, creditValues([ann]))).rejects.toThrow(/newer Image plugin/);
  });

  it("Design: a frame's pictures, those of the components it copies, and linked work", async () => {
    const backend = new MockBackend();
    backend.load(design);
    const api = new ApiClient(new MockTransport(backend, 0)).plugin("design");
    const box = { x: 0, y: 0, width: 10, height: 10 };
    const add = async (kind: string, name: string, props: object, parent_id: number | null = null, url = "") =>
      (await addNodes(api, 1, [{ kind, name, parent_id, ...box, url, props: { ...defaultProps(kind as "frame"), ...props } } as Parameters<typeof addNodes>[2][number]]))[0]!;
    const main = await add("frame", "Card", { main: true });
    await add("image", "Photo", { credits: [ann] }, main, "mwc:a");
    const page = await add("frame", "Page", {});
    await add("frame", "Card copy", { instanceOf: main }, page);
    await add("image", "Sprite", { source: "makework://w/5/picture/6" }, page, "mwc:b");
    await add("image", "Loose", {}, null, "mwc:c");
    const sprite = { title: "Sprite", link: { channelId: 5, itemId: 6 } };
    expect(await read(designCredits, api, [page])).toEqual(expect.arrayContaining([{ title: "Photo", ...ann }, sprite]));
    expect(await read(designCredits, api, [page])).toHaveLength(2);
    expect(await read(designCredits, api)).toHaveLength(3);
  });
});
