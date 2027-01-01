// The code editor's own window (`?editor=1`, electron/codeEditors.js): a folder of this computer that another program
// opened, shown in a code channel with a docs channel beside it. The channels are a workspace's, connected by hand or
// because the folder is already open in one of its channels, else those of a workspace of the folder's own that only this
// device has.
import { createEffect, createRoot, createSignal } from "solid-js";
import { addBuiltInFor } from "../plugins/workspace";
import { account } from "./account";
import { exportChannel, importChannel } from "./channelArchive";
import { desktop } from "./desktop";
import { seedPopoutTab, showOnly } from "./navigation";
import { can } from "./roles";
import { keepLocalWorkspace, listServerless, startLocalWorkspace, startWorkspace } from "./serverless";
import { readJson, writeJson } from "./storage";
import { channelNameFrom } from "./text";
import { addCategory, addChannel, findCategory, findChannel, isConnected, workspaces } from "./workspaces";

export interface EditorPlace {
  workspaceId: string;
  code: number;
  // null while the workspace has no docs channel.
  docs: number | null;
}
export interface EditorProject { key: string; name: string; shown: string }
// A channel to use, or a new one.
export type ChannelChoice = number | "new";

// `own`: the person chose the folder's own workspace, so a channel with the folder open doesn't connect by itself.
interface Remembered { place?: EditorPlace; own?: true }

const [project, setProject] = createSignal<EditorProject | null>(null);
const [place, setPlace] = createSignal<EditorPlace | null>(null);
const [ownWorkspace, setOwnWorkspace] = createSignal<string | null>(null);
const [failure, setFailure] = createSignal("");
export { failure as editorFailure, place as editorPlace, project as editorProject };

export const inOwnWorkspace = () => place() !== null && place()!.workspaceId === ownWorkspace();

const bridge = () => desktop!.code!.editor;
// A window without a folder has files alone, all in one workspace.
const projectKey = () => project()?.key ?? "files";
const projectName = () => project()?.name ?? "Files";
const memoryKey = () => `mw.editor.${account()!.id}.${projectKey()}`;
const remember = (what: Remembered) => writeJson(memoryKey(), what);

// A workspace nobody online has the data of yet stays loading.
const readyWaitMs = 20_000;
function whenReady(id: string): Promise<boolean> {
  return new Promise((resolve) => createRoot((dispose) => {
    const settle = (ready: boolean) => {
      clearTimeout(timer);
      resolve(ready);
      queueMicrotask(dispose);
    };
    const timer = setTimeout(() => settle(false), readyWaitMs);
    createEffect(() => {
      const status = workspaces.byId[id]?.status;
      if (status !== "loading") settle(status === "ready");
    });
  }));
}

const opening = new Map<string, Promise<unknown>>();
// Opens a joined workspace here; false when it can't be, or has no data yet.
export async function openJoined(id: string): Promise<boolean> {
  if (!isConnected(id)) {
    if (!opening.has(id)) opening.set(id, startWorkspace(id).finally(() => opening.delete(id)));
    await opening.get(id);
  }
  return isConnected(id) && whenReady(id);
}

const channelsOf = (workspaceId: string, type: string) => workspaces.byId[workspaceId]?.channels.filter((channel) => channel.type === type) ?? [];
// The docs channel that goes with a code channel: one of its category, else the workspace's first.
export function docsBeside(workspaceId: string, code: number | null): number | null {
  const docs = channelsOf(workspaceId, "docs");
  const category = findChannel(workspaceId, code)?.categoryId;
  return (docs.find((channel) => channel.categoryId === category) ?? docs[0])?.id ?? null;
}

// The view before lets go of its files first, so their unsaved texts are kept and come along.
async function show(next: EditorPlace): Promise<void> {
  const before = place();
  setPlace(null);
  try {
    await bridge().connect(next.workspaceId, next.code);
  } catch (e) {
    setPlace(before);
    throw e;
  }
  showOnly((id) => id === next.code || id === next.docs);
  seedPopoutTab({ workspaceId: next.workspaceId, channelId: next.code });
  setPlace(next);
}

async function openOwn(): Promise<void> {
  const id = await startOwn();
  const code = channelsOf(id, "code")[0]?.id ?? await makeChannel(id, "code", null);
  const docs = channelsOf(id, "docs")[0]?.id ?? await makeChannel(id, "docs", code);
  await show({ workspaceId: id, code, docs });
}
async function startOwn(): Promise<string> {
  const open = ownWorkspace();
  if (open) return open;
  const id = await startLocalWorkspace(projectKey(), projectName());
  if (!(await whenReady(id))) throw new Error("The editor's workspace on this computer couldn't be opened.");
  setOwnWorkspace(id);
  return id;
}

