// The order of a picture's layers with groups and masks: rows point at their group (or, for a mask, at what it masks).
import type { Layer } from "./model";

type Node = Pick<Layer, "id" | "kind" | "parentId" | "z" | "clip">;

// Splits off what is in rasterized groups, which shows only through the group's own pixels. A mask on such a group stays.
export function apart<L extends Node & Pick<Layer, "wasGroup">>(rows: L[]): { shown: L[]; stored: L[] } {
  const byId = new Map(rows.map((l) => [l.id, l]));
  const kept = (l: L) => {
    const seen = new Set<number>();
    for (let at: L | undefined = l; at && at.parentId !== null && !seen.has(at.id); at = byId.get(at.parentId)) {
      seen.add(at.id);
      if (at.kind !== "mask" && byId.get(at.parentId)?.wasGroup) return true;
    }
    return false;
  };
  const stored = rows.filter(kept);
  return { shown: rows.filter((l) => !stored.includes(l)), stored };
}

// Bottom first: what is in a group comes right before the group, a mask right before what it masks. Layers whose group
// is gone (or inside itself, after two members moved groups at once) are outside any; masks of nothing are left out.
export function inOrder<L extends Node>(rows: L[]): L[] {
  const byId = new Map(rows.map((l) => [l.id, l]));
  const groupOf = (l: L) => {
    const parent = l.parentId === null ? undefined : byId.get(l.parentId);
    return parent?.kind === "group" ? parent : null;
  };
  const looped = (l: L) => {
    const seen = new Set<number>();
    for (let at: L | null = l; at; at = groupOf(at)) {
      if (seen.has(at.id)) return true;
      seen.add(at.id);
    }
    return false;
  };
  const layers = rows.filter((l) => l.kind !== "mask").sort((a, b) => a.z - b.z || a.id - b.id)
    .map((l) => (l.parentId !== null && (!groupOf(l) || looped(l)) ? { ...l, parentId: null } : l));
  const masks = new Map<number, L>();
  for (const m of rows) if (m.kind === "mask" && m.parentId !== null && (masks.get(m.parentId)?.id ?? Infinity) > m.id) masks.set(m.parentId, m);
  const inside = (parentId: number | null): L[] => layers.filter((l) => l.parentId === parentId)
    .flatMap((l) => [...(l.kind === "group" ? inside(l.id) : []), ...(masks.has(l.id) ? [masks.get(l.id)!] : []), l]);
  return inside(null);
}

export const siblingsIn = <L extends Node>(layers: L[], parentId: number | null): L[] => layers.filter((l) => l.kind !== "mask" && l.parentId === parentId);
export const maskOf = <L extends Node>(layers: L[], id: number): L | undefined => layers.find((l) => l.kind === "mask" && l.parentId === id);
// What a mask masks; any other layer is its own.
export const ownerOf = <L extends Node>(layers: L[], l: L | null): L | null => (l?.kind === "mask" ? layers.find((x) => x.id === l.parentId) ?? null : l);

// A layer and all that goes with it: its mask, and for a group everything in it.
export const withInside = <L extends Node>(layers: L[], l: L): L[] =>
  [l, ...layers.filter((x) => x.parentId === l.id).flatMap((x) => withInside(layers, x))];

// Siblings as drawn: each with the ones clipped to it.
export function clipRuns<L extends Node>(siblings: L[]): { base: L; clipped: L[] }[] {
  const runs: { base: L; clipped: L[] }[] = [];
  for (const l of siblings) {
    if (l.clip && runs.length) runs[runs.length - 1]!.clipped.push(l);
    else runs.push({ base: l, clipped: [] });
  }
  return runs;
}

// The layers outside groups that aren't clipped to another, each an animation's frame with all that goes with it.
export const units = <L extends Node>(layers: L[]): L[] => clipRuns(siblingsIn(layers, null)).map((r) => r.base);
export function unitOf<L extends Node>(layers: L[], id: number | null): L | null {
  let at = layers.find((l) => l.id === id) ?? null;
  while (at && at.parentId !== null) at = layers.find((l) => l.id === at!.parentId) ?? null;
  return clipRuns(siblingsIn(layers, null)).find((r) => r.base === at || r.clipped.includes(at!))?.base ?? null;
}
