// A PDF's pages under each other. Pages are drawn while near the view, so a long document costs no more than a short one.
import { For, Show, batch, createEffect, createMemo, createSignal, on, onCleanup, onMount, untrack, type Accessor } from "solid-js";
import { createKeymap } from "../core/keymap";
import type { FileContext } from "../plugins/types";
import { Icon } from "../theme/icons";
import SearchField from "../ui/SearchField";
import Skeleton from "../ui/Skeleton";
import { AnnotationMode, openPdf, TextLayer, type PDFDocumentProxy, type PDFPageProxy } from "./pdf";
import { findIn, pageText, partsOf, type PageText, type TextPiece } from "./pdfText";

// PDFs measure in points, 72 to an inch; the page's pixels are 96 to an inch.
const actualScale = 96 / 72;
const minScale = actualScale / 4;
const maxScale = actualScale * 5;
const step = 1.2;
// Bigger drawings take too much memory; zoomed in further, a page is drawn less sharp.
const maxCanvasPixels = 16_000_000;
const redrawDelay = 150;
const searchDelay = 200;

const keymap = createKeymap("pdf", "PDF", [
  { id: "find", label: "Find in this document", keys: ["Mod+F"] },
  { id: "zoomIn", label: "Zoom in", keys: ["=", "Shift+=", "Num+"] },
  { id: "zoomOut", label: "Zoom out", keys: ["-", "Num-"] },
  { id: "fit", label: "Fit the width", keys: ["0"] },
]);

interface PageSize { width: number; height: number }
interface Found { page: number; at: number }
interface Text extends PageText { pieces: TextPiece[] }

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const isCancelled = (e: unknown) => (e as { name?: string })?.name === "RenderingCancelledException" || (e as { name?: string })?.name === "AbortException";

async function readText(page: PDFPageProxy): Promise<Text> {
  const content = await page.getTextContent();
  const pieces = content.items.flatMap((item) => ("str" in item ? [{ str: item.str, hasEOL: item.hasEOL }] : []));
  return { ...pageText(pieces), pieces };
}

export default function PdfViewer(props: { file: FileContext }) {
  const [document, setDocument] = createSignal<PDFDocumentProxy>();
  const [problem, setProblem] = createSignal("");
  const [password, setPassword] = createSignal<{ answer: (password: string) => void; wrong: boolean } | null>(null);
  const [firstSize, setFirstSize] = createSignal<PageSize>({ width: 612, height: 792 });

  let closed = false;
  let close = () => {};
  onCleanup(() => {
    closed = true;
    close();
  });
  onMount(() => void (async () => {
    const data = await (await props.file.read()).arrayBuffer();
    if (closed) return;
    const opened = openPdf(data, (answer, wrong) => setPassword({ answer, wrong }));
    close = opened.close;
    const doc = await opened.document;
    const first = (await doc.getPage(1)).getViewport({ scale: 1 });
    if (!closed) batch(() => {
      setPassword(null);
      setFirstSize({ width: first.width, height: first.height });
      setDocument(doc);
    });
  })().catch((e) => {
    if (closed) return;
    console.warn("PDF not opened:", e);
    setProblem("This PDF couldn't be opened. It may be damaged.");
  }));

  return (
    <div class="pdf-viewer">
      <Show when={document()} fallback={
        <Show when={problem()} fallback={
          <Show when={password()} keyed fallback={<Skeleton kind="document" header={false} />}>
            {(asked) => <PasswordForm wrong={asked.wrong} onEnter={(value) => { setPassword(null); asked.answer(value); }} />}
          </Show>
        }>
          <p class="viewer-note warning">{problem()}</p>
        </Show>
      }>
        {(doc) => <Pages document={doc()} firstSize={firstSize()} name={props.file.name} />}
      </Show>
    </div>
  );
}

function PasswordForm(props: { wrong: boolean; onEnter: (password: string) => void }) {
  let input!: HTMLInputElement;
  onMount(() => input.focus());
  return (
    <form class="viewer-note pdf-password" onSubmit={(e) => { e.preventDefault(); if (input.value) props.onEnter(input.value); }}>
      <p>{props.wrong ? "That password isn't right. Try again." : "This PDF is protected with a password."}</p>
      <input ref={input} class="mw-input mw-box" type="password" autocomplete="off" aria-label="Password of this PDF" />
      <button class="mw-button mw-box primary">Open</button>
    </form>
  );
}

