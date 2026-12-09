// Design layers, pages and palettes through the plugin's plain writes.
import { describe, expect, it } from "vitest";
import { ApiClient } from "../../../../src/api/client";
import { MockBackend } from "../../../../src/system/backend";
import { design } from "../../../../src/system/design";
import { MockTransport } from "../../../../src/mock/transport";
import {
  addNodes, listNodes, paletteAction, readPage, readPalettes, removeNodes, restoreNodes, setPage, setPalette, updateNodes, type NewNode,
} from "../../../../src/plugins/builtin/design/data";
import { defaultProps, type NodeKind } from "../../../../src/plugins/builtin/design/model";

function client() {
  const backend = new MockBackend();
  backend.load(design);
  return new ApiClient(new MockTransport(backend, 0)).plugin("design");
}

const layer = (kind: NodeKind, name: string, more: Partial<NewNode> = {}): NewNode =>
  ({ kind, name, x: 0, y: 0, width: 100, height: 50, props: defaultProps(kind), ...more });

describe("design data", () => {
  it("adds nested layers in one go, stacks them, and checks parents", async () => {
    const api = client();
    const ids = await addNodes(api, 1, [layer("frame", "Frame 1", { ref: "f" }), layer("rect", "A", { parent_ref: "f" }), layer("text", "B", { parent_ref: "f" })]);
    const nodes = await listNodes(api, 1);
    expect(nodes.map((n) => n.parentId)).toEqual([null, ids[0], ids[0]]);
    expect(nodes[2].z).toBeGreaterThan(nodes[1].z);
    await expect(addNodes(api, 1, [layer("blob" as NodeKind, "x")])).rejects.toThrow(/Unknown layer kind/);
    await expect(addNodes(api, 1, [layer("rect", "x", { parent_id: ids[1] })])).rejects.toThrow(/frames and groups/);
    await expect(updateNodes(api, new Map([[ids[0], { parentId: ids[0] }]]))).rejects.toThrow(/inside itself/);
  });

  it("adds more layers than one commit takes, linking children to parents of earlier commits", async () => {
    const api = client();
    const nodes = [layer("frame", "top", { ref: "top" }), ...Array.from({ length: 1200 }, (_, i) => layer("rect", `child-${i}`, { parent_ref: "top" }))];
    const ids = await addNodes(api, 1, nodes);
    expect(ids).toHaveLength(1201);
    const listed = await listNodes(api, 1);
    expect(listed.filter((n) => n.parentId === ids[0])).toHaveLength(1200);
    await removeNodes(api, ids);
    expect(await listNodes(api, 1)).toEqual([]);
  });

  it("updates several layers, and removes and restores them", async () => {
    const api = client();
    const ids = await addNodes(api, 1, [layer("rect", "A"), layer("ellipse", "B")]);
    await updateNodes(api, new Map([[ids[0], { name: "C", x: 5 }], [ids[1], { z: 0 }]]));
    expect((await listNodes(api, 1)).find((n) => n.id === ids[0])!.name).toBe("C");
    await removeNodes(api, ids);
    expect(await listNodes(api, 1)).toEqual([]);
    await restoreNodes(api, [ids[1]]);
    expect((await listNodes(api, 1)).map((n) => n.id)).toEqual([ids[1]]);
  });

  it("keeps colors with a value per palette", async () => {
    const api = client();
    const { id: brand } = await paletteAction(api, "add-color", { channel_id: 1, name: "Brand", value: "#FF0000" });
    let lists = await readPalettes(api, 1);
    expect(lists.palettes).toHaveLength(1);
    const light = Number(lists.palettes[0].id);
    const { id: dark } = await paletteAction(api, "add-palette", { channel_id: 1, name: "Dark", copy_from: light });
    await paletteAction(api, "set-color", { palette_id: dark!, color_id: brand!, value: "#00ff00" });
    lists = await readPalettes(api, 1);
    const value = (p: number) => lists.values.find((v) => v.palette_id === p && v.color_id === brand)?.value;
    expect([value(light), value(dark!)]).toEqual(["#ff0000", "#00ff00"]);
    await setPalette(api, 1, dark!);
    expect((await readPage(api, 1))?.palette_id).toBe(dark);
    await paletteAction(api, "remove-palette", { id: dark! });
    expect((await readPalettes(api, 1)).palettes.map((p) => p.id)).toEqual([light]);
    await expect(paletteAction(api, "set-color", { palette_id: light, color_id: brand!, value: "red" })).rejects.toThrow(/#1e1e1e/);
  });

  it("moves colors in their list", async () => {
    const api = client();
    const { id: a } = await paletteAction(api, "add-color", { channel_id: 1, name: "A", value: "#000000" });
    const { id: b } = await paletteAction(api, "add-color", { channel_id: 1, name: "B", value: "#ffffff" });
    await paletteAction(api, "move-color", { id: b!, z: 0.5 });
    const { colors } = await readPalettes(api, 1);
    expect(colors.slice().sort((x, y) => Number(x.z) - Number(y.z)).map((c) => c.id)).toEqual([b, a]);
  });

  it("lets groups hold layers and keeps the page background", async () => {
    const api = client();
    const ids = await addNodes(api, 1, [layer("group", "Group 1", { ref: "g" }), layer("rect", "A", { parent_ref: "g" })]);
    expect((await listNodes(api, 1)).find((n) => n.id === ids[1])!.parentId).toBe(ids[0]);
    await setPage(api, 1, "ref:7");
    expect((await readPage(api, 1))?.background).toBe("ref:7");
    await setPage(api, 1, "");
    expect((await readPage(api, 1))?.background).toBe("");
    await expect(setPage(api, 1, "blue")).rejects.toThrow(/background/);
  });
});
