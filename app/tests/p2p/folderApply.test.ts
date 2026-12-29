// Changes made on disk, applied by the disk layouts through the real plugins.
import { describe, expect, it, vi } from "vitest";
import { ApiClient } from "../../src/api/client";
import { MockTransport } from "../../src/mock/transport";
import { diskChannels, livingRows, sha256Text } from "../../src/p2p/diskView";
import { codeDisk } from "../../src/plugins/builtin/code/disk";
import { docsDisk } from "../../src/plugins/builtin/docs/disk";
import { addPage, updatePage } from "../../src/plugins/builtin/docs/data";
import docsManifest from "../../src/plugins/builtin/docs/manifest.json";
import { addSite, removeSite } from "../../src/plugins/builtin/docs/sites";
import { filesDisk } from "../../src/plugins/builtin/files/disk";
import type { DiskApplyContext, DiskChange, DiskLayout, DiskRemoval } from "../../src/plugins/types";
import { MockBackend } from "../../src/system/backend";
import { code } from "../../src/system/code";
import { docs } from "../../src/system/docs";
import { declaredManifestFromRow, declaredPlugin, resolveDeclared } from "../../src/system/declared";
import { files } from "../../src/system/files";
import type { ClientPlugin } from "../../src/plugins/types";
import { addEdges, addPage as addDiagramPage, addShapes } from "../../src/plugins/builtin/diagram/data";
import { diagramDisk } from "../../src/plugins/builtin/diagram/disk";
import { addField, addObject, addType, setLinks, setValues } from "../../src/plugins/builtin/objects/data";
import { objectsDisk } from "../../src/plugins/builtin/objects/disk";
import objectsManifest from "../../src/plugins/builtin/objects/manifest.json";
import { addLayer, addProject, addStroke } from "../../src/plugins/builtin/paint/data";
import { paintDisk } from "../../src/plugins/builtin/paint/disk";
import paintManifest from "../../src/plugins/builtin/paint/manifest.json";
import { addSheet, setCells } from "../../src/plugins/builtin/sheets/data";
import { sheetsDisk } from "../../src/plugins/builtin/sheets/disk";
import { addNodes } from "../../src/plugins/builtin/design/data";
import { designDisk } from "../../src/plugins/builtin/design/disk";
import { defaultProps } from "../../src/plugins/builtin/design/model";
import { design } from "../../src/system/design";
import { diagram } from "../../src/system/diagram";
import { sheets } from "../../src/system/sheets";

vi.mock("../../src/core/files", async (original) => ({
  ...(await original<typeof import("../../src/core/files")>()),
  prepareUpload: async (file: File) => ({ file, url: `mwc:${"c".repeat(64)}`, existed: false }),
}));

const h = (n: number) => n.toString(16).padStart(64, "0");

const declaredFrom = (manifest: unknown, pluginId?: string) =>
  declaredPlugin(declaredManifestFromRow({ ...(pluginId && { plugin_id: pluginId }), manifest: JSON.stringify(resolveDeclared({ manifest } as unknown as ClientPlugin)) })!);

function setup(type: string, layout: DiskLayout, exportFile?: (url: string, format: string) => Promise<{ name: string; blob: Blob } | null>, docsTables = docs) {
  const backend = new MockBackend();
  backend.load(files);
  backend.load(docsTables);
  backend.load(code);
  backend.load(sheets);
  backend.load(diagram);
  backend.load(design);
  for (const manifest of [objectsManifest, paintManifest])
    backend.load(declaredFrom(manifest));
  const client = new ApiClient(new MockTransport(backend, 0));
  // As in the app (p2p/content.ts), a table the workspace doesn't have yet has no rows.
  const stored = (plugin: string, table: string) => {
    try {
      return backend.data(plugin).select(table);
    } catch {
      return [];
    }
  };
  const adopted: { path: string; moveTo?: string; text?: boolean }[] = [];
  const problems: string[] = [];
  const removals: DiskRemoval[] = [];
  // Whether adopting works: it doesn't when the file changed on disk after it was reported.
  const state = { adoptOk: true };
  const view = async () => {
    const [found] = diskChannels({
      categories: [], channels: [{ id: 1, name: "chan", type, categoryId: 0, position: 0 }], layoutFor: () => layout,
      rows: stored, kept: () => true, fileExtension: () => (type === "paint" ? ".png" : ""),
      exportFile,
    });
    await found.layout.entries(found.context);
    const context: DiskApplyContext = {
      ...found.context,
      workspaceId: "w1",
      api: (plugin) => client.plugin(plugin),
      adopt: async (change, moveTo, text) => {
        adopted.push({ path: change.path.join("/"), moveTo: moveTo?.join("/"), text });
        return state.adoptOk;
      },
      imageInfo: async () => ({ thumb: null, width: type === "paint" ? 512 : null, height: type === "paint" ? 512 : null }),
      problem: (_change, message) => problems.push(message),
      confirmRemoval: (removal) => removals.push(removal),
    };
    return { layout: found.layout, context };
  };
  const apply = async (changes: DiskChange[]) => {
    const { layout, context } = await view();
    await layout.apply!(changes, context);
  };
  const rows = (plugin: string, table: string) => livingRows(backend.data(plugin).select(table));
  // A file the app wrote, changed on disk.
  const edit = async (path: string[], change: (text: string) => string) => {
    const { layout, context } = await view();
    const written = (await layout.entries(context)).find((e) => e.path.join("/") === path.join("/")) as { text: string };
    await apply([{ kind: "changed", path, base: `text:${await sha256Text(written.text)}`, text: change(written.text), size: 1, mtimeMs: 1 }]);
  };
  return { edit, client, view, apply, rows, adopted, problems, removals, state };
}

