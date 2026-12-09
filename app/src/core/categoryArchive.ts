// A category as a .zip: `category.json` (its name and its channels in order) and each channel as the .zip a channel
// exports to (channelArchive.ts), stored as it is. Importing makes a new category with new channels in that order,
// and links between them point at the new channels.
import { Unzip, UnzipInflate, UnzipPassThrough, Zip, ZipDeflate, ZipPassThrough, strFromU8, strToU8 } from "fflate";
import { exportChannel, importChannel } from "./channelArchive";
import type { CopiedChannel } from "./linkRewrite";
import { newRowId } from "../p2p/ledger";
import { isServerless } from "./serverless";
import { addCategory, type Category, type Channel } from "./workspaces";

const format = "makework-category";
const version = 1;

interface CategoryArchive {
  format: string;
  version: number;
  exportedAt: string;
  name: string;
  channels: string[];   // entries of the .zip, in the category's order
  source?: { workspace: string; channels: { channel: number; rows: number[] }[] };   // by entry
}

export async function exportCategory(workspaceId: string, category: Category, channels: Channel[]): Promise<{ blob: Blob; missing: number }> {
  if (!isServerless(workspaceId)) throw new Error("Only serverless workspaces can export and import categories.");
  const parts: Uint8Array[] = [];
  let failed: Error | null = null;
  const zip = new Zip((error, chunk) => {
    if (error) failed = error;
    else parts.push(chunk);
  });
  const entries: string[] = [];
  const sources: { channel: number; rows: number[] }[] = [];
  let missing = 0;
  for (const [i, channel] of channels.toSorted((a, b) => a.position - b.position).entries()) {
    const exported = await exportChannel(workspaceId, channel);
    missing += exported.missing;
    sources.push({ channel: channel.id, rows: exported.rows });
    const entry = `channels/${i + 1}.zip`;
    entries.push(entry);
    const file = new ZipPassThrough(entry);
    zip.add(file);
    file.push(new Uint8Array(await exported.blob.arrayBuffer()), true);
  }
  const archive: CategoryArchive = { format, version, exportedAt: new Date().toISOString(), name: category.name, channels: entries,
    source: { workspace: workspaceId, channels: sources } };
  const json = new ZipDeflate("category.json", { level: 6 });
  zip.add(json);
  json.push(strToU8(JSON.stringify(archive, null, 1)), true);
  zip.end();
  if (failed) throw failed;
  return { blob: new Blob(parts as BlobPart[], { type: "application/zip" }), missing };
}

// Returns the new category's id and its channels' ids.
export async function importCategory(workspaceId: string, file: Blob): Promise<{ categoryId: number; channelIds: number[] }> {
  if (!isServerless(workspaceId)) throw new Error("Only serverless workspaces can export and import categories.");
  const { archive, channels } = await readCategory(file);
  const categoryId = await addCategory(workspaceId, archive.name);
  const planned = archive.channels.map((_, i) => {
    const source = archive.source?.channels[i];
    return source && { from: source.channel, copy: { channel: newRowId(), rows: new Map(source.rows.map((id) => [id, newRowId()])) } };
  });
  const copied = new Map<number, CopiedChannel>(planned.flatMap((p) => (p ? [[p.from, p.copy]] : [])));
  const links = archive.source && { workspace: archive.source.workspace, copied };
  const channelIds: number[] = [];
  for (const [i, entry] of archive.channels.entries()) {
    const channel = channels.get(entry);
    if (channel) channelIds.push(await importChannel(workspaceId, categoryId, channel, planned[i]?.copy, links));
  }
  return { categoryId, channelIds };
}

async function readCategory(file: Blob): Promise<{ archive: CategoryArchive; channels: Map<string, Blob> }> {
  const pieces = new Map<string, Uint8Array[]>();
  let failed: unknown = null;
  const unzip = new Unzip((entry) => {
    if (entry.name !== "category.json" && !/^channels\/[^/]+\.zip$/.test(entry.name)) return;
    const list: Uint8Array[] = [];
    pieces.set(entry.name, list);
    entry.ondata = (error, data) => {
      if (error) failed = error;
      else list.push(data);
    };
    entry.start();
  });
  unzip.register(UnzipPassThrough);
  unzip.register(UnzipInflate);
  const reader = file.stream().getReader();
  for (;;) {
    const { done, value } = await reader.read();
    unzip.push(value ?? new Uint8Array(0), done);
    if (failed) throw failed instanceof Error ? failed : new Error("The .zip could not be read.");
    if (done) break;
  }
  const json = pieces.get("category.json");
  if (!json) throw new Error("This .zip is not an exported category.");
  const archive = JSON.parse(strFromU8(new Uint8Array(await new Blob(json as BlobPart[]).arrayBuffer()))) as CategoryArchive;
  if (archive.format !== format || typeof archive.name !== "string" || !Array.isArray(archive.channels))
    throw new Error("This .zip is not an exported category.");
  if (archive.version > version) throw new Error("This category was exported by a newer version of MakeWork.");
  const channels = new Map([...pieces].filter(([name]) => name !== "category.json").map(([name, list]) => [name, new Blob(list as BlobPart[])]));
  return { archive, channels };
}
