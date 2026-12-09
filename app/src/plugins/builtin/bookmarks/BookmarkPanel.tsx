import { For, Show, createSignal } from "solid-js";
import { decodeEmoji } from "../../../markdown/emoji";
import { Icon } from "../../../theme/icons";
import { TagChip } from "../../../ui/TagChip";
import HostEditor from "../../HostEditor";
import HostMarkdown from "../../HostMarkdown";
import type { ChannelContext } from "../../types";
import { pictureOf } from "./BookmarkCard";
import type { BookmarkEdit } from "./data";
import { displayTitle, type Bookmark, type BookList, type Library, type Tag } from "./model";

export interface PanelActions {
  edit(bookmark: Bookmark, changes: BookmarkEdit): void;
  tag(bookmark: Bookmark, tag: Tag, on: boolean): void;
  tagByName(bookmark: Bookmark, name: string): void;
  inList(bookmark: Bookmark, list: BookList, on: boolean): void;
  save(bookmark: Bookmark): void;
  forget(bookmark: Bookmark): void;
  // Opens a page that refused the app in a window of its own, to get past its check and save it.
  openToSave(bookmark: Bookmark): void;
  read(bookmark: Bookmark): void;
  visit(bookmark: Bookmark): void;
  remove(bookmark: Bookmark): void;
}

const when = (iso: string) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
};

