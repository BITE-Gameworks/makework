// Live web pages in the desktop app (ChannelContext.showPage): a <webview> in a session of the view's own. What a page may
// load and do is decided in electron/sharedBrowser.js.
import { createEffect, on, onCleanup } from "solid-js";
import { ShownError } from "../api/client";
import { bridged, desktop } from "../core/desktop";
import { showToast } from "../core/notices";
import type { PageTrouble } from "../core/pageStream";
import { troubleText } from "./pageTrouble";
import type { ChannelContext, PageState } from "./types";
import type { Webview } from "./webview";

type PagesBridge = NonNullable<NonNullable<typeof desktop>["privatePages"]>;
type NoPage = Parameters<Parameters<PagesBridge["onNoPage"]>[0]>;

// A page hidden this long is let go, for its memory; shown again, it loads anew.
const letGoAfterMs = 10 * 60_000;
// A page slow to show anything is shown empty after this.
const emptyAfterMs = 10_000;
// A load stopped for another one.
const errAborted = -3;

// Its page's id in main; 0 before it is attached, when Electron throws.
function idOf(view: Webview | null): number {
  try {
    return view?.getWebContentsId() ?? 0;
  } catch {
    return 0;
  }
}

const isCertificateError = (code: number) => code <= -200 && code > -300;

const whyNot = (trouble: PageTrouble, url: string) => troubleText(trouble, url, "this computer");

let watchingSaves = false;
function watchSaves(pages: PagesBridge): void {
  if (watchingSaves) return;
  watchingSaves = true;
  pages.onSaved((name, whole) => showToast(whole ? `Saved ${name}` : `Saving ${name} stopped`));
}

// `active`: whether the view is shown (reactive). Ends with the component that calls it.
export function desktopPages(pages: PagesBridge, active: () => boolean): NonNullable<ChannelContext["showPage"]> {
  let session: Promise<string> | null = null;
  const shown = new Set<{ rest(resting: boolean): void; noPage(...told: NoPage): void }>();
  createEffect(on(active, (now) => shown.forEach((page) => page.rest(!now)), { defer: true }));
  onCleanup(pages.onNoPage((...told) => shown.forEach((page) => page.noPage(...told))));
  onCleanup(() => void session?.then((partition) => pages.close(partition)));
  const openSession = () => bridged(pages.open()).catch((e: unknown) => {
    session = null;
    throw e;
  });

  return async (element, url, onChange) => {
    if (!/^https?:\/\//i.test(url)) throw new ShownError("Only web pages can be shown.");
    watchSaves(pages);
    session ??= openSession();
    const partition = await session;
    let state: PageState = { url, title: "", loading: true, canGoBack: false, canGoForward: false, error: "" };
    let somethingToSee!: () => void;
    const seen = new Promise<void>((resolve) => (somethingToSee = resolve));
    const tell = (change: Partial<PageState>) => {
      state = { ...state, ...change };
      if (state.error) somethingToSee();
      onChange(state);
    };
    let view: Webview | null = null;
    // Whether there is anything in it: a page, or Chromium's own page about an error.
    let loaded = false;
    // `state` tells of an address that never became a page; the one before it, if any, is still loaded.
    let missing = false;
    let ready = false;
    // Asked for the keyboard before the page was there to take it.
    let wantsKeys = false;
    let letGo: ReturnType<typeof setTimeout> | undefined;

    const load = () => {
      const page = view = document.createElement("webview") as Webview;
      const moved = (change: Partial<PageState>) => {
        loaded = true;
        tell({ ...change, canGoBack: page.canGoBack(), canGoForward: page.canGoForward() });
      };
      loaded = missing = ready = false;
      page.addEventListener("dom-ready", () => {
        ready = true;
        somethingToSee();
        if (!active()) void pages.rest(idOf(page), true);
        // Unless someone began to use something else meanwhile.
        const now = document.activeElement;
        if (wantsKeys && (!now || now === document.body || now.contains(element))) page.focus();
        wantsKeys = false;
      });
      page.addEventListener("did-start-loading", () => tell({ loading: true }));
      page.addEventListener("did-stop-loading", () => tell({ loading: false }));
      page.addEventListener("did-start-navigation", (e) => {
        const { isMainFrame, isInPlace } = e as Event & { isMainFrame: boolean; isInPlace: boolean };
        if (!isMainFrame || isInPlace) return;
        missing = false;
        if (state.error) tell({ error: "" });
      });
      page.addEventListener("did-navigate", (e) => moved({ url: (e as Event & { url: string }).url, title: "" }));
      page.addEventListener("did-navigate-in-page", (e) => {
        const { isMainFrame, url: address } = e as Event & { isMainFrame: boolean; url: string };
        if (isMainFrame) moved({ url: address });
      });
      page.addEventListener("page-title-updated", (e) => tell({ title: (e as Event & { title: string }).title }));
      page.addEventListener("did-fail-load", (e) => {
        const { isMainFrame, errorCode, validatedURL } = e as Event & { isMainFrame: boolean; errorCode: number; validatedURL: string };
        if (isMainFrame && errorCode !== errAborted) moved({ url: validatedURL, title: "", error: whyNot(isCertificateError(errorCode) ? "certificate" : "unreachable", validatedURL) });
      });
      page.addEventListener("render-process-gone", () => tell({ loading: false, error: whyNot("crashed", state.url) }));
      page.className = "live-page";
      page.setAttribute("partition", partition);
      // Without it, links that open a new window do nothing; main opens them in place.
      page.setAttribute("allowpopups", "");
      page.setAttribute("src", state.url);
      element.append(page);
    };
    const drop = () => {
      view?.remove();
      view = null;
    };
    const page = {
      rest(resting: boolean) {
        clearTimeout(letGo);
        if (resting) {
          letGo = setTimeout(drop, letGoAfterMs);
          // Hidden, it would still get what is typed.
          if (view && document.activeElement === view) view.blur();
        }
        if (idOf(view)) void pages.rest(idOf(view), resting);
        if (view || resting) return;
        tell({ loading: true, canGoBack: false, canGoForward: false, error: "" });
        load();
      },
      noPage(...[id, address, why]: NoPage) {
        if (id !== idOf(view)) return;
        missing = true;
        tell({ url: address, title: "", loading: false, canGoBack: loaded, error: whyNot(why, address) });
      },
    };
    shown.add(page);
    load();
    await Promise.race([seen, new Promise((resolve) => setTimeout(resolve, emptyAfterMs))]);
    return {
      back() {
        if (!view || !missing) return view?.goBack();
        missing = false;
        tell({ url: view.getURL(), title: view.getTitle(), error: "", canGoBack: view.canGoBack() });
      },
      forward: () => view?.goForward(),
      reload() {
        if (missing) void view?.loadURL(state.url).catch(() => {});
        else view?.reload();
      },
      focus() {
        if (ready) view?.focus();
        else wantsKeys = true;
      },
      close() {
        shown.delete(page);
        clearTimeout(letGo);
        drop();
      },
    };
  };
}