function Pages(props: { document: PDFDocumentProxy; firstSize: PageSize; name: string }) {
  const count = untrack(() => props.document.numPages);
  const numbers = Array.from({ length: count }, (_, i) => i + 1);
  const pageElements: HTMLElement[] = [];
  const texts = new Map<number, Promise<Text>>();
  let stage!: HTMLDivElement;

  const [stageWidth, setStageWidth] = createSignal(0);
  const [chosenScale, setChosenScale] = createSignal<number | null>(null);
  const [current, setCurrent] = createSignal(1);
  const fitScale = () => clamp((stageWidth() * 0.96) / props.firstSize.width, minScale, actualScale * 1.5);
  const scale = () => chosenScale() ?? fitScale();

  const textOf = (number: number) => {
    let text = texts.get(number);
    if (!text) texts.set(number, text = props.document.getPage(number).then(readText));
    return text;
  };

  const pageAt = (y: number) => {
    let low = 0;
    let high = count - 1;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (pageElements[middle].offsetTop + pageElements[middle].offsetHeight < y) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  const noteCurrent = () => setCurrent(pageAt(stage.scrollTop + stage.clientHeight / 2) + 1);
  const goTo = (number: number) => {
    stage.scrollTop = pageElements[clamp(number, 1, count) - 1].offsetTop - pageElements[0].offsetTop;
  };

  // Changes the size of the pages with what is at (x, y) of the stage staying there.
  const keepingPlace = (change: () => void, x = stage.clientWidth / 2, y = stage.clientHeight / 2) => {
    const page = pageElements[pageAt(stage.scrollTop + y)];
    const before = page.getBoundingClientRect();
    const frame = stage.getBoundingClientRect();
    const across = (frame.left + x - before.left) / before.width;
    const down = (frame.top + y - before.top) / before.height;
    change();
    const after = page.getBoundingClientRect();
    stage.scrollLeft += after.left + after.width * across - frame.left - x;
    stage.scrollTop += after.top + after.height * down - frame.top - y;
  };
  const zoomTo = (next: number | null, x?: number, y?: number) =>
    keepingPlace(() => setChosenScale(next === null ? null : clamp(next, minScale, maxScale)), x, y);

  onMount(() => {
    setStageWidth(stage.clientWidth);
    const observer = new ResizeObserver(() => keepingPlace(() => setStageWidth(stage.clientWidth)));
    observer.observe(stage);
    onCleanup(() => observer.disconnect());
    stage.focus({ preventScroll: true });
    // Not passive, or the window would zoom too.
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const frame = stage.getBoundingClientRect();
      zoomTo(scale() * Math.exp(-clamp(e.deltaY, -60, 60) / 300), e.clientX - frame.left, e.clientY - frame.top);
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
  });

  const search = createSearch(count, textOf);
  createEffect(on(search.shown, (found) => {
    if (found && found.page !== untrack(current)) goTo(found.page);
  }));

  const onKeyDown = (e: KeyboardEvent) => {
    const typing = e.target instanceof HTMLInputElement;
    const action = keymap.find(e);
    if (action === "find") search.open();
    else if (typing || !action) return;
    else if (action === "zoomIn") zoomTo(scale() * step);
    else if (action === "zoomOut") zoomTo(scale() / step);
    else zoomTo(null);
    e.preventDefault();
  };
  onMount(() => {
    window.document.addEventListener("keydown", onKeyDown);
    onCleanup(() => window.document.removeEventListener("keydown", onKeyDown));
  });

  return (
    <>
      <div class="pdf-stage" ref={stage} tabindex="0" role="document" aria-label={props.name} onScroll={noteCurrent}>
        <div class="pdf-pages">
          <For each={numbers}>
            {(number) => (
              <Page document={props.document} number={number} firstSize={props.firstSize} scale={scale} stage={() => stage} textOf={textOf}
                search={search} goTo={goTo} ref={(el) => (pageElements[number - 1] = el)} />
            )}
          </For>
        </div>
      </div>
      <Show when={search.isOpen()}>
        <SearchBar search={search} onClose={() => { search.close(); stage.focus({ preventScroll: true }); }} />
      </Show>
      <div class="viewer-toolbar mw-box">
        <form class="pdf-place" onSubmit={(e) => { e.preventDefault(); stage.focus({ preventScroll: true }); }}>
          <input class="mw-input mw-box" inputmode="numeric" aria-label="Page" value={current()} style={{ width: `calc(${String(count).length + 1}ch + 2em)` }}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => {
              const wanted = Number.parseInt(e.currentTarget.value, 10);
              if (wanted) goTo(wanted);
              noteCurrent();
              e.currentTarget.value = String(current());
            }} />
          <span class="muted">/ {count}</span>
        </form>
        <button class="icon-button" title="Zoom out" aria-label="Zoom out" onClick={() => zoomTo(scale() / step)}><Icon name="zoom-out" /></button>
        <span class="viewer-zoom">{Math.round((scale() / actualScale) * 100)}%</span>
        <button class="icon-button" title="Zoom in" aria-label="Zoom in" onClick={() => zoomTo(scale() * step)}><Icon name="zoom-in" /></button>
        <button class="mw-button mw-box" classList={{ active: chosenScale() === null }} onClick={() => zoomTo(null)}>Fit</button>
        <button class="icon-button" classList={{ on: search.isOpen() }} title="Find in this document" aria-label="Find in this document"
          onClick={() => (search.isOpen() ? search.close() : search.open())}>
          <Icon name="search" />
        </button>
      </div>
    </>
  );
}