function TagsField(props: { bookmark: Bookmark; library: Library; canEdit: boolean; actions: PanelActions }) {
  const [text, setText] = createSignal("");
  const own = () => props.bookmark.tagIds.map((id) => props.library.tags.find((t) => t.id === id)).filter((t): t is Tag => !!t);
  const query = () => text().trim().replace(/^#/, "").toLowerCase();
  const offered = () => props.library.tags.filter((t) => !props.bookmark.tagIds.includes(t.id) && t.name.includes(query())).slice(0, 12);
  const add = () => {
    const name = query();
    if (!name) return;
    setText("");
    props.actions.tagByName(props.bookmark, name);
  };
  return (
    <div class="bookmark-field">
      <span class="bookmark-field-label"><Icon name="tag" size={14} /> Tags</span>
      <div class="bookmark-chips">
        <For each={own()}>
          {(tag) => (
            <span title={props.bookmark.autoTagIds.includes(tag.id) ? "Tagged by a bot" : undefined}>
              <TagChip tag={tag} onRemove={props.canEdit ? () => props.actions.tag(props.bookmark, tag, false) : undefined} />
            </span>
          )}
        </For>
      </div>
      <Show when={props.canEdit}>
        <input class="mw-input mw-box view-input" placeholder="Find or make a tag" aria-label="Find or make a tag" value={text()}
          onInput={(e) => setText(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            const exact = props.library.tags.find((t) => t.name === query());
            if (exact) {
              setText("");
              props.actions.tag(props.bookmark, exact, true);
            } else add();
          }} />
        <Show when={text() || offered().length}>
          <div class="bookmark-chips bookmark-offered">
            <For each={offered()}>{(tag) => <TagChip tag={tag} onClick={() => props.actions.tag(props.bookmark, tag, true)} />}</For>
            <Show when={query() && !props.library.tags.some((t) => t.name === query())}>
              <button class="bookmark-new-tag" onClick={add}><Icon name="add" size={13} /> Make #{query()}</button>
            </Show>
          </div>
        </Show>
      </Show>
    </div>
  );
}

function ListsField(props: { bookmark: Bookmark; library: Library; canEdit: boolean; actions: PanelActions }) {
  return (
    <Show when={props.library.lists.length}>
      <div class="bookmark-field">
        <span class="bookmark-field-label"><Icon name="view-list" size={14} /> Lists</span>
        <div class="bookmark-chips">
          <For each={props.library.lists}>
            {(list) => {
              const on = () => props.bookmark.listIds.includes(list.id);
              return (
                <button class="bookmark-list-chip mw-box" classList={{ on: on() }} aria-pressed={on()} disabled={!props.canEdit}
                  onClick={() => props.actions.inList(props.bookmark, list, !on())}>
                  <Show when={on()}><Icon name="check" size={13} /></Show> {list.name}
                </button>
              );
            }}
          </For>
        </div>
      </div>
    </Show>
  );
}

// The chosen bookmark: its preview, title, address, tags, lists and note, and its saved copy.
export default function BookmarkPanel(props: {
  context: ChannelContext; library: Library; bookmark: Bookmark; canEdit: boolean; saving: boolean; actions: PanelActions;
}) {
  const ctx = props.context;
  const b = () => props.bookmark;
  const picture = () => pictureOf(ctx, b());
  const author = () => (b().authorId ? ctx.users.get(b().authorId).displayName : "");
  return (
    <div class="bookmark-panel">
      <Show when={picture()}>
        {(src) => (
          <button class="bookmark-panel-picture" title={b().kind === "image" ? "Open the picture" : undefined}
            onClick={() => b().kind === "image" && b().file && ctx.files?.open({ url: b().file!.url, name: b().file!.name, mime: b().file!.mime, size: 0 })}>
            <img src={src()} alt="" />
          </button>
        )}
      </Show>
      <input class="bookmark-panel-title mw-input" value={decodeEmoji(b().title)} placeholder={displayTitle(b())} aria-label="Title"
        disabled={!props.canEdit} onChange={(e) => props.actions.edit(b(), { title: e.currentTarget.value })} />
      <Show when={b().kind === "link"}>
        <div class="bookmark-url">
          <input class="mw-input mw-box view-input" value={b().url} aria-label="Address" disabled={!props.canEdit}
            onChange={(e) => props.actions.edit(b(), { url: e.currentTarget.value })} />
          <button class="icon-button" title="Open in the browser" aria-label="Open in the browser" onClick={() => props.actions.visit(b())}>
            <Icon name="open-external" />
          </button>
        </div>
        <Show when={b().description}><p class="bookmark-description">{decodeEmoji(b().description)}</p></Show>
        <div class="bookmark-panel-row">
          <button class="mw-button mw-box" onClick={() => props.actions.read(b())}><Icon name="reader" size={15} /> Read</button>
          <Show when={props.canEdit && ctx.webPages && b().fetched !== "failed"}>
            <button class="mw-button mw-box" disabled={props.saving} onClick={() => props.actions.save(b())}
              title="Keep the page's text and pictures here, readable when the link stops working">
              <Icon name="download" size={15} /> {props.saving ? "Saving..." : b().saved ? "Save again" : "Save page"}
            </button>
          </Show>
          <Show when={b().saved}>
            <span class="bookmark-saved">Saved {when(b().savedAt)}</span>
            <Show when={props.canEdit}>
              <button class="mw-button mw-box" title="Remove the saved copy; the link stays" onClick={() => props.actions.forget(b())}>Forget copy</button>
            </Show>
          </Show>
        </div>
        <Show when={b().fetched === "failed"}>
          <p class="bookmark-hint">The site didn't let the app read this page. Open it yourself to get past the site's check, then save it.</p>
          <Show when={props.canEdit && ctx.webPages}>
            <div class="bookmark-panel-row">
              <button class="mw-button mw-box" onClick={() => props.actions.openToSave(b())}><Icon name="open-external" size={15} /> Open the page to save it</button>
            </div>
          </Show>
        </Show>
      </Show>
      <TagsField bookmark={b()} library={props.library} canEdit={props.canEdit} actions={props.actions} />
      <ListsField bookmark={b()} library={props.library} canEdit={props.canEdit} actions={props.actions} />
      <div class="bookmark-field">
        <span class="bookmark-field-label"><Icon name="notes" size={14} /> Note</span>
        <Show when={props.canEdit} fallback={<HostMarkdown context={ctx} source={b().note} breaks class="bookmark-note" />}>
          <Show when={b().id} keyed>
            <HostEditor context={ctx} value={decodeEmoji(b().note)} placeholder="Why it's worth keeping" minRows={3}
              onBlur={(markdown) => markdown !== decodeEmoji(b().note) && props.actions.edit(b(), { note: markdown })} />
          </Show>
        </Show>
      </div>
      <p class="bookmark-hint">{[author() && `Added by ${author()}`, when(b().createdAt)].filter(Boolean).join(", ")}</p>
      <Show when={props.canEdit}>
        <div class="bookmark-panel-row">
          <button class="mw-button mw-box danger" onClick={() => props.actions.remove(b())}><Icon name="delete" size={15} /> Delete</button>
        </div>
      </Show>
    </div>
  );
}
