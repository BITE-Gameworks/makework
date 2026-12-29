import { Match, Show, Switch, createEffect, createResource, createSignal, on, onCleanup } from "solid-js";
import { Icon } from "../../../theme/icons";
import { articleOf, type ReadablePage } from "../../pageCopy";
import type { ChannelContext } from "../../types";
import { pictureOf } from "./BookmarkCard";
import { displayTitle, type Bookmark } from "./model";
import { openSaved, pageFrame, readPage } from "./page";

type OpenedPage = Awaited<ReturnType<NonNullable<ChannelContext["webPages"]>["open"]>>;

const dataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

// A saved copy of a whole page, in a frame that runs no scripts and fetches nothing; its pictures come from the
// channel's content as they arrive, a few at a time so the frame isn't drawn again for each.
function PageFrame(props: { context: ChannelContext; page: ReadablePage }) {
  const urls = () => [...new Set([...props.page.html.matchAll(/data-mw-src="([^"]+)"/g)].map((m) => m[1]))];
  const [pictures, setPictures] = createSignal(new Map<string, string>());
  const asked = new Set<string>();
  let arrived: [string, string][] = [];
  let flush: ReturnType<typeof setTimeout> | undefined;
  createEffect(() => {
    for (const url of urls()) {
      if (asked.has(url)) continue;
      const src = props.context.files?.src(url);
      if (!src) continue;
      asked.add(url);
      void fetch(src).then((r) => r.blob()).then(dataUrl).then((data) => {
        arrived.push([url, data]);
        clearTimeout(flush);
        flush = setTimeout(() => {
          const add = arrived;
          arrived = [];
          setPictures((map) => new Map([...map, ...add]));
        }, 300);
      }, () => {});
    }
  });
  onCleanup(() => clearTimeout(flush));
  return <iframe class="bookmark-page-frame" title={props.page.title} sandbox="allow-popups allow-popups-to-escape-sandbox" srcdoc={pageFrame(props.page, pictures())} />;
}

// A bookmark's page as readable text: its saved copy, else (desktop) the page as it is now. A page that refuses apps
// can be opened in a window of its own, where the user gets past the site's check, and read from there.
export default function Reader(props: {
  context: ChannelContext; bookmark: Bookmark; canEdit: boolean; saving: boolean;
  // Opens the page in its own window at once (a link whose page refused the app).
  openFirst?: boolean;
  onSave: () => void; onForget: () => void; onClose: () => void;
  // The page the user opened, and its article when it has one.
  onUse: (page: { url: string; html: string }, article: ReadablePage | null) => void;
}) {
  const ctx = props.context;
  const b = () => props.bookmark;
  // The saved copy's url for this device, once it has the file.
  const savedSrc = () => (b().saved ? ctx.files?.src(b().saved) ?? null : null);
  // Failures come back as a message: a resource that throws would take the whole view down.
  const [result] = createResource(
    () => ({ saved: b().saved, src: savedSrc(), url: b().url }),
    async ({ saved, src, url }): Promise<{ page: ReadablePage | null | undefined; error?: string }> => {
      try {
        if (saved) return { page: src ? openSaved(await (await fetch(src)).text()) : undefined };
        return { page: ctx.webPages ? await readPage(ctx.webPages, url) : null };
      } catch (e) {
        return { page: null, error: e instanceof Error ? e.message : String(e) };
      }
    },
  );
  // The article of the page the user opened themselves, once they used it.
  const [opened, setOpened] = createSignal<ReadablePage | null>();
  const [pageWindow, setPageWindow] = createSignal<OpenedPage | null>(null);
  const [openError, setOpenError] = createSignal("");
  // The user's page was taken; a page copy of it is on its way to being saved.
  const [used, setUsed] = createSignal(false);
  const page = () => opened() ?? (opened() === null ? null : result.loading ? undefined : result()?.page);
  const error = () => openError() || (opened() !== undefined || result.loading ? "" : result()?.error ?? "");
  const canOpen = () => !!ctx.webPages && !b().saved && !used() && opened() === undefined && (!!error() || page() === null || props.openFirst === true);

  const openPage = async () => {
    setOpenError("");
    try {
      setPageWindow(await ctx.webPages!.open(b().url));
    } catch (e) {
      setOpenError(e instanceof Error ? e.message : String(e));
    }
  };
  const usePage = async () => {
    const shown = pageWindow();
    if (!shown) return;
    setPageWindow(null);
    try {
      const taken = await shown.take();
      const read = articleOf(taken);
      setUsed(true);
      // Without an article the page is saved as it looked, and shown once saved.
      if (read || !props.canEdit) setOpened(read);
      props.onUse(taken, read);
    } catch (e) {
      setOpenError(e instanceof Error ? e.message : String(e));
    }
  };
  // A window the user closed themselves is let go.
  const watch = setInterval(() => {
    const shown = pageWindow();
    if (shown) void shown.isOpen().then((open) => !open && pageWindow() === shown && setPageWindow(null));
  }, 1000);
  onCleanup(() => {
    clearInterval(watch);
    pageWindow()?.close();
  });
  createEffect(on(() => props.openFirst, (first) => {
    if (first && !b().saved && ctx.webPages && !pageWindow()) void openPage();
  }));

  const [body, setBody] = createSignal<HTMLDivElement>();
  // Pictures of a saved copy are the channel's content, fetched like any other file.
  createEffect(() => {
    const element = body();
    if (!element) return;
    for (const img of element.querySelectorAll<HTMLImageElement>("img[data-mw-src]")) {
      const src = ctx.files?.src(img.dataset.mwSrc!);
      if (src) img.src = src;
    }
  });
  const follow = (e: MouseEvent) => {
    const link = (e.target as Element).closest("a[href]");
    if (!link) return;
    e.preventDefault();
    const href = link.getAttribute("href") ?? "";
    if (/^https?:/i.test(href)) window.open(href, "_blank", "noopener,noreferrer");
  };

  return (
    <div class="bookmark-reader mw-fade-in">
      <header class="bookmark-reader-bar">
        <button class="icon-button" title="Back to the bookmarks" aria-label="Back to the bookmarks" onClick={props.onClose}><Icon name="back" /></button>
        <span class="bookmark-reader-state">
          {b().saved ? `Saved copy, ${new Date(b().savedAt).toLocaleDateString()}` : "The page as it is now"}
        </span>
        <span class="view-spacer" />
        <Show when={!b().saved && props.canEdit && ctx.webPages && b().fetched !== "failed" && !error()}>
          <button class="mw-button mw-box" disabled={props.saving} onClick={props.onSave}>
            <Icon name="download" size={15} /> {props.saving ? "Saving..." : "Save page"}
          </button>
        </Show>
        <Show when={b().saved && props.canEdit}>
          <button class="mw-button mw-box" title="Remove the saved copy; the link stays" onClick={props.onForget}>Forget copy</button>
        </Show>
        <Show when={b().url}>
          <button class="mw-button mw-box" onClick={() => window.open(b().url, "_blank", "noopener,noreferrer")}>
            <Icon name="open-external" size={15} /> Original
          </button>
        </Show>
      </header>
      <div class="bookmark-reader-scroll mw-scroll-fade" classList={{ framed: page()?.kind === "page" }}>
        <Switch>
          <Match when={pageWindow()}>
            <div class="bookmark-reader-note">
              <p>The page is open in a window of its own. Get past the site's check there, and once it shows the text, use it here.</p>
              <div class="bookmark-panel-row">
                <button class="mw-button primary mw-box" onClick={() => void usePage()}><Icon name="check" size={15} /> Use this page</button>
                <button class="mw-button mw-box" onClick={() => { pageWindow()?.close(); setPageWindow(null); }}>Cancel</button>
              </div>
            </div>
          </Match>
          <Match when={used() && opened() === undefined && !b().saved}>
            <p class="bookmark-reader-note">Saving the page...</p>
          </Match>
          <Match when={canOpen()}>
            <div class="bookmark-reader-note">
              <Show when={error()}><p>{error()}</p></Show>
              <p>Open the page in a window of its own to get past the site's check; the app reads it from there{props.canEdit ? " and saves it" : ""}.</p>
              <div class="bookmark-panel-row">
                <button class="mw-button primary mw-box" onClick={() => void openPage()}><Icon name="open-external" size={15} /> Open the page</button>
              </div>
            </div>
          </Match>
          <Match when={error()}>
            <p class="bookmark-reader-note">{error()}</p>
          </Match>
          <Match when={page() === undefined}>
            <p class="bookmark-reader-note">{b().saved ? "Getting the saved copy..." : "Reading the page..."}</p>
          </Match>
          <Match when={page()?.kind === "page" && page()}>
            {(shown) => <PageFrame context={ctx} page={shown()} />}
          </Match>
          <Match when={page() === null}>
            <div class="bookmark-reader-page">
              <Show when={pictureOf(ctx, b())}>{(src) => <img class="bookmark-reader-cover" src={src()} alt="" />}</Show>
              <h1>{displayTitle(b())}</h1>
              <Show when={b().description}><p>{b().description}</p></Show>
              <p class="bookmark-reader-meta">
                {ctx.webPages
                  ? `This page isn't an article (it may be an app, a map or a video), so there's nothing to read here.${props.canEdit ? " Save it to keep a copy of how it looks." : ""}`
                  : "Reading a page that isn't saved needs the desktop app."}
              </p>
              <button class="mw-button mw-box" onClick={() => window.open(b().url, "_blank", "noopener,noreferrer")}>
                <Icon name="open-external" size={15} /> Open it in the browser
              </button>
            </div>
          </Match>
          <Match when={page()}>
            {(shown) => (
              <article class="bookmark-reader-page">
                <h1>{shown().title || displayTitle(b())}</h1>
                <p class="bookmark-reader-meta">{[shown().site, shown().byline].filter(Boolean).join(" · ")}</p>
                <div class="bookmark-reader-text md" role="presentation" onClick={follow}
                  ref={(element) => {
                    element.innerHTML = shown().html;
                    setBody(element);
                  }} />
              </article>
            )}
          </Match>
        </Switch>
      </div>
    </div>
  );
}