describe("files changed on disk", () => {
  it("adds new files with their folders, takes new versions, and keeps both when both sides changed", async () => {
    const t = setup("files", filesDisk);
    const api = t.client.plugin("files");
    const { id } = await api.call<{ id: number }>("add-file", { channel_id: 1, name: "a.png", mime: "image/png", size: 1, url: `mwc:${h(1)}` });
    await t.apply([
      { kind: "added", path: ["new", "deep", "b.txt"], hash: h(2), size: 5, mtimeMs: 1 },
      { kind: "changed", path: ["a.png"], hash: h(3), base: h(1), size: 7, mtimeMs: 1 },
    ]);
    const all = t.rows("files", "files_entries");
    expect(all.map((e) => e.name).sort()).toEqual(["a.png", "b.txt", "deep", "new"]);
    expect(all.find((e) => e.id === id)?.url).toBe(`mwc:${h(3)}`);

    // Someone else's version arrived meanwhile: the one from disk becomes "a (conflict).png".
    await api.call("set-content", { entry_id: id, mime: "image/png", size: 2, url: `mwc:${h(4)}` });
    await t.apply([{ kind: "changed", path: ["a.png"], hash: h(5), base: h(3), size: 7, mtimeMs: 2 }]);
    const after = t.rows("files", "files_entries");
    expect(after.find((e) => e.id === id)?.url).toBe(`mwc:${h(4)}`);
    expect(after.find((e) => e.name === "a (conflict).png")?.url).toBe(`mwc:${h(5)}`);
    expect(t.adopted.at(-1)).toEqual({ path: "a.png", moveTo: "a (conflict).png", text: undefined });
    expect(t.problems).toEqual([]);
  });

  it("saves a plain copy of a code file edited on disk, so the next pass writes the new text", async () => {
    const t = setup("code", codeDisk);
    const api = t.client.plugin("code");
    const { id } = await api.call<{ id: number }>("add-file", { channel_id: 1, parent_id: null, name: "game.js", hash: `mwc:${h(1)}`, size: 44 });
    await t.apply([{ kind: "changed", path: ["game.js"], hash: h(2), base: `text:${h(9)}`, text: "let score = 0;\n", size: 15, mtimeMs: 1 }]);
    expect(t.rows("code", "code_files").find((f) => f.id === id)).toMatchObject({ hash: `mwc:${"c".repeat(64)}`, size: 15 });
    expect(t.adopted).toEqual([{ path: "game.js", moveTo: undefined, text: true }]);

    // A new text file is stored too, so runs and other members find its content.
    await t.apply([{ kind: "added", path: ["assets", "sprites", "coin.svg"], hash: h(3), text: "<svg/>", size: 6, mtimeMs: 1 }]);
    expect(t.rows("code", "code_files").find((f) => f.name === "coin.svg")).toMatchObject({ hash: `mwc:${"c".repeat(64)}`, size: 6 });
    expect(t.problems).toEqual([]);
  });

  it("takes a file reported again before it could be adopted as the same file, not a conflict", async () => {
    const t = setup("files", filesDisk);
    t.state.adoptOk = false;
    await t.apply([{ kind: "added", path: ["big.zip"], hash: h(7), size: 100, mtimeMs: 1 }]);
    t.state.adoptOk = true;
    await t.apply([{ kind: "added", path: ["big.zip"], hash: h(8), size: 100, mtimeMs: 2 }]);
    const all = t.rows("files", "files_entries");
    expect(all.map((e) => e.name)).toEqual(["big.zip"]);
    expect(all[0].url).toBe(`mwc:${h(8)}`);
    expect(t.adopted.at(-1)).toEqual({ path: "big.zip", moveTo: undefined, text: undefined });
  });

  it("moves and renames files moved on disk, and removes a folder whose files were all deleted", async () => {
    const t = setup("files", filesDisk);
    const api = t.client.plugin("files");
    const { id: folder } = await api.call<{ id: number }>("add-folder", { channel_id: 1, name: "old" });
    const { id: file } = await api.call<{ id: number }>("add-file", { channel_id: 1, parent_id: folder, name: "a.png", mime: "image/png", size: 1, url: `mwc:${h(1)}` });
    await api.call("add-file", { channel_id: 1, parent_id: folder, name: "b.png", mime: "image/png", size: 1, url: `mwc:${h(2)}` });
    await t.apply([{ kind: "moved", from: ["old", "a.png"], path: ["new", "renamed.png"], hash: h(1), base: h(1), size: 1, mtimeMs: 1 }]);
    const moved = t.rows("files", "files_entries").find((e) => e.id === file)!;
    expect(moved.name).toBe("renamed.png");
    expect(t.rows("files", "files_entries").find((e) => e.id === Number(moved.parent_id))?.name).toBe("new");

    const { layout, context } = await t.view();
    const removal = (await layout.removal!([{ kind: "removed", path: ["old", "b.png"], base: h(2) }], context))!;
    expect(removal.what).toBe("1 file was");
    await removal.remove();
    expect(t.rows("files", "files_entries").map((e) => e.name).sort()).toEqual(["new", "renamed.png"]);
  });
});