type Search = ReturnType<typeof createSearch>;

function createSearch(count: number, textOf: (number: number) => Promise<Text>) {
  const [isOpen, setOpen] = createSignal(false);
  const [focus, setFocus] = createSignal(0);
  const [query, setQuery] = createSignal("");
  const [found, setFound] = createSignal<Found[]>([]);
  const [position, setPosition] = createSignal(0);
  const [reading, setReading] = createSignal(false);

  createEffect(on([query, isOpen], ([wanted, open]) => {
    batch(() => {
      setFound([]);
      setPosition(0);
    });
    setReading(open && !!wanted.trim());
    if (!reading()) return;
    let stopped = false;
    const timer = setTimeout(async () => {
      const all: Found[] = [];
      for (let page = 1; page <= count && !stopped; page++) {
        const text = await textOf(page).catch(() => null);
        if (stopped) return;
        const places = text ? findIn(text.text, wanted) : [];
        if (!places.length) continue;
        all.push(...places.map((at) => ({ page, at })));
        setFound([...all]);
      }
      if (!stopped) setReading(false);
    }, searchDelay);
    onCleanup(() => {
      stopped = true;
      clearTimeout(timer);
    });
  }));

  const shown = createMemo(() => found()[position()] as Found | undefined, undefined, { equals: (a, b) => a?.page === b?.page && a?.at === b?.at });
  return {
    isOpen, focus, query, setQuery, found, position, reading, shown,
    open: () => batch(() => { setOpen(true); setFocus((n) => n + 1); }),
    close: () => setOpen(false),
    move: (by: number) => {
      const total = found().length;
      if (total) setPosition((at) => (at + by + total) % total);
    },
    // Where the text is on a page, for its marks.
    on: (page: number): Found[] => (isOpen() ? found().filter((f) => f.page === page) : []),
  };
}

function SearchBar(props: { search: Search; onClose: () => void }) {
  let input: HTMLInputElement | undefined;
  createEffect(on(props.search.focus, () => {
    input?.focus();
    input?.select();
  }));
  const status = () => {
    const total = props.search.found().length;
    if (total) return `${props.search.position() + 1} of ${total}`;
    return !props.search.query().trim() ? "" : props.search.reading() ? "Searching" : "Nothing found";
  };
  return (
    <div class="pdf-search mw-box mw-fade-in">
      <SearchField value={props.search.query()} onInput={props.search.setQuery} placeholder="Find" label="Find in this document" ref={(el) => (input = el)}
        onKeyDown={(e) => {
          if (e.key === "Enter") props.search.move(e.shiftKey ? -1 : 1);
          else if (e.key === "Escape") props.onClose();
          else return;
          e.preventDefault();
        }} />
      <span class="muted pdf-search-status" role="status">{status()}</span>
      <button class="icon-button" title="Previous (Shift+Enter)" aria-label="Previous" onClick={() => props.search.move(-1)}><Icon name="menu-up" /></button>
      <button class="icon-button" title="Next (Enter)" aria-label="Next" onClick={() => props.search.move(1)}><Icon name="expanded" /></button>
      <button class="icon-button" title="Close (Esc)" aria-label="Close search" onClick={props.onClose}><Icon name="close" /></button>
    </div>
  );
}

