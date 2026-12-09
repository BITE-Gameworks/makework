// What members do in a docs channel, as plain table reads and writes (decision 0058): the checks here run on the
// device making the change. `me` is the acting member, kept as the page's last editor (null: unknown, as when
// syncing the readable folder).
import { ShownError, type PluginClient } from "../../../api/client";
import type { ApiValue } from "../../../api/types";
import { decodeEmoji, encodeEmoji } from "../../../markdown/emoji";
import { Changes } from "../../batch";
import { createLive } from "../../live";

type Row = Record<string, ApiValue>;

export const tables = { pages: "docs_pages", updates: "docs_updates" } as const;

export interface DocPage {
  id: number;
  parentId: number | null;
  title: string;
  z: number;
  updatedBy: number;
  updatedAt: string;
}

const maxTitle = 200;
const now = () => new Date().toISOString();

const toPage = (row: Row): DocPage => ({
  id: Number(row.id),
  parentId: row.parent_id == null ? null : Number(row.parent_id),
  title: decodeEmoji(String(row.title ?? "")),
  z: Number(row.z) || 0,
  updatedBy: Number(row.updated_by ?? row.author_id ?? 0),
  updatedAt: String(row.updated_at ?? row.created_at ?? ""),
});

const pageRows = async (api: PluginClient, channelId: number) =>
  (await api.read(tables.pages, { channel_id: channelId })).filter((row) => row.deleted !== true);

export async function listPages(api: PluginClient, channelId: number): Promise<DocPage[]> {
  return (await pageRows(api, channelId)).map(toPage);
}

export const createPages = (api: PluginClient, channelId: number) =>
  createLive<DocPage[]>(api, [], () => channelId, () => listPages(api, channelId));

export async function pageRow(api: PluginClient, id: number): Promise<Row> {
  const [row] = await api.read(tables.pages, { id });
  if (!row) throw new ShownError("That page no longer exists.");
  return row;
}

function title(value: string): string {
  const result = value.trim();
  if (!result || result.length > maxTitle) throw new ShownError(`Page titles are 1 to ${maxTitle} characters.`);
  return encodeEmoji(result);
}

// A page's parent is in the same channel and never the page itself or a page inside it.
async function checkParent(api: PluginClient, channelId: number, parentId: number | null, pageId?: number) {
  const byId = new Map((await api.read(tables.pages, { channel_id: channelId })).map((row) => [Number(row.id), row]));
  for (let p = parentId; p !== null;) {
    const row = byId.get(p);
    if (!row) throw new ShownError("A page's parent must be in the same channel.");
    if (p === pageId) throw new ShownError("A page can't go inside itself.");
    p = row.parent_id == null ? null : Number(row.parent_id);
  }
}

export async function addPage(api: PluginClient, me: number | null, channelId: number, parentId: number | null, name: string, body = ""): Promise<number> {
  await checkParent(api, channelId, parentId);
  const siblings = (await api.read(tables.pages, { channel_id: channelId })).filter((row) => (row.parent_id ?? null) === parentId);
  const at = now();
  return api.insert(tables.pages, {
    channel_id: channelId, parent_id: parentId, title: title(name), body: encodeEmoji(body),
    z: Math.max(0, ...siblings.map((row) => Number(row.z) || 0)) + 1,
    created_at: at, updated_by: me, updated_at: at, deleted: false,
  });
}

const editedBy = (me: number | null): Row => ({ ...(me !== null ? { updated_by: me } : {}), updated_at: now() });

export async function updatePage(api: PluginClient, me: number | null, id: number, change: { title?: string; body?: string }) {
  const values = editedBy(me);
  if (change.title !== undefined) values.title = title(change.title);
  if (change.body !== undefined) values.body = encodeEmoji(change.body);
  await api.update(tables.pages, values, { id });
}

export async function movePage(api: PluginClient, id: number, parentId: number | null, z: number) {
  const row = await pageRow(api, id);
  await checkParent(api, Number(row.channel_id), parentId, id);
  await api.update(tables.pages, { parent_id: parentId, z }, { id });
}

// Deleting only hides pages, so undo brings them back with the same ids.
const setDeleted = (api: PluginClient, ids: number[], deleted: boolean) => {
  const changes = new Changes();
  for (const id of ids) changes.update(tables.pages, { deleted }, { id });
  return changes.send(api);
};
export const removePages = (api: PluginClient, ids: number[]) => setDeleted(api, ids, true);
export const restorePages = (api: PluginClient, ids: number[]) => setDeleted(api, ids, false);

// A page's text updates, oldest first.
export async function listUpdates(api: PluginClient, pageId: number): Promise<{ id: number; data: string }[]> {
  return (await api.read(tables.updates, { page_id: pageId }))
    .map((row) => ({ id: Number(row.id), data: String(row.data) }))
    .sort((a, b) => a.id - b.id);
}

// Adds a text update (a Yjs update, base64) with the page's whole text after it, dropping the updates it `replaces`.
export async function addUpdate(api: PluginClient, me: number | null, pageId: number, data: string, body?: string, replaces: number[] = []): Promise<number> {
  if (!/^[A-Za-z0-9+/=]+$/.test(data)) throw new ShownError("A text update must be base64.");
  const page = await pageRow(api, pageId);
  const at = now();
  const changes = new Changes();
  changes.insert(tables.updates, { channel_id: Number(page.channel_id), page_id: pageId, data, created_at: at });
  for (const old of replaces) changes.delete(tables.updates, { id: old, page_id: pageId });
  changes.update(tables.pages, { ...editedBy(me), ...(body !== undefined ? { body } : {}) }, { id: pageId });
  const [id] = await changes.send(api);
  return id!;
}

// Every page with its text, for exports.
export async function allBodies(api: PluginClient, channelId: number): Promise<Map<number, string>> {
  const rows = await api.read(tables.pages, { channel_id: channelId });
  return new Map(rows.map((r) => [Number(r.id), decodeEmoji(String(r.body ?? ""))]));
}
