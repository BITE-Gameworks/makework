// Live web pages on devices that can't show them themselves (ChannelContext.showPage): the browser of an AI Node opens the
// page (docs/ai.md, Web pages), and this draws its pictures and sends what the person does.
import { Show, createEffect, createRenderEffect, createSignal, on, onCleanup, onMount } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { render } from "solid-js/web";
import { ShownError, isShown } from "../api/client";
import { aiPageSources } from "../core/ai";
import { copyText } from "../core/clipboard";
import { showToast } from "../core/notices";
import { heldKeys, maxPageText, type PageAct, type PageNews, type PageSize } from "../core/pageStream";
import { hostName } from "../core/text";
import { isShortcut } from "../shell/shortcuts";
import { Icon } from "../theme/icons";
import Popover from "../ui/Popover";
import { SelectList, focusSelected } from "../ui/Select";
import { wheelPixels } from "../ui/wheel";
import { heldIn, keyAct, typedActs } from "./pageInput";
import { troubleText } from "./pageTrouble";
import { StreamedWindow, type PagePicture } from "./streamedWindow";
import "./streamedPages.css";
import type { ChannelContext, PageState } from "./types";

// A page slow to show anything is shown empty after this.
const emptyAfterMs = 3000;
const resizedMs = 150;

const byTouch = () => matchMedia("(pointer: coarse)").matches;
const sizeOf = (element: HTMLElement): PageSize =>
  ({ width: element.clientWidth, height: element.clientHeight, scale: devicePixelRatio, touch: byTouch() });

// What an AI Node says itself tells more than that it is gone.
const whyGone = (why: unknown, from: string) => (isShown(why) ? why.message : `${from} doesn't answer.`);