interface PageLink { label: string; url?: string; page?: () => Promise<number | null>; box: { left: string; top: string; width: string; height: string } }

async function readLinks(document: PDFDocumentProxy, page: PDFPageProxy): Promise<PageLink[]> {
  const view = page.getViewport({ scale: 1 });
  const share = (part: number, whole: number) => `${(part / whole) * 100}%`;
  return (await page.getAnnotations()).flatMap((item) => {
    if (item.subtype !== "Link" || (!item.url && !item.dest)) return [];
    const [x1, y1] = view.convertToViewportPoint(item.rect[0], item.rect[1]) as number[];
    const [x2, y2] = view.convertToViewportPoint(item.rect[2], item.rect[3]) as number[];
    const target = async () => {
      const place = typeof item.dest === "string" ? await document.getDestination(item.dest) : item.dest;
      const ref = place?.[0];
      return typeof ref === "number" ? ref + 1 : ref ? await document.getPageIndex(ref) + 1 : null;
    };
    return [{
      label: item.url ?? "Go to another page",
      ...(item.url ? { url: String(item.url) } : { page: target }),
      box: {
        left: share(Math.min(x1, x2), view.width), top: share(Math.min(y1, y2), view.height),
        width: share(Math.abs(x2 - x1), view.width), height: share(Math.abs(y2 - y1), view.height),
      },
    }];
  });
}

