// The code view's search: find in files (what search.ts finds in contents, shown as it comes in; files whose content
// isn't on this device are counted, not searched), or files by name. The mode is the view's, so its shortcuts can
// switch it; the text stays when it does.
import { For, Show, createEffect, createSignal, on, onCleanup } from "solid-js";
import { Icon } from "../../../theme/icons";
import ModeSwitch from "../../../ui/ModeSwitch";
import SearchField from "../../../ui/SearchField";
import Skeleton from "../../../ui/Skeleton";
import { focusWhenShown } from "../../../ui/focus";
import { moveFocus } from "../../../ui/rovingFocus";
import type { CodeFile } from "./data";
import type { FindMode } from "./panels";
import { markRuns, maxHits, maxNameHits, type Found, type Hit, type NamesFound } from "./search";

// Typing pauses this long (ms) before a search starts. Names are matched in the page, so they wait less.
const typingPause: Record<FindMode, number> = { contents: 200, names: 30 };

type Search<T> = (query: string, show: (found: T) => void, cancelled: () => boolean) => Promise<T | null>;

const modes = [
  { value: "contents" as const, label: "Contents", icon: "text-left" },
  { value: "names" as const, label: "File names", icon: "code-file" },
];
const placeholders: Record<FindMode, string> = { contents: "Find in files", names: "Find a file by name" };
const noContents: Found = { hits: [], missing: 0 };
const noNames: NamesFound = { hits: [], total: 0 };

// Text with the letters at `marks` (counted from `from`) marked.
function Marked(props: { text: string; from: number; marks: number[] }) {
  return <For each={markRuns(props.text, props.from, props.marks)}>{(run) => (run.marked ? <mark>{run.text}</mark> : run.text)}</For>;
}

export default function FindPanel(props: {
  mode: FindMode;
  onMode: (mode: FindMode) => void;
  search: Search<Found>;
  searchNames: Search<NamesFound>;
  pathOf: (file: CodeFile) => string;
  onOpen: (hit: Hit) => void;
  onOpenFile: (file: CodeFile) => void;
  // The view's search shortcuts, for when the keyboard is in the panel.
  onKeys: (event: KeyboardEvent) => void;
  onError: (error: unknown) => void;
}) {
  const [query, setQuery] = createSignal("");
  const [found, setFound] = createSignal(noContents);
  const [names, setNames] = createSignal(noNames);
  const [busy, setBusy] = createSignal(false);
  let field: HTMLInputElement | undefined;
  let results: HTMLDivElement | undefined;
  let run = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const clear = () => {
    setFound(noContents);
    setNames(noNames);
  };
  const search = async (value: string, mode: FindMode) => {
    const mine = ++run;
    const cancelled = () => mine !== run;
    try {
      if (mode === "names") {
        const result = await props.searchNames(value, (partial) => !cancelled() && setNames(partial), cancelled);
        if (result && !cancelled()) setNames(result);
      } else {
        const result = await props.search(value, (partial) => !cancelled() && setFound(partial), cancelled);
        if (result && !cancelled()) setFound(result);
      }
    } catch (e) {
      if (!cancelled()) props.onError(e);
    } finally {
      if (!cancelled()) setBusy(false);
    }
  };
  const start = (value: string, mode: FindMode, pause: number) => {
    clearTimeout(timer);
    run++;
    if (!value) {
      clear();
      setBusy(false);
      return;
    }
    setBusy(true);
    timer = setTimeout(() => void search(value, mode), pause);
  };
  const typed = (value: string) => {
    setQuery(value);
    start(value, props.mode, typingPause[props.mode]);
  };
  // Another mode searches the same text again, and takes the keyboard (a shortcut may have switched it).
  createEffect(on(() => props.mode, (mode) => {
    clear();
    start(query(), mode, 0);
    field?.focus();
  }, { defer: true }));
  onCleanup(() => {
    clearTimeout(timer);
    run++;
  });

  const shown = () => (props.mode === "names" ? names().hits.length : found().hits.length);
  const rows = () => [...(results?.querySelectorAll<HTMLElement>(".code-find-hit") ?? [])];
  // Down goes to the results; Enter opens the first.
  const fieldKeys = (event: KeyboardEvent) => {
    const first = rows()[0];
    if (!first || (event.key !== "ArrowDown" && event.key !== "Enter")) return;
    event.preventDefault();
    if (event.key === "Enter") first.click();
    else first.focus();
  };
  // The results are one tab stop; Up from the first goes back to the field.
  const rowKeys = (event: KeyboardEvent & { currentTarget: HTMLElement }) => {
    if (event.key === "ArrowUp" && event.currentTarget === rows()[0]) {
      event.preventDefault();
      field?.focus();
      return;
    }
    moveFocus(event, ".code-find-results", ".code-find-hit", true);
  };

  return <div class="code-find" onKeyDown={(event) => props.onKeys(event)}>
    <ModeSwitch label="Search in" value={props.mode} options={modes} onChange={props.onMode} />
    <SearchField value={query()} onInput={typed} placeholder={placeholders[props.mode]} label={placeholders[props.mode]}
      ref={(el) => { field = el; focusWhenShown(el); }} onKeyDown={fieldKeys} />
    <Show when={busy() && !shown()}><Skeleton kind="line" /></Show>
    <div class="code-find-results mw-scroll-fade" ref={results}>
      <Show when={props.mode === "names"} fallback={<>
        <For each={found().hits}>{(hit, index) =>
          <button class="mw-list-row code-find-hit" tabIndex={index() === 0 ? 0 : -1} onClick={() => props.onOpen(hit)} onKeyDown={rowKeys}>
            <span class="code-find-file"><Icon name="code-file" size={12} /> {props.pathOf(hit.file)}:{hit.line}</span>
            <span class="code-find-line">{hit.before}<mark>{hit.match}</mark>{hit.after}</span>
          </button>}</For>
        <Show when={found().hits.length >= maxHits}><p class="code-find-note">Showing the first {maxHits} results.</p></Show>
        <Show when={found().missing > 0}><p class="code-find-note">{found().missing === 1 ? "1 file was" : `${found().missing} files were`} not searched because the content isn't on this device yet.</p></Show>
      </>}>
        <For each={names().hits}>{(hit, index) =>
          <button class="mw-list-row code-find-hit" tabIndex={index() === 0 ? 0 : -1} title={hit.path} onClick={() => props.onOpenFile(hit.file)} onKeyDown={rowKeys}>
            <span class="code-find-file"><Icon name="code-file" size={12} /><span class="code-find-name"><Marked text={hit.path.slice(hit.nameAt)} from={hit.nameAt} marks={hit.marks} /></span></span>
            <Show when={hit.nameAt > 0}><span class="code-find-path"><Marked text={hit.path.slice(0, hit.nameAt - 1)} from={0} marks={hit.marks} /></span></Show>
          </button>}</For>
        <Show when={names().total > names().hits.length}><p class="code-find-note">Showing the best {maxNameHits} of {names().total} files.</p></Show>
      </Show>
      <Show when={!busy() && query() && !shown()}><p class="code-find-note">{props.mode === "names" ? "No file names match." : "No results."}</p></Show>
    </div>
  </div>;
}
