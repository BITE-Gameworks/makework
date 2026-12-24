// What members and bots do in a bookmarks channel, as plain table reads and writes. The tables are a declared plugin's
// (manifest.json), which every member replays without running this code; the checks here run on the device making
// the change.
import { ShownError, type PluginClient } from "../../../api/client";
import { hostName } from "../../../core/text";
import { encodeEmoji } from "../../../markdown/emoji";
import { tagColorFor, tagNameOf } from "../../../ui/tagColors";
import { Changes } from "../../batch";
import { createLive } from "../../live";
import { emptyLibrary, libraryFrom, linkFrom, live, tables, type Library, type Row } from "./model";

const maxTitle = 300;
const maxText = 20_000;
const maxNote = 100_000;
const maxExcerpt = 2000;
const maxListName = 60;
// An image's preview kept with a picture bookmark (core/files.ts makes them about 240 px).
const maxThumb = 60_000;

const now = () => new Date().toISOString();
const clip = (value: string, max: number) => encodeEmoji(value.trim()).slice(0, max);

export async function loadLibrary(api: Pick<PluginClient, "read">, channelId: number): Promise<Library> {
  const where = { channel_id: channelId };
  const [items, tags, itemTags, lists, listItems] = await Promise.all([
    api.read(tables.items, where), api.read(tables.tags, where), api.read(tables.itemTags, where),
    api.read(tables.lists, where), api.read(tables.listItems, where),
  ]);
  return libraryFrom({ items, tags, itemTags, lists, listItems });
}

export const createLibrary = (api: PluginClient, channelId: number) =>
  createLive<Library>(api, emptyLibrary(), () => channelId, () => loadLibrary(api, channelId));

async function one(api: PluginClient, table: string, id: number, what: string): Promise<Row> {
  const [row] = await api.read(table, { id });
  if (!row || !live(row)) throw new ShownError(`That ${what} no longer exists.`);
  return row;
}

// ---- bookmarks

// A link to read later; its preview (title, picture, text) is filled in by a device that can read the page.
export async function addLink(api: PluginClient, channelId: number, typed: string, extra: { title?: string; note?: string } = {}): Promise<{ id: number }> {
  const url = linkFrom(typed);
  if (!url) throw new ShownError("That isn't a web address (http or https).");
  const existing = (await api.read(tables.items, { channel_id: channelId })).find((r) => live(r) && r.url === url);
  if (existing) throw new ShownError("That link is already saved here.");
  const at = now();
  return { id: await api.insert(tables.items, {
    channel_id: channelId, kind: "link", url, site: hostName(url), title: clip(extra.title ?? "", maxTitle), note: clip(extra.note ?? "", maxNote),
    fetched: "", favorite: false, archived: false, auto_tagged: false, created_at: at, updated_at: at, deleted: false,
  }) };
}

export async function addNote(api: PluginClient, channelId: number, note: string, title = ""): Promise<{ id: number }> {
  if (!note.trim()) throw new ShownError("Write something to keep.");
  const at = now();
  return { id: await api.insert(tables.items, {
    channel_id: channelId, kind: "note", note: clip(note, maxNote), title: clip(title, maxTitle), fetched: "ok",
    favorite: false, archived: false, auto_tagged: false, created_at: at, updated_at: at, deleted: false,
  }) };
}

export interface StoredPicture { url: string; name: string; mime: string; thumb: string | null; width?: number | null; height?: number | null }

export async function addPicture(api: PluginClient, channelId: number, file: StoredPicture): Promise<{ id: number }> {
  if (!file.mime.startsWith("image/")) throw new ShownError("Only pictures can be kept this way.");
  const at = now();
  return { id: await api.insert(tables.items, {
    channel_id: channelId, kind: "image", file: file.url, file_name: file.name.slice(0, maxTitle), mime: file.mime,
    thumb: file.thumb && file.thumb.length <= maxThumb ? file.thumb : "", width: file.width ?? null, height: file.height ?? null,
    fetched: "ok", favorite: false, archived: false, auto_tagged: false, created_at: at, updated_at: at, deleted: false,
  }) };
}

