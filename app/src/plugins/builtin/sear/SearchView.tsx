import { For, Index, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { userMessage } from "../../../api/client";
import { searchCategories, searchTimes, type SearchCategory, type SearchQuery, type SearchReply, type SearchResult, type SearchTime } from "../../../core/searchResults";
import { Icon } from "../../../theme/icons";
import { flip, snapshot } from "../../../ui/flip";
import ModeSwitch from "../../../ui/ModeSwitch";
import Notice from "../../../ui/Notice";
import { motionMs } from "../../../ui/presence";
import SearchField from "../../../ui/SearchField";
import Select from "../../../ui/Select";
import type { ChannelContext } from "../../types";
import { letterOf, placeOf } from "./addresses";
import { cutAt, wordsOf } from "./hits";
import { searIcon } from "./icon";
import manifest from "./manifest.json";
import PageView from "./PageView";
import type { PageLink } from "./reading";
import { ServerOffer, createReadiness } from "./server";
import "../views.css";
import "./search.css";

const categories: Record<SearchCategory, { label: string; icon: string }> = {
  general: { label: "Web", icon: "globe" }, news: { label: "News", icon: "news" }, it: { label: "Code", icon: "channel-code" },
  science: { label: "Science", icon: "science" }, images: { label: "Images", icon: "image" }, videos: { label: "Videos", icon: "camera" },
};
const categoryOptions = searchCategories.map((value) => ({ value, ...categories[value] }));
const timeLabels: Record<SearchTime, string> = { day: "Past day", month: "Past month", year: "Past year" };
const timeOptions = [{ value: "", label: "Any time" }, ...searchTimes.map((value) => ({ value, label: timeLabels[value] }))];

type Shown = Pick<SearchReply, "answers" | "suggestions"> & { results: SearchResult[]; from: string; page: number; more: boolean };

// The page open over the results, and what gets the keyboard back when it closes.
interface OpenPage { link: PageLink; from: HTMLElement }

// Every way this view can search is SearXNG: on this computer, the server of its own setting (provider.ts), or an AI Node's.
const searchedWith = (from: string) => (from === manifest.name ? "SearXNG" : `SearXNG on ${from}`);

// A search field, its filters and what was found, and over them the page opened from it. Nothing of it is kept or shared:
// it goes when the view closes.
export default function SearchView(props: { context: ChannelContext }) {
  const ctx = props.context;
  const [text, setText] = createSignal("");
  const [category, setCategory] = createSignal<SearchCategory>("general");
  const [time, setTime] = createSignal<SearchTime | "">("");
  const [asked, setAsked] = createSignal("");
  const [shown, setShown] = createSignal<Shown | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const words = createMemo(() => wordsOf(asked()));
  let running: AbortController | null = null;
  onCleanup(() => running?.abort());
  // Something was asked for while nothing here could search: it follows once something can.
  let waiting = false;
  const { server, state, ready, look } = createReadiness(ctx, () => waiting && search());

  let header!: HTMLElement;
  let field!: HTMLInputElement;
  let tools!: HTMLDivElement;
  // Nothing was searched for yet: the field waits in the middle, and moves to the top with the first search.
  const start = () => !asked();
  const ask = (query: string) => {
    const before = start() ? snapshot(header) : null;
    setAsked(query);
    if (before) flip(before, { duration: motionMs() * 1.5, easing: "cubic-bezier(0.2, 0, 0, 1)" });
  };
  // Without room for the names of what to search, its icons do.
  const [tight, setTight] = createSignal(false);
  onMount(() => {
    let named = 0;
    const watcher = new ResizeObserver(([{ contentRect }]) => {
      if (!tight()) named = tools.scrollWidth;
      setTight(named > contentRect.width);
    });
    watcher.observe(header);
    onCleanup(() => watcher.disconnect());
  });

  const run = async (query: string, page = 1) => {
    running?.abort();
    const mine = running = new AbortController();
    const before = page > 1 ? shown() : null;
    ask(query);
    setError("");
    if (!before) setShown(null);
    setBusy(true);
    const wanted: SearchQuery = { query, category: category(), ...(time() ? { time: time() as SearchTime } : {}), ...(page > 1 ? { page } : {}) };
    try {
      const found = await ctx.search!.find(wanted, mine.signal);
      if (running !== mine) return;
      const known = new Set(before?.results.map((r) => r.url));
      const fresh = found.results.filter((r) => !known.has(r.url));
      setShown({
        answers: before?.answers ?? found.answers, suggestions: before?.suggestions ?? found.suggestions,
        results: [...before?.results ?? [], ...fresh], from: found.from, page, more: fresh.length > 0,
      });
    } catch (e) {
      // When nothing can search, the offer says so in place of the results.
      const unable = running === mine && !before && !(await look());
      if (running !== mine) return;
      if (unable) waiting = true;
      else setError(userMessage(e));
    } finally {
      if (running === mine) setBusy(false);
    }
  };
  const search = (query = text()) => {
    const wanted = query.trim();
    if (!wanted) return;
    setText(wanted);
    waiting = !ready();
    if (waiting) void look();
    else void run(wanted);
  };
  // A filter changes what is shown, not what is being typed.
  const again = () => asked() && void run(asked());

  const runHere = () => {
    waiting = !!text().trim();
    field.focus();
  };

  const [open, setOpen] = createSignal<OpenPage | null>(null);
  const close = () => {
    const was = open();
    if (!was) return;
    setOpen(null);
    // The results can take the keyboard only once they show again.
    requestAnimationFrame(() => was.from.focus({ preventScroll: true }));
  };

  return (
    <div class="web-search" role="presentation" onKeyDown={(e) => e.key === "Escape" && !e.defaultPrevented && close()}>
      <div class="view web-search-layer" classList={{ start: start(), covered: !!open(), "mw-fade-in": !open() }}>
        <header class="view-header" ref={header}>
          <h2 class="web-search-brand"><Icon name={searIcon} size={52} />{manifest.name}</h2>
          <SearchField class="web-search-field" ref={(el) => (field = el)} value={text()} onInput={setText} placeholder="Search the web" label="Search the web"
            onKeyDown={(e) => e.key === "Enter" && !e.isComposing && search()} />
          <div class="web-search-tools" ref={tools}>
            <ModeSwitch label="What to search" value={category()} options={categoryOptions} icons={tight()} onChange={(value) => { setCategory(value); again(); }} />
            <div class="view-tools mw-box">
              <Select label="How old it may be" value={time()} options={timeOptions} onChange={(value) => { setTime(value as SearchTime | ""); again(); }} />
            </div>
          </div>
        </header>
        <Notice message={error()} onDismiss={() => setError("")} />
        <div class="web-search-results mw-scroll-fade" aria-busy={busy()}>
          <Show when={!ready()}><ServerOffer server={server} state={state()} onRun={runHere} /></Show>
          <Show when={shown()} fallback={<Show when={busy()} fallback={<Show when={ready()}><p class="hint web-search-empty">Searches aren't saved, and other members don't see them.</p></Show>}><Coming /></Show>}>
            {(found) => (
              <>
                <For each={found().answers}>{(answer) => <p class="web-search-answer mw-box mw-fade-in">{answer}</p>}</For>
                <For each={found().results}>{(result) => <Result result={result} words={words()} context={ctx} onOpen={(link, from) => setOpen({ link, from })} />}</For>
                <Show when={!found().results.length && !found().answers.length}><p class="hint web-search-empty">Nothing found for "{asked()}".</p></Show>
                <Show when={found().suggestions.length}>
                  <p class="web-search-suggestions">
                    <span class="hint">Related:</span>
                    <For each={found().suggestions}>{(suggestion) => <button class="mw-link-button" onClick={() => search(suggestion)}>{suggestion}</button>}</For>
                  </p>
                </Show>
                <footer class="web-search-foot">
                  <Show when={found().more}>
                    <button class="mw-button mw-box" disabled={busy()} onClick={() => void run(asked(), found().page + 1)}>{busy() ? "Searching..." : "More results"}</button>
                  </Show>
                  <span class="hint">Searched with {searchedWith(found().from)}</span>
                </footer>
              </>
            )}
          </Show>
        </div>
      </div>
      <Show when={open()} keyed>{(page) => <PageView context={ctx} link={page.link} onClose={close} />}</Show>
    </div>
  );
}

// The shape of results on their way.
function Coming() {
  return <Index each={Array.from({ length: 6 })}>{(_, i) => <span class="skeleton web-search-coming" style={{ "--delay": `${i * 80}ms` }} aria-hidden="true" />}</Index>;
}

function Result(props: { result: SearchResult; words: RegExp | null; context: ChannelContext; onOpen: (link: PageLink, from: HTMLElement) => void }) {
  const r = () => props.result;
  let title!: HTMLButtonElement;
  return (
    <article class="web-search-result mw-box mw-fade-in" onClick={() => props.onOpen(r(), title)}>
      <span class="web-search-letter mw-box" aria-hidden="true">
        <Show when={letterOf(r().url)} fallback={<Icon name="globe" size={18} />}>{letterOf(r().url)}</Show>
      </span>
      <div class="web-search-text">
        <span class="web-search-site">
          <span class="web-search-place">{placeOf(r().url)}</span>
          <Show when={r().published}><span>{new Date(r().published!).toLocaleDateString()}</span></Show>
        </span>
        {/* Its click, also from the keyboard, is the card's. */}
        <button class="mw-link-button web-search-title" title={r().url} ref={title}>{r().title}</button>
        <Show when={r().snippet}>
          <p class="web-search-snippet"><For each={cutAt(r().snippet, props.words)}>{(piece, i) => (i() % 2 ? <mark>{piece}</mark> : piece)}</For></p>
        </Show>
      </div>
      <button class="icon-button" title="Send to a channel" aria-label={`Send ${r().title} to a channel`}
        onClick={(e) => {
          e.stopPropagation();
          props.context.share({ kind: "link", url: r().url, title: r().title });
        }}><Icon name="share-to" size={16} /></button>
    </article>
  );
}
