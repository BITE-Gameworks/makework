import { describe, expect, it } from "vitest";
import { historyFor } from "../../../../src/core/history";
import { objectHistory } from "../../../../src/plugins/builtin/objects/history";
import { ApiClient } from "../../../../src/api/client";
import { MockTransport } from "../../../../src/mock/transport";
import { MockBackend } from "../../../../src/system/backend";
import { declaredManifestFromRow, declaredPlugin, resolveDeclared } from "../../../../src/system/declared";
import type { ClientPlugin } from "../../../../src/plugins/types";
import manifest from "../../../../src/plugins/builtin/objects/manifest.json";
import {
  addField, addObject, addType, deleteObjects, duplicateObject, loadCatalog, readWith, setField, setLinks, setValues,
} from "../../../../src/plugins/builtin/objects/data";
import { exportText, objectMatcher, objectSorter, tables } from "../../../../src/plugins/builtin/objects/model";

// Enough of JSON5 for what the export writes: bare keys and trailing commas.
const parseJson5 = (text: string) =>
  JSON.parse(text.replace(/^(\s*)([A-Za-z_$][\w$]*):/gm, '$1"$2":').replace(/,(\s*[}\]])/g, "$1"));

// The tables as every member's app serves them: from the workspace's registration of the plugin, without its code.
// `withoutBatch`: as apps from before the declared plugins' `batch` serve them.
function setup(withoutBatch = false) {
  const declared = declaredManifestFromRow({ manifest: JSON.stringify(resolveDeclared({ manifest } as unknown as ClientPlugin)) });
  const plugin = declaredPlugin(declared!);
  const backend = new MockBackend();
  backend.load(withoutBatch ? { ...plugin, register: (context) => plugin.register({ ...context, onApi: () => undefined }) } : plugin);
  return new ApiClient(new MockTransport(backend)).plugin("objects");
}