export interface BookmarkEdit { title?: string; note?: string; url?: string; favorite?: boolean; archived?: boolean }

export async function editBookmark(api: PluginClient, id: number, changes: BookmarkEdit): Promise<void> {
  const row = await one(api, tables.items, id, "bookmark");
  const values: Row = {};
  if (changes.title !== undefined) values.title = clip(changes.title, maxTitle);
  if (changes.note !== undefined) values.note = clip(changes.note, maxNote);
  if (changes.favorite !== undefined) values.favorite = changes.favorite;
  if (changes.archived !== undefined) values.archived = changes.archived;
  if (changes.url !== undefined && row.kind === "link") {
    const url = linkFrom(changes.url);
    if (!url) throw new ShownError("That isn't a web address (http or https).");
    if (url !== row.url) Object.assign(values, { url, site: hostName(url), fetched: "", saved: "", saved_at: "" });
  }
  if (Object.keys(values).length === 0) return;
  values.updated_at = now();
  await api.update(tables.items, values, { id });
}

export interface Preview { title: string; description: string; excerpt: string; site: string; image: string; icon: string }

// What reading the page found. A title someone typed stays.
export async function setPreview(api: PluginClient, id: number, preview: Preview | null): Promise<void> {
  const row = await one(api, tables.items, id, "bookmark");
  if (!preview) {
    await api.update(tables.items, { fetched: "failed" }, { id });
    return;
  }
  await api.update(tables.items, {
    title: String(row.title ?? "") || clip(preview.title, maxTitle), description: clip(preview.description, maxText),
    excerpt: clip(preview.excerpt, maxExcerpt), site: preview.site || String(row.site ?? ""), image: preview.image, icon: preview.icon,
    fetched: "ok",
  }, { id });
}

// The readable copy of the page, stored as content; "" forgets it. `savedAt` puts back a copy's own date.
export async function setSaved(api: PluginClient, id: number, saved: string, savedAt?: string): Promise<void> {
  await one(api, tables.items, id, "bookmark");
  await api.update(tables.items, { saved, saved_at: saved ? savedAt ?? now() : "" }, { id });
}

export async function removeBookmarks(api: PluginClient, ids: number[], deleted = true): Promise<void> {
  const changes = new Changes();
  for (const id of ids) changes.update(tables.items, { deleted }, { id });
  await changes.send(api);
}

export const restoreBookmarks = (api: PluginClient, ids: number[]) => removeBookmarks(api, ids, false);

// ---- tags

async function liveTags(api: PluginClient, channelId: number) {
  return (await api.read(tables.tags, { channel_id: channelId })).filter(live);
}

function tagName(typed: string): string {
  const name = tagNameOf(typed);
  if (!name) throw new ShownError("Tag names are a-z, digits and '-', up to 32 characters.");
  return name;
}

export async function addTag(api: PluginClient, channelId: number, typed: string): Promise<{ id: number }> {
  const name = tagName(typed);
  if ((await liveTags(api, channelId)).some((t) => t.name === name)) throw new ShownError(`#${name} already exists.`);
  return { id: await api.insert(tables.tags, { channel_id: channelId, name, color: tagColorFor(name), deleted: false }) };
}

export async function editTag(api: PluginClient, id: number, changes: { name?: string; color?: string }): Promise<void> {
  const row = await one(api, tables.tags, id, "tag");
  const values: Row = {};
  if (changes.name !== undefined) {
    const name = tagName(changes.name);
    if ((await liveTags(api, Number(row.channel_id))).some((t) => t.name === name && Number(t.id) !== id)) throw new ShownError(`#${name} already exists.`);
    values.name = name;
  }
  if (changes.color !== undefined) values.color = changes.color;
  if (Object.keys(values).length) await api.update(tables.tags, values, { id });
}

// Deleting a tag takes it off every bookmark; restoring puts it back on them.
export async function removeTag(api: PluginClient, id: number, deleted = true): Promise<void> {
  if (!(await api.read(tables.tags, { id })).length) throw new ShownError("That tag no longer exists.");
  await api.update(tables.tags, { deleted }, { id });
}

export const restoreTag = (api: PluginClient, id: number) => removeTag(api, id, false);