export async function startEditor(): Promise<void> {
  try {
    const state = await bridge().state();
    setProject(state.project);
    const joined = await listServerless();
    const kept = readJson<Remembered>(memoryKey(), {});
    const known = kept.own ? [] : [...(kept.place ? [kept.place] : []), ...state.openIn.map(({ workspaceId, channelId }) => ({ workspaceId, code: channelId, docs: null }))];
    for (const { workspaceId, code, docs } of known) {
      if (!joined.includes(workspaceId) || !(await openJoined(workspaceId)) || !findChannel(workspaceId, code)) continue;
      try {
        return await show({ workspaceId, code, docs: findChannel(workspaceId, docs)?.id ?? docsBeside(workspaceId, code) });
      } catch (e) {
        console.warn("The editor didn't connect:", e);
      }
    }
    await openOwn();
  } catch (e) {
    console.warn("The editor didn't open:", e);
    setFailure(e instanceof Error ? e.message : String(e));
  }
}

// A channel for the project, beside `near` when it has one. Names are unique in a category.
async function makeChannel(workspaceId: string, type: "code" | "docs", near: number | null): Promise<number> {
  const category = await categoryFor(workspaceId, near);
  const base = channelNameFrom(type === "code" ? projectName() : `${projectName()}-pages`).slice(0, 60) || type;
  const taken = new Set(workspaces.byId[workspaceId]?.allChannels.filter((channel) => channel.categoryId === category).map((channel) => channel.name));
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base}-${n}`;
  await addBuiltInFor(workspaceId, type);
  const id = await addChannel(workspaceId, category, name, type);
  await whenListed(workspaceId, id);
  return id;
}
async function categoryFor(workspaceId: string, near: number | null): Promise<number> {
  const beside = findChannel(workspaceId, near)?.categoryId;
  if (beside !== undefined && findCategory(workspaceId, beside)) return beside;
  return workspaces.byId[workspaceId]?.categories[0]?.id ?? addCategory(workspaceId, "Projects");
}
function whenListed(workspaceId: string, channelId: number): Promise<void> {
  return new Promise((resolve) => createRoot((dispose) => createEffect(() => {
    if (!findChannel(workspaceId, channelId)) return;
    resolve();
    queueMicrotask(dispose);
  })));
}

// The pages written in the project's own workspace, as a new channel of another one.
async function copyPages(workspaceId: string, near: number | null, code: number): Promise<number | null> {
  const own = ownWorkspace();
  const channel = own && channelsOf(own, "docs")[0];
  if (!own || !channel) return null;
  const { blob, rows } = await exportChannel(own, channel);
  if (!rows.length) return null;
  await addBuiltInFor(workspaceId, "docs");
  const ownCode = channelsOf(own, "code")[0];
  const id = await importChannel(workspaceId, await categoryFor(workspaceId, near), blob, undefined, {
    workspace: own, copied: new Map(ownCode ? [[ownCode.id, { channel: code, rows: new Map() }]] : []),
  });
  await whenListed(workspaceId, id);
  return id;
}

export const canAddChannels = (workspaceId: string) => can(workspaceId, "manage_channels");

export async function connectEditor(workspaceId: string, chosen: { code: ChannelChoice; docs: ChannelChoice | null }): Promise<void> {
  if (!(await openJoined(workspaceId))) throw new Error("That workspace has no data on this computer yet. Open it in MakeWork first.");
  const code = chosen.code === "new" ? await makeChannel(workspaceId, "code", typeof chosen.docs === "number" ? chosen.docs : null) : chosen.code;
  const docs = chosen.docs === "new" ? await copyPages(workspaceId, code, code) ?? await makeChannel(workspaceId, "docs", code) : chosen.docs;
  const next = { workspaceId, code, docs };
  await show(next);
  remember({ place: next });
}

// Back to the workspace only this device has.
export async function disconnectEditor(): Promise<void> {
  await openOwn();
  remember({ own: true });
}

// The folder's own workspace becomes one of the account's, on the network like any other.
export async function keepOwnWorkspace(): Promise<void> {
  const here = place();
  const own = ownWorkspace();
  if (!here || !own || here.workspaceId !== own) return;
  await keepLocalWorkspace(projectKey(), own);
  setOwnWorkspace(null);
  remember({ place: here });
}
