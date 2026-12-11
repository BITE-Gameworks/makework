// Layer changes, each with its undo step: from the layers panel and from shortcuts.
import type { ChannelContext } from "../../types";
import { addLayer, bakeLayer, removeLayer, setLayer } from "./data";
import { type Layer } from "./model";
import { compositeOp, makeCanvas, type PaintDoc } from "./raster";

export type LayerOps = ReturnType<typeof layerOps>;

export function layerOps(ctx: ChannelContext, doc: PaintDoc, fileId: () => number, layers: () => Layer[], active: () => Layer | null,
  onActiveLayer: (id: number) => void, fail: (e: unknown) => void) {
  // The flattened picture is saved again after a change of how layers show.
  const edited = () => doc.onEdit?.();
  const change = (l: Layer, values: Parameters<typeof setLayer>[2], label: string) => {
    const before = Object.fromEntries(Object.keys(values).map((k) => [k, ({
      name: l.name, z: l.z, visible: l.visible, opacity: l.opacity, blend: l.blend, locked: l.locked, alpha_lock: l.alphaLock,
    } as Record<string, unknown>)[k]])) as Parameters<typeof setLayer>[2];
    void setLayer(ctx.api, l.id, values).then(() => {
      edited();
      ctx.history.push({ label, icon: "paint-layers", undo: () => setLayer(ctx.api, l.id, before).then(edited), redo: () => setLayer(ctx.api, l.id, values).then(edited) });
    }, fail);
  };
  const zAbove = (l: Layer | null) => {
    if (!l) return (layers()[layers().length - 1]?.z ?? 0) + 1;
    const above = layers().find((x) => x.z > l.z);
    return above ? (l.z + above.z) / 2 : l.z + 1;
  };
  const add = async (hash?: string, name?: string) => {
    const z = zAbove(active());
    const { id } = await addLayer(ctx.api, fileId(), name ?? `Layer ${layers().length + 1}`, z, hash);
    onActiveLayer(id);
    edited();
    ctx.history.push({ label: "Add layer", icon: "paint-layers", undo: () => removeLayer(ctx.api, id), redo: () => removeLayer(ctx.api, id, false) });
    return id;
  };
  const duplicate = async () => {
    const l = active();
    const pixels = l && doc.pixels(l.id);
    if (!l || !pixels) return;
    await add(await doc.upload(pixels), `${l.name} copy`);
  };
  const remove = async () => {
    const l = active();
    if (!l) return;
    await removeLayer(ctx.api, l.id);
    edited();
    ctx.history.push({ label: "Delete layer", icon: "delete", undo: () => removeLayer(ctx.api, l.id, false), redo: () => removeLayer(ctx.api, l.id) });
  };
  const move = (direction: 1 | -1) => {
    const l = active();
    if (!l) return;
    const i = layers().indexOf(l);
    const other = layers()[i + direction];
    if (!other) return;
    const beyond = layers()[i + direction * 2];
    const z = beyond ? (other.z + beyond.z) / 2 : other.z + direction;
    change(l, { z }, direction > 0 ? "Move layer up" : "Move layer down");
  };
  // Puts `l` just above or below `target`, between it and its neighbour.
  const moveNextTo = (l: Layer, target: Layer, where: "above" | "below") => {
    if (l.id === target.id) return;
    const rest = layers().filter((x) => x.id !== l.id);
    const i = rest.indexOf(target);
    const neighbour = rest[where === "above" ? i + 1 : i - 1];
    const step = where === "above" ? 1 : -1;
    const z = neighbour ? (target.z + neighbour.z) / 2 : target.z + step;
    if (z !== l.z) change(l, { z }, "Move layer");
  };
  const mergeDown = async () => {
    const upper = active();
    const i = upper ? layers().indexOf(upper) : -1;
    const lower = layers()[i - 1];
    const up = upper && doc.pixels(upper.id);
    const low = lower && doc.pixels(lower.id);
    if (!upper || !lower || !up || !low) return;
    const merged = makeCanvas(low.width, low.height);
    const m = merged.getContext("2d")!;
    m.drawImage(low, 0, 0);
    if (upper.visible) {
      m.globalAlpha = upper.opacity;
      m.globalCompositeOperation = compositeOp(upper.blend);
      m.drawImage(up, 0, 0);
    }
    const [before, after] = await Promise.all([doc.upload(low), doc.upload(merged)]);
    const strokes = doc.strokeIds(lower.id);
    await bakeLayer(ctx.api, lower.id, after, strokes);
    await removeLayer(ctx.api, upper.id);
    onActiveLayer(lower.id);
    edited();
    ctx.history.push({
      label: "Merge down", icon: "paint-layers",
      undo: async () => { await bakeLayer(ctx.api, lower.id, before, []); await removeLayer(ctx.api, upper.id, false); },
      redo: async () => { await bakeLayer(ctx.api, lower.id, after, []); await removeLayer(ctx.api, upper.id); },
    });
  };
  // Clears the layer's pixels as one stroke, so undo brings them back.
  const clear = async () => {
    const l = active();
    if (!l || l.locked) return;
    const step = await doc.replace(l.id, makeCanvas(doc.w, doc.h), { x: 0, y: 0 });
    if (step) ctx.history.push({ label: "Clear layer", icon: "delete", undo: step.undo, redo: step.redo });
  };
  const select = (direction: 1 | -1) => {
    const list = layers();
    const next = list[list.indexOf(active()!) + direction];
    if (next) onActiveLayer(next.id);
  };
  return { change, add, duplicate, remove, moveNextTo, move, mergeDown, clear, select };
}
