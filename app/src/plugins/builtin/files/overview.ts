import { formatBytes } from "../../../core/time";
import { counted, newest, tally } from "../../overviewKit";
import type { OverviewProvider } from "../../types";

export const filesOverview: OverviewProvider = async (context) => {
  const all = await context.rows("files_entries");
  const byId = new Map(all.map((e) => [e.id, e]));
  // Deleting a folder marks only the folder: what is in it is gone too.
  const shown = new Map<number, boolean>();
  const visible = (entry: (typeof all)[number]): boolean => {
    let known = shown.get(entry.id);
    if (known === undefined) {
      const parent = entry.parent_id === null ? null : byId.get(Number(entry.parent_id));
      shown.set(entry.id, known = entry.deleted !== true && (parent === null || (!!parent && visible(parent))));
    }
    return known;
  };
  const entries = newest(all.filter(visible));
  const files = entries.filter((e) => e.kind !== "folder");
  const folders = entries.filter((e) => e.kind === "folder");
  const size = files.reduce((sum, f) => sum + Number(f.size ?? 0), 0);
  return {
    content: [
      { title: "Files", items: files.map((f) => ({
        title: String(f.name), icon: String(f.mime).startsWith("image/") ? "image" : "file", detail: formatBytes(Number(f.size ?? 0)), target: { kind: "file", id: f.id },
      })) },
      { title: "Folders", items: folders.map((f) => ({ title: String(f.name), icon: "folder", target: { kind: "file", id: f.id } })) },
    ],
    stats: [counted(files.length, "file"), counted(folders.length, "folder"), ...(size ? [{ value: formatBytes(size), label: "in total" }] : [])],
    members: tally(files.map((e) => e.author_id)),
    contribution: "upload",
  };
};
