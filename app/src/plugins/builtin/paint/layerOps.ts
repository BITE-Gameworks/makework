// Layer changes, each with its undo step: from the layers panel and from shortcuts.
import { mergeCredits, type Credit } from "../../../core/credits";
import type { ChannelContext } from "../../types";
import { creditValues, creditsOf } from "./credits";
import { addLayer, bakeLayer, removeLayers, setLayer, type LayerValues } from "./data";
import { clipRuns, maskOf, ownerOf, siblingsIn, withInside } from "./layerTree";
import { isObject, type Layer } from "./model";
import { compositeOp, makeCanvas, type PaintDoc } from "./raster";

export type LayerOps = ReturnType<typeof layerOps>;

export function layerOps(ctx: ChannelContext, doc: PaintDoc, fileId: () => number, layers: () => Layer[], stored: () => Layer[], active: () => Layer | null,
  onActiveLayer: (id: number) => void, fail: (e: unknown) => void) {
  const api = ctx.api;
  // The flattened picture is saved again after a change of how layers show.
  const edited = () => doc.onEdit?.();
  const record = (label: string, undo: () => Promise<unknown>, redo: () => Promise<unknown>, icon = "paint-layers") =>
    ctx.history.push({ label, icon, undo: () => undo().then(edited), redo: () => redo().then(edited) });
  // The layer in use, or what the mask in use masks.
  const owner = () => ownerOf(layers(), active());
  const valuesOf = (l: Layer) => ({
    name: l.name, z: l.z, visible: l.visible, opacity: l.opacity, blend: l.blend, locked: l.locked, alpha_lock: l.alphaLock, parent_id: l.parentId, clip: l.clip, credits: JSON.stringify(l.credits),
  });
  // With what rasterized groups keep, which is deleted and brought back with them.
  const everythingIn = (l: Layer) => withInside([...layers(), ...stored()], l).map((x) => x.id);
  const change = (l: Layer, values: LayerValues, label: string) => {
    const now = valuesOf(l);
    const before = Object.fromEntries(Object.keys(values).map((k) => [k, now[k as keyof typeof now]])) as LayerValues;
    void setLayer(api, l.id, values).then(() => {
      edited();
      record(label, () => setLayer(api, l.id, before), () => setLayer(api, l.id, values));
    }, fail);
  };

  const topOf = (parentId: number | null) => (siblingsIn(layers(), parentId).at(-1)?.z ?? 0) + 1;
  const above = (l: Layer) => {
    const next = siblingsIn(layers(), l.parentId).find((x) => x.z > l.z);
    return next ? (l.z + next.z) / 2 : l.z + 1;
  };
  // Past what is clipped to it too, so a layer there doesn't come between them.
  const aboveRun = (l: Layer) => above(clipRuns(siblingsIn(layers(), l.parentId)).find((r) => r.base === l)?.clipped.at(-1) ?? l);
  // Where a new layer goes: above the one in use, or on top inside a group in use.
  const place = (): { z: number; parentId: number | null } => {
    const l = owner();
    if (!l) return { z: topOf(null), parentId: null };
    return l.kind === "group" ? { z: topOf(l.id), parentId: l.id } : { z: aboveRun(l), parentId: l.parentId };
  };
  const inGroup = (parentId: number | null): LayerValues => (parentId === null ? {} : { parent_id: parentId });
  const count = (kind: Layer["kind"]) => layers().filter((l) => l.kind === kind).length;

  const add = async (hash?: string, name?: string, credits: Credit[] = []) => {
    const { z, parentId } = place();
    const { id } = await addLayer(api, fileId(), name ?? `Layer ${count("layer") + 1}`, z, hash, { ...inGroup(parentId), ...creditValues(credits) });
    onActiveLayer(id);
    edited();
    record("Add layer", () => removeLayers(api, [id]), () => removeLayers(api, [id], false));
    return id;
  };

  // Pictures as layers in a new group, the first at the bottom, as one step to undo.
  const addGroup = async (name: string, inside: { name: string; hash: string }[], credits: Credit[]) => {
    const { id } = await addLayer(api, fileId(), name, topOf(null), undefined, { kind: "group" });
    const ids = [id];
    for (const [i, l] of inside.entries()) ids.push((await addLayer(api, fileId(), l.name, i + 1, l.hash, { parent_id: id, ...creditValues(credits) })).id);
    onActiveLayer(id);
    edited();
    record(name, () => removeLayers(api, ids), () => removeLayers(api, ids, false));
  };

  // A copy of a layer, with its mask and what is in it; the copies' ids, the layer's own first.
  const copyOf = async (l: Layer, name: string, z: number, parentId: number | null): Promise<number[]> => {
    const pixels = doc.pixels(l.id);
    const { id } = await addLayer(api, fileId(), name, z, pixels ? await doc.upload(pixels) : undefined, {
      ...inGroup(parentId), ...(l.kind === "layer" ? {} : { kind: l.kind }), ...(l.object ? { object: l.object, raster: l.raster } : {}), ...(l.clip ? { clip: true } : {}), ...creditValues(l.credits), visible: l.visible, opacity: l.opacity, blend: l.blend,
    });
    const ids = [id];
    for (const child of layers().filter((x) => x.parentId === l.id)) ids.push(...await copyOf(child, child.name, child.z, id));
    return ids;
  };
  const duplicate = async () => {
    const l = owner();
    if (!l) return;
    const names = new Set(layers().map((item) => item.name));
    const base = l.name.replace(/ copy(?: \d+)?$/, "") + " copy";
    let name = base;
    for (let i = 2; names.has(name); i++) name = base + " " + i;
    const ids = await copyOf(l, name, aboveRun(l), l.parentId);
    onActiveLayer(ids[0]!);
    edited();
    record("Duplicate layer", () => removeLayers(api, ids), () => removeLayers(api, ids, false));
  };
  // A mask in use is deleted alone.
  const remove = async () => {
    const l = active();
    if (!l) return;
    const ids = everythingIn(l);
    await removeLayers(api, ids);
    if (l.kind === "mask") onActiveLayer(l.parentId!);
    edited();
    record(l.kind === "mask" ? "Delete mask" : "Delete layer", () => removeLayers(api, ids, false), () => removeLayers(api, ids), "delete");
  };

  // Past the last layer of a group, a layer leaves it.
  const move = (direction: 1 | -1) => {
    const l = owner();
    if (!l) return;
    const beside = siblingsIn(layers(), l.parentId);
    const i = beside.indexOf(l);
    const other = beside[i + direction];
    const label = direction > 0 ? "Move layer up" : "Move layer down";
    if (!other) {
      const group = layers().find((x) => x.id === l.parentId);
      return group && change(l, { ...nextTo(l, group, direction > 0 ? "above" : "below"), parent_id: group.parentId }, label);
    }
    const beyond = beside[i + direction * 2];
    change(l, { z: beyond ? (other.z + beyond.z) / 2 : other.z + direction }, label);
  };
  const nextTo = (l: Layer, target: Layer, where: "above" | "below") => {
    const rest = siblingsIn(layers(), target.parentId).filter((x) => x.id !== l.id);
    const neighbour = rest[rest.indexOf(target) + (where === "above" ? 1 : -1)];
    return { z: neighbour ? (target.z + neighbour.z) / 2 : target.z + (where === "above" ? 1 : -1) };
  };
  // Puts `l` just above or below `target`, between it and its neighbour, or on top inside it when it is a group.
  const moveNextTo = (l: Layer, target: Layer, where: "above" | "below" | "inside") => {
    if (withInside(layers(), l).includes(target)) return;
    const parentId = where === "inside" ? target.id : target.parentId;
    const z = where === "inside" ? topOf(target.id) : nextTo(l, target, where).z;
    if (z !== l.z || parentId !== l.parentId) change(l, { z, ...(parentId === l.parentId ? {} : { parent_id: parentId }) }, "Move layer");
  };

  // What "merge down" merges into: the layer below, in the same group.
  const below = () => {
    const l = owner();
    if (!l || l.kind === "group") return null;
    const beside = siblingsIn(layers(), l.parentId);
    const under = beside[beside.indexOf(l) - 1];
    return under?.kind === "layer" ? under : null;
  };
  const mergeGroup = async (group: Layer) => {
    const flat = doc.flat(group.id);
    if (!flat) return;
    const { id } = await addLayer(api, fileId(), group.name, group.z, await doc.upload(flat), {
      ...inGroup(group.parentId), ...(group.clip ? { clip: true } : {}), ...creditValues(creditsOf(withInside([...layers(), ...stored()], group))), visible: group.visible, opacity: group.opacity, blend: group.blend,
    });
    const gone = everythingIn(group);
    await removeLayers(api, gone);
    onActiveLayer(id);
    edited();
    record("Merge group", async () => { await removeLayers(api, [id]); await removeLayers(api, gone, false); },
      async () => { await removeLayers(api, gone); await removeLayers(api, [id], false); });
  };
  const mergeDown = async () => {
    const upper = owner();
    if (upper?.kind === "group") return mergeGroup(upper);
    const lower = below();
    const raw = lower && doc.pixels(lower.id);
    const low = lower && doc.flat(lower.id);
    const up = upper && doc.flat(upper.id);
    if (!upper || !lower || !raw || !up || !low) return;
    const merged = makeCanvas(low.width, low.height);
    const m = merged.getContext("2d")!;
    m.drawImage(low, 0, 0);
    if (upper.visible) {
      const clipped = upper.clip && !lower.clip;
      if (clipped && upper.blend !== "normal") {
        const u = up.getContext("2d")!;
        u.globalCompositeOperation = "destination-in";
        u.drawImage(low, 0, 0);
      }
      m.globalAlpha = upper.opacity;
      m.globalCompositeOperation = clipped && upper.blend === "normal" ? "source-atop" : compositeOp(upper.blend);
      m.drawImage(up, 0, 0);
    }
    const [before, after] = await Promise.all([doc.upload(raw), doc.upload(merged)]);
    const gone = [...everythingIn(upper), ...layers().filter((x) => x.kind === "mask" && x.parentId === lower.id).map((x) => x.id)];
    // What is merged onto a text or shape makes pixels of it.
    const [was, is]: LayerValues[] = isObject(lower) ? [{ raster: false }, { raster: true }] : [{}, {}];
    const added = creditsOf(withInside([...layers(), ...stored()], upper));
    if (added.length) {
      was!.credits = JSON.stringify(lower.credits);
      is!.credits = JSON.stringify(mergeCredits(lower.credits, added));
    }
    await bakeLayer(api, lower.id, after, doc.strokeIds(lower.id), is);
    await removeLayers(api, gone);
    onActiveLayer(lower.id);
    edited();
    record("Merge down", async () => { await bakeLayer(api, lower.id, before, [], was); await removeLayers(api, gone, false); },
      async () => { await bakeLayer(api, lower.id, after, [], is); await removeLayers(api, gone); });
  };

  // A new group around the layer in use and what is clipped to it, or an empty one.
  const group = async () => {
    const l = owner();
    const run = l ? clipRuns(siblingsIn(layers(), l.parentId)).find((r) => r.base === l || r.clipped.includes(l)) : null;
    // Copied, since the rows change as they move.
    const moving = run ? [run.base, ...run.clipped].map((x) => ({ ...x })) : [];
    const { id } = await addLayer(api, fileId(), `Group ${count("group") + 1}`, run ? run.base.z : topOf(null), undefined, { kind: "group", ...inGroup(run?.base.parentId ?? null) });
    const into = async () => { for (const x of moving) await setLayer(api, x.id, { parent_id: id }); };
    await into();
    onActiveLayer(id);
    edited();
    record("Group layers", async () => { for (const x of moving) await setLayer(api, x.id, { parent_id: x.parentId }); await removeLayers(api, [id]); },
      async () => { await removeLayers(api, [id], false); await into(); });
  };
  const ungroup = async () => {
    const open = owner();
    if (open?.kind !== "group") return;
    const l = { ...open };
    const inside = siblingsIn(layers(), l.id).map((x) => ({ ...x }));
    const gone = [l, ...layers().filter((x) => x.kind === "mask" && x.parentId === l.id)].map((x) => x.id);
    const step = (above(open) - l.z) / (inside.length + 1);
    const out = async () => {
      for (const [i, x] of inside.entries()) await setLayer(api, x.id, { parent_id: l.parentId, z: l.z + step * i });
      await removeLayers(api, gone);
    };
    await out();
    if (inside.length) onActiveLayer(inside.at(-1)!.id);
    edited();
    record("Ungroup layers", async () => { await removeLayers(api, gone, false); for (const x of inside) await setLayer(api, x.id, { parent_id: l.id, z: x.z }); }, out);
  };

  // A mask showing all of the layer in use, or only what is in `shown` (a selection).
  const addMask = async (shown: HTMLCanvasElement | null) => {
    const l = owner();
    if (!l) return;
    const there = maskOf(layers(), l.id);
    if (there) return onActiveLayer(there.id);
    let all = shown;
    if (!all) {
      all = makeCanvas(doc.w, doc.h);
      const c = all.getContext("2d")!;
      c.fillStyle = "#ffffff";
      c.fillRect(0, 0, doc.w, doc.h);
    }
    const { id } = await addLayer(api, fileId(), "Mask", 0, await doc.upload(all), { kind: "mask", parent_id: l.id });
    onActiveLayer(id);
    edited();
    record("Add mask", () => removeLayers(api, [id]), () => removeLayers(api, [id], false), "paint-layer-mask");
  };
  // Clears for good what the mask hides, and deletes the mask.
  const applyMask = async () => {
    const l = owner();
    const mask = l && maskOf(layers(), l.id);
    const flat = l?.kind === "layer" && !isObject(l) && mask ? doc.flat(l.id) : null;
    if (!l || !mask || !flat || l.locked) return;
    const step = await doc.replace(l.id, flat, { x: 0, y: 0 });
    await removeLayers(api, [mask.id]);
    onActiveLayer(l.id);
    edited();
    record("Apply mask", async () => { await step?.undo(); await removeLayers(api, [mask.id], false); },
      async () => { await step?.redo(); await removeLayers(api, [mask.id]); }, "paint-layer-mask");
  };

  // A new layer drawn from a text, shape or picture. `made` hears its id before it is the one in use.
  const addObject = async (object: string, pixels: HTMLCanvasElement, name: string, made: (id: number) => void = () => {}) => {
    const { z, parentId } = place();
    const { id } = await addLayer(api, fileId(), name, z, await doc.upload(pixels), { ...inGroup(parentId), object });
    made(id);
    onActiveLayer(id);
    edited();
    record(`Add ${name}`, () => removeLayers(api, [id]), () => removeLayers(api, [id], false), "design-text");
  };
  // `renamed`: from and to, for a layer named after its text.
  const setObject = async (l: Pick<Layer, "id" | "object">, object: string, pixels: HTMLCanvasElement, label: string, renamed?: [string, string]) => {
    const before = await doc.savedPixels(l.id);
    const after = await doc.setPixels(l.id, pixels, { object, ...(renamed ? { name: renamed[1] } : {}) });
    record(label, () => bakeLayer(api, l.id, before, [], { object: l.object, ...(renamed ? { name: renamed[0] } : {}) }),
      () => bakeLayer(api, l.id, after, [], { object, ...(renamed ? { name: renamed[1] } : {}) }), "design-text");
  };

  // Changes what an object says without changing how it looks.
  const describeObject = async (l: Pick<Layer, "id" | "object">, object: string, label: string) => {
    await setLayer(api, l.id, { object });
    record(label, () => setLayer(api, l.id, { object: l.object }), () => setLayer(api, l.id, { object }), "link");
  };

  const canRasterize = () => {
    const l = owner();
    return !!l && (l.kind === "group" || isObject(l));
  };
  const canRevert = () => {
    const l = owner();
    return !!l && (l.wasGroup || (l.raster && l.object !== ""));
  };
  // Makes pixels of a text, shape or group, keeping what it was made from.
  const rasterize = async () => {
    const l = owner();
    if (!l || !canRasterize() || l.locked) return;
    const { id, name } = l;
    if (l.kind !== "group") {
      await setLayer(api, id, { raster: true });
      return record(`Rasterize ${name}`, () => setLayer(api, id, { raster: false }), () => setLayer(api, id, { raster: true }));
    }
    const flat = doc.flat(id, false);
    if (!flat) return;
    const hash = await doc.upload(flat);
    await bakeLayer(api, id, hash, [], { raster: true });
    onActiveLayer(id);
    record(`Rasterize ${name}`, () => bakeLayer(api, id, "", doc.strokeIds(id), { raster: false }), () => bakeLayer(api, id, hash, [], { raster: true }));
  };
  // Goes back to what it was made from; what was painted since is lost. `draw` makes a text or shape's pixels.
  const revert = async (draw: (object: string) => HTMLCanvasElement | null) => {
    const l = owner();
    if (!l || !canRevert() || l.locked) return;
    const { id, name, wasGroup } = l;
    const before = await doc.savedPixels(id);
    const pixels = wasGroup ? null : draw(l.object);
    const after = pixels ? await doc.upload(pixels) : "";
    const strokes = doc.strokeIds(id);
    await bakeLayer(api, id, after, strokes, { raster: false });
    edited();
    record(`Revert ${name}`, () => bakeLayer(api, id, before, [], { raster: true }), () => bakeLayer(api, id, after, doc.strokeIds(id), { raster: false }));
  };

  // Clears the layer's pixels as one stroke, so undo brings them back.
  const clear = async () => {
    const l = active();
    if (!l || l.locked) return;
    if (isObject(l)) return remove();
    const step = await doc.replace(l.id, makeCanvas(doc.w, doc.h), { x: 0, y: 0 });
    if (step) record("Clear layer", step.undo, step.redo, "delete");
  };
  const select = (direction: 1 | -1) => {
    const list = layers().filter((l) => l.kind !== "mask");
    const next = list[list.indexOf(owner()!) + direction];
    if (next) onActiveLayer(next.id);
  };
  return { change, add, addGroup, duplicate, remove, moveNextTo, move, below, mergeDown, group, ungroup, addMask, applyMask, clear, select, addObject, setObject, describeObject, canRasterize, canRevert, rasterize, revert };
}
