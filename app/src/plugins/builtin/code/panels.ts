import { createSignal } from "solid-js";
import { readJson, writeJson } from "../../../core/storage";

const widthKey = "code.treeWidth";
const [treeWidth, setTreeWidthSignal] = createSignal<number | null>(readJson(widthKey, null));
export { treeWidth };
export const setTreeWidth = (value: number | null) => setTreeWidthSignal(value === null ? null : Math.max(180, Math.min(520, Math.round(value))));
export const saveTreeWidth = () => writeJson(widthKey, treeWidth());

const openKey = (place: string) => `code.open.${place}`;
export const rememberedOpen = (place: string) => readJson<number[]>(openKey(place), []);
export const rememberOpen = (place: string, ids: number[]) => writeJson(openKey(place), ids);

const expandedKey = (place: string) => `code.expanded.${place}`;
export const rememberedExpanded = (place: string) => readJson<number[]>(expandedKey(place), []);
export const rememberExpanded = (place: string, ids: number[]) => writeJson(expandedKey(place), ids);

const heightKey = "code.terminalHeight";
const [terminalHeight, setTerminalHeightSignal] = createSignal<number | null>(readJson(heightKey, null));
export { terminalHeight };
export const setTerminalHeight = (value: number | null) => setTerminalHeightSignal(value === null ? null : Math.max(120, Math.min(800, Math.round(value))));
export const saveTerminalHeight = () => writeJson(heightKey, terminalHeight());

const agentsKey = "code.agentsWidth";
const [agentsWidth, setAgentsWidthSignal] = createSignal<number | null>(readJson(agentsKey, null));
export { agentsWidth };
export const setAgentsWidth = (value: number | null) => setAgentsWidthSignal(value === null ? null : Math.max(160, Math.min(520, Math.round(value))));
export const saveAgentsWidth = () => writeJson(agentsKey, agentsWidth());
const agentsOpenKey = "code.agentsOpen";
const [agentsOpen, setAgentsOpenSignal] = createSignal<boolean>(readJson(agentsOpenKey, false));
export { agentsOpen };
export const setAgentsOpen = (open: boolean) => { setAgentsOpenSignal(open); writeJson(agentsOpenKey, open); };

// The Docs panel: for each channel whether it shows and what is folded out in it, and one height.
interface DocsPanelState { open: boolean; unfolded: string[] }
const docsKey = (place: string) => `code.docsPanel.${place}`;
export const rememberedDocs = (place: string): DocsPanelState => ({ open: false, unfolded: [], ...readJson<Partial<DocsPanelState>>(docsKey(place), {}) });
export const rememberDocs = (place: string, panel: DocsPanelState) => writeJson(docsKey(place), panel);
const docsHeightKey = "code.docsHeight";
const [docsHeight, setDocsHeightSignal] = createSignal<number | null>(readJson(docsHeightKey, null));
export { docsHeight };
export const setDocsHeight = (value: number | null) => setDocsHeightSignal(value === null ? null : Math.max(200, Math.min(900, Math.round(value))));
export const saveDocsHeight = () => writeJson(docsHeightKey, docsHeight());

// The search panel's mode: find in files, or files by name.
export type FindMode = "contents" | "names";
const findModeKey = "code.findMode";
const [findMode, setFindModeSignal] = createSignal<FindMode>(readJson<string>(findModeKey, "contents") === "names" ? "names" : "contents");
export { findMode };
export const setFindMode = (mode: FindMode) => { setFindModeSignal(mode); writeJson(findModeKey, mode); };
