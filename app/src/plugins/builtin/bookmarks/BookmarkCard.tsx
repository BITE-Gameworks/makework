import { For, Show } from "solid-js";
import { Icon } from "../../../theme/icons";
import { TagChip } from "../../../ui/TagChip";
import type { ChannelContext } from "../../types";
import { displayTitle, type Bookmark, type Tag } from "./model";

export interface BookmarkActions {
  select(bookmark: Bookmark): void;
  // A link in the reader, a picture in the viewer, a note in the details.
  open(bookmark: Bookmark): void;
  visit(bookmark: Bookmark): void;
  favorite(bookmark: Bookmark, on: boolean): void;
  archive(bookmark: Bookmark, on: boolean): void;
  menu(event: MouseEvent, bookmark: Bookmark): void;
  // With a language model.
  tag(bookmark: Bookmark): void;
  summarize(bookmark: Bookmark): void;
}

export const dragType = "application/x-makework-bookmark";

// A note's text without markdown marks, for a short preview.
export const plainText = (markdown: string) =>
  markdown.replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[#>*_`~|-]+/g, " ").replace(/\s+/g, " ").trim();

const dateOf = (iso: string) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
};

// The picture a bookmark shows: its own file, or the page's preview.
export function pictureOf(ctx: Pick<ChannelContext, "files">, bookmark: Bookmark): string | null {
  if (bookmark.kind === "image" && bookmark.file) return ctx.files?.src(bookmark.file.url) ?? bookmark.file.thumb;
  return bookmark.image ? ctx.files?.src(bookmark.image) ?? null : null;
}

function SiteLine(props: { context: ChannelContext; bookmark: Bookmark }) {
  const icon = () => (props.bookmark.icon ? props.context.files?.src(props.bookmark.icon) ?? null : null);
  const kindIcon = () => (props.bookmark.kind === "note" ? "notes" : props.bookmark.kind === "image" ? "image" : "globe");
  return (
    <span class="bookmark-site">
      <Show when={icon()} fallback={<Icon name={kindIcon()} size={13} />}>
        {(src) => <img class="bookmark-icon" src={src()} alt="" loading="lazy" />}
      </Show>
      <span class="bookmark-site-name">{props.bookmark.kind === "link" ? props.bookmark.site : props.bookmark.kind === "note" ? "Note" : "Picture"}</span>
      <Show when={props.bookmark.saved}><Icon name="reader" size={13} /></Show>
    </span>
  );
}

function Actions(props: { bookmark: Bookmark; actions: BookmarkActions; canEdit: boolean; canAsk: boolean; asking: boolean }) {
  const b = () => props.bookmark;
  return (
    <span class="bookmark-actions" role="presentation" onClick={(e) => e.stopPropagation()}>
      <button class="icon-button" title="Show details" aria-label="Show details" onClick={() => props.actions.select(b())}>
        <Icon name="info" size={15} />
      </button>
      <Show when={props.canAsk}>
        <Show when={!props.asking} fallback={<span class="bookmark-asking" title="Asking the model"><span class="mw-spinner" /></span>}>
          <button class="icon-button" title="Tag with AI" aria-label="Tag with AI" onClick={() => props.actions.tag(b())}>
            <Icon name="tag" size={15} />
          </button>
          <button class="icon-button" title="Summarize into the note" aria-label="Summarize" onClick={() => props.actions.summarize(b())}>
            <Icon name="notes" size={15} />
          </button>
        </Show>
      </Show>
      <Show when={props.canEdit}>
        <button class="icon-button" classList={{ on: b().favorite }} title={b().favorite ? "Unstar" : "Star"} aria-label={b().favorite ? "Unstar" : "Star"}
          aria-pressed={b().favorite} onClick={() => props.actions.favorite(b(), !b().favorite)}>
          <Icon name="star" size={15} />
        </button>
        <button class="icon-button" title={b().archived ? "Move back from the archive" : "Archive"} aria-label={b().archived ? "Unarchive" : "Archive"}
          onClick={() => props.actions.archive(b(), !b().archived)}>
          <Icon name={b().archived ? "unarchive" : "archive"} size={15} />
        </button>
      </Show>
      <Show when={b().kind === "link"}>
        <button class="icon-button" title="Open in the browser" aria-label="Open in the browser" onClick={() => props.actions.visit(b())}>
          <Icon name="open-external" size={15} />
        </button>
      </Show>
      <button class="icon-button" title="More" aria-label="More" onClick={(e) => props.actions.menu(e, b())}><Icon name="more" size={15} /></button>
    </span>
  );
}

export function BookmarkCard(props: {
  context: ChannelContext; bookmark: Bookmark; tags: Map<number, Tag>; selected: boolean; layout: "cards" | "list";
  canEdit: boolean; canAsk: boolean; asking: boolean; actions: BookmarkActions;
  // New tag names a model suggests for it, waiting for approval.
  proposed?: string[]; onDropProposal?: (name: string) => void;
}) {
  const b = () => props.bookmark;
  const picture = () => pictureOf(props.context, b());
  const tags = () => b().tagIds.map((id) => props.tags.get(id)).filter((t): t is Tag => !!t);
  const blurb = () => (b().kind === "note" ? plainText(b().note) : b().description || plainText(b().note)).slice(0, 280);
  return (
    <article class="bookmark mw-box" classList={{ selected: props.selected, archived: b().archived, [props.layout]: true }}
      draggable={props.canEdit} tabIndex={0} title="Show details"
      onDragStart={(e) => e.dataTransfer?.setData(dragType, String(b().id))}
      onClick={() => props.actions.select(b())}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter") props.actions.select(b());
      }}
      onContextMenu={(e) => props.actions.menu(e, b())}>
      <Show when={props.layout === "cards" && picture()}>
        {(src) => <div class="bookmark-picture"><img src={src()} alt="" loading="lazy" /></div>}
      </Show>
      <Show when={props.layout === "list"}>
        <span class="bookmark-thumb">
          <Show when={picture()} fallback={<Icon name={b().kind === "note" ? "notes" : b().kind === "image" ? "image" : "globe"} size={18} />}>
            {(src) => <img src={src()} alt="" loading="lazy" />}
          </Show>
        </span>
      </Show>
      <div class="bookmark-body">
        <SiteLine context={props.context} bookmark={b()} />
        <h3 class="bookmark-title">
          <button class="bookmark-title-link" title={b().kind === "link" ? "Read page" : "Open bookmark"}
            onClick={(e) => {
              e.stopPropagation();
              props.actions.open(b());
            }}>
            {displayTitle(b())}
          </button>
        </h3>
        <Show when={blurb()}><p class="bookmark-blurb">{blurb()}</p></Show>
        <div class="bookmark-foot">
          <span class="bookmark-tags">
            <For each={tags()}>{(tag) => <TagChip tag={tag} />}</For>
            <For each={props.proposed ?? []}>
              {(name) => (
                <span class="bookmark-proposed-tag" title="Suggested new tag, waiting for approval">
                  <TagChip tag={{ name, color: "" }} onRemove={props.onDropProposal ? () => props.onDropProposal!(name) : undefined} />
                </span>
              )}
            </For>
          </span>
          <span class="bookmark-date">{dateOf(b().createdAt)}</span>
          <Show when={b().favorite}><span class="bookmark-starred"><Icon name="star" size={13} /></span></Show>
        </div>
      </div>
      <Actions bookmark={b()} actions={props.actions} canEdit={props.canEdit} canAsk={props.canAsk} asking={props.asking} />
    </article>
  );
}
