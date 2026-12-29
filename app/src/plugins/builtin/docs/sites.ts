// The sites saved in a docs channel, as plain table reads and writes: one row each, naming the archive that holds the
// site's pages (clone/archive.ts).
import { isWebAddress } from "../../../core/addresses";
import { ShownError, type PluginClient } from "../../../api/client";
import type { ApiValue } from "../../../api/types";
import { decodeEmoji, encodeEmoji } from "../../../markdown/emoji";
import { createLive } from "../../live";
import { isCloneScope, type CloneScope } from "./clone/scope";
import type { ClonedSite } from "./clone/clone";

type Row = Record<string, ApiValue>;

export const sitesTable = "docs_sites";

export interface SavedSite {
  id: number;
  url: string;
  title: string;
  scope: CloneScope;
  // The archive's content (mwc:).
  archive: string;
  pages: number;
  size: number;
  z: number;
  updatedAt: string;
}

// How long nodes keep the archive of a deleted site, so undo brings it back whole.
const keepDeletedMs = 30 * 24 * 60 * 60 * 1000;
const maxTitle = 200;
const now = () => new Date().toISOString();

const toSite = (row: Record<string, unknown>): SavedSite => ({
  id: Number(row.id), url: isWebAddress(String(row.url)) ? String(row.url) : "", title: decodeEmoji(String(row.title ?? "")) || "Site",
  scope: isCloneScope(row.scope) ? row.scope : "section", archive: String(row.archive ?? ""),
  pages: Number(row.pages) || 0, size: Number(row.size) || 0, z: Number(row.z) || 0, updatedAt: String(row.updated_at ?? row.created_at ?? ""),
});

// A plugin's client, or an agent's reads.
type Reader = { read(table: string, where: Row): Promise<Record<string, unknown>[]> };

// Null where the workspace's copy of the plugin is from before saved sites, which has no table for them.
export async function listSites(api: Reader, channelId: number): Promise<SavedSite[] | null> {
  let rows: Record<string, unknown>[];
  try {
    rows = await api.read(sitesTable, { channel_id: channelId });
  } catch (e) {
    if (e instanceof Error && e.message.includes(`can't access table '${sitesTable}'`)) return null;
    throw e;
  }
  return rows.filter((row) => row.deleted !== true).map(toSite).sort((a, b) => a.z - b.z || a.id - b.id);
}

export const createSites = (api: PluginClient, channelId: number) =>
  createLive<{ sites: SavedSite[]; supported: boolean }>(api, { sites: [], supported: true }, () => channelId, async () => {
    const sites = await listSites(api, channelId);
    return { sites: sites ?? [], supported: sites !== null };
  });

const values = (site: Omit<ClonedSite, "archive" | "note">, archive: { url: string; size: number }): Row => {
  if (!isWebAddress(site.url)) throw new ShownError("A saved site needs its web address.");
  return {
    url: site.url, title: encodeEmoji(site.title.trim().slice(0, maxTitle) || "Site"), scope: site.scope, archive: archive.url,
    pages: site.pages, size: archive.size, updated_at: now(),
  };
};

export async function addSite(api: PluginClient, channelId: number, site: Omit<ClonedSite, "archive" | "note">, archive: { url: string; size: number }): Promise<number> {
  const others = await listSites(api, channelId);
  if (!others) throw new ShownError(needsUpdate);
  return api.insert(sitesTable, {
    ...values(site, archive), channel_id: channelId, z: Math.max(0, ...others.map((s) => s.z)) + 1, created_at: now(), deleted: false,
  });
}

// A newer copy of the site in place of the one before, whose archive nothing points at any more.
export async function replaceSite(api: PluginClient, id: number, site: Omit<ClonedSite, "archive" | "note">, archive: { url: string; size: number }): Promise<void> {
  const [row] = await api.read(sitesTable, { id });
  if (!row || row.deleted === true) throw new ShownError("That site was deleted meanwhile.");
  await api.update(sitesTable, values(site, archive), { id });
}

export const removeSite = (api: PluginClient, id: number) =>
  api.update(sitesTable, { deleted: true, content_until: new Date(Date.now() + keepDeletedMs).toISOString() }, { id });

export const restoreSite = (api: PluginClient, id: number) => api.update(sitesTable, { deleted: false, content_until: null }, { id });

export const needsUpdate = "This workspace has an older version of Write without saved sites. Someone who manages plugins can update it by opening the workspace in this version of the app.";

// Links to a site and to a page of it: "7" and "7:react.dev/learn".
export const siteTarget = (id: number, key?: string) => ({ kind: "site", id: key ? `${id}:${key}` : String(id) });
export function targetSite(target: { kind: string; id: number | string }): { id: number; key: string | null } | null {
  if (target.kind !== "site") return null;
  const [, id, key] = /^(\d+)(?::(.+))?$/.exec(String(target.id)) ?? [];
  return id ? { id: Number(id), key: key ?? null } : null;
}
