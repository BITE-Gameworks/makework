// The bookmarks view's per-device settings: pane widths, and per channel the layout.
import { createSignal } from "solid-js";
import { readJson, writeJson } from "../../../core/storage";

const sideWidthKey = "bookmarks.sideWidth";
const detailWidthKey = "bookmarks.detailWidth";
const [sideWidth, setSideWidthSignal] = createSignal<number | null>(readJson(sideWidthKey, null));
const [detailWidth, setDetailWidthSignal] = createSignal<number | null>(readJson(detailWidthKey, null));

export { sideWidth, detailWidth };
export const setSideWidth = (w: number | null) => setSideWidthSignal(w === null ? null : Math.round(Math.min(420, Math.max(160, w))));
export const saveSideWidth = () => writeJson(sideWidthKey, sideWidth());
export const setDetailWidth = (w: number | null) => setDetailWidthSignal(w === null ? null : Math.round(Math.min(900, Math.max(280, w))));
export const saveDetailWidth = () => writeJson(detailWidthKey, detailWidth());

export type Layout = "cards" | "list";
const layoutKey = (place: string) => `bookmarks.layout.${place}`;
export const lastLayout = (place: string): Layout => (readJson<string>(layoutKey(place), "cards") === "list" ? "list" : "cards");
export const rememberLayout = (place: string, layout: Layout) => writeJson(layoutKey(place), layout);
