import { describe, expect, it } from "vitest";
import { ApiClient } from "../../../../src/api/client";
import { MockTransport } from "../../../../src/mock/transport";
import { MockBackend } from "../../../../src/system/backend";
import { declaredManifestFromRow, declaredPlugin, resolveDeclared } from "../../../../src/system/declared";
import type { ClientPlugin } from "../../../../src/plugins/types";
import manifest from "../../../../src/plugins/builtin/paint/manifest.json";
import {
  addFolder, addLayer, addPalette, addProject, addStroke, bakeLayer, listFiles, moveFile, removeFile, removeLayers, resizeFile, restoreFile, setImage, setLayer, setMask, tables,
} from "../../../../src/plugins/builtin/paint/data";
import { loadProject, toFile } from "../../../../src/plugins/builtin/paint/model";

// The tables as every member's app serves them: from the workspace's registration of the plugin, without its code.
function setup() {
  const declared = declaredManifestFromRow({ manifest: JSON.stringify(resolveDeclared({ manifest } as unknown as ClientPlugin)) });
  const backend = new MockBackend();
  backend.load(declaredPlugin(declared!));
  return new ApiClient(new MockTransport(backend, 0)).plugin("paint");
}
const message = (e: Error) => e.message;
const project = (name: string, extra: Partial<Parameters<typeof addProject>[2]> = {}) =>
  ({ parentId: null, name, width: 64, height: 64, scale: 1, background: "", pixelArt: false, ...extra });

describe("paint data", () => {
  it("makes pictures with a first layer, in folders, and refuses pictures too big or names taken", async () => {
    const api = setup();
    const { id: folder } = await addFolder(api, 1, null, "Sprites");
    const { id, layer_id } = await addProject(api, 1, project("Hero", { parentId: folder, width: 512, height: 512, scale: 1 / 16, pixelArt: true }));
    expect((await api.read(tables.layers, { file_id: id })).map((l) => l.id)).toEqual([layer_id]);
    expect(await addProject(api, 1, project("Huge", { width: 9000, height: 10 })).catch(message)).toMatch(/at most/);
    expect(await addProject(api, 1, project("hero", { parentId: folder })).catch(message)).toMatch(/already/);
    expect(await moveFile(api, folder, folder).catch(message)).toMatch(/inside itself/);
    await removeFile(api, folder);
    expect(await listFiles(api, 1)).toEqual([]);
    await restoreFile(api, folder);
    expect((await listFiles(api, 1)).map((f) => f.name).sort()).toEqual(["Hero", "Sprites"]);
  });

  it("keeps strokes until a layer is baked, and drops them when the picture is resized", async () => {
    const api = setup();
    const { id, layer_id } = await addProject(api, 1, project("Sky"));
    const at = { channelId: 1, fileId: id, layerId: layer_id };
    const a = await addStroke(api, at, { x: 1, y: 2, w: 3, h: 4 }, "over", "AAA");
    await addStroke(api, at, { x: 1, y: 2, w: 3, h: 4 }, "over", "BBB");
    await bakeLayer(api, layer_id, `mwc:${"a".repeat(64)}`, [a]);
    expect((await api.read(tables.strokes, { file_id: id })).map((s) => s.data)).toEqual(["BBB"]);
    await resizeFile(api, id, { width: 32, height: 32, scale: 2 }, [{ id: layer_id, hash: `mwc:${"b".repeat(64)}` }]);
    expect(await api.read(tables.strokes, { file_id: id })).toEqual([]);
    expect((await api.read(tables.layers, { id: layer_id }))[0].hash).toBe(`mwc:${"b".repeat(64)}`);
    expect((await api.read(tables.files, { id }))[0].scale).toBe(2);
  });

  it("keeps layers in groups with masks and clipping, and deletes and restores them together", async () => {
    const api = setup();
    const { id, layer_id } = await addProject(api, 1, project("Grouped"));
    const { id: group } = await addLayer(api, id, "Group 1", 2, undefined, { kind: "group" });
    const { id: mask } = await addLayer(api, id, "Mask", 0, undefined, { kind: "mask", parent_id: group });
    await setLayer(api, layer_id, { parent_id: group, clip: true });
    const { layers } = await loadProject(api, id);
    expect(layers.map((l) => [l.id, l.kind, l.parentId, l.clip])).toEqual([[layer_id, "layer", group, true], [mask, "mask", group, false], [group, "group", null, false]]);
    await removeLayers(api, [group, mask, layer_id]);
    expect((await loadProject(api, id)).layers).toEqual([]);
    await removeLayers(api, [group, mask, layer_id], false);
    expect((await loadProject(api, id)).layers).toHaveLength(3);
  });

  it("shows a rasterized group as one layer, with what was in it kept to go back to", async () => {
    const api = setup();
    const { id, layer_id } = await addProject(api, 1, project("Scene"));
    const { id: group } = await addLayer(api, id, "Parts", 2, "", { kind: "group" });
    const { id: title } = await addLayer(api, id, "Title", 3, "", { parent_id: group, object: "{}" });
    const { id: mask } = await addLayer(api, id, "Mask", 4, "", { kind: "mask", parent_id: group });
    await bakeLayer(api, group, `mwc:${"e".repeat(64)}`, [], { raster: true });
    const flat = await loadProject(api, id);
    expect(flat.layers.map((l) => [l.id, l.kind, l.wasGroup])).toEqual([[layer_id, "layer", false], [mask, "mask", false], [group, "layer", true]]);
    expect(flat.stored.map((l) => [l.id, l.object])).toEqual([[title, "{}"]]);
    await bakeLayer(api, group, "", [], { raster: false });
    const back = await loadProject(api, id);
    expect(back.layers).toHaveLength(4);
    expect(back.stored).toEqual([]);
  });

  it("keeps the picture flattened: from an imported image, then as saved", async () => {
    const api = setup();
    const imported = `mwc:${"c".repeat(64)}`;
    const { id, layer_id } = await addProject(api, 1, project("Photo", { hash: imported }));
    expect((await api.read(tables.files, { id }))[0].image).toBe(imported);
    expect((await api.read(tables.layers, { id: layer_id }))[0].hash).toBe(imported);
    await setImage(api, id, `mwc:${"d".repeat(64)}`);
    expect((await api.read(tables.files, { id }))[0].image).toBe(`mwc:${"d".repeat(64)}`);
    expect(await setImage(api, id, "data:image/png;base64,AAA").catch(message)).toMatch(/content/);
  });

  it("keeps palettes' colors to #rrggbb", async () => {
    const api = setup();
    const { id } = await addPalette(api, 1, "Mine", ["#112233", "red", "#AABBCC"]);
    expect(JSON.parse(String((await api.read(tables.palettes, { id }))[0].colors))).toEqual(["#112233", "#aabbcc"]);
  });

  it("keeps the mask with the picture", async () => {
    const api = setup();
    const { id } = await addProject(api, 1, project("Masked"));
    const mask = async () => toFile((await listFiles(api, 1)).find((f) => f.id === id)!).mask;
    expect(await mask()).toBe("");
    await setMask(api, id, `mwc:${"a".repeat(64)}`);
    expect(await mask()).toBe(`mwc:${"a".repeat(64)}`);
    await setMask(api, id, "");
    expect(await mask()).toBe("");
  });
});
