// The repository's markdown files at a branch, in their folders, beside the chosen one rendered. Opens on the root
// README; its relative links open other documents and its relative images load from the repository.
import { For, Show, createEffect, createMemo, createResource, createSignal, onCleanup } from "solid-js";
import { userMessage } from "../../../api/client";
import Markdown, { type MarkdownFiles } from "../../../markdown/Markdown";
import { Icon } from "../../../theme/icons";
import Disclosure from "../../../ui/Disclosure";
import Select from "../../../ui/Select";
import Skeleton from "../../../ui/Skeleton";
import { resolvePath } from "../../../markdown/paths";
import { mediaType } from "../../../viewers/fileTypes";
import { gitCall } from "./local";

const isMarkdown = (path: string) => /\.(md|markdown)$/i.test(path);
const isRootReadme = (path: string) => /^readme\.(md|markdown)$/i.test(path);

type Row = { kind: "folder" | "file"; path: string; name: string; depth: number };

// Folders before files at each level; the root README first among the files.
function rowsOf(paths: string[], collapsed: Set<string>): Row[] {
  const folders = new Map<string, Set<string>>();
  const files = new Map<string, string[]>();
  for (const path of paths) {
    const parts = path.split("/");
    for (let i = 0; i < parts.length - 1; i++) {
      const parent = parts.slice(0, i).join("/");
      if (!folders.has(parent)) folders.set(parent, new Set());
      folders.get(parent)!.add(parts.slice(0, i + 1).join("/"));
    }
    const parent = parts.slice(0, -1).join("/");
    files.set(parent, [...(files.get(parent) ?? []), path]);
  }
  const rows: Row[] = [];
  const walk = (parent: string, depth: number) => {
    for (const folder of [...(folders.get(parent) ?? [])].sort((a, b) => a.localeCompare(b))) {
      rows.push({ kind: "folder", path: folder, name: folder.split("/").pop()!, depth });
      if (!collapsed.has(folder)) walk(folder, depth + 1);
    }
    const here = (files.get(parent) ?? []).sort((a, b) => Number(isRootReadme(b)) - Number(isRootReadme(a)) || a.localeCompare(b));
    for (const file of here) rows.push({ kind: "file", path: file, name: file.split("/").pop()!, depth });
  };
  walk("", 0);
  return rows;
}

export default function Docs(props: { folder: string }) {
  const [branches] = createResource(() => props.folder, (folder) => gitCall((git) => git.branchList(folder)));
  const [rev, setRev] = createSignal<string | null>(null);
  const shownRev = () => rev() ?? branches()?.current ?? branches()?.branches[0]?.name ?? null;
  const [files] = createResource(() => shownRev() && [props.folder, shownRev()!] as const,
    ([folder, at]) => gitCall((git) => git.files(folder, at)));
  const all = createMemo(() => new Set(files() ?? []));
  const docs = createMemo(() => (files() ?? []).filter(isMarkdown));
  const [collapsed, setCollapsed] = createSignal(new Set<string>());
  const rows = createMemo(() => rowsOf(docs(), collapsed()));
  const toggle = (folder: string) => {
    const next = new Set(collapsed());
    if (!next.delete(folder)) next.add(folder);
    setCollapsed(next);
  };

  const [chosen, setChosen] = createSignal<string | null>(null);
  createEffect(() => {
    const list = docs();
    if (!chosen() || !list.includes(chosen()!)) setChosen(list.find(isRootReadme) ?? list[0] ?? null);
  });
  const [text] = createResource(() => chosen() && shownRev() && [props.folder, shownRev()!, chosen()!] as const,
    ([folder, at, path]) => gitCall((git) => git.fileText(folder, at, path)));

  // Object URLs of the images shown, freed when the branch changes or the tab closes.
  let urls: string[] = [];
  const freeUrls = () => { urls.forEach((u) => URL.revokeObjectURL(u)); urls = []; };
  createEffect(() => { shownRev(); freeUrls(); });
  onCleanup(freeUrls);
  const linked = (path: string): MarkdownFiles => ({
    image: async (href) => {
      const target = resolvePath(path, href);
      const type = target ? mediaType(target) : null;
      if (!target || type?.kind !== "image" || !all().has(target)) return null;
      const bytes = await gitCall((git) => git.fileBytes(props.folder, shownRev()!, target));
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: type.mime }));
      urls.push(url);
      return url;
    },
    open: (href) => {
      const target = resolvePath(path, href);
      if (target && isMarkdown(target) && all().has(target)) setChosen(target);
    },
  });

  return (
    <div class="git-files git-docs">
      <section class="git-files-list mw-box" aria-label="Documents">
        <div class="git-files-tools">
          <Select label="Branch" value={shownRev()} onChange={setRev}
            options={(branches()?.branches ?? []).map((b) => ({ value: b.name, label: b.name, icon: "git-branch" }))} />
        </div>
        <Show when={!files.error} fallback={<p class="view-error">{userMessage(files.error)}</p>}>
          <ul class="git-file-names git-docs-tree mw-scroll-fade" role="tree">
            <For each={rows()} fallback={<li class="view-note">{files.loading ? "Reading files..." : "No markdown files."}</li>}>
              {(row) => (
                <li style={{ "--depth": row.depth }} role="treeitem">
                  <Show when={row.kind === "folder"} fallback={
                    <button class="mw-list-row git-file-name" classList={{ active: chosen() === row.path }} onClick={() => setChosen(row.path)} title={row.path}>
                      <Icon name="file" size={14} />{row.name}
                    </button>
                  }>
                    <Disclosure class="git-docs-folder" open={!collapsed().has(row.path)} onToggle={() => toggle(row.path)}>{row.name}</Disclosure>
                  </Show>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </section>
      <section class="git-files-blame git-docs-page mw-scroll-fade" aria-label="Document">
        <Show when={chosen()} fallback={<p class="view-note">{files.loading ? "" : "This repository has no README or other markdown files."}</p>}>
          <Show when={!text.error} fallback={<p class="view-error">{userMessage(text.error)}</p>}>
            <Show when={!text.loading && text() !== undefined} fallback={<Skeleton kind="document" header={false} />}>
              <Show when={chosen()} keyed>{(path) => <Markdown source={text()!} class="markdown-document" files={linked(path)} />}</Show>
            </Show>
          </Show>
        </Show>
      </section>
    </div>
  );
}
