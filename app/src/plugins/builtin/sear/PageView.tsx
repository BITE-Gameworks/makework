import { For, Match, Show, Switch, createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { userMessage } from "../../../api/client";
import { hostName } from "../../../core/text";
import { narrow } from "../../../core/ui";
import { Icon } from "../../../theme/icons";
import { createCopied } from "../../../ui/clipboard";
import Skeleton from "../../../ui/Skeleton";
import type { ChannelContext, PageState, ShownPage } from "../../types";
import { addressParts } from "./addresses";
import { readText, type PageLink, type PageText } from "./reading";

// The page a result leads to, with its bar: the live page where this device can show one, else its text. `onClose` goes
// back to the results.
export default function PageView(props: { context: ChannelContext; link: PageLink; onClose: () => void }) {
  const ctx = props.context;
  const link = props.link;
  const [state, setState] = createSignal<PageState>({ url: link.url, title: "", loading: true, canGoBack: false, canGoForward: false, error: "" });
  const [page, setPage] = createSignal<ShownPage | null>(null);
  const [text, setText] = createSignal<PageText | null>(null);
  // From asking for the page until there is something of it to see.
  const [opening, setOpening] = createSignal(false);
  const { copied, copy } = createCopied();
  const closed = new AbortController();
  onCleanup(() => {
    closed.abort();
    page()?.close();
  });

  const failed = (e: unknown) => !closed.signal.aborted && setState({ ...state(), loading: false, error: userMessage(e) });
  const read = async () => {
    setState({ ...state(), loading: true, error: "" });
    const found = await readText(ctx.search!, link, closed.signal);
    if (closed.signal.aborted) return;
    setText(found);
    setState({ ...state(), url: found.url, loading: false });
  };
  // Still at the result itself, not at a page its links led to.
  const isResult = () => state().url === link.url;
  let stage!: HTMLDivElement;
  const open = async () => {
    setOpening(true);
    setState({ ...state(), loading: true, error: "" });
    try {
      const shown = await ctx.showPage!(stage, link.url, setState);
      if (closed.signal.aborted) return shown?.close();
      if (!shown) return await read();
      setText(null);
      setPage(shown);
      // Unless the person went on to something else meanwhile.
      const now = document.activeElement;
      if (!now || now === document.body || section.contains(now)) shown.focus();
    } catch (e) {
      failed(e);
    } finally {
      setOpening(false);
    }
  };
  let section!: HTMLElement;
  onMount(() => {
    // Until the page takes the keyboard.
    section.focus({ preventScroll: true });
    void open();
  });

  // An error covers the page, which would still get what is typed.
  createEffect(() => {
    if (state().error && section.contains(document.activeElement)) section.focus({ preventScroll: true });
  });

  // The bar's buttons leave the keyboard with the page, as a browser's do.
  const go = (way: "back" | "forward" | "reload") => {
    page()?.[way]();
    page()?.focus();
  };
  const back = () => (page() && state().canGoBack ? go("back") : props.onClose());
  const reload = () => (page() ? go("reload") : void open());
  const address = () => addressParts(state().url);
  // The app's own Back and Forward go through the pages first.
  const onKey = (e: KeyboardEvent) => {
    if (!e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    e.preventDefault();
    if (e.key === "ArrowLeft") back();
    else if (state().canGoForward) go("forward");
  };

  return (
    <section class="view web-search-layer mw-fade-in" classList={{ "mw-frame": !narrow() }} aria-label={state().title || link.title} tabIndex={-1} ref={section} on:keydown={onKey}>
      <header class="view-header">
        <div class="view-tools mw-box">
          <button class="icon-button" title={state().canGoBack ? "Back" : "Back to the results"} aria-label="Back" onClick={back}><Icon name="back" /></button>
          <button class="icon-button" title="Forward" aria-label="Forward" disabled={!state().canGoForward} onClick={() => go("forward")}><Icon name="forward" /></button>
          <button class="icon-button" title="Reload" aria-label="Reload" disabled={opening()} onClick={reload}><Icon name="refresh" /></button>
        </div>
        <div class="view-tools mw-box web-search-address" title={state().url}>
          <Show when={state().loading} fallback={<Icon name="globe" size={16} />}><span class="mw-spinner" role="status" aria-label="Loading" /></Show>
          <span class="web-search-url"><b>{address().site}</b>{address().rest}</span>
        </div>
        <Show when={state().from}>
          <span class="hint web-search-from" title="This AI Node opened the page. Whoever runs it could see what you open and type here.">from {state().from}</span>
        </Show>
        <div class="view-tools mw-box">
          <button class="mw-button" title="Copy link" aria-label="Copy link" onClick={() => void copy(state().url)}>
            <Icon name={copied() ? "check" : "copy"} size={15} /><Show when={!narrow()}> {copied() ? "Copied" : "Copy link"}</Show>
          </button>
          <button class="icon-button" title="Send to a channel" aria-label="Send to a channel"
            onClick={() => ctx.share({ kind: "link", url: state().url, title: state().title || link.title })}><Icon name="share-to" /></button>
          <button class="icon-button" title="Back to the results" aria-label="Back to the results" onClick={() => props.onClose()}><Icon name="close" /></button>
        </div>
      </header>
      <div class="web-search-stage mw-frame-inside">
        <Show when={opening() && !text()}><Skeleton kind="document" header={false} /></Show>
        <div class="web-search-page" classList={{ covered: !!state().error }} ref={stage} />
        <Switch>
          <Match when={state().error}>
            <div class="web-search-read mw-scroll-fade mw-fade-in">
              <h1>{isResult() ? link.title : hostName(state().url)}</h1>
              <p class="hint">{state().error}</p>
              <Show when={isResult() && link.snippet}><p>{link.snippet}</p></Show>
              <p><button class="mw-button mw-box" onClick={reload}>Try again</button></p>
            </div>
          </Match>
          <Match when={text()}>
            {(found) => (
              <article class="web-search-read mw-scroll-fade mw-fade-in">
                <h1>{link.title}</h1>
                <p class="hint">{hostName(found().url)}</p>
                <For each={found().paragraphs}>{(paragraph) => <p>{paragraph}</p>}</For>
                <Show when={found().cut}>
                  <p class="hint">This is only the start of the page's text. The desktop app shows the whole page, and so does an AI Node with "Open web pages" on.</p>
                </Show>
              </article>
            )}
          </Match>
        </Switch>
      </div>
    </section>
  );
}