// `active`: whether the view is shown (reactive). Ends with the component that calls it.
export function streamedPages(workspaceId: string, active: () => boolean): NonNullable<ChannelContext["showPage"]> {
  let shown: Shown | null = null;
  let found: Promise<StreamedWindow | null> | null = null;
  const [behind, setBehind] = createSignal(document.hidden);
  const note = () => setBehind(document.hidden);
  document.addEventListener("visibilitychange", note);
  const resting = () => !active() || behind();
  const withWindow = (use: (window: StreamedWindow) => void) => void found?.then((window) => window && use(window), () => {});
  createEffect(on(resting, (rest) => {
    if (rest) shown?.dropKeys();
    withWindow((window) => window.rest(rest));
  }, { defer: true }));
  onCleanup(() => {
    document.removeEventListener("visibilitychange", note);
    withWindow((window) => window.close());
  });

  // The first AI Node that opens a window; null when none here opens pages.
  const findWindow = async (size: PageSize): Promise<StreamedWindow | null> => {
    let failure = "";
    for (const source of await aiPageSources(workspaceId)) {
      const window = new StreamedWindow(source, size, navigator.language, {
        onPicture: (picture) => shown?.draw(picture) ?? Promise.resolve(),
        onNews: (news) => shown?.tell(news),
        onLost: (why) => shown?.lost(why),
      });
      try {
        await window.open();
        return window;
      } catch (e) {
        failure = whyGone(e, source.name);
      }
    }
    if (failure) throw new ShownError(failure);
    return null;
  };

  return async (element, url, onChange) => {
    if (!/^https?:\/\//i.test(url)) throw new ShownError("Only web pages can be shown.");
    // One at a time: a window shows one page.
    shown?.close();
    const window = await (found ??= findWindow(sizeOf(element)).catch((e: unknown) => {
      found = null;
      throw e;
    }));
    if (!window) {
      found = null;
      return null;
    }
    const page = shown = showIn(element, window, url, onChange, () => {
      if (shown === page) shown = null;
    });
    // It may have changed while the window opened.
    window.resize(sizeOf(element));
    if (resting()) window.rest(true);
    await page.open();
    return page;
  };
}

type Shown = ReturnType<typeof showIn>;

const nothing: PageNews = { number: 0, url: "", title: "", loading: true, canGoBack: false, canGoForward: false, cursor: "default", typing: false, files: 0 };

function showIn(element: HTMLElement, window: StreamedWindow, url: string, onChange: (state: PageState) => void, onClosed: () => void) {
  const from = window.from;
  const [news, setNews] = createStore<{ now: PageNews }>({ now: { ...nothing, url } });
  const [lost, setLost] = createSignal("");
  let canvas!: HTMLCanvasElement;
  let keys!: HTMLTextAreaElement;
  let closed = false;
  let somethingToSee!: () => void;
  const seen = new Promise<void>((resolve) => (somethingToSee = resolve));
  const tell = () => {
    const { url: address, title, loading, canGoBack, canGoForward, trouble } = news.now;
    const error = lost() || (trouble ? troubleText(trouble, address, "the AI Node") : "");
    if (error) somethingToSee();
    onChange({ url: address, title, loading: loading && !lost(), canGoBack: canGoBack && !lost(), canGoForward: canGoForward && !lost(), error, from });
  };
  const lose = (why: unknown) => {
    setLost(whyGone(why, from));
    tell();
  };
  const go = () => {
    setLost("");
    setNews("now", reconcile({ ...nothing, url: news.now.url }));
    tell();
    return window.go(news.now.url);
  };
  const dispose = render(() => <StreamedPage window={window} news={news.now} refs={(c, k) => { canvas = c; keys = k; }} />, element);
  tell();

  return {
    open: async () => {
      await go();
      await Promise.race([seen, new Promise((resolve) => setTimeout(resolve, emptyAfterMs))]);
    },
    async draw({ type, data }: PagePicture): Promise<void> {
      const picture = await createImageBitmap(await (await fetch(`data:${type};base64,${data}`)).blob());
      if (closed) return picture.close();
      const { width, height } = picture;
      if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
      canvas.getContext("bitmaprenderer")!.transferFromImageBitmap(picture);
      somethingToSee();
    },
    tell(now: PageNews): void {
      if (now.files > news.now.files) showToast("Pages opened by an AI Node can't save or take files. The desktop app can.");
      setNews("now", reconcile(now));
      if (now.question) somethingToSee();
      tell();
    },
    lost: lose,
    dropKeys: () => keys.blur(),
    back: () => window.act({ type: "go", way: "back" }),
    forward: () => window.act({ type: "go", way: "forward" }),
    reload(): void {
      const { trouble } = news.now;
      // Nothing is there to load again.
      if (lost() || trouble === "file" || trouble === "crashed") void go().catch(lose);
      else window.act({ type: "go", way: "reload" });
    },
    focus: () => keys.focus({ preventScroll: true }),
    close(): void {
      if (closed) return;
      closed = true;
      dispose();
      window.leave();
      onClosed();
    },
  };
}

// A phone's keyboard deletes only what a field holds, so there is always something before the caret.
const filler = "_".repeat(40);
const refillBelow = 20;
const refillAbove = 1000;

function StreamedPage(props: { window: StreamedWindow; news: PageNews; refs: (canvas: HTMLCanvasElement, keys: HTMLTextAreaElement) => void }) {
  let stage!: HTMLDivElement;
  let canvas!: HTMLCanvasElement;
  let keys!: HTMLTextAreaElement;
  let list: HTMLDivElement | undefined;
  const touch = byTouch();
  // Where the person last pressed: the page's lists open there, and a phone brings it into view above its keyboard.
  const [at, setAt] = createSignal({ x: 0, y: 0 });
  const act = (did: PageAct) => props.window.act(did);
  const place = (e: { clientX: number; clientY: number }) => {
    const box = stage.getBoundingClientRect();
    return { x: Math.round(e.clientX - box.left), y: Math.round(e.clientY - box.top) };
  };
  const takeKeys = () => keys.focus({ preventScroll: true });
  const hasKeys = () => document.activeElement === keys;

  // ---- mouse and touch

  const onMouse = (what: "move" | "down" | "up") => (e: MouseEvent) => {
    // Side buttons are the app's Back and Forward.
    if (what !== "move" && e.button > 2) return;
    e.preventDefault();
    if (what === "down") {
      setAt(place(e));
      takeKeys();
    }
    act({ type: "mouse", what, ...place(e), button: what === "move" ? 0 : e.button, clicks: e.detail, held: heldIn(e) });
  };
  const onWheel = (e: WheelEvent) => {
    // The browser's own zoom.
    if (e.ctrlKey) return;
    e.preventDefault();
    act({ type: "wheel", ...place(e), dx: wheelPixels(e, e.deltaX), dy: wheelPixels(e, e.deltaY), held: heldIn(e) });
  };
  const onTouch = (e: TouchEvent) => {
    // No mouse events after it.
    e.preventDefault();
    if (e.type === "touchstart") {
      setAt(place(e.changedTouches[0]));
      if (!hasKeys()) takeKeys();
    }
    act({ type: "touch", points: [...e.touches].map((finger) => ({ id: finger.identifier, ...place(finger) })) });
  };

  // ---- the keyboard

  const down = new Map<string, KeyboardEvent>();
  const letGo = () => {
    for (const e of down.values()) act({ ...keyAct(e, "up"), held: 0 } as PageAct);
    down.clear();
  };
  const copy = async (e: KeyboardEvent) => {
    const text = await props.window.copy().catch(() => "");
    if (text) void copyText(text);
    if (e.key.toLowerCase() === "x") for (const what of ["down", "up"] as const) act(keyAct(e, what));
  };
  // What a browser does with a key itself; true when the page isn't told.
  const takenByBrowser = (e: KeyboardEvent): boolean => {
    const held = heldIn(e);
    if (e.key === "F5" || (held === heldKeys.ctrl && e.key.toLowerCase() === "r")) {
      e.preventDefault();
      act({ type: "go", way: "reload" });
      return true;
    }
    if (/^F1[12]$/.test(e.key)) return true;
    if (!(held & heldKeys.ctrl) || held & heldKeys.alt) return false;
    // Pasted text arrives as its own event; the others zoom the app.
    if (/^[v+\-=0]$/i.test(e.key)) return true;
    if (!/^[cx]$/i.test(e.key) || held & heldKeys.shift) return false;
    e.preventDefault();
    void copy(e);
    return true;
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || isShortcut(e)) return;
    e.stopPropagation();
    // Composed text and most keys of a phone arrive as input.
    if (e.isComposing || e.keyCode === 229 || ["Dead", "Process", "Unidentified"].includes(e.key) || takenByBrowser(e)) return;
    e.preventDefault();
    down.set(e.code, e);
    act(keyAct(e, "down"));
  };
  const onKeyUp = (e: KeyboardEvent) => {
    e.stopPropagation();
    // While Cmd is held, a Mac doesn't tell which keys are let go.
    if (e.key === "Meta") return letGo();
    if (down.delete(e.code)) act(keyAct(e, "up"));
  };
  let typed = filler;
  const refill = () => (keys.value = typed = filler);
  const onInput = (e: InputEvent) => {
    // A phone composes every word and shows it as it goes; elsewhere composing ends with the text meant.
    if (e.isComposing && !touch) return;
    for (const did of typedActs(typed, keys.value)) act(did);
    typed = keys.value;
    if (!e.isComposing && (typed.length < refillBelow || typed.length > refillAbove)) refill();
  };
  const onComposed = () => {
    if (touch) return;
    for (const did of typedActs(typed, keys.value)) act(did);
    refill();
  };
  const onPaste = (e: ClipboardEvent) => {
    e.preventDefault();
    const text = e.clipboardData?.getData("text/plain").slice(0, maxPageText);
    if (text) act({ type: "text", text });
  };
  const openKeyboard = () => {
    // Phones show theirs for a field that just got the focus.
    keys.blur();
    takeKeys();
  };
  // Without a field to type in, a phone's keyboard would only be in the way.
  createRenderEffect(on(() => props.news.typing, (typing) => queueMicrotask(() => {
    if (!touch) return;
    keys.inputMode = typing ? "text" : "none";
    if (hasKeys()) openKeyboard();
  })));

  // ---- the page's lists and questions

  const pick = (option: number | null) => {
    if (!props.news.list) return;
    act({ type: "pick", option });
    takeKeys();
  };
  createEffect(() => {
    if (!props.news.list || !hasKeys()) return;
    // The list is hidden until it has its place.
    let frame = requestAnimationFrame(() => (frame = requestAnimationFrame(() => list && focusSelected(list))));
    onCleanup(() => cancelAnimationFrame(frame));
  });
  const answer = (yes: boolean, text?: string) => {
    act({ type: "answer", yes, ...(text === undefined ? {} : { text: text.slice(0, maxPageText) }) });
    takeKeys();
  };

  onMount(() => {
    props.refs(canvas, keys);
    refill();
    const options = { passive: false };
    canvas.addEventListener("wheel", onWheel, options);
    for (const type of ["touchstart", "touchmove", "touchend", "touchcancel"] as const) canvas.addEventListener(type, onTouch, options);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let was = JSON.stringify(sizeOf(stage));
    const watcher = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const size = sizeOf(stage);
        if (!size.width || !size.height || JSON.stringify(size) === was) return;
        was = JSON.stringify(size);
        props.window.resize(size);
      }, resizedMs);
    });
    watcher.observe(stage);
    onCleanup(() => {
      watcher.disconnect();
      clearTimeout(timer);
    });
  });

  return (
    <div class="live-page streamed-page" ref={stage}>
      <canvas ref={canvas} role="img" aria-label={props.news.title || hostName(props.news.url)} style={{ cursor: props.news.cursor }}
        on:pointerdown={(e) => e.pointerType !== "touch" && canvas.setPointerCapture(e.pointerId)}
        on:mousedown={onMouse("down")} on:mousemove={onMouse("move")} on:mouseup={onMouse("up")}
        on:contextmenu={(e) => { e.preventDefault(); e.stopPropagation(); }} />
      <textarea ref={keys} class="streamed-page-keys" aria-label={`Web page: ${props.news.title || hostName(props.news.url)}`}
        style={{ left: `${at().x}px`, top: `${at().y}px` }} autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck={false}
        on:keydown={onKeyDown} on:keyup={onKeyUp} on:input={onInput} on:compositionend={onComposed} on:paste={onPaste} on:blur={letGo} />
      <span class="streamed-page-point" style={{ left: `${at().x}px`, top: `${at().y}px` }}>
        <Popover open={!!props.news.list} onClose={() => pick(null)} label="Choices" placement="below">
          <SelectList ref={(element) => (list = element)} label="Choices" value={props.news.list?.picked}
            options={(props.news.list?.options ?? []).map((o, value) => ({ value, label: o.label, disabled: o.off }))}
            onPick={(o) => pick(o.value)} onLeave={() => pick(null)} />
        </Popover>
      </span>
      <Show when={touch && props.news.typing}>
        <button class="mw-button mw-box streamed-page-keyboard mw-fade-in" onClick={openKeyboard}><Icon name="keyboard" size={16} /> Keyboard</button>
      </Show>
      <Show when={props.news.question}>
        {(question) => <Question question={question()} site={hostName(props.news.url)} takesKeys={hasKeys()} onAnswer={answer} />}
      </Show>
    </div>
  );
}

