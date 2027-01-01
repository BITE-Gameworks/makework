// What the web has on what a file wants (docsWanted.ts), as a shelf beside those of the linked channels. Only while the
// member lets it search there, and only for what the linked channels don't cover.
import { createEffect, createSignal, on, onCleanup, untrack, type Accessor } from "solid-js";
import { makeShelf, type ReadPage, type Shelf } from "./docsIndex";
import { findWebPages, readWebPage, type WebPage } from "./docsSearch";
import type { OpenCode } from "./docsSpot";
import { inDocsComment, manifestNames, publicLibraries, wantedDocs, type Manifest, type WantedDocs } from "./docsWanted";
import type { ProjectFiles } from "./typescript/client";

// What is wanted has to stay the same this long, and longer while its comment is still being written.
const settleMs = 1500;
const writingMs = 3000;
// The same is asked again after this long: the search site may have been away.
const retryMs = 60_000;
// Folders above a file whose manifests are read, besides the project's own.
const foldersRead = 6;

async function manifestsOf(files: ProjectFiles, path: OpenCode["path"]): Promise<Manifest[]> {
  if (!path) return [];
  const folders = path.slice(0, -1).map((_, i, all) => all.slice(0, i + 1)).slice(-foldersRead);
  const read = [[], ...folders].flatMap((folder) => manifestNames.map((name) => [...folder, name]));
  const { files: texts } = await files.load({ list: [], deep: [], read });
  return read.flatMap((file) => {
    const text = texts[file.join("/")];
    return typeof text === "string" ? [{ name: file.at(-1)!, text }] : [];
  });
}

// `covered`: whether the linked channels have documentation of these words.
export function createWebShelf({ workspaceId, files, enabled, covered }: {
  workspaceId: string; files: () => ProjectFiles; enabled: Accessor<boolean>; covered(words: readonly string[]): boolean;
}) {
  const [shelf, setShelf] = createSignal<Shelf | null>(null);
  const [searching, setSearching] = createSignal(false);
  const [problem, setProblem] = createSignal<string | null>(null);
  // By what was wanted. `until`: when what failed may be asked again.
  const asked = new Map<string, { pages: WebPage[]; until: number; failed?: string }>();
  // What the file wants that is written in, and the addresses of what is on the shelf for it.
  let wanted: readonly WantedDocs[] = [];
  let shelved = new Set<string>();
  let settling: ReturnType<typeof setTimeout> | undefined;
  let running: AbortController | undefined;
  let making: AbortController | undefined;
  let pending = "";

  const cancel = () => {
    clearTimeout(settling);
    running?.abort();
    running = undefined;
    pending = "";
    setSearching(false);
  };

  const read: ReadPage = async ({ item }) => {
    if (!untrack(enabled)) return null;
    const title = [...asked.values()].flatMap(({ pages }) => pages).find(({ url }) => url === item)?.title ?? item;
    const text = await readWebPage(item, workspaceId);
    return text ? { title, text, web: item } : null;
  };

  // Puts what was found for this file on the shelf, and nothing that only another one wants.
  async function shelve(): Promise<void> {
    const found = wanted.flatMap(({ key }) => asked.get(key) ?? []);
    setProblem(found.find(({ failed }) => failed)?.failed ?? null);
    const pages = new Set(found.flatMap((one) => one.pages.map(({ url }) => url)));
    const stays = [...shelved].every((url) => pages.has(url));
    if (stays && pages.size === shelved.size) return;
    making?.abort();
    const { signal } = (making = new AbortController());
    shelved = pages;
    if (!stays) setShelf(null);
    const made = pages.size ? await makeShelf([...pages].map((item) => ({ item })), read, "web", signal).catch(() => null) : null;
    if (!signal.aborted) setShelf(made?.pages.length ? made : null);
  }

  async function run(unknown: readonly WantedDocs[], code: OpenCode) {
    const { signal } = (running = new AbortController());
    setSearching(true);
    const isPublic = unknown.some(({ library }) => library) ? publicLibraries(await manifestsOf(files(), code.path).catch(() => [])) : () => false;
    // One after another: search sites turn away many questions at once.
    for (const one of unknown) {
      if (signal.aborted) return;
      const found = one.library && !isPublic(one.library) ? { pages: [], until: Infinity }
        : await findWebPages(one, workspaceId, signal).then((pages) => ({ pages, until: Infinity }), (e) => ({ pages: [], until: Date.now() + retryMs, failed: e instanceof Error ? e.message : String(e) }));
      if (!signal.aborted) asked.set(one.key, found);
    }
    if (signal.aborted) return;
    await shelve();
    if (!signal.aborted) cancel();
  }

  createEffect(on(enabled, (on) => {
    if (on) return;
    cancel();
    making?.abort();
    asked.clear();
    wanted = [];
    shelved = new Set();
    setShelf(null);
    setProblem(null);
  }));
  onCleanup(() => {
    cancel();
    making?.abort();
  });

  return {
    shelf, searching, problem, read,
    // A suggestion is asked for in this code.
    look(code: OpenCode): void {
      if (!untrack(enabled)) return;
      wanted = wantedDocs(code.before + code.after, code.language).filter((one) => !covered(one.words));
      const unknown = wanted.filter((one) => !((asked.get(one.key)?.until ?? 0) > Date.now()));
      const key = unknown.map((one) => one.key).join("\n");
      void shelve();
      if (key === pending) return;
      cancel();
      if (!key) return;
      pending = key;
      settling = setTimeout(() => void run(unknown, code), inDocsComment(code.before, code.language) ? writingMs : settleMs);
    },
  };
}