describe("docs changed on disk", () => {
  it("has saved sites as zips, and takes no changes to them", async () => {
    const t = setup("docs", docsDisk, undefined, declaredFrom(docsManifest, "docs"));
    const api = t.client.plugin("docs");
    await addPage(api, null, 1, null, "Guide", "Hello");
    const site = { url: "https://vite.dev/guide/", title: "Vite", scope: "section" as const, pages: 24 };
    await addSite(api, 1, site, { url: `mwc:${h(7)}`, size: 10 });
    await removeSite(api, await addSite(api, 1, { ...site, title: "Gone" }, { url: `mwc:${h(8)}`, size: 10 }));
    const { layout, context } = await t.view();
    expect((await layout.entries(context)).map((e) => [e.path.join("/"), "hash" in e ? e.hash : ""])).toEqual([["Guide.md", ""], ["_sites/Vite.zip", h(7)]]);

    await t.apply([{ kind: "added", path: ["_sites", "Vite", "pages", "index.md"], text: "# Vite", size: 1, mtimeMs: 1 }]);
    expect(t.rows("docs", "docs_pages")).toHaveLength(1);
  });

  it("merges an edited page, adds new pages under their folder's page, and renames moved ones", async () => {
    const t = setup("docs", docsDisk);
    const api = t.client.plugin("docs");
    const id = await addPage(api, null, 1, null, "Guide", "Hello");
    const written = "Hello";
    await t.apply([
      { kind: "changed", path: ["Guide.md"], text: "Hello there", base: `text:${await sha256Text(written)}`, size: 1, mtimeMs: 1 },
      { kind: "added", path: ["Guide", "Sub.md"], text: "Sub text", size: 1, mtimeMs: 1 },
      { kind: "added", path: ["Notes", "Todo.md"], text: "- one", size: 1, mtimeMs: 1 },
    ]);
    const pages = t.rows("docs", "docs_pages");
    expect(pages.find((p) => p.id === id)?.body).toBe("Hello there");
    expect(pages.find((p) => p.title === "Sub")?.parent_id).toBe(id);
    const notes = pages.find((p) => p.title === "Notes")!;
    expect(pages.find((p) => p.title === "Todo")?.parent_id).toBe(notes.id);

    await t.apply([{ kind: "moved", from: ["Guide.md"], path: ["Manual.md"], text: "Hello there", size: 1, mtimeMs: 2 }]);
    expect(t.rows("docs", "docs_pages").find((p) => p.id === id)?.title).toBe("Manual");
    expect(t.problems).toEqual([]);
  });

  it("keeps a page edited on disk and in the app as a page of its own", async () => {
    const t = setup("docs", docsDisk);
    const api = t.client.plugin("docs");
    const id = await addPage(api, null, 1, null, "Guide", "Hello");
    await updatePage(api, null, id, { body: "Hello from the app" });
    await t.apply([{ kind: "changed", path: ["Guide.md"], text: "Hello from disk", base: `text:${await sha256Text("Hello")}`, size: 1, mtimeMs: 1 }]);
    const pages = t.rows("docs", "docs_pages");
    expect(pages.find((p) => p.id === id)?.body).toBe("Hello from the app");
    expect(pages.find((p) => p.title === "Guide (conflict)")?.body).toBe("Hello from disk");
    expect(t.adopted.at(-1)).toEqual({ path: "Guide.md", moveTo: "Guide (conflict).md", text: true });
  });

  it("turns a local SVG export path back into its live Markdown embed on edits", async () => {
    const url = "makework://work/5/export/7";
    const t = setup("docs", docsDisk, async () => ({ name: "star", blob: new Blob(["<svg/>"], { type: "image/svg+xml" }) }));
    const api = t.client.plugin("docs");
    const id = await addPage(api, null, 1, null, "Guide", `![Star](${url})`);
    const { layout, context } = await t.view();
    const written = (await layout.entries(context)).find((entry) => entry.path.join("/") === "Guide.md") as { text: string };
    expect(written.text).toBe("![Star](_assets/star.svg)");
    await layout.apply!([{
      kind: "changed", path: ["Guide.md"], base: `text:${await sha256Text(written.text)}`,
      text: "![A better star](_assets/star.svg)",
    }], context);
    const [page] = await api.read("docs_pages", { id });
    expect(page.body).toBe(`![A better star](${url})`);
  });
});

