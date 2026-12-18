import { For, Show, createEffect, createMemo, createResource, createSignal, on } from "solid-js";
import type { SearchHit } from "../plugins/types";
import { Portal } from "solid-js/web";
import { Icon } from "../theme/icons";
import { focusWhenShown } from "../ui/focus";

export type Pick = { url: string; title: string; external?: boolean; embed?: boolean };

const looksLikeUrl = (text: string) => /^(https?:\/\/|mailto:)\S+$/.test(text.trim());

// Finds channels and objects to link, or takes a web address. With `query` it follows the text typed
// after # (or $, for exports only) in the editor; without, it has its own search box. Tab completes the word being
// typed to the chosen name, so "des" Tab "/lay" Tab reads "design/layer"; Enter links.
export default function LinkPicker(props: {
  // Matches for what was typed (ChannelContext.searchLinks, or core/links searchLinks).
  search: (query: string, exportsOnly: boolean) => Promise<SearchHit[]>;
  at: { x: number; top: number; bottom: number };
  query?: string;
  exportsOnly?: boolean;
  onPick: (pick: Pick) => void;
  onClose: () => void;
  // Replaces the typed query, for Tab.
  onComplete?: (query: string) => void;
  // Lets the editor drive the list with its own arrow keys while the caret stays in the text.
  keys?: (handler: (e: KeyboardEvent) => boolean) => void;
}) {
  const [own, setOwn] = createSignal("");
  // A memo, so the editor re-checking the same text (it does on every arrow key) doesn't reset the selection.
  const query = createMemo(() => props.query ?? own());
  const [hits] = createResource(query, (q) => (looksLikeUrl(q) ? Promise.resolve([] as SearchHit[]) : props.search(q, !!props.exportsOnly)));
  const [index, setIndex] = createSignal(0);
  createEffect(on(query, () => setIndex(0)));

  const options = (): Pick[] => looksLikeUrl(query())
    ? [{ url: query().trim(), title: query().trim(), external: true }]
    : (hits.latest ?? []).map((h) => ({ url: h.url, title: h.title, embed: h.kind === "export" }));

  const setQuery = (text: string) => (props.query === undefined ? setOwn(text) : props.onComplete?.(text));
  // The query with its last word (after the last /) completed to the hit's name; a channel already complete gets a /.
  const completed = (hit: SearchHit): string | null => {
    const q = query();
    const prefix = q.slice(0, q.lastIndexOf("/") + 1);
    if (/\s/.test(hit.title)) return null;
    const text = prefix + hit.title;
    return text === q && hit.kind === "channel" ? `${text}/` : text;
  };
  const choose = (hit: SearchHit) => {
    // With exports only, a channel narrows the search instead of being linked.
    if (props.exportsOnly && hit.kind === "channel") setQuery(`${hit.title}/`);
    else props.onPick({ url: hit.url, title: hit.title, embed: hit.kind === "export" });
  };

  const onKey = (e: KeyboardEvent): boolean => {
    const count = options().length;
    const hit = looksLikeUrl(query()) ? null : hits.latest?.[index()];
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (count) setIndex((index() + (e.key === "ArrowDown" ? 1 : -1) + count) % count);
    } else if (e.key === "Tab" && !e.shiftKey && hit) {
      // A name with spaces can't be typed into the query, so it is linked instead.
      const text = completed(hit);
      if (text === null) choose(hit);
      else if (text !== query()) setQuery(text);
    } else if (e.key === "Enter") {
      const pick = options()[index()];
      if (!pick) return false;
      if (hit) choose(hit);
      else props.onPick(pick);
    } else if (e.key === "Escape") props.onClose();
    else return false;
    e.preventDefault();
    e.stopPropagation();
    return true;
  };
  props.keys?.(onKey);

  // Above the caret when there is more room there (the chat composer sits at the bottom).
  const above = () => props.at.top > innerHeight / 2;
  const style = () => ({
    left: `${Math.min(props.at.x, innerWidth - 340)}px`,
    ...(above() ? { bottom: `${innerHeight - props.at.top + 4}px` } : { top: `${props.at.bottom + 4}px` }),
  });

  // On the page itself: a message box that clips or transforms would cut a fixed box off.
  return (
    <Portal>
    <div class="mw-link-picker mw-box mw-fade-in" role="presentation" style={style()} onMouseDown={(e) => e.target instanceof HTMLInputElement || e.preventDefault()}>
      <Show when={props.query === undefined}>
        <input class="mw-input mw-box" placeholder="Search, or paste a web address" value={own()} ref={focusWhenShown}
          onInput={(e) => setOwn(e.currentTarget.value)} onKeyDown={onKey} onBlur={props.onClose} />
      </Show>
      <ul role="listbox">
        <For each={looksLikeUrl(query()) ? [] : hits.latest ?? []}>
          {(hit, i) => (
            <li role="option" aria-selected={i() === index()} classList={{ selected: i() === index() }}
              onMouseEnter={() => setIndex(i())} onClick={() => choose(hit)}>
              <Icon name={hit.icon} />
              <span class="mw-link-picker-title">{hit.title}</span>
              <span class="mw-link-picker-where">{hit.kind === "channel" || hit.kind === "export" ? hit.detail : hit.where}</span>
            </li>
          )}
        </For>
        <Show when={looksLikeUrl(query())}>
          <li role="option" aria-selected="true" class="selected" onClick={() => props.onPick(options()[0])}>
            <Icon name="link" /> <span class="mw-link-picker-title">Link to {query().trim()}</span>
          </li>
        </Show>
        <Show when={!looksLikeUrl(query()) && !hits.loading && (hits.latest ?? []).length === 0}>
          <li class="mw-link-picker-empty">Nothing found</li>
        </Show>
      </ul>
    </div>
    </Portal>
  );
}
