// A search for pictures on the web (core/pictureSearch.ts) with a grid of results to pick from.
import { For, Show, createSignal, onMount } from "solid-js";
import type { FoundPicture } from "../core/userServer";
import SearchField from "./SearchField";
import { focusWhenShown } from "./focus";
import "./PictureSearch.css";

const searchDelayMs = 400;

export default function PictureSearch(props: {
  search(query: string, page: number): Promise<{ results: FoundPicture[]; more: boolean }>;
  onPick(picture: FoundPicture): void;
  placeholder: string;
  // Searches with no query (trending) when shown.
  browse?: boolean;
  focus?: boolean;
  disabled?: boolean;
  // Search terms to offer as chips: related to a search, or to `context` (what is being written) before one.
  suggest?(query: string): Promise<string[]>;
  context?: string;
  fail(e: unknown): void;
}) {
  const [terms, setTerms] = createSignal<string[]>([]);
  let suggested = 0;
  const suggestFor = (text: string) => {
    const ask = ++suggested;
    if (!props.suggest || !text.trim()) return setTerms([]);
    props.suggest(text.replace(/[^\p{L}\p{N}\s]+/gu, " ").replace(/\s+/g, " ").trim().slice(-60)).then((found) => {
      if (ask === suggested) setTerms(found.filter((t) => t.toLowerCase() !== text.trim().toLowerCase()));
    }).catch(() => undefined);
  };
  const [query, setQuery] = createSignal("");
  const [results, setResults] = createSignal<FoundPicture[]>([]);
  const [page, setPage] = createSignal(0);
  const [more, setMore] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [empty, setEmpty] = createSignal(false);
  let asked = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function run(text: string, next: number) {
    const ask = ++asked;
    setBusy(true);
    try {
      const data = await props.search(text, next);
      if (ask !== asked) return;
      setResults(next === 1 ? data.results : [...results(), ...data.results]);
      setPage(next);
      setMore(data.more);
      setEmpty(next === 1 && !data.results.length);
    } catch (e) {
      if (ask === asked) props.fail(e);
    } finally {
      if (ask === asked) setBusy(false);
    }
  }
  const type = (text: string) => {
    setQuery(text);
    clearTimeout(timer);
    if (!text.trim() && !props.browse) return;
    timer = setTimeout(() => {
      void run(text.trim(), 1);
      suggestFor(text);
    }, searchDelayMs);
  };
  const pick = (term: string) => {
    clearTimeout(timer);
    setQuery(term);
    void run(term, 1);
    suggestFor(term);
  };
  onMount(() => {
    if (props.browse) void run("", 1);
    if (props.context) suggestFor(props.context);
  });

  return (
    <div class="mw-picture-search">
      <SearchField value={query()} onInput={type} placeholder={props.placeholder} label={props.placeholder}
        ref={props.focus ? focusWhenShown : undefined} />
      <Show when={terms().length}>
        <div class="mw-picture-terms mw-fade-in">
          <For each={terms()}>{(t) => <button type="button" class="mw-button mw-box mw-picture-term" onClick={() => pick(t)}>{t}</button>}</For>
        </div>
      </Show>
      <div class="mw-picture-grid mw-scroll-fade">
        <For each={results()}>{(p) => (
          <div class="mw-picture mw-box">
            <button type="button" class="mw-picture-pick" title={p.title} aria-label={p.title || "Picture"} disabled={props.disabled}
              onClick={() => props.onPick(p)}>
              <img src={p.preview.url} alt="" loading="lazy" width={p.preview.width || undefined} height={p.preview.height || undefined} />
            </button>
            <Show when={p.credit}>{(credit) => <PictureCredit credit={credit()} />}</Show>
          </div>
        )}</For>
        <Show when={busy() && !results().length}><span class="mw-spinner" /></Show>
        <Show when={empty() && !busy()}><p class="mw-picture-hint">Nothing found. Try other words.</p></Show>
      </div>
      <Show when={more()}>
        <button type="button" class="mw-button mw-box mw-picture-more" disabled={busy()} onClick={() => void run(query().trim(), page() + 1)}>
          <Show when={busy()} fallback="More"><span class="mw-spinner" /></Show>
        </button>
      </Show>
    </div>
  );
}

// "Photo by <name> on <site>", both linked: the form Unsplash's API guidelines ask for wherever a photo shows.
export function PictureCredit(props: { credit: NonNullable<FoundPicture["credit"]>; class?: string }) {
  return (
    <span class={`mw-picture-credit ${props.class ?? ""}`} title={`Photo by ${props.credit.name} on ${props.credit.site}`}>
      Photo by <a href={props.credit.link} target="_blank" rel="noreferrer">{props.credit.name}</a> on{" "}
      <a href={props.credit.siteLink} target="_blank" rel="noreferrer">{props.credit.site}</a>
    </span>
  );
}
