import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import ModeSwitch from "../../../ui/ModeSwitch";
import SearchField from "../../../ui/SearchField";
import { detailedMessage, userMessage } from "../../../api/client";
import Notice from "../../../ui/Notice";
import { copyLink } from "../../../core/linkText";
import { readJson, writeJson } from "../../../core/storage";
import { Icon } from "../../../theme/icons";
import { Checkbox } from "../../../ui/Checkbox";
import Collapse from "../../../ui/Collapse";
import Popover from "../../../ui/Popover";
import { formatBytes } from "../../../core/time";
import ColorSwatches from "../../../ui/ColorSwatches";
import HistoryControls from "../../../ui/HistoryControls";
import { PaneButton, createPanes } from "../../../ui/narrowPanes";
import { createProgressive } from "../../../ui/progressive";
import ResizeHandle from "../../../ui/ResizeHandle";
import { opensFrom } from "../../../ui/Popover";
import { focusWhenShown } from "../../../ui/focus";
import { TagChip } from "../../../ui/TagChip";
import { tagColors } from "../../../ui/tagColors";
import type { ChannelContext, MenuEntry } from "../../types";
import { BookmarkCard, dragType, type BookmarkActions } from "./BookmarkCard";
import BookmarkPanel, { type PanelActions } from "./BookmarkPanel";
import {
  addList, addLink, addNote, addPicture, addTag, createLibrary, editBookmark, editTag, removeBookmarks, removeList, removeTag, renameList,
  restoreBookmarks, restoreList, restoreTag, setInList, setPreview, setSaved, setTags, tagByNames, type BookmarkEdit,
} from "./data";
import { asksArchived, displayTitle, linkFrom, live, matcher, tables, type Bookmark, type BookList, type Tag } from "./model";
import { previewOf, previewPage, saveCopy, savePage, savedAddress } from "./page";
import {
  detailWidth, lastLayout, rememberLayout, saveDetailWidth, saveSideWidth, setDetailWidth, setSideWidth, sideWidth, type Layout,
} from "./panels";
import Reader from "./Reader";
import { addProposals, summarizedNote, tagBookmark, type Proposals } from "./ai";
import "../views.css";
import "./bookmarks.css";

type Section = { kind: "all" | "favorites" | "archive" } | { kind: "list"; id: number } | { kind: "tag"; id: number };

const layoutOptions = [
  { value: "cards" as const, label: "Cards", icon: "view-grid" },
  { value: "list" as const, label: "List", icon: "view-list" },
];
// Someone else's link waits this long for their own device to read its page before another device does.
const othersWaitMs = 2 * 60_000;

// Sections, lists and tags on the left; what they hold, searchable, in the middle; the chosen bookmark on the right.
const suggestNewKey = "bookmarks.suggestNewTags";
// Set once someone chose to tag with the Fast model over setting up a small one.
const keepFastKey = "bookmarks.tagWithFastModel";