// Puts tags on a bookmark or takes them off. `auto` marks tags a bot chose.
export async function setTags(api: PluginClient, itemId: number, tagIds: number[], on: boolean, auto = false): Promise<void> {
  const row = await one(api, tables.items, itemId, "bookmark");
  const have = await api.read(tables.itemTags, { item_id: itemId });
  const changes = new Changes();
  for (const tagId of new Set(tagIds)) {
    const there = have.filter((r) => Number(r.tag_id) === tagId);
    if (on && there.length === 0) changes.insert(tables.itemTags, { channel_id: Number(row.channel_id), item_id: itemId, tag_id: tagId, auto, created_at: now() });
    if (!on) for (const r of there) changes.delete(tables.itemTags, { id: Number(r.id) });
  }
  await changes.send(api);
}

// Tags by name, made when missing (`create`), else left out. The tags put on.
export async function tagByNames(api: PluginClient, itemId: number, names: string[], options: { create: boolean; auto?: boolean }): Promise<string[]> {
  const row = await one(api, tables.items, itemId, "bookmark");
  const channelId = Number(row.channel_id);
  const existing = new Map((await liveTags(api, channelId)).map((t) => [String(t.name), Number(t.id)]));
  const ids: number[] = [];
  const added: string[] = [];
  for (const typed of names) {
    const name = tagNameOf(typed);
    if (!name || added.includes(name)) continue;
    let id = existing.get(name);
    if (id === undefined) {
      if (!options.create) continue;
      id = (await addTag(api, channelId, name)).id;
      existing.set(name, id);
    }
    ids.push(id);
    added.push(name);
  }
  if (ids.length) await setTags(api, itemId, ids, true, options.auto ?? false);
  return added;
}

// Marks a bookmark as looked at by a tagging bot, so it isn't tagged again.
export async function setAutoTagged(api: PluginClient, itemId: number): Promise<void> {
  await api.update(tables.items, { auto_tagged: true }, { id: itemId });
}

// ---- lists

async function listName(api: PluginClient, channelId: number, typed: string, except?: number): Promise<string> {
  const name = encodeEmoji(typed.trim());
  if (!name || name.length > maxListName) throw new ShownError(`List names are 1 to ${maxListName} characters.`);
  const lists = (await api.read(tables.lists, { channel_id: channelId })).filter(live);
  if (lists.some((l) => Number(l.id) !== except && String(l.name).toLowerCase() === name.toLowerCase())) throw new ShownError(`There is already a list named '${name}'.`);
  return name;
}

export async function addList(api: PluginClient, channelId: number, typed: string): Promise<{ id: number }> {
  const name = await listName(api, channelId, typed);
  const z = Math.max(0, ...(await api.read(tables.lists, { channel_id: channelId })).map((l) => Number(l.z) || 0)) + 1;
  return { id: await api.insert(tables.lists, { channel_id: channelId, name, z, created_at: now(), deleted: false }) };
}

export async function renameList(api: PluginClient, id: number, typed: string): Promise<void> {
  const row = await one(api, tables.lists, id, "list");
  await api.update(tables.lists, { name: await listName(api, Number(row.channel_id), typed, id) }, { id });
}

export async function removeList(api: PluginClient, id: number, deleted = true): Promise<void> {
  await api.update(tables.lists, { deleted }, { id });
}

export const restoreList = (api: PluginClient, id: number) => removeList(api, id, false);

// Puts bookmarks in a list or takes them out.
export async function setInList(api: PluginClient, listId: number, itemIds: number[], on: boolean): Promise<void> {
  const list = await one(api, tables.lists, listId, "list");
  const have = await api.read(tables.listItems, { list_id: listId });
  const changes = new Changes();
  for (const itemId of new Set(itemIds)) {
    const there = have.filter((r) => Number(r.item_id) === itemId);
    if (on && there.length === 0) changes.insert(tables.listItems, { channel_id: Number(list.channel_id), list_id: listId, item_id: itemId, created_at: now() });
    if (!on) for (const r of there) changes.delete(tables.listItems, { id: Number(r.id) });
  }
  await changes.send(api);
}