describe("sheets changed on disk", () => {
  const cells = (t: ReturnType<typeof setup>) => Object.fromEntries(t.rows("sheets", "sheets_cells").map((c) => [`${c.row}:${c.col}`, c.value]));

  it("changes the cells that differ, keeps formulas, and moves them along with added rows", async () => {
    const t = setup("sheets", sheetsDisk);
    const api = t.client.plugin("sheets");
    const { id } = await addSheet(api, 1, "Costs");
    await setCells(api, id, [
      { row: 0, col: 0, value: "Wood" }, { row: 0, col: 1, value: "2" }, { row: 1, col: 0, value: "Iron, raw" }, { row: 1, col: 1, value: "3" },
      { row: 2, col: 0, value: "Sum" }, { row: 2, col: 1, value: "=SUM(B1:B2)" },
    ]);
    await t.edit(["Costs.csv"], (text) => text.replace("Wood,2", "Wood,2.50"));
    expect(cells(t)).toMatchObject({ "0:1": "2.50", "2:1": "=SUM(B1:B2)" });

    await t.edit(["Costs.csv"], (text) => text.replace('"Iron, raw",3', 'Stone,4\r\n"Iron, raw",3'));
    expect(cells(t)).toMatchObject({ "1:0": "Stone", "1:1": "4", "2:0": "Iron, raw", "3:1": "=SUM(B1:B3)" });

    await t.edit(["Costs.csv"], (text) => text.replace("Stone,4\r\n", ""));
    expect(cells(t)).toMatchObject({ "1:0": "Iron, raw", "2:1": "=SUM(B1:B2)" });
    expect(t.problems).toEqual([]);
  });

  it("makes sheets of new files, with semicolons too, and leaves a sheet changed in the app alone", async () => {
    const t = setup("sheets", sheetsDisk);
    await t.apply([{ kind: "added", path: ["Loot.csv"], text: "\uFEFFName;Gold\nGem;=2*5\n", size: 1, mtimeMs: 1 }]);
    expect(t.rows("sheets", "sheets_sheets").map((s) => s.name)).toEqual(["Loot"]);
    expect(cells(t)).toEqual({ "0:0": "Name", "0:1": "Gold", "1:0": "Gem", "1:1": "=2*5" });

    await t.apply([{ kind: "changed", path: ["Loot.csv"], base: `text:${h(1)}`, text: "Other,1", size: 1, mtimeMs: 2 }]);
    expect(cells(t)["0:0"]).toBe("Name");
    expect(t.problems).toHaveLength(1);
  });
});

