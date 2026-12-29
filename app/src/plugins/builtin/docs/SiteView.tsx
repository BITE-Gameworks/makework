import { Match, Show, Switch, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js";
import { userMessage } from "../../../api/client";
import { isWebAddress } from "../../../core/addresses";
import { narrow } from "../../../core/ui";
import { resolvePath } from "../../../markdown/paths";
import { Icon } from "../../../theme/icons";
import ModeSwitch, { type ModeOption } from "../../../ui/ModeSwitch";
import { PageAddress, PageButtons } from "../../../ui/PageBar";
import HostMarkdown from "../../HostMarkdown";
import type { ChannelContext, PageState, ShownPage } from "../../types";
import type { SitePage } from "./clone/archive";
import type { SiteBrowser, SiteMode } from "./siteBrowser";
import "./sites.css";

const openOutside = (address: string) => {
  if (isWebAddress(address)) window.open(address, "_blank", "noopener,noreferrer");
};

// A new page takes the keyboard from the one it replaces, which is gone with it. Someone at a list or a field keeps it.
const takeKeyboard = (page: HTMLElement) => {
  const at = document.activeElement;
  if (!at || at === document.body || page.closest(".docs-site-stage")?.contains(at)) page.focus({ preventScroll: true });
};

// The page as it looked, in a frame without scripts. It has the app's origin only so that the app can take the clicks
// on its links, its keys and its scrolling; neither the sandbox nor the page's policy lets anything in it run.
function SavedPage(props: { browser: SiteBrowser; page: SitePage; html: string }) {
  const browser = props.browser;
  const visit = browser.visit()!;
  const [ready, setReady] = createSignal(false);
  let frame!: HTMLIFrameElement;
  const showPart = (part: string) => {
    const doc = frame.contentDocument;
    if (!doc || !part) return;
    let name = part.slice(1);
    try { name = decodeURIComponent(name); } catch { /* as it is written */ }
    (doc.getElementById(name) ?? doc.getElementsByName(name)[0])?.scrollIntoView();
  };
  const loaded = () => {
    const doc = frame.contentDocument;
    const view = frame.contentWindow;
    if (!doc || !view) return;
    doc.addEventListener("click", (e) => {
      const link = (e.target as Element | null)?.closest?.("a[href]");
      if (!link) return;
      e.preventDefault();
      const address = link.getAttribute("href")!;
      if (!browser.follow(address)) openOutside(address);
    });
    // The app's own shortcuts work while the page has the keyboard.
    doc.addEventListener("keydown", (e) => {
      if (!frame.dispatchEvent(new KeyboardEvent("keydown", e))) e.preventDefault();
    });
    view.addEventListener("scroll", () => { visit.scroll = view.scrollY; }, { passive: true });
    if (visit.scroll) view.scrollTo(0, visit.scroll);
    else showPart(visit.part);
    takeKeyboard(frame);
    setReady(true);
  };
  // A link to another part of the same page.
  createEffect(on(() => browser.visit(), (now) => {
    if (now && now !== visit && now.key === visit.key) showPart(now.part);
  }, { defer: true }));
  return (
    <iframe /* lint-allow: a saved page, drawn from its archive without scripts */ ref={frame} class="docs-site-frame" classList={{ ready: ready() }} title={props.page.title} sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      srcdoc={props.html} onLoad={loaded} />
  );
}

function PageText(props: { context: ChannelContext; browser: SiteBrowser; page: SitePage; text: string }) {
  const browser = props.browser;
  const page = props.page;
  const file = `${page.file}.md`;
  const files = {
    image: async (path: string) => browser.opened()?.frames.picture(resolvePath(file, path) ?? "") ?? null,
    open: (path: string) => {
      const address = new URL(path, page.url).href;
      if (!browser.follow(address)) openOutside(address);
    },
  };
  let box!: HTMLDivElement;
  onMount(() => takeKeyboard(box));
  return (
    <div ref={box} class="docs-site-text mw-scroll-fade mw-fade-in" role="presentation" tabIndex={-1} onClick={(e) => {
      const link = (e.target as Element).closest("a[href]");
      if (link && browser.follow(link.getAttribute("href")!)) e.preventDefault();
    }}>
      <HostMarkdown context={props.context} source={props.text} files={files} />
    </div>
  );
}

function LivePage(props: { context: ChannelContext; url: string; onState: (state: PageState) => void; onPage: (page: ShownPage | null) => void }) {
  let stage!: HTMLDivElement;
  const [problem, setProblem] = createSignal("");
  const hear = (state: PageState) => {
    setProblem(state.error);
    props.onState(state);
  };
  onMount(() => {
    let closed = false;
    let shown: ShownPage | null = null;
    onCleanup(() => {
      closed = true;
      props.onPage(null);
      shown?.close();
    });
    props.context.showPage!(stage, props.url, hear).then((page) => {
      if (closed) return page?.close();
      shown = page;
      props.onPage(page);
      if (!page) setProblem("Showing live pages needs the desktop app, or an AI Node with \"Open web pages\" on.");
    }, (e: unknown) => !closed && setProblem(userMessage(e)));
  });
  return (
    <>
      <div ref={stage} class="docs-site-live" classList={{ covered: !!problem() }} />
      <Show when={problem()}><p class="docs-site-note mw-fade-in">{problem()}</p></Show>
    </>
  );
}

// A page of a saved site with its bar: the copy as it looked, its text, or the page as it is now.
export default function SiteView(props: { context: ChannelContext; browser: SiteBrowser; canEdit: boolean; onCopyPage: (page: SitePage) => void }) {
  const ctx = props.context;
  const browser = props.browser;
  const page = browser.page;
  const [live, setLive] = createSignal<PageState | null>(null);
  const [livePage, setLivePage] = createSignal<ShownPage | null>(null);

  // One text for a page and its visit, so going to it again shows it anew.
  const html = createMemo(() => {
    const [shown, open] = [page(), browser.opened()];
    return shown && open ? open.frames.document(shown) : null;
  });
  const modes = createMemo<ModeOption<SiteMode>[]>(() => [
    ...(html() !== null ? [{ value: "saved" as const, label: "Saved", icon: "archive" }] : []),
    { value: "text", label: "Text", icon: "reader" },
    ...(ctx.showPage ? [{ value: "live" as const, label: "Live", icon: "globe" }] : []),
  ]);
  const mode = createMemo<SiteMode>(() => (modes().some((m) => m.value === browser.mode()) ? browser.mode() : "text"));
  createEffect(on([mode, page], () => setLive(null), { defer: true }));
  const text = createMemo(() => (mode() === "text" && page()?.file ? browser.opened()?.archive.text(`${page()!.file}.md`) ?? "" : ""));

  const back = () => (live()?.canGoBack ? livePage()?.back() : browser.back());
  const forward = () => (live()?.canGoForward ? livePage()?.forward() : browser.forward());
  const canGoBack = () => !!live()?.canGoBack || browser.canGoBack();
  const canGoForward = () => !!live()?.canGoForward || browser.canGoForward();
  const url = () => live()?.url || page()?.url || browser.site()?.url || "";
  const onKey = (e: KeyboardEvent) => {
    if (!e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return; // lint-allow: the browser's own Back and Forward keys, as in the search view
    // Where there is nowhere left to go, they are the app's.
    const left = e.key === "ArrowLeft"; // lint-allow: see above
    if (left ? !canGoBack() : !canGoForward()) return;
    e.preventDefault();
    if (left) back();
    else forward();
  };

  return (
    <section class="view docs-site mw-fade-in" classList={{ "mw-frame": !narrow() }} aria-label={page()?.title ?? browser.site()?.title} on:keydown={onKey}>
      <header class="view-header">
        <PageButtons canGoBack={canGoBack()} canGoForward={canGoForward()} onBack={back} onForward={forward}
          onReload={mode() === "live" ? () => livePage()?.reload() : undefined} />
        <PageAddress url={url()} loading={browser.waiting() || !!live()?.loading} />
        <ModeSwitch label="Page shown as" value={mode()} options={modes()} onChange={browser.setMode} />
        <div class="view-tools mw-box">
          <Show when={props.canEdit}>
            <button class="icon-button" title="Copy this page into the channel, to edit it" aria-label="Copy this page into the channel" disabled={!page()?.file}
              onClick={() => page() && props.onCopyPage(page()!)}><Icon name="copy" /></button>
          </Show>
          <button class="icon-button" title="Open the original page" aria-label="Open the original page" onClick={() => openOutside(url())}><Icon name="open-external" /></button>
        </div>
      </header>
      <div class="docs-site-stage mw-frame-inside">
        <Switch>
          <Match when={browser.error()}><p class="docs-site-note mw-fade-in" role="alert">{browser.error()}</p></Match>
          <Match when={browser.waiting()}>
            <p class="docs-site-note mw-fade-in"><span class="mw-spinner" /> Getting the saved site. It opens here once it is on this device.</p>
          </Match>
          <Match when={!page()}><p class="docs-site-note mw-fade-in">This page isn't in the saved copy.</p></Match>
          <Match when={mode() === "live" && page()?.url} keyed>
            {(address) => <LivePage context={ctx} url={address} onState={setLive} onPage={setLivePage} />}
          </Match>
          <Match when={mode() === "saved" && page()} keyed>
            {(shown) => <SavedPage browser={browser} page={shown} html={html()!} />}
          </Match>
          <Match when={mode() === "text" && page()} keyed>
            {(shown) => <PageText context={ctx} browser={browser} page={shown} text={text()} />}
          </Match>
        </Switch>
      </div>
    </section>
  );
}
