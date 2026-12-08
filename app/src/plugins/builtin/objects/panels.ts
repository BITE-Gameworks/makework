// The objects view's per-device settings: pane widths, and per channel the type open, the layout and the order.
import { createSignal } from "solid-js";
import { readJson, writeJson } from "../../../core/storage";
import type { SortColumn } from "./model";

const typesWidthKey = "objects.typesWidth";
const detailWidthKey = "objects.detailWidth";
const [typesWidth, setTypesWidthSignal] = createSignal<number | null>(readJson(typesWidthKey, null));
const [detailWidth, setDetailWidthSignal] = createSignal<number | null>(readJson(detailWidthKey, null));

export { typesWidth, detailWidth };
export const setTypesWidth = (w: number | null) => setTypesWidthSignal(w === null ? null : Math.round(Math.min(420, Math.max(140, w))));
export const saveTypesWidth = () => writeJson(typesWidthKey, typesWidth());
export const setDetailWidth = (w: number | null) => setDetailWidthSignal(w === null ? null : Math.round(Math.min(900, Math.max(260, w))));
export const saveDetailWidth = () => writeJson(detailWidthKey, detailWidth());

const typeKey = (place: string) => `objects.type.${place}`;
export const lastType = (place: string) => readJson<number | null>(typeKey(place), null);
export const rememberType = (place: string, id: number | null) => writeJson(typeKey(place), id);

export type ObjectsLayout = "list" | "cards";
const layoutKey = (place: string) => `objects.layout.${place}`;
export const lastLayout = (place: string): ObjectsLayout => (readJson<string>(layoutKey(place), "list") === "cards" ? "cards" : "list");
export const rememberLayout = (place: string, layout: ObjectsLayout) => writeJson(layoutKey(place), layout);

export type SortBy = { column: SortColumn; descending: boolean } | null;
const sortKey = (place: string) => `objects.sort.${place}`;
export const lastSort = (place: string) => readJson<SortBy>(sortKey(place), null);
export const rememberSort = (place: string, sort: SortBy) => writeJson(sortKey(place), sort);