describe("objects changed on disk", () => {
  it("takes changed values and links, adds new keys, asks before deleting, and refuses a file with a mistake whole", async () => {
    const t = setup("objects", objectsDisk);
    const api = t.client.plugin("objects");
    const type = (await addType(api, 1, "Item")).id;
    const damage = (await addField(api, type, "damage", "number")).id;
    const needs = (await addField(api, type, "needs", "links")).id;
    const sword = (await addObject(api, type, "Iron sword")).id;
    const ore = (await addObject(api, type, "Ore")).id;
    await setValues(api, sword, { [damage]: 5 });
    await setLinks(api, sword, needs, [ore]);

    await t.edit(["Item.json5"], (text) => text.replace("damage: 5", "damage: 7, // stronger")
      .replace('needs: ["ore"]', "needs: ['ore', 'gem']").replace(/\n {4}ore: /, "\n    gem: { name: 'Gem', damage: 1 },$&"));
    expect(t.problems).toEqual([]);
    const gem = t.rows("objects", "makework_objects_objects").find((o) => o.key === "gem")!;
    expect(gem.name).toBe("Gem");
    expect(t.rows("objects", "makework_objects_values").find((v) => v.object_id === sword)?.value).toBe("7");
    expect(t.rows("objects", "makework_objects_links").map((l) => l.target_id)).toEqual([ore, gem.id]);

    await t.edit(["Item.json5"], (text) => text.replace("damage: 7", "damage: 'lots'").replace("Gem", "Ruby"));
    expect(t.problems).toEqual(["iron_sword: damage must be a number."]);
    expect(t.rows("objects", "makework_objects_objects").find((o) => o.key === "gem")?.name).toBe("Gem");

    await t.edit(["Item.json5"], (text) => text.replace(/\n {4}gem: \{[^}]*\},/, ""));
    expect(t.rows("objects", "makework_objects_objects")).toHaveLength(3);
    expect(t.removals[0].what).toBe('The object "gem" was');
    await t.removals[0].remove();
    expect(t.rows("objects", "makework_objects_objects").map((o) => o.key).sort()).toEqual(["iron_sword", "ore"]);
  });
});

describe("diagrams changed on disk", () => {
  it("writes the page's shapes, takes changes and new parts with ids of their own, and asks before deleting", async () => {
    const t = setup("diagram", diagramDisk);
    const api = t.client.plugin("diagram");
    const { id: page } = await addDiagramPage(api, 1, "Flow");
    const [a, b] = await addShapes(api, page, [
      { kind: "rect", x: 0, y: 0, w: 100, h: 50, text: "Start" }, { kind: "rect", x: 200, y: 0, w: 100, h: 50, text: "End" },
    ]);
    await addEdges(api, page, [{ from_id: a, from_port: "e", to_id: b, to_port: "w" }]);
    const path = [".diagram", `page-${page}.json`];
    await t.edit(path, (text) => {
      const data = JSON.parse(text);
      expect(data.shapes).toHaveLength(2);
      data.shapes[0].text = "Begin";
      data.shapes.push({ id: "inner", parentId: "box", kind: "ellipse", x: 10, y: 110, w: 40, h: 40, text: "New" },
        { id: "box", kind: "container", x: 0, y: 100, w: 200, h: 100 });
      data.edges.push({ fromId: "inner", toId: b, label: "then" });
      return JSON.stringify(data);
    });
    expect(t.problems).toEqual([]);
    const shapes = t.rows("diagram", "diagram_shapes");
    const box = shapes.find((s) => s.kind === "container")!;
    const inner = shapes.find((s) => s.text === "New")!;
    expect(shapes.find((s) => s.id === a)?.text).toBe("Begin");
    expect(inner.parent_id).toBe(box.id);
    expect(t.rows("diagram", "diagram_edges").find((e) => e.label === "then")).toMatchObject({ from_id: inner.id, to_id: b });

    await t.edit(path, (text) => {
      const data = JSON.parse(text);
      data.edges = data.edges.slice(1);
      return JSON.stringify(data);
    });
    expect(t.removals[0].what).toBe('1 connector of the page "Flow" was');
    await t.removals[0].remove();
    expect(t.rows("diagram", "diagram_edges").filter((e) => e.deleted !== true)).toHaveLength(1);
  });
});

