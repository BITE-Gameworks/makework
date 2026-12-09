// A workspace's readable folder: channels/<category>/<channel>/..., each channel written by its type's disk layout
// (plugin `disk`). Paths are relative to the workspace's folder; the desktop app writes them (electron/main.js
// applyMirror). Every name is already unique in its folder, ignoring case, so text files can refer to each other.
import { refHash } from "../core/content";
import { numberedName, safeName } from "../core/fileNames";
import { decodeEmoji } from "../markdown/emoji";
import type { DiskChange, DiskContext, DiskEntry, DiskLayout } from "../plugins/types";
import type { JsonRow } from "../system/data";

export const channelsFolder = "channels";

export interface DiskChannel {
  id: number;
  name: string;
  type: string;
  categoryId: number;
  position: number;
}

export interface DiskCategory {
  id: number;
  name: string;
  position: number;
}

export interface DiskSource {
  categories: DiskCategory[];
  channels: DiskChannel[];
  layoutFor(type: string): DiskLayout | undefined;
  rows(plugin: string, table: string): JsonRow[];
  // Whether this device keeps the content.
  kept(hash: string): boolean;
  // See DiskContext.fileExtension.
  fileExtension(hash: string): string;
  exportFile?(url: string, format: string): Promise<{ name: string; blob: Blob } | null>;
  // Channels forgotten on this device: nothing of theirs is placed in the readable folder, and files already
  // placed there are removed again by the mirror's next pass (unchanged ones only; see electron/mirror.js).
  forgotten?(channelId: number): boolean;
  // Set to write AGENTS.md and CLAUDE.md at the folder's root, telling coding agents run there how it works.
  workspaceName?: string;
}

export type Namer = (folder: string[], key: string, wanted: string) => string;

// Names (emoji shortcodes shown as emoji) that stay the same for the same key, numbered ("name (2).png") when another key in that folder took it.
export function createNamer(): Namer {
  const folders = new Map<string, { taken: Set<string>; byKey: Map<string, string> }>();
  return (folder, key, wanted) => {
    const id = folder.join("/").toLowerCase();
    let names = folders.get(id);
    if (!names) folders.set(id, (names = { taken: new Set(), byKey: new Map() }));
    let name = names.byKey.get(key);
    if (name === undefined) {
      const base = safeName(decodeEmoji(wanted));
      name = base;
      for (let n = 2; names.taken.has(name.toLowerCase()); n++) name = numberedName(base, n);
      names.taken.add(name.toLowerCase());
      names.byKey.set(key, name);
    }
    return name;
  };
}

export interface DiskChannelView {
  channel: DiskChannel;
  layout: DiskLayout;
  // The channel's folder, from the workspace's readable folder.
  base: string[];
  context: DiskContext;
}

// Every channel with a disk layout, its folder and the context its layout runs in (one namer for the workspace).
export function diskChannels(source: DiskSource): DiskChannelView[] {
  const name = createNamer();
  const byPosition = <T extends { position: number; id: number }>(a: T, b: T) => a.position - b.position || a.id - b.id;
  const categories = new Map(source.categories.map((c) => [c.id, c]));
  const categoryFolder = (id: number): string[] => {
    const category = categories.get(id);
    return category ? [channelsFolder, name([channelsFolder], `category:${id}`, category.name)] : [channelsFolder];
  };
  for (const category of [...source.categories].sort(byPosition)) categoryFolder(category.id);

  // Rows grouped by channel (or another column) once per table, not filtered again for every channel.
  const grouped = new Map<string, Map<number, JsonRow[]>>();
  const rowsBy = (plugin: string, table: string, column: string, id: number) => {
    const key = `${plugin}/${table}/${column}`;
    let byValue = grouped.get(key);
    if (!byValue) {
      byValue = new Map();
      for (const row of source.rows(plugin, table)) {
        const value = Number(row[column]);
        (byValue.get(value) ?? byValue.set(value, []).get(value)!).push(row);
      }
      grouped.set(key, byValue);
    }
    return byValue.get(id) ?? [];
  };

  const views: DiskChannelView[] = [];
  for (const channel of [...source.channels].sort(byPosition)) {
    const layout = source.layoutFor(channel.type);
    if (!layout || source.forgotten?.(channel.id)) continue;
    const parent = categoryFolder(channel.categoryId);
    const base = [...parent, name(parent, `channel:${channel.id}`, channel.name)];
    views.push({
      channel, layout, base,
      context: {
        channel: { id: channel.id, name: channel.name },
        rows: (plugin, table, by) => by
          ? [...by.ids].flatMap((id) => rowsBy(plugin, table, by.column, id))
          : rowsBy(plugin, table, "channel_id", channel.id),
        kept: (url) => {
          const hash = refHash(typeof url === "string" ? url : null);
          return hash && source.kept(hash) ? hash : null;
        },
        fileExtension: source.fileExtension,
        name: (folder, key, wanted) => name([...base, ...folder], key, wanted),
        exportFile: source.exportFile,
      },
    });
  }
  return views;
}

export async function diskEntries(source: DiskSource): Promise<DiskEntry[]> {
  const views = diskChannels(source);
  const entries = await Promise.all(views.map(async ({ layout, base, context }) =>
    (await layout.entries(context)).map((entry) => ({ ...entry, path: [...base, ...entry.path] }))));
  if (source.workspaceName !== undefined) entries.push(guideEntries(source.workspaceName, views));
  return entries.flat();
}