// A page's alert, confirm or prompt, over the page only: it can come at any time, and the rest of the app goes on.
function Question(props: { question: NonNullable<PageNews["question"]>; site: string; takesKeys: boolean; onAnswer: (yes: boolean, text?: string) => void }) {
  let form!: HTMLFormElement;
  const field = () => form.querySelector("input");
  // Only from the page, never from what someone types elsewhere.
  onMount(() => props.takesKeys && requestAnimationFrame(() => (field() ?? form.querySelector<HTMLElement>("button[type=submit]"))?.focus()));
  return (
    <div class="streamed-page-over mw-fade-in">
      <form ref={form} class="streamed-page-question mw-box" role="alertdialog" aria-label={`${props.site} says`}
        on:submit={(e) => { e.preventDefault(); props.onAnswer(true, field()?.value); }}
        on:keydown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") props.onAnswer(props.question.kind === "alert");
        }}>
        <p class="hint">{props.site} says</p>
        <p class="streamed-page-says mw-scroll-fade">{props.question.text}</p>
        <Show when={props.question.kind === "prompt"}><input class="mw-input mw-box" value={props.question.filled} aria-label="Answer" autocomplete="off" /></Show>
        <div class="streamed-page-answers">
          <Show when={props.question.kind !== "alert"}><button type="button" class="mw-button mw-box" onClick={() => props.onAnswer(false)}>Cancel</button></Show>
          <button type="submit" class="mw-button mw-box primary">OK</button>
        </div>
      </form>
    </div>
  );
}
