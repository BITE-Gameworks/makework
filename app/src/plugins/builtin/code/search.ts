// Find in files. On desktop the main process searches the run folder (electron/codeTools.js), so file contents never
// pass through the page; in the web app the page searches the content store a slice at a time and stays responsive.
// The open file is always searched in its newest text. Search by name matches files' paths, as VS Code's "Go to
// file" does.
import { refHash, storedBlob } from "../../../core/content";
import { compareText } from "../../../core/text";
import { findIn, maxHits, searchLimit, type TextHit } from "../../../../electron/textSearch.js";
import { isTextBlob, type CodeFile } from "./data";

export { maxHits };

export interface Hit extends TextHit {
  file: CodeFile;
}

// Hits so far, and how many files weren't searched because their content isn't on this device.
export interface Found {
  hits: Hit[];
  missing: number;
}

// Page work between yields, in ms.
const sliceMs = 8;
const yieldToPage = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export const hitsIn = (file: CodeFile, text: string, needle: string, room: number): Hit[] =>
  findIn(text, needle, room).map((hit) => ({ ...hit, file }));

// The web app's search: every file's kept content, `show` given the hits so far after each slice. Null once cancelled.
export async function searchStore(
  files: CodeFile[], query: string, liveText: (id: number) => string | null,
  show: (found: Found) => void, cancelled: () => boolean,
): Promise<Found | null> {
  const needle = query.toLowerCase();
  const found: Found = { hits: [], missing: 0 };
  let sliceStart = performance.now();
  for (const file of files) {
    if (found.hits.length >= maxHits) break;
    if (file.kind !== "file") continue;
    if (performance.now() - sliceStart > sliceMs) {
      show({ hits: [...found.hits], missing: found.missing });
      await yieldToPage();
      if (cancelled()) return null;
      sliceStart = performance.now();
    }
    let text = liveText(file.id);
    if (text === null) {
      const hash = refHash(file.hash);
      if (!hash || file.size > searchLimit) continue;
      const blob = await storedBlob(hash);
      if (cancelled()) return null;
      if (!blob) {
        found.missing++;
        continue;
      }
      if (blob.size > searchLimit || !(await isTextBlob(blob))) continue;
      text = await blob.text();
    }
    found.hits.push(...hitsIn(file, text, needle, maxHits - found.hits.length));
  }
  return cancelled() ? null : found;
}

// The desktop search's answer: the run folder's hits mapped to files, with the open file's newest text in place of
// its copy on disk (first, as the file being worked on).
export function folderHits(
  hits: ({ path: string[] } & TextHit)[], fileAt: (path: string[]) => CodeFile | undefined,
  open: { file: CodeFile; path: string[]; text: string } | null, query: string,
): Hit[] {
  const openPath = open?.path.join("/");
  const mapped: Hit[] = open ? hitsIn(open.file, open.text, query.toLowerCase(), maxHits) : [];
  for (const { path, ...hit } of hits) {
    if (mapped.length >= maxHits) break;
    if (path.join("/") === openPath) continue;
    const file = fileAt(path);
    if (file) mapped.push({ ...hit, file });
  }
  return mapped;
}

// --- Search by name ---

export const maxNameHits = 200;

// A file's path in the channel (`src/ui/Button.tsx`), lowercased for matching, and where its name starts.
export interface NameEntry {
  file: CodeFile;
  path: string;
  lower: string;
  nameAt: number;
}

// A file found by name: `marks` are the positions in its path of the letters that matched.
export interface NameHit extends NameEntry {
  marks: number[];
}

export interface NamesFound {
  hits: NameHit[];
  // How many files matched, of which `hits` are the best.
  total: number;
}

// Every file's path, each folder's worked out once. Files under a folder that isn't loaded are left out.
export function nameIndex(files: CodeFile[]): NameEntry[] {
  const byId = new Map(files.map((file) => [file.id, file]));
  // A folder's path with its slash; null while it is being worked out, so a loop of folders ends.
  const folderPaths = new Map<number, string | null>();
  const folderPath = (id: number | null): string | null => {
    if (id === null) return "";
    if (folderPaths.has(id)) return folderPaths.get(id)!;
    const folder = byId.get(id);
    if (!folder) return null;
    folderPaths.set(id, null);
    const above = folderPath(folder.parentId);
    const path = above === null ? null : `${above}${folder.name}/`;
    folderPaths.set(id, path);
    return path;
  };
  const entries: NameEntry[] = [];
  for (const file of files) {
    if (file.kind !== "file") continue;
    const folder = folderPath(file.parentId);
    if (folder === null) continue;
    const path = folder + file.name;
    entries.push({ file, path, lower: path.toLowerCase(), nameAt: folder.length });
  }
  return entries;
}

// How well a path matches, best first: the name is the text, starts with it, holds it; the path holds it; the
// text's letters are in the path in order. Null when they aren't.
const Match = { Name: 0, NameStart: 1, InName: 2, InPath: 3, Letters: 4 } as const;
type Match = (typeof Match)[keyof typeof Match];
const range = (from: number, length: number) => Array.from({ length }, (_, i) => from + i);

export function matchPath(entry: NameEntry, needle: string): { match: Match; marks: number[] } | null {
  const { lower, nameAt } = entry;
  const name = lower.slice(nameAt);
  if (name === needle) return { match: Match.Name, marks: range(nameAt, needle.length) };
  const inName = name.indexOf(needle);
  if (inName === 0) return { match: Match.NameStart, marks: range(nameAt, needle.length) };
  if (inName > 0) return { match: Match.InName, marks: range(nameAt + inName, needle.length) };
  const inPath = lower.lastIndexOf(needle);
  if (inPath >= 0) return { match: Match.InPath, marks: range(inPath, needle.length) };
  // From the end, so the letters fall in the name where they can.
  const marks: number[] = [];
  let at = lower.length;
  for (let i = needle.length - 1; i >= 0; i--) {
    at = lower.lastIndexOf(needle[i], at - 1);
    if (at < 0) return null;
    marks.push(at);
  }
  return { match: Match.Letters, marks: marks.reverse() };
}

// Runs of matched letters: fewer means the letters sit together.
const runsOf = (marks: number[]) => marks.filter((mark, i) => i === 0 || marks[i - 1] !== mark - 1).length;

// The best `limit` files for the typed text; spaces are ignored and backslashes read as slashes.
export function findNames(entries: NameEntry[], query: string, limit = maxNameHits): NamesFound {
  const needle = query.toLowerCase().replace(/\s+/g, "").replaceAll("\\", "/");
  if (!needle) return { hits: [], total: 0 };
  const found: (NameHit & { match: Match; runs: number })[] = [];
  for (const entry of entries) {
    const matched = matchPath(entry, needle);
    if (matched) found.push({ ...entry, ...matched, runs: matched.match === Match.Letters ? runsOf(matched.marks) : 1 });
  }
  found.sort((a, b) => a.match - b.match || a.runs - b.runs || a.path.length - b.path.length || compareText(a.path, b.path));
  return { hits: found.slice(0, limit).map(({ file, path, lower, nameAt, marks }) => ({ file, path, lower, nameAt, marks })), total: found.length };
}

// A piece of text split where matched letters start and stop, for drawing the matched ones marked. `from` is where
// the text starts in the path the marks count in.
export function markRuns(text: string, from: number, marks: number[]): { text: string; marked: boolean }[] {
  const marked = new Set(marks);
  const runs: { text: string; marked: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const on = marked.has(from + i);
    const last = runs.at(-1);
    if (last && last.marked === on) last.text += text[i];
    else runs.push({ text: text[i], marked: on });
  }
  return runs;
}