// A guide for coding agents started in the folder (the workspace console opens a terminal there). CLAUDE.md only
// imports AGENTS.md, which other agents read by that name.
export function guideEntries(workspaceName: string, views: DiskChannelView[]): DiskEntry[] {
  const types = [...new Map(views.map((v) => [v.channel.type, v.layout.about])).entries()];
  const lines = [
    `# MakeWork workspace: ${decodeEmoji(workspaceName)}`,
    "",
    "This folder is the readable copy of a MakeWork workspace, kept by the MakeWork app on this computer. MakeWork is a",
    "collaboration app: members share channels of many kinds (chat, calls, files, docs, code, designs, sheets) and sync",
    "them peer to peer. The app writes the channels that have files here and takes edits made here back into the",
    "workspace, so the other members get them.",
    "",
    "## How it works",
    "",
    "- Channels are in `channels/<category>/<channel>/`. Work only inside a channel's folder: files elsewhere (like this",
    "  one) are not synced.",
    "- The app picks up changes a moment after files stop changing, while it is running. Keep the app open.",
    "- The app only replaces files it wrote and nobody changed. A file you edited stays as you left it until the app",
    "  has taken it in.",
    "- Files this device doesn't keep (large files kept only by other members or nodes) are missing here.",
    "- Chat, tasks, git and other channels without files are reached through the `makework` MCP server in `.mcp.json`,",
    "  when the workspace has a Coding agent bot hosted on this computer. Its tools act as that bot, within the",
    "  permissions the workspace gave it.",
    "- This file is written by the app and rewritten when the channels change. Edits to it are kept, but stop its updates.",
    "",
    "## Doing your tasks",
    "",
    "When asked to do your tasks in a tasks channel (\"do your tasks in <channel>\"):",
    "",
    "- Work through the open tasks and issues assigned to you (the bot) on that board.",
    "- A fix you could verify (tests, a build, a check you ran): move the task to a done column, or set the issue to",
    "  resolved.",
    "- A fix you couldn't verify (it needs a person to look or a live setup): leave a short comment saying what changed and",
    "  how to check it; set an issue to needs testing.",
    "- Something you can't do or are unsure about: comment why and leave it where it is.",
    "",
    "## Kinds of channels",
    "",
    ...types.map(([type, about]) => `- **${type}**: ${about ?? "Files written by the channel's plugin; read only."}`),
    "",
    "## Channels",
    "",
    ...views.map((v) => `- \`${v.base.join("/")}/\` (${v.channel.type})`),
    "",
  ];
  return [{ path: ["AGENTS.md"], text: lines.join("\n") }, { path: ["CLAUDE.md"], text: "@AGENTS.md\n" }];
}

// The channel a path in the readable folder is in, and the path inside its folder.
export function channelOfPath(views: DiskChannelView[], path: string[]): { view: DiskChannelView; inner: string[] } | null {
  const lower = path.map((s) => s.toLowerCase());
  const view = views.find((v) => v.base.length < path.length && v.base.every((s, i) => s.toLowerCase() === lower[i]));
  return view ? { view, inner: path.slice(view.base.length) } : null;
}

// A file moved on disk shows as removed at one path and added at another with the same content: one "moved".
export function pairMoves(changes: DiskChange[]): DiskChange[] {
  const removed = changes.filter((c) => c.kind === "removed");
  const used = new Set<DiskChange>();
  const result: DiskChange[] = [];
  for (const change of changes) {
    if (change.kind !== "added" || !change.hash) continue;
    const from = removed.find((r) => !used.has(r) && (r.base === change.hash || r.base === `text:${change.hash}`));
    if (from) {
      used.add(from);
      result.push({ ...change, kind: "moved", from: from.path, base: from.base });
    }
  }
  const moved = new Set(result.map((c) => c.path.join("/")));
  for (const change of changes)
    if (!used.has(change) && !(change.kind === "added" && moved.has(change.path.join("/")))) result.push(change);
  return result;
}

// Rows that aren't deleted and whose parents (by `parent_id`, rows of the same list) aren't either. Big trees are
// walked once: each row's answer is kept.
export function livingRows(rows: JsonRow[]): JsonRow[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const living = new Map<number, boolean>();
  const alive = (row: JsonRow): boolean => {
    let result = living.get(row.id);
    if (result === undefined) {
      living.set(row.id, false);
      const parent = row.parent_id == null ? undefined : byId.get(Number(row.parent_id));
      result = row.deleted !== true && (row.parent_id == null || (!!parent && alive(parent)));
      living.set(row.id, result);
    }
    return result;
  };
  return rows.filter(alive);
}

// The folder path of a row in a tree, by `parent_id`: each parent's name from `nameOf`, unique in its folder.
export function treePaths(rows: JsonRow[], name: (folder: string[], key: string, wanted: string) => string,
  nameOf: (row: JsonRow) => string, root: string[] = []): Map<number, string[]> {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const paths = new Map<number, string[]>();
  const pathOf = (row: JsonRow): string[] => {
    let result = paths.get(row.id);
    if (!result) {
      const parent = row.parent_id == null ? undefined : byId.get(Number(row.parent_id));
      const folder = parent ? pathOf(parent) : root;
      result = [...folder, name(folder, `row:${row.id}`, nameOf(row))];
      paths.set(row.id, result);
    }
    return result;
  };
  for (const row of rows) pathOf(row);
  return paths;
}

// "text:" records hash a file's text with SHA-256 (electron/mirror.js), as hex.
export async function sha256Text(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