describe("design images changed on disk", () => {
  const image = async (name: string) => {
    const t = setup("design", designDisk);
    await addNodes(t.client.plugin("design"), 1, [{ kind: "image", name, x: 5, y: 6, width: 70, height: 80, url: `mwc:${h(1)}`, props: defaultProps("image") }]);
    return { ...t, layers: () => t.rows("design", "design_nodes") };
  };

  it("renames the layer of a renamed file", async () => {
    const t = await image("hair.png");
    await t.apply([{ kind: "moved", from: ["hair.png"], path: ["hair back.png"], hash: h(1), base: h(1) }]);
    expect(t.layers()).toHaveLength(1);
    expect(t.layers()[0]).toMatchObject({ name: "hair back.png", url: `mwc:${h(1)}`, x: 5, width: 70 });
    expect(t.adopted).toEqual([{ path: "hair back.png", moveTo: undefined, text: undefined }]);
    expect(t.problems).toEqual([]);
  });

  it("puts a replaced file in its layer, which keeps its place and size", async () => {
    const t = await image("hair.png");
    await t.apply([{ kind: "changed", path: ["hair.png"], hash: h(2), base: h(1) }]);
    expect(t.layers()).toHaveLength(1);
    expect(t.layers()[0]).toMatchObject({ name: "hair.png", url: `mwc:${h(2)}`, x: 5, y: 6, width: 70, height: 80 });
  });

  it("keeps both when the image was replaced in the app too", async () => {
    const t = await image("hair.png");
    await t.apply([{ kind: "changed", path: ["hair.png"], hash: h(3), base: h(2) }]);
    expect(t.layers().map((l) => [l.name, l.url])).toEqual([["hair.png", `mwc:${h(1)}`], ["hair (conflict).png", `mwc:${h(3)}`]]);
    expect(t.adopted[0].moveTo).toBe("hair (conflict).png");
  });
});

describe("pictures changed on disk", () => {
  it("uses the dimensions of a PNG added on disk for the new picture", async () => {
    const t = setup("paint", paintDisk);
    const { layout, context } = await t.view();
    context.imageInfo = async () => ({ thumb: null, width: 832, height: 1216 });
    await layout.apply!([{ kind: "added", path: ["Portrait.png"], hash: h(7) }], context);
    expect(t.rows("paint", "makework_paint_files")).toMatchObject([{ width: 832, height: 1216, scale: 1, image: `mwc:${h(7)}` }]);
  });

  it("leaves an unreadable image on disk without guessing its canvas size", async () => {
    const t = setup("paint", paintDisk);
    const { layout, context } = await t.view();
    context.imageInfo = async () => ({ thumb: null, width: null, height: null });
    await layout.apply!([{ kind: "added", path: ["Partial.png"], hash: h(8) }], context);
    expect(t.rows("paint", "makework_paint_files")).toEqual([]);
    expect(t.adopted).toEqual([]);
    expect(t.problems[0]).toContain("dimensions");
  });

  it("replaces a single layer, goes over several, and keeps both when the picture was painted in the app too", async () => {
    const t = setup("paint", paintDisk);
    const api = t.client.plugin("paint");
    const { id, layer_id } = await addProject(api, 1, { parentId: null, name: "Hero", width: 512, height: 512, scale: 1, background: "", pixelArt: false, hash: `mwc:${h(1)}` });
    const layers = () => t.rows("paint", "makework_paint_layers").map((l) => ({ name: l.name, hash: l.hash, visible: l.visible }));
    const apply = (hash: string, base: string) => t.apply([{ kind: "changed", path: ["Hero.png"], hash, base, size: 1, mtimeMs: 1 }]);

    await apply(h(2), h(1));
    expect(layers()).toEqual([{ name: "Layer 1", hash: `mwc:${h(2)}`, visible: true }]);

    await addLayer(api, id, "Hat", 2, `mwc:${h(8)}`);
    await apply(h(3), h(2));
    expect(layers()).toEqual([
      { name: "Layer 1", hash: `mwc:${h(2)}`, visible: false }, { name: "Hat", hash: `mwc:${h(8)}`, visible: false },
      { name: "From disk", hash: `mwc:${h(3)}`, visible: true },
    ]);

    await addStroke(api, { channelId: 1, fileId: id, layerId: layer_id }, { x: 0, y: 0, w: 1, h: 1 }, "over", "x");
    await apply(h(4), h(3));
    expect(t.rows("paint", "makework_paint_files").map((f) => f.name)).toEqual(["Hero", "Hero (conflict)"]);
    expect(t.problems).toEqual([]);
  });
});