describe("objects data", () => {
  it("replays edits on the recreated object across channel switches and repeated redo", async () => {
    const api = setup();
    const history = historyFor("objects-replay");
    const type = (await addType(api, 1, "Item")).id;
    const field = (await addField(api, type, "damage", "number")).id;
    const create = () => addObject(api, type, "Sword");
    const { id } = await create();
    objectHistory(history, api).added("add", id, create);
    const sword = objectHistory(history, api).reference(id);
    const redo = () => setValues(api, sword.id, { [field]: 12 });
    await redo();
    history.push({ label: "damage", undo: () => setValues(api, sword.id, { [field]: null }), redo });
    for (let pass = 0; pass < 2; pass++) {
      await history.goTo(0);
      await history.goTo(2);
      const catalog = await loadCatalog(readWith(api), 1);
      expect(catalog.objects[0]!.values[field]).toBe(12);
    }
  });

  it("keeps typed values and links, and exports them by type and key with defaults", async () => {
    const api = setup();
    const item = (await addType(api, 1, "Item")).id;
    const damage = (await addField(api, item, "damage", "number", { default: 5 })).id;
    const rarity = (await addField(api, item, "rarity", "choice", { options: ["common", "rare"] })).id;
    const upgrades = (await addField(api, item, "upgrades", "links", { target: item })).id;
    const sword = await addObject(api, item, "Iron Sword");
    const rune = await addObject(api, item, "Fire Rune");
    expect(sword.key).toBe("iron_sword");
    expect((await addObject(api, item, "Iron sword!")).key).toBe("iron_sword_2");

    await setValues(api, sword.id, { [damage]: 12, [rarity]: "rare" });
    await setLinks(api, sword.id, upgrades, [rune.id]);
    await expect(setValues(api, sword.id, { [damage]: "lots" })).rejects.toThrow(/number/);
    await expect(addField(api, item, "Name", "text")).rejects.toThrow(/name/);
    await expect(addType(api, 1, "item")).rejects.toThrow(/already/);

    const catalog = await loadCatalog(readWith(api), 1);
    const tree = JSON.parse(exportText(catalog, "json"));
    expect(tree.Item.iron_sword).toEqual({ name: "Iron Sword", damage: 12, rarity: "rare", upgrades: ["fire_rune"] });
    expect(tree.Item.fire_rune).toEqual({ name: "Fire Rune", damage: 5, rarity: "common", upgrades: [] });
    expect(parseJson5(exportText(catalog, "json5"))).toEqual(tree);

    expect(catalog.objects.filter(objectMatcher(catalog, "damage>10")).map((o) => o.key)).toEqual(["iron_sword"]);
    expect(catalog.objects.filter(objectMatcher(catalog, "upgrades:fire")).map((o) => o.key)).toEqual(["iron_sword"]);
    expect(catalog.objects.filter(objectMatcher(catalog, "name:rune")).map((o) => o.key)).toEqual(["fire_rune"]);

    const copy = await duplicateObject(api, sword.id);
    expect(JSON.parse(exportText(await loadCatalog(readWith(api), 1), "json")).Item[copy.key].upgrades).toEqual(["fire_rune"]);
    await deleteObjects(api, [rune.id]);
    expect(await api.read(tables.links)).toEqual([]);
  });

  it("keeps files as content refs, exports their names, and orders by any column", async () => {
    const api = setup();
    const card = (await addType(api, 1, "Card")).id;
    const art = (await addField(api, card, "art", "file")).id;
    const cost = (await addField(api, card, "cost", "number")).id;
    const imp = await addObject(api, card, "Imp");
    const dragon = await addObject(api, card, "Dragon");
    const url = `mwc:${"a".repeat(64)}`;
    await setValues(api, imp.id, { [art]: { url, name: "imp.png", mime: "image/png", size: 10, thumb: null }, [cost]: 3 });
    await setValues(api, dragon.id, { [cost]: 1 });
    await expect(setValues(api, dragon.id, { [art]: "not a file" })).rejects.toThrow("must be a file");

    const catalog = await loadCatalog(readWith(api), 1);
    expect(catalog.objects.find((o) => o.id === imp.id)!.values[art]).toMatchObject({ url, name: "imp.png" });
    expect(parseJson5(exportText(catalog, "json5")).Card).toMatchObject({ imp: { art: "imp.png" }, dragon: { art: null } });
    expect(catalog.objects.filter(objectMatcher(catalog, "imp.png")).map((o) => o.name)).toEqual(["Imp"]);
    expect([...catalog.objects].sort(objectSorter(catalog, cost, false)).map((o) => o.name)).toEqual(["Dragon", "Imp"]);
    expect([...catalog.objects].sort(objectSorter(catalog, "name", true)).map((o) => o.name)).toEqual(["Imp", "Dragon"]);
  });

  it("makes the same changes one at a time where the app has no batch", async () => {
    const api = setup(true);
    const type = (await addType(api, 1, "Place")).id;
    const near = (await addField(api, type, "near", "links")).id;
    const town = await addObject(api, type, "Town");
    const lake = await addObject(api, type, "Lake");
    await setLinks(api, town.id, near, [lake.id]);
    const copy = await duplicateObject(api, town.id);
    expect((await loadCatalog(readWith(api), 1)).objects.find((o) => o.id === copy.id)?.links[near]).toEqual([lake.id]);
    await deleteObjects(api, [lake.id]);
    expect(await api.read(tables.links)).toEqual([]);
  });

  it("shows values in a field's current kind, and drops links when it stops holding them", async () => {
    const api = setup();
    const type = (await addType(api, 1, "Enemy")).id;
    const hp = (await addField(api, type, "hp", "text")).id;
    const friend = (await addField(api, type, "friend", "links")).id;
    const [a, b, c] = await Promise.all(["Slime", "Bat", "Rat"].map((n) => addObject(api, type, n).then((o) => o.id)));
    await setValues(api, a, { [hp]: "40" });
    await setLinks(api, a, friend, [b, c]);

    await setField(api, hp, { kind: "number" });
    await setField(api, friend, { kind: "link" });
    const slime = (await loadCatalog(readWith(api), 1)).objects.find((o) => o.id === a)!;
    expect(slime.values[hp]).toBe(40);
    expect(slime.links[friend]).toEqual([b]);

    await setField(api, friend, { kind: "text" });
    expect(await api.read(tables.links)).toEqual([]);
  });
});