export default function BookmarksView(props: { context: ChannelContext }) {
  const ctx = props.context;
  const api = ctx.api;
  const place = `${ctx.workspace.id}:${ctx.channel.id}`;
  const library = createLibrary(api, ctx.channel.id);
  const data = () => library.value;
  const canEdit = () => ctx.can("edit_content");
  let items: HTMLDivElement | undefined;
  const panes = createPanes<"side" | "detail">("bookmarks", { content: () => items });
  const [section, setSection] = createSignal<Exclude<Section, { kind: "tag" }>>({ kind: "all" });
  const [tagFilter, setTagFilter] = createSignal<number[]>([]);
  const chooseSection = (next: Section) => {
    if (next.kind !== "tag") {
      setSection(next);
      if (next.kind === "all") setTagFilter([]);
      return;
    }
    const id = next.id;
    const others = tagFilter().filter((x) => Math.abs(x) !== id);
    setTagFilter(tagFilter().includes(id) ? [...others, -id] : tagFilter().includes(-id) ? others : [...others, id]);
  };
  const [query, setQuery] = createSignal("");
  const [addedId, setAddedId] = createSignal<number>();
  const [typed, setTyped] = createSignal("");
  const [layout, setLayout] = createSignal<Layout>(lastLayout(place));
  const [selectedId, setSelectedId] = createSignal<number | null>(null);
  const [readingId, setReadingId] = createSignal<number | null>(null);
  // The reader opens this bookmark's page in a window of its own at once.
  const [openFirstId, setOpenFirstId] = createSignal<number | null>(null);
  const [saving, setSaving] = createSignal<number[]>([]);
  const [error, setError] = createSignal("");
  const [dropOn, setDropOn] = createSignal<string | null>(null);
  const [renaming, setRenaming] = createSignal<string | null>(null);
  const [coloring, setColoring] = createSignal<number | null>(null);
  createEffect(on(layout, (l) => rememberLayout(place, l), { defer: true }));

  const byId = createMemo(() => new Map(data().items.map((b) => [b.id, b])));
  const tagsById = createMemo(() => new Map(data().tags.map((t) => [t.id, t])));
  const selected = () => byId().get(selectedId() ?? -1) ?? null;
  const reading = () => byId().get(readingId() ?? -1) ?? null;
  const tagCounts = createMemo(() => {
    const counts = new Map<number, number>();
    for (const b of data().items) if (!b.archived) for (const id of b.tagIds) counts.set(id, (counts.get(id) ?? 0) + 1);
    return counts;
  });
  const listCounts = createMemo(() => {
    const counts = new Map<number, number>();
    for (const b of data().items) for (const id of b.listIds) counts.set(id, (counts.get(id) ?? 0) + 1);
    return counts;
  });
  const sectionKey = (s: Section) => ("id" in s ? `${s.kind}:${s.id}` : s.kind);
  const listed = createMemo(() => {
    const s = section();
    const filters = tagFilter();
    const matches = matcher(data(), query());
    const showArchived = s.kind === "archive" || s.kind === "list" || asksArchived(query());
    return data().items.filter((b) => (s.kind === "archive" ? b.archived : showArchived || !b.archived)
      && (s.kind !== "favorites" || b.favorite)
      && (s.kind !== "list" || b.listIds.includes(s.id))
      && filters.every((id) => b.tagIds.includes(Math.abs(id)) === (id > 0))
      && matches(b));
  });
  const hiddenAddition = createMemo(() => {
    const id = addedId();
    if (id === undefined || !byId().has(id) || byId().get(id)?.archived) return;
    return listed().some((b) => b.id === id) ? undefined : id;
  });
  createEffect(on([query, section, tagFilter], () => setAddedId(undefined), { defer: true }));
  const shown = createProgressive(listed, { from: "start", first: 60, key: () => sectionKey(section()) });
  const sectionTitle = () => {
    const s = section();
    if (s.kind === "list") return data().lists.find((l) => l.id === s.id)?.name ?? "List";
    if (s.kind === "all" && tagFilter().length)
      return tagFilter().map((id) => `${id < 0 ? "-" : ""}#${tagsById().get(Math.abs(id))?.name ?? ""}`).join(" ");
    return s.kind === "favorites" ? "Starred" : s.kind === "archive" ? "Archive" : "All bookmarks";
  };
  createEffect(() => {
    const s = section();
    if (!library.loaded) return;
    if (s.kind === "list" && !data().lists.some((l) => l.id === s.id)) setSection({ kind: "all" });
    const liveFilters = tagFilter().filter((id) => tagsById().has(Math.abs(id)));
    if (liveFilters.length !== tagFilter().length) setTagFilter(liveFilters);
  });

  const run = (action: Promise<unknown>, message = userMessage): Promise<void> =>
    action.then(() => { setError(""); }, (e) => { setError(message(e)); });
  // A model's own error (its server stopped, no model set) says more than the general one.
  const runAi = (action: Promise<unknown>) => run(action, detailedMessage);
  const edit = (label: string, apply: () => Promise<unknown>, revert: () => Promise<unknown>) =>
    run(apply().then(() => ctx.history.push({ label, undo: revert, redo: apply })));

  // ---- tags and summaries from a language model, while that kind of AI is on

  const canAsk = () => canEdit() && !!ctx.ai?.on("text");
  // Bookmarks a model is working on now.
  const [asking, setAsking] = createSignal<number[]>([]);
  const untagged = createMemo(() => data().items.filter((b) => !b.archived && !b.tagIds.length));
  const [tagging, setTagging] = createSignal<{ done: number; total: number; stop: AbortController } | null>(null);
  const tagNames = () => data().tags.map((t) => t.name);
  const ask = (b: Bookmark, work: () => Promise<unknown>) => {
    if (asking().includes(b.id)) return;
    setAsking((ids) => [...ids, b.id]);
    void runAi(work()).finally(() => setAsking((ids) => ids.filter((id) => id !== b.id)));
  };
  const [suggestNew, setSuggestNew] = createSignal(readJson<boolean>(suggestNewKey, false));
  const changeSuggestNew = (on: boolean) => {
    setSuggestNew(on);
    writeJson(suggestNewKey, on);
  };
  const [proposals, setProposals] = createSignal<Proposals>(new Map());
  const tagOne = async (b: Bookmark, existing: string[]) => {
    if (!existing.length && !suggestNew()) throw new Error("There are no tags yet. Make some, or turn on Suggest new tags.");
    const { proposed } = await tagBookmark(ctx, b, existing, suggestNew() ? [...proposals().keys()] : undefined);
    if (proposed.length) setProposals((p) => addProposals(p, b.id, proposed));
  };
  // Tagging runs on the Small role; when it has no model, this offers to set one up first, once.
  const [setupOffer, setSetupOffer] = createSignal<{ label: string; bytes: number; then: () => void } | null>(null);
  const [settingUp, setSettingUp] = createSignal<number | null>(null);
  const withTagModel = async (work: () => void) => {
    if (settingUp() !== null) return;
    const setup = readJson<boolean>(keepFastKey, false) ? null : await ctx.ai?.roleSetup?.("small").catch(() => null);
    if (!setup || setup.set || !setup.offer) return work();
    setSetupOffer({ ...setup.offer, then: work });
  };
  const setUpTagModel = () => {
    const offer = setupOffer();
    if (!offer || !ctx.ai?.setUpRole) return;
    setSetupOffer(null);
    setSettingUp(0);
    void runAi(ctx.ai.setUpRole("small", setSettingUp).then(() => {
      setSettingUp(null);
      offer.then();
    })).finally(() => setSettingUp(null));
  };
  const keepFastModel = () => {
    const offer = setupOffer();
    setSetupOffer(null);
    writeJson(keepFastKey, true);
    offer?.then();
  };
  const tagWithAi = (b: Bookmark) => void withTagModel(() => ask(b, () => tagOne(b, tagNames())));
  const dropProposal = (name: string, bookmarkId?: number) => setProposals((p) => {
    const next = new Map(p);
    const left = bookmarkId === undefined ? [] : (next.get(name) ?? []).filter((id) => id !== bookmarkId);
    if (left.length) next.set(name, left);
    else next.delete(name);
    return next;
  });
  const proposedFor = (bookmarkId: number) => [...proposals()].filter(([, ids]) => ids.includes(bookmarkId)).map(([name]) => name);
  const approveProposal = (name: string) => run((async () => {
    for (const id of proposals().get(name) ?? []) if (byId().has(id)) await tagByNames(api, id, [name], { create: true, auto: true });
    dropProposal(name);
  })());
  const summarize = (b: Bookmark) => ask(b, async () => {
    const before = b.note;
    const note = await summarizedNote(ctx, b);
    await edit(`summarize ${displayTitle(b)}`, () => editBookmark(api, b.id, { note }), () => editBookmark(api, b.id, { note: before }));
  });
  // Tags every bookmark without tags, one after another; pressing again stops.
  const tagAllUntagged = () => {
    const current = tagging();
    if (current) {
      current.stop.abort();
      return;
    }
    const waiting = untagged().map((b) => b.id);
    const job = { done: 0, total: waiting.length, stop: new AbortController() };
    setTagging(job);
    const existing = tagNames();
    void runAi((async () => {
      for (const id of waiting) {
        if (job.stop.signal.aborted) break;
        const b = byId().get(id);
        if (b && !b.tagIds.length) {
          setAsking((ids) => [...ids, id]);
          try {
            await tagOne(b, existing);
          } finally {
            setAsking((ids) => ids.filter((x) => x !== id));
          }
        }
        setTagging({ ...job, done: ++job.done });
      }
    })()).finally(() => setTagging(null));
  };

  // ---- page previews, read by this device when it can (desktop)

  let queue = Promise.resolve();
  const filling = new Set<number>();
  const fill = (b: Bookmark) => {
    if (filling.has(b.id)) return;
    filling.add(b.id);
    queue = queue.then(async () => {
      const fresh = byId().get(b.id);
      if (!fresh || fresh.fetched !== "" || fresh.url !== b.url) return;
      await setPreview(api, b.id, await previewPage(ctx, b.url)).catch(() => {});
    }).finally(() => filling.delete(b.id));
  };
  createEffect(() => {
    if (!ctx.webPages || !canEdit() || !library.loaded) return;
    const me = ctx.users.me();
    for (const b of data().items)
      if (b.kind === "link" && b.fetched === "" && (b.authorId === me || Date.now() - Date.parse(b.createdAt) > othersWaitMs)) fill(b);
  });

  // ---- adding

  // New bookmarks also go into the list or tag being looked at.
  const placeNew = async (id: number) => {
    const s = section();
    const included = tagFilter().filter((tag) => tag > 0);
    if (s.kind === "list") await setInList(api, s.id, [id], true);
    if (included.length) await setTags(api, id, included, true);
    if (s.kind === "favorites") await editBookmark(api, id, { favorite: true });
  };
  const addOne = (label: string, make: () => Promise<{ id: number }>) => run(make().then(async ({ id }) => {
    await placeNew(id);
    setAddedId(id);
    ctx.history.push({ label, undo: () => removeBookmarks(api, [id]), redo: () => restoreBookmarks(api, [id]) });
  }));
  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    const text = typed().trim();
    if (!text) return;
    setTyped("");
    const link = linkFrom(text);
    void addOne(link ? `save ${link}` : "add a note", () => (link ? addLink(api, ctx.channel.id, link) : addNote(api, ctx.channel.id, text)));
  };
  const addPictures = (files: File[]) => {
    for (const file of files.filter((f) => f.type.startsWith("image/"))) {
      if (!ctx.files) {
        setError("Pictures can't be added here.");
        return;
      }
      void run(ctx.files.upload(file, (stored) => addOne(`add ${stored.name}`, () => addPicture(api, ctx.channel.id, stored))));
    }
  };
  const isPage = (f: File) => f.type === "text/html" || /\.html?$/i.test(f.name);
  // A page saved from a browser: kept as a copy on the bookmark of its address (a note when the file doesn't say).
  const importPage = async (file: File) => {
    const html = await file.text();
    const url = savedAddress(html);
    const page = { url: url || "about:blank", html };
    const [copy, preview] = await Promise.all([saveCopy(ctx, page), previewOf(ctx, page)]);
    const existing = url ? (await api.read(tables.items, { channel_id: ctx.channel.id })).find((r) => live(r) && r.url === url) : undefined;
    if (existing) {
      const id = Number(existing.id);
      if (existing.fetched !== "ok") await setPreview(api, id, preview);
      await setSaved(api, id, copy);
      return;
    }
    const title = preview.title || file.name.replace(/\.html?$/i, "");
    await addOne(`import ${file.name}`, async () => {
      const made = url ? await addLink(api, ctx.channel.id, url, { title }) : await addNote(api, ctx.channel.id, preview.description || title, title);
      await setPreview(api, made.id, preview);
      await setSaved(api, made.id, copy);
      return made;
    });
  };
  const addFiles = (files: File[]) => {
    addPictures(files);
    for (const file of files.filter(isPage)) void run(importPage(file));
  };
  let pictureInput!: HTMLInputElement;
  const dropped = (e: DragEvent) => {
    const transfer = e.dataTransfer;
    if (!transfer || transfer.types.includes(dragType)) return false;
    e.preventDefault();
    if (transfer.files.length) addFiles([...transfer.files]);
    else {
      const text = transfer.getData("text/uri-list").split("\n").find((l) => l && !l.startsWith("#")) || transfer.getData("text/plain");
      const link = linkFrom(text ?? "");
      if (link) void addOne(`save ${link}`, () => addLink(api, ctx.channel.id, link));
    }
    return true;
  };

  // ---- bookmark actions

  const favorite = (b: Bookmark, on: boolean) =>
    edit(on ? `star ${displayTitle(b)}` : `unstar ${displayTitle(b)}`, () => editBookmark(api, b.id, { favorite: on }), () => editBookmark(api, b.id, { favorite: !on }));
  const archive = (b: Bookmark, on: boolean) =>
    edit(on ? `archive ${displayTitle(b)}` : `unarchive ${displayTitle(b)}`, () => editBookmark(api, b.id, { archived: on }), () => editBookmark(api, b.id, { archived: !on }));
  const remove = (b: Bookmark) => {
    if (selectedId() === b.id) setSelectedId(null);
    if (readingId() === b.id) setReadingId(null);
    void edit(`delete ${displayTitle(b)}`, () => removeBookmarks(api, [b.id]), () => restoreBookmarks(api, [b.id]));
  };
  const tag = (b: Bookmark, t: Tag, on: boolean) =>
    edit(`${on ? "tag" : "untag"} ${displayTitle(b)}`, () => setTags(api, b.id, [t.id], on), () => setTags(api, b.id, [t.id], !on));
  const inList = (b: Bookmark, list: BookList, on: boolean) =>
    edit(`${on ? "add to" : "take out of"} ${list.name}`, () => setInList(api, list.id, [b.id], on), () => setInList(api, list.id, [b.id], !on));
  const visit = (b: Bookmark) => {
    if (b.kind === "link") window.open(b.url, "_blank", "noopener,noreferrer");
  };
  const save = (b: Bookmark) => {
    if (saving().includes(b.id)) return;
    setSaving((ids) => [...ids, b.id]);
    void run(savePage(ctx, b.url).then((url) => setSaved(api, b.id, url))).finally(() => setSaving((ids) => ids.filter((id) => id !== b.id)));
  };
  const forget = (b: Bookmark) => {
    const { saved, savedAt } = b;
    if (saved) void edit(`forget the saved copy of ${displayTitle(b)}`, () => setSaved(api, b.id, ""), () => setSaved(api, b.id, saved, savedAt));
  };
  // A page the user opened themselves: its preview when the app couldn't read one, and a copy of it saved.
  const useOpened = (b: Bookmark, page: { url: string; html: string }) => {
    if (!canEdit()) return;
    setSaving((ids) => [...ids, b.id]);
    void run((async () => {
      if (b.fetched !== "ok") await setPreview(api, b.id, await previewOf(ctx, page));
      await setSaved(api, b.id, await saveCopy(ctx, page));
    })()).finally(() => setSaving((ids) => ids.filter((id) => id !== b.id)));
  };
  const openToSave = (b: Bookmark) => {
    read(b);
    setOpenFirstId(b.id);
  };
  const read = (b: Bookmark) => {
    setOpenFirstId(null);
    setReadingId(b.id);
    panes.close();
  };

  const bookmarkMenu = (e: MouseEvent, b: Bookmark) => {
    e.preventDefault();
    e.stopPropagation();
    const entries: MenuEntry[] = [];
    if (b.kind === "link") {
      entries.push({ label: "Open in the browser", icon: "open-external", action: () => visit(b) });
      entries.push({ label: "Read", icon: "reader", action: () => read(b) });
    }
    entries.push({ label: "Details", icon: "info", action: () => select(b) });
    if (canAsk()) {
      entries.push("separator");
      entries.push({ label: "Tag with AI", icon: "tag", action: () => tagWithAi(b), disabled: asking().includes(b.id) });
      entries.push({ label: "Summarize", icon: "notes", action: () => summarize(b), disabled: asking().includes(b.id) });
    }
    if (canEdit()) {
      entries.push("separator");
      entries.push({ label: b.favorite ? "Unstar" : "Star", icon: "star", action: () => void favorite(b, !b.favorite) });
      entries.push({ label: b.archived ? "Unarchive" : "Archive", icon: b.archived ? "unarchive" : "archive", action: () => void archive(b, !b.archived) });
      if (data().tags.length)
        entries.push({ label: "Tags", icon: "tag", items: data().tags.map((t) => ({
          label: `${b.tagIds.includes(t.id) ? "✓ " : ""}#${t.name}`, swatch: t.color, action: () => void tag(b, t, !b.tagIds.includes(t.id)),
        })) });
      if (data().lists.length)
        entries.push({ label: "Lists", icon: "view-list", items: data().lists.map((l) => ({
          label: `${b.listIds.includes(l.id) ? "✓ " : ""}${l.name}`, action: () => void inList(b, l, !b.listIds.includes(l.id)),
        })) });
      if (b.kind === "link" && ctx.webPages && b.fetched === "failed")
        entries.push({ label: "Open the page to save it", icon: "open-external", action: () => openToSave(b) });
      if (b.kind === "link" && ctx.webPages && b.fetched !== "failed")
        entries.push({ label: b.saved ? "Save the page again" : "Save the page", icon: "download", action: () => save(b), disabled: saving().includes(b.id) });
      if (b.saved) entries.push({ label: "Forget the saved copy", icon: "delete", action: () => forget(b) });
    }
    entries.push("separator");
    if (b.kind === "link") entries.push({ label: "Copy address", icon: "copy", action: () => copyLink(b.url) });
    entries.push({ label: "Copy link to this", icon: "link", action: () => copyLink(ctx.linkTo({ kind: "bookmark", id: b.id })) });
    if (canEdit()) entries.push({ label: "Delete", icon: "delete", danger: true, action: () => remove(b) });
    ctx.openContextMenu(e, entries);
  };

  // Shows the bookmark's details, opening their pane when it was closed.
  function select(b: Bookmark) {
    setSelectedId(b.id);
    panes.reveal("detail");
  }

  const openBookmark = (b: Bookmark) => {
    setSelectedId(b.id);
    panes.close();
    if (b.kind === "link" || b.saved) read(b);
    else if (b.kind === "image" && b.file) ctx.files?.open({ url: b.file.url, name: b.file.name, mime: b.file.mime, size: 0 });
  };
  const cardActions: BookmarkActions = {
    select, open: openBookmark, visit, favorite: (b, on) => void favorite(b, on), archive: (b, on) => void archive(b, on), menu: bookmarkMenu,
    tag: tagWithAi, summarize,
  };
  const panelActions: PanelActions = {
    edit(b, changes: BookmarkEdit) {
      const before: BookmarkEdit = {};
      for (const key of Object.keys(changes) as (keyof BookmarkEdit)[]) (before as Record<string, unknown>)[key] = b[key];
      void edit(`edit ${displayTitle(b)}`, () => editBookmark(api, b.id, changes), () => editBookmark(api, b.id, before));
    },
    tag: (b, t, on) => void tag(b, t, on),
    tagByName: (b, name) => void run(tagByNames(api, b.id, [name], { create: true })),
    inList: (b, list, on) => void inList(b, list, on),
    save, forget, read, visit, remove, openToSave,
  };

  let handledTarget: unknown = null;
  createEffect(() => {
    const target = ctx.target();
    if (target?.kind !== "bookmark" || target === handledTarget || !library.loaded) return;
    handledTarget = target;
    const b = byId().get(Number(target.id));
    if (!b) return;
    if (b.archived && section().kind !== "archive") setSection({ kind: "archive" });
    setSelectedId(b.id);
  });

  // ---- lists and tags

  const SectionHeading = (p: { kind: "list" | "tag"; title: string }) => {
    const [name, setName] = createSignal<string | null>(null);
    const add = p.kind === "list" ? addList : addTag;
    const create = (e: SubmitEvent) => {
      e.preventDefault();
      const value = name()?.trim();
      if (!value) return;
      void run(add(api, ctx.channel.id, value).then(({ id }) => {
        setName(null);
        chooseSection({ kind: p.kind, id });
      }));
    };
    return <>
      <div class="bookmarks-heading">
        <span>{p.title}</span>
        <Show when={canEdit()}>
          <button class="icon-button" title={`New ${p.kind}`} aria-label={`New ${p.kind}`}
            classList={{ on: name() !== null }} aria-expanded={name() !== null}
            onClick={() => setName(name() === null ? "" : null)}><Icon name="add" size={14} /></button>
        </Show>
      </div>
      <Show when={canEdit() && name() !== null}>
        <form class="bookmarks-new-list" onSubmit={create}>
          <input class="mw-input mw-box" placeholder={p.kind === "list" ? "List name" : "Tag name"}
            aria-label={`New ${p.kind} name`} value={name() ?? ""} ref={focusWhenShown}
            onInput={(e) => setName(e.currentTarget.value)} onKeyDown={(e) => e.key === "Escape" && setName(null)}
            onBlur={(e) => !e.currentTarget.value.trim() && !(e.relatedTarget instanceof Element && e.relatedTarget.closest(".bookmarks-heading")) && setName(null)} />
        </form>
      </Show>
    </>;
  };
  const listMenu = (e: MouseEvent, list: BookList) => {
    if (!canEdit()) return;
    e.preventDefault();
    ctx.openContextMenu(e, [
      { label: "Rename", icon: "rename", action: () => setRenaming(`list:${list.id}`) },
      { label: "Delete the list", icon: "delete", danger: true,
        action: () => void edit(`delete the list ${list.name}`, () => removeList(api, list.id), () => restoreList(api, list.id)) },
    ]);
  };
  const dismissTagColors = (panel: HTMLDivElement, id: number) => {
    const outside = (e: PointerEvent) => {
      const target = e.target;
      if (coloring() !== id || !(target instanceof Element)) return;
      if (!panel.contains(target) && !opensFrom(panel, target.closest(".mw-popover"))) setColoring(null);
    };
    document.addEventListener("pointerdown", outside, true);
    onCleanup(() => document.removeEventListener("pointerdown", outside, true));
  };
  const tagMenu = (e: MouseEvent, t: Tag) => {
    if (!canEdit()) return;
    e.preventDefault();
    ctx.openContextMenu(e, [
      { label: "Rename", icon: "rename", action: () => setRenaming(`tag:${t.id}`) },
      { label: "Color...", icon: "design-palette", action: () => setColoring(t.id) },
      { label: "Delete the tag", icon: "delete", danger: true,
        action: () => void edit(`delete #${t.name}`, () => removeTag(api, t.id), () => restoreTag(api, t.id)) },
    ]);
  };
  const rename = (key: string, value: string) => {
    setRenaming(null);
    const [kind, id] = [key.split(":")[0], Number(key.split(":")[1])];
    if (kind === "list") {
      const before = data().lists.find((l) => l.id === id)?.name ?? "";
      if (value.trim() && value.trim() !== before) void edit(`rename ${before}`, () => renameList(api, id, value), () => renameList(api, id, before));
    } else {
      const before = tagsById().get(id)?.name ?? "";
      if (value.trim() && value.trim() !== before) void edit(`rename #${before}`, () => editTag(api, id, { name: value }), () => editTag(api, id, { name: before }));
    }
  };
  // Bookmarks dragged onto a list or tag go into it.
  const dropTarget = (key: string, apply: (id: number) => void) => ({
    onDragOver: (e: DragEvent) => {
      if (!canEdit() || !e.dataTransfer?.types.includes(dragType)) return;
      e.preventDefault();
      setDropOn(key);
    },
    onDragLeave: () => setDropOn(null),
    onDrop: (e: DragEvent) => {
      setDropOn(null);
      const id = Number(e.dataTransfer?.getData(dragType));
      if (!id) return;
      e.preventDefault();
      apply(id);
    },
  });

  const SectionButton = (p: { section: Section; icon: string; label: string; color?: string; count?: number; onContextMenu?: (e: MouseEvent) => void; drop?: ReturnType<typeof dropTarget> }) => {
    const key = sectionKey(p.section);
    const included = () => p.section.kind === "tag" && tagFilter().includes(p.section.id);
    const excluded = () => p.section.kind === "tag" && tagFilter().includes(-p.section.id);
    return (
      <Show when={renaming() !== key} fallback={
        <input class="mw-input mw-box bookmarks-rename" value={p.label.replace(/^#/, "")} aria-label="New name" ref={(el) => requestAnimationFrame(() => el.select())}
          onKeyDown={(e) => {
            if (e.key === "Enter") rename(key, e.currentTarget.value);
            if (e.key === "Escape") setRenaming(null);
          }}
          onBlur={(e) => rename(key, e.currentTarget.value)} />
      }>
        <button type="button" class="mw-list-row bookmarks-section" style={{ color: p.color }}
          aria-label={included() ? `Including ${p.label}` : excluded() ? `Excluding ${p.label}` : undefined}
          classList={{ active: included() || sectionKey(section()) === key, "drop-here": dropOn() === key }}
          onClick={() => { chooseSection(p.section); panes.close(); }} onContextMenu={p.onContextMenu} {...(p.drop ?? {})}>
          <Icon name={included() ? "check" : p.icon} size={14} />
          <span class="bookmarks-section-name" classList={{ excluded: excluded() }}>{p.label}</span>
          <Show when={p.count !== undefined}><span class="bookmarks-count">{p.count}</span></Show>
        </button>
      </Show>
    );
  };

  return (
    <div class="view bookmarks-view">
      <header class="view-header">
        <PaneButton panes={panes} pane="side" icon="view-list" label="Lists and tags" />
        <SearchField value={query()} onInput={setQuery} placeholder="Search, or filter like #tag is:starred site:example.com" label="Search bookmarks" />
        <div class="view-tools view-history mw-box">
          <HistoryControls history={ctx.history} onError={(e) => setError(userMessage(e))} />
        </div>
        <Show when={canAsk() && (untagged().length || tagging() || setupOffer() || settingUp() !== null)}>
          <div class="view-tools mw-box">
            <button class="mw-button" classList={{ on: !!tagging() }} aria-pressed={!!tagging()}
              title={tagging() ? "Stop tagging" : "Tag every bookmark without tags with a language model"}
              disabled={settingUp() !== null} onClick={() => (tagging() ? tagAllUntagged() : void withTagModel(tagAllUntagged))}>
              <Icon name="tag" size={15} />
              {settingUp() !== null ? `Setting up the model ${Math.round(settingUp()! * 100)}%`
                : tagging() ? `Tagging ${Math.min(tagging()!.done + 1, tagging()!.total)} of ${tagging()!.total}` : `Tag untagged (${untagged().length})`}
              <Popover open={!!setupOffer()} onClose={() => setSetupOffer(null)} label="Set up a model for tagging" placement="below" align="end">
                <div class="bookmarks-setup">
                  <p>Tagging works best with a small model at a short context. Set up {setupOffer()?.label} ({formatBytes(setupOffer()?.bytes ?? 0)}) on
                    your AI Node for the Small role?</p>
                  <div class="bookmarks-setup-buttons">
                    <button class="mw-button mw-box" onClick={(e) => { e.stopPropagation(); setUpTagModel(); }}>Set it up</button>
                    <button class="mw-button mw-box" onClick={(e) => { e.stopPropagation(); keepFastModel(); }}>Use the Fast model</button>
                  </div>
                </div>
              </Popover>
            </button>
            <Checkbox label="Suggest new tags" checked={suggestNew()} onChange={changeSuggestNew}
              title="Let the model suggest new tags too; they are made only when you approve them" />
          </div>
        </Show>
        <ModeSwitch icons label="Layout" value={layout()} options={layoutOptions} onChange={setLayout} />
        <div class="view-tools view-panes mw-box">
          <PaneButton panes={panes} pane="detail" icon="info" label="Details" side="right" />
        </div>
      </header>
      <Show when={hiddenAddition()}>{(id) => (
        <div class="mw-notice mw-box info" role="status">
          <span class="mw-notice-text">Bookmark saved outside the current results.</span>
          <button class="mw-button mw-box" onClick={() => {
            setSelectedId(id());
            setQuery("");
            chooseSection({ kind: "all" });
          }}>Show bookmark</button>
          <button class="icon-button" aria-label="Dismiss" onClick={() => setAddedId(undefined)}><Icon name="close" /></button>
        </div>
      )}</Show>
      <Notice message={error()} onDismiss={() => setError("")} />
      <div class="bookmarks-body">
        <nav class="bookmarks-side mw-scroll-fade" classList={panes.classes("side", "left")} style={{ width: sideWidth() ? `${sideWidth()}px` : undefined }}
          aria-label="Lists and tags">
          <SectionButton section={{ kind: "all" }} icon="channel-bookmarks" label="All bookmarks" count={data().items.filter((b) => !b.archived).length} />
          <SectionButton section={{ kind: "favorites" }} icon="star" label="Starred" count={data().items.filter((b) => b.favorite && !b.archived).length}
            drop={dropTarget("favorites", (id) => { const b = byId().get(id); if (b && !b.favorite) void favorite(b, true); })} />
          <SectionButton section={{ kind: "archive" }} icon="archive" label="Archive" count={data().items.filter((b) => b.archived).length}
            drop={dropTarget("archive", (id) => { const b = byId().get(id); if (b && !b.archived) void archive(b, true); })} />
          <SectionHeading kind="list" title="Lists" />
          <For each={data().lists}>
            {(list) => (
              <SectionButton section={{ kind: "list", id: list.id }} icon="view-list" label={list.name} count={listCounts().get(list.id) ?? 0}
                onContextMenu={(e) => listMenu(e, list)}
                drop={dropTarget(`list:${list.id}`, (id) => { const b = byId().get(id); if (b && !b.listIds.includes(list.id)) void inList(b, list, true); })} />
            )}
          </For>
          <Show when={canEdit() || data().tags.length}>
            <SectionHeading kind="tag" title="Tags" />
            <For each={data().tags}>
              {(t) => (<>
                <SectionButton section={{ kind: "tag", id: t.id }} icon="tag" color={t.color} label={`#${t.name}`} count={tagCounts().get(t.id) ?? 0}
                  onContextMenu={(e) => tagMenu(e, t)}
                  drop={dropTarget(`tag:${t.id}`, (id) => { const b = byId().get(id); if (b && !b.tagIds.includes(t.id)) void tag(b, t, true); })} />
                <Collapse open={coloring() === t.id}>
                  <div class="bookmarks-tag-swatches" ref={(el) => dismissTagColors(el, t.id)} onKeyDown={(e) => e.key === "Escape" && setColoring(null)}>
                    <ColorSwatches colors={tagColors} label={`Color of #${t.name}`} value={t.color} small
                      onPick={(color) => {
                        const before = t.color;
                        setColoring(null);
                        if (color !== before) void edit(`recolor #${t.name}`, () => editTag(api, t.id, { color }), () => editTag(api, t.id, { color: before }));
                      }} />
                  </div>
                </Collapse>
              </>)}
            </For>
          </Show>
          <ResizeHandle edge="right" label="Resize lists and tags" setWidth={setSideWidth} save={saveSideWidth} />
        </nav>

        <main class="bookmarks-main" classList={{ "drop-here": dropOn() === "main" }}
          onDragOver={(e) => {
            if (!canEdit() || !e.dataTransfer || e.dataTransfer.types.includes(dragType)) return;
            e.preventDefault();
            setDropOn("main");
          }}
          onDragLeave={(e) => e.currentTarget === e.target && setDropOn(null)}
          onDrop={(e) => {
            setDropOn(null);
            if (canEdit()) dropped(e);
          }}>
          <Show when={reading()} fallback={
            <>
              <Show when={canEdit()}>
                <form class="bookmarks-add" onSubmit={submit}>
                  <input class="mw-input mw-box" placeholder="Paste a link or write a note, then Enter" aria-label="Add a link or a note" value={typed()}
                    onInput={(e) => setTyped(e.currentTarget.value)}
                    onPaste={(e) => {
                      const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"));
                      if (!files.length) return;
                      e.preventDefault();
                      addPictures(files);
                    }} />
                  <button type="button" class="icon-button" title="Add pictures or saved pages (.html)" aria-label="Add pictures or saved pages"
                    onClick={() => pictureInput.click()}>
                    <Icon name="image" />
                  </button>
                  <input ref={pictureInput} type="file" accept="image/*,.html,.htm,text/html" multiple hidden
                    onChange={(e) => { addFiles([...(e.currentTarget.files ?? [])]); e.currentTarget.value = ""; }} />
                  <button type="submit" class="mw-button primary mw-box" disabled={!typed().trim()}><Icon name="add" /> Add</button>
                </form>
              </Show>
              <div class="bookmarks-list-head">
                <h2>{sectionTitle()}</h2>
                <span class="bookmarks-count">{listed().length}</span>
              </div>
              <div class="bookmarks-scroll mw-scroll-fade">
                <div ref={items} class="bookmarks-items" classList={{ [layout()]: true }}>
                  <For each={shown.shown()}>
                    {(b) => (
                      <BookmarkCard context={ctx} bookmark={b} tags={tagsById()} selected={selectedId() === b.id} layout={layout()}
                        canEdit={canEdit()} canAsk={canAsk()} asking={asking().includes(b.id)} actions={cardActions}
                        proposed={proposedFor(b.id)} onDropProposal={(name) => dropProposal(name, b.id)} />
                    )}
                  </For>
                </div>
                <Show when={library.loaded && listed().length === 0}>
                  <div class="bookmarks-empty mw-fade-in">
                    <Show when={query().trim() || tagFilter().length || section().kind !== "all"} fallback={
                      <>
                        <p>Keep links, notes and pictures here: paste a link above, or drop pages and pictures in.</p>
                        <p class="bookmarks-hint">Tags and lists sort them; with language models on (Settings, Application), Tag untagged tags them for you.</p>
                      </>
                    }>
                      <p class="bookmarks-hint">{query().trim() ? "Nothing matches." : "Nothing here yet."}</p>
                    </Show>
                  </div>
                </Show>
              </div>
            </>
          }>
            {(b) => (
              <Show when={readingId()} keyed>
                <Reader context={ctx} bookmark={b()} canEdit={canEdit()} saving={saving().includes(b().id)} onSave={() => save(b())} openFirst={openFirstId() === b().id}
                  onUse={(page) => useOpened(b(), page)}
                  onForget={() => forget(b())} onClose={() => setReadingId(null)} />
              </Show>
            )}
          </Show>
        </main>

        <Show when={selected() || proposals().size}>
          <aside class="bookmarks-detail mw-scroll-fade" ref={panes.ref("detail")} classList={panes.classes("detail", "right")}
            style={{ width: detailWidth() ? `${detailWidth()}px` : undefined }}>
            <ResizeHandle edge="left" label="Resize details" setWidth={setDetailWidth} save={saveDetailWidth} />
            <Show when={proposals().size}>
              <section class="bookmark-panel bookmarks-proposals" aria-label="Suggested new tags">
                <div class="bookmarks-proposals-head">
                  <span class="bookmark-field-label">Suggested new tags</span>
                  <button class="mw-button mw-box" onClick={() => [...proposals().keys()].forEach((name) => void approveProposal(name))}>Approve all</button>
                  <button class="mw-button mw-box" onClick={() => setProposals(new Map())}>Reject all</button>
                </div>
                <For each={[...proposals().entries()]}>{([name, ids]) => (
                  <div class="bookmarks-proposal">
                    <div class="bookmarks-proposal-head">
                      <span class="bookmarks-proposal-tag"><TagChip tag={{ name, color: "" }} /></span>
                      <button class="mw-button mw-box" onClick={() => void approveProposal(name)}>Approve</button>
                      <button class="mw-button mw-box" onClick={() => dropProposal(name)}>Reject</button>
                    </div>
                    <ul class="bookmarks-proposal-items">
                      <For each={ids}>{(id) => (
                        <li>
                          <button class="bookmarks-proposal-item" onClick={() => setSelectedId(id)}>
                            {byId().get(id) ? displayTitle(byId().get(id)!) : "Removed bookmark"}
                          </button>
                          <button class="icon-button" title="Leave this bookmark out" aria-label="Leave this bookmark out"
                            onClick={() => dropProposal(name, id)}><Icon name="close" size={12} /></button>
                        </li>
                      )}</For>
                    </ul>
                  </div>
                )}</For>
              </section>
            </Show>
            <Show when={selected()}>
              {(b) => <BookmarkPanel context={ctx} library={data()} bookmark={b()} canEdit={canEdit()} saving={saving().includes(b().id)} actions={panelActions} />}
            </Show>
          </aside>
        </Show>
      </div>
    </div>
  );
}
