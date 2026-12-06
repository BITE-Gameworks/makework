// What a web (Web.tsx) shows and where its cards are, with the tools for it: a view puts the tools where it has room.
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import { holdsWords } from "../core/searchQuery";
import { readJson, writeJson } from "../core/storage";
import { Icon } from "../theme/icons";
import Select from "../ui/Select";
import { look, savePlaces, savedPlaces, type Places } from "./saved";
import type { Subject } from "./WebPanels";

// The same in every web.
const options = {
  show: [
    { value: "content", label: "Content", icon: "layout-grid" },
    { value: "members", label: "Members", icon: "profile" },
    { value: "stats", label: "Stats", icon: "channel-stats" },
  ],
  changes: [
    { value: "look", label: "New since last visit", icon: "history" },
    { value: "day", label: "Changed in a day", icon: "history" },
    { value: "week", label: "Changed in a week", icon: "history" },
    { value: "none", label: "No highlights", icon: "hidden" },
  ],
} as const;
type Shown = (typeof options.show)[number]["value"];
type Changes = (typeof options.changes)[number]["value"];
const showKey = "mw.overview.show", changesKey = "mw.overview.changes";
const [show, setShow] = createSignal(readJson<Shown>(showKey, "content"));
const [changes, setChanges] = createSignal(readJson<Changes>(changesKey, "look"));
export { show };

const dayMs = 24 * 60 * 60_000;

export type WebControls = ReturnType<typeof createWebControls>;

export function createWebControls(web: string, subjects: () => Subject[]) {
  const [query, setQuery] = createSignal("");
  const [kind, setKind] = createSignal("");
  const [at, setAt] = createSignal(0);
  const [places, setPlaces] = createSignal<Places | null>(savedPlaces(web));
  const since = look(web);
  onCleanup(() => look(web));

  const kinds = createMemo(() => [...new Map(subjects().flatMap((s) => (s.kind ? [[s.kind.id, s.kind] as const] : []))).values()]
    .sort((a, b) => a.label.localeCompare(b.label)));
  // A kind that is gone meanwhile hides nothing.
  const shownKind = () => (kinds().some((k) => k.id === kind()) ? kind() : "");
  const shown = createMemo(() => subjects().filter((s) => !shownKind() || s.kind?.id === shownKind()));
  const words = () => query().toLowerCase().split(/\s+/).filter(Boolean);
  // By name first: the card meant is more often the one called that than one in a category called that.
  const found = createMemo(() => {
    if (words().length === 0) return [];
    const named = shown().filter((s) => holdsWords(s.name, words()));
    return [...named, ...shown().filter((s) => !named.includes(s) && holdsWords(`${s.name} ${s.note ?? ""}`, words()))].map((s) => s.id);
  }, [], { equals: (a, b) => a.join() === b.join() });
  createEffect(on(found, () => setAt(0), { defer: true }));

  const from = () => ({ look: since, day: Date.now() - dayMs, week: Date.now() - 7 * dayMs, none: Infinity })[changes()];
  return {
    query, setQuery, kinds, kind: shownKind, setKind, shown, found, at,
    // The card the search is on.
    current: () => found()[at()] as number | undefined,
    step: (by: number) => found().length > 0 && setAt((at() + by + found().length) % found().length),
    isNew: (subject: Subject) => !!subject.changed && subject.changed > from(),
    // Where the member put the cards; null while the app places them.
    places,
    arrange: (next: Places | null) => {
      // Cards not shown now (a channel hidden from the member for a while) keep their place.
      const all = next && new Map([...(places() ?? []), ...next]);
      setPlaces(all);
      savePlaces(web, all);
    },
  };
}

export function WebTools(props: { controls: WebControls; noun: string }) {
  // eslint-disable-next-line solid/reactivity
  const c = props.controls;
  return (
    <>
      <label class="overview-find mw-box">
        <Icon name="search" size={16} />
        <input type="search" value={c.query()} placeholder={`Find a ${props.noun}`} aria-label={`Find a ${props.noun}`}
          onInput={(e) => c.setQuery(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") c.step(e.shiftKey ? -1 : 1);
            else if (e.key === "Escape" && c.query()) c.setQuery("");
            else return;
            e.preventDefault();
            e.stopPropagation();
          }} />
        <Show when={c.query().trim()}>
          <span class="overview-found mw-fade-in" role="status">{c.found().length ? `${c.at() + 1} of ${c.found().length}` : "None"}</span>
          <For each={[[-1, "Previous", "collapsed"], [1, "Next", "collapsed"]] as const}>
            {([by, label, icon]) => (
              <button type="button" class="icon-button overview-step" classList={{ back: by < 0 }} title={label} aria-label={label} disabled={c.found().length < 2}
                onClick={() => c.step(by)}><Icon name={icon} size={14} /></button>
            )}
          </For>
        </Show>
      </label>
      <Show when={c.kinds().length > 1}>
        <Select label={`Which ${props.noun}s to show`} value={c.kind()} onChange={c.setKind}
          options={[{ value: "", label: "All types", icon: "overview" }, ...c.kinds().map((k) => ({ value: k.id, label: k.label, icon: k.icon }))]} />
      </Show>
      <Select label="Show on the cards" value={show()} onChange={(value) => { setShow(value); writeJson(showKey, value); }} options={[...options.show]} />
      <Select label="Highlight changes" value={changes()} onChange={(value) => { setChanges(value); writeJson(changesKey, value); }} options={[...options.changes]} />
      <Show when={c.places()}>
        <button type="button" class="icon-button mw-fade-in" title="Arrange the cards automatically again" aria-label="Arrange the cards automatically again"
          onClick={() => c.arrange(null)}><Icon name="refresh" /></button>
      </Show>
    </>
  );
}