function Page(props: {
  document: PDFDocumentProxy;
  number: number;
  firstSize: PageSize;
  scale: Accessor<number>;
  stage: () => HTMLElement;
  textOf: (number: number) => Promise<Text>;
  search: Search;
  goTo: (number: number) => void;
  ref: (el: HTMLElement) => void;
}) {
  const [near, setNear] = createSignal(false);
  const [page, setPage] = createSignal<PDFPageProxy>();
  const [size, setSize] = createSignal(untrack(() => props.firstSize));
  const [links, setLinks] = createSignal<PageLink[]>([]);
  // The text over the drawing, for selecting and marking: one element per piece.
  const [pieces, setPieces] = createSignal<HTMLElement[]>([]);
  let root!: HTMLElement;
  let canvas!: HTMLCanvasElement;
  let textBox!: HTMLDivElement;

  onMount(() => {
    const observer = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), { root: props.stage(), rootMargin: "100% 0px" });
    observer.observe(root);
    onCleanup(() => observer.disconnect());
  });

  createEffect(() => {
    if (!near() || page()) return;
    void props.document.getPage(props.number).then((found) => {
      const view = found.getViewport({ scale: 1 });
      batch(() => {
        setSize({ width: view.width, height: view.height });
        setPage(found);
      });
      return readLinks(props.document, found).then(setLinks);
    }).catch((e) => console.warn(`Page ${props.number} of a PDF not read:`, e));
  });

  // Drawn again a moment after zooming stops; until then the last drawing is stretched.
  createEffect(() => {
    const shown = page();
    if (!shown || !near()) return;
    const scale = props.scale();
    let task: ReturnType<PDFPageProxy["render"]> | undefined;
    const draw = () => {
      const { width, height } = size();
      const sharp = Math.min(window.devicePixelRatio || 1, Math.sqrt(maxCanvasPixels / (width * height * scale * scale)));
      const next = window.document.createElement("canvas");
      const viewport = shown.getViewport({ scale: scale * sharp });
      next.width = Math.max(1, Math.floor(viewport.width));
      next.height = Math.max(1, Math.floor(viewport.height));
      task = shown.render({ canvas: next, viewport, annotationMode: AnnotationMode.ENABLE });
      task.promise.then(() => {
        canvas.width = next.width;
        canvas.height = next.height;
        canvas.getContext("2d")!.drawImage(next, 0, 0);
        next.width = 0;
      }, (e) => !isCancelled(e) && console.warn(`Page ${props.number} of a PDF not drawn:`, e));
    };
    const timer = setTimeout(draw, canvas.width > 1 ? redrawDelay : 0);
    onCleanup(() => {
      clearTimeout(timer);
      task?.cancel();
    });
  });

  createEffect(() => {
    const shown = page();
    if (!shown || !near()) return;
    let layer: TextLayer | undefined;
    let gone = false;
    void shown.getTextContent().then(async (textContentSource) => {
      if (gone) return;
      layer = new TextLayer({ textContentSource, container: textBox, viewport: shown.getViewport({ scale: 1 }) });
      await layer.render();
      if (!gone) setPieces([...layer.textDivs]);
    }).catch((e) => !gone && console.warn(`Text of page ${props.number} of a PDF not shown:`, e));
    onCleanup(() => {
      gone = true;
      layer?.cancel();
      setPieces([]);
      textBox.replaceChildren();
      canvas.width = canvas.height = 1;
      shown.cleanup();
    });
  });

  const [marks, setMarks] = createSignal<{ at: number; ranges: Range[] }[]>([]);
  createEffect(on([pieces, () => props.search.on(props.number), props.search.query], ([elements, found, query]) => {
    setMarks([]);
    if (!elements.length || !found.length) return;
    let gone = false;
    onCleanup(() => (gone = true));
    void props.textOf(props.number).then((text) => {
      if (gone) return;
      setMarks(found.map(({ at }) => ({
        at,
        ranges: partsOf(text, text.pieces, at, at + query.trim().length).flatMap(({ piece, start, end }) => {
          const node = elements[piece]?.firstChild;
          if (!node || (node.textContent?.length ?? 0) < end) return [];
          const range = window.document.createRange();
          range.setStart(node, start);
          range.setEnd(node, end);
          return [range];
        }),
      })));
    });
  }));
  createEffect(() => {
    const own = marks();
    const shown = props.search.shown();
    const added = own.map(({ at, ranges }) => [ranges, shown?.page === props.number && shown.at === at ? "pdf-found-current" : "pdf-found"] as const);
    for (const [ranges, name] of added) for (const range of ranges) highlight(name)?.add(range);
    const currentRange = added.find(([, name]) => name === "pdf-found-current")?.[0][0];
    if (currentRange) bringIntoView(props.stage(), currentRange);
    onCleanup(() => {
      for (const [ranges, name] of added) for (const range of ranges) highlight(name)?.delete(range);
    });
  });

  return (
    <section class="pdf-page" aria-label={`Page ${props.number}`} ref={(el) => { root = el; props.ref(el); }}
      style={{ width: `${size().width * props.scale()}px`, height: `${size().height * props.scale()}px`, "--total-scale-factor": props.scale() }}>
      <canvas ref={canvas} width="1" height="1" />
      <div class="pdf-text" ref={textBox} />
      <For each={links()}>
        {(link) => (
          <a class="pdf-link" style={link.box} title={link.label} aria-label={link.label} href={link.url ?? "#"} target="_blank" rel="noopener noreferrer"
            onClick={(e) => {
              if (!link.page) return;
              e.preventDefault();
              void link.page().then((number) => number && props.goTo(number), () => {});
            }} />
        )}
      </For>
    </section>
  );
}

// Marks without changing the text's elements (the CSS custom highlight API); browsers without it only scroll there.
function highlight(name: string): Highlight | null {
  if (typeof Highlight === "undefined" || !CSS.highlights) return null;
  let found = CSS.highlights.get(name);
  if (!found) CSS.highlights.set(name, found = new Highlight());
  return found;
}

function bringIntoView(stage: HTMLElement, range: Range) {
  const frame = stage.getBoundingClientRect();
  const box = range.getBoundingClientRect();
  if (box.top < frame.top || box.bottom > frame.bottom) stage.scrollTop += box.top - frame.top - frame.height / 3;
  if (box.left < frame.left || box.right > frame.right) stage.scrollLeft += box.left - frame.left - frame.width / 3;
}
