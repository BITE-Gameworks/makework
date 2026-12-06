// A web of cards, joined where one links to another, with why on the line: a workspace's channels (OverviewView) or a
// docs channel's pages. Picking a card or a line opens what is behind it in the side panel.
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount, untrack, type JSX } from "solid-js";
import { relativeTime } from "../core/time";
import type { LinkTarget } from "../plugins/types";
import { fitViewport, zoomAt, type Viewport } from "../plugins/builtin/canvas/camera";
import { createPinch } from "../plugins/builtin/canvas/touch";
import ZoomBar from "../plugins/builtin/canvas/ZoomBar";
import { Icon } from "../theme/icons";
import { show, type WebControls } from "./controls";
import { card, keepPlaces, label, layoutWeb, placeLabels, type Place } from "./layout";
import { reason, type Edge } from "./links";
import { LinksPanel, MemberFace, SubjectPanel, memberName, StatValue, statsOf, type Subject } from "./WebPanels";
import "../plugins/builtin/views.css";
import "../plugins/builtin/canvas/canvas.css";
import "./overview.css";

export type { Subject } from "./WebPanels";

const dragPx = 4;
const rowsPerCard = 3;
// A finger held this long on a card picks it up; before that it moves the board.
const holdMs = 400;
const findZoom = 0.8;

// The side panel as the view around the web opens it.
export interface PanelHost {
  open(key: string, title: string, render: () => JSX.Element): void;
  toggle(key: string, title: string, render: () => JSX.Element): void;
  isOpen(key: string): boolean;
}

const edgeKey = (edge: Edge) => `${edge.a}-${edge.b}`;

export default function Web(props: {
  workspaceId: string;
  subjects: Subject[];
  edges: Edge[];
  controls: WebControls;
  // Until the subjects and their links are known, `loading` shows: the web would be laid out anew under the reader.
  ready: boolean;
  loading: JSX.Element;
  noun: string;
  empty: string;
  unlinked: string;
  panels: PanelHost;
  // Beside the zoom controls.
  status?: JSX.Element;
  onOpen: (id: number, target?: LinkTarget) => void;
  onMenu: (e: MouseEvent, id: number) => void;
}) {
  const ids = createMemo(() => props.subjects.map((s) => s.id));
  const byId = createMemo(() => new Map(props.subjects.map((s) => [s.id, s])));
  // eslint-disable-next-line solid/reactivity
  const controls = props.controls;
  const shownIds = createMemo(() => new Set(controls.shown().map((s) => s.id)));
  const edges = createMemo(() => props.edges.filter((e) => shownIds().has(e.a) && shownIds().has(e.b)));
  // Laid out again only when the cards or who links to whom change, not with every edit. Cards that are filtered out
  // keep their place.
  const shape = createMemo(() => JSON.stringify([ids(), props.edges.map(edgeKey)]));
  let arranged = false;
  const layout = createMemo<Map<number, Place>>((before) => {
    shape();
    const kept = controls.places();
    if (!props.ready) return before;
    const start = arranged ? new Map<number, Place>() : before;
    arranged = !!kept;
    return untrack(() => (kept ? keepPlaces(ids(), props.edges, kept) : layoutWeb(ids(), props.edges, start)));
  }, new Map());
  // The card being dragged, and where it is.
  const [lifted, setLifted] = createSignal<{ id: number; at: Place }>();
  const places = createMemo(() => {
    const card = lifted();
    return card ? new Map(layout()).set(card.id, card.at) : layout();
  });
  const shownPlaces = createMemo(() => new Map([...places()].filter(([id]) => shownIds().has(id))));
  const labels = createMemo(() => placeLabels(edges(), shownPlaces()));
  const nameOf = (to: number, target: LinkTarget) => byId().get(to)?.summary?.content.flatMap((group) => group.items)
    .find((item) => item.target?.kind === target.kind && String(item.target.id) === String(target.id))?.title;
  const whys = createMemo(() => new Map(props.edges.map((edge) => [edge, reason(edge, nameOf)])));

  // eslint-disable-next-line solid/reactivity
  const panels = props.panels;
  const subjectKey = (id: number) => `web:${id}`;
  const linksKey = (edge: Edge) => `web:${edgeKey(edge)}`;
  const selected = createMemo(() => ids().find((id) => panels.isOpen(subjectKey(id))));
  const selectedEdge = createMemo(() => props.edges.find((edge) => panels.isOpen(linksKey(edge))));
  type Opener = PanelHost["open"];
  const showSubject = (id: number, how: Opener) => how(subjectKey(id), `About this ${props.noun}`, () => (
    <SubjectPanel workspaceId={props.workspaceId} subject={byId().get(id)} noun={props.noun}
      links={props.edges.filter((e) => e.a === id || e.b === id).sort((x, y) => y.links.length - x.links.length).flatMap((edge) => {
        const other = byId().get(edge.a === id ? edge.b : edge.a);
        return other ? [{ other, edge, why: whys().get(edge) ?? "" }] : [];
      })}
      onOpen={(target) => props.onOpen(id, target)} onEdge={(edge) => showLinks(edge, panels.open)} />
  ));
  const showLinks = (edge: Edge, how: Opener) => {
    const key = edgeKey(edge);
    how(linksKey(edge), "Connection", () => (
      <LinksPanel edge={props.edges.find((e) => edgeKey(e) === key)} subject={(id) => byId().get(id)} noun={props.noun}
        onSubject={(id) => { showSubject(id, panels.open); reveal(id); }} onOpen={props.onOpen} />
    ));
  };

  const [hovered, setHovered] = createSignal<number>();
  const [hoveredEdge, setHoveredEdge] = createSignal<string>();
  // The lines that stand out: the card's under the pointer, or else those of what is open in the panel.
  const strong = createMemo(() => {
    const id = hovered();
    const at = hoveredEdge();
    const of = (card: number) => edges().filter((e) => e.a === card || e.b === card);
    if (id !== undefined) return new Set(of(id).map(edgeKey));
    if (at !== undefined) return new Set([at]);
    if (controls.query().trim()) return new Set<string>();
    const open = selectedEdge();
    if (open) return new Set([edgeKey(open)]);
    return new Set(selected() === undefined ? [] : of(selected()!).map(edgeKey));
  });
  const focused = () => !!controls.query().trim() || hovered() !== undefined || hoveredEdge() !== undefined || selected() !== undefined || !!selectedEdge();
  const near = createMemo(() => new Set([
    ...(hovered() !== undefined ? [hovered()!] : hoveredEdge() === undefined && selected() !== undefined ? [selected()!] : []),
    ...controls.found(),
    ...edges().filter((e) => strong().has(edgeKey(e))).flatMap((e) => [e.a, e.b]),
  ]));

  let board!: HTMLDivElement;
  const [view, setView] = createSignal<Viewport>({ x: 0, y: 0, zoom: 1 });
  const [gliding, setGliding] = createSignal(false);
  const glideTo = (next: Viewport) => { setGliding(true); setView(next); };
  const moveTo = (next: Viewport) => { setGliding(false); setView(next); };
  const middle = () => ({ x: board.clientWidth / 2, y: board.clientHeight / 2 });
  const fit = () => {
    const all = fitViewport([...shownPlaces().values()].map((p) => ({ left: p.x, top: p.y, right: p.x + card.width, bottom: p.y + card.height })),
      board.clientWidth, board.clientHeight, 48, 1);
    return zoomAt(all, middle(), Math.min(1, all.zoom));
  };
  const zoomBy = (factor: number) => glideTo(zoomAt(view(), middle(), view().zoom * factor));
  const local = (e: { clientX: number; clientY: number }) => {
    const rect = board.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  // Moves the view just far enough to show a card whole.
  const reveal = (id: number) => {
    const p = places().get(id);
    if (!p) return;
    const v = view(), edge = 24;
    const shift = (from: number, size: number, room: number) =>
      (from < edge ? edge - from : from + size > room - edge ? Math.max(edge - from, room - edge - from - size) : 0);
    const dx = shift(p.x * v.zoom + v.x, card.width * v.zoom, board.clientWidth);
    const dy = shift(p.y * v.zoom + v.y, card.height * v.zoom, board.clientHeight);
    if (dx || dy) glideTo({ ...v, x: v.x + dx, y: v.y + dy });
  };

  const centerOn = (id: number) => {
    const p = places().get(id);
    if (!p) return;
    const zoom = Math.max(view().zoom, findZoom);
    glideTo({ zoom, x: board.clientWidth / 2 - (p.x + card.width / 2) * zoom, y: board.clientHeight / 2 - (p.y + card.height / 2) * zoom });
  };
  createEffect(on(controls.current, (id) => id !== undefined && centerOn(id), { defer: true }));
  createEffect(on(controls.kind, () => fitted && glideTo(fit()), { defer: true }));
  createEffect(on(controls.places, (kept) => !kept && fitted && glideTo(fit()), { defer: true }));

  let fitted = false;
  const fitFirst = () => {
    if (fitted || places().size === 0 || !board.clientWidth) return;
    fitted = true;
    moveTo(fit());
  };
  createEffect(on(places, fitFirst));
  onMount(() => {
    const observer = new ResizeObserver(() => {
      fitFirst();
      // The side panel takes room from the board as it opens.
      const id = selected();
      if (id !== undefined && !drag) reveal(id);
    });
    observer.observe(board);
    onCleanup(() => observer.disconnect());
  });

  // `card`: the card that moves, instead of the board. `held`: the card a finger is on.
  let drag: { id: number; x: number; y: number; from: Viewport; moved: boolean; card?: { id: number; from: Place }; held?: number } | null = null;
  let hold: ReturnType<typeof setTimeout> | undefined;
  const letGo = () => {
    clearTimeout(hold);
    drag = null;
    setLifted(undefined);
  };
  onCleanup(() => clearTimeout(hold));
  let dragged = false;
  const pinch = createPinch({ view, setView: moveTo, local, cancel: () => { dragged = true; letGo(); } });
  const onDown = (e: PointerEvent) => {
    if (!drag) dragged = false;
    if (pinch.down(e) || (e.button !== 0 && e.button !== 1)) return;
    if (e.button === 1) e.preventDefault();
    const id = Number((e.target as Element).closest<HTMLElement>("[data-card]")?.dataset.card);
    const at = e.button === 0 ? places().get(id) : undefined;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, from: view(), moved: false };
    if (!at) return;
    if (e.pointerType !== "touch") return void (drag.card = { id, from: at });
    drag.held = id;
    clearTimeout(hold);
    hold = setTimeout(() => {
      if (!drag || drag.moved) return;
      dragged = true;
      board.setPointerCapture(drag.id);
      drag.card = { id, from: at };
      setLifted({ id, at });
    }, holdMs);
  };
  const onMove = (e: PointerEvent) => {
    if (pinch.move(e) || drag?.id !== e.pointerId) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < dragPx) return;
    // Captured only once it is a drag: a capture on the press would send a card's click to the board.
    if (!drag.moved) board.setPointerCapture(e.pointerId);
    drag.moved = dragged = true;
    if (!drag.card) clearTimeout(hold);
    else {
      const { id, from } = drag.card;
      return void setLifted({ id, at: { x: Math.round(from.x + dx / view().zoom), y: Math.round(from.y + dy / view().zoom) } });
    }
    moveTo({ ...drag.from, x: drag.from.x + dx, y: drag.from.y + dy });
  };
  const onUp = (e: PointerEvent) => {
    if (pinch.up(e) || drag?.id !== e.pointerId) return;
    const { card, moved, held } = drag;
    const done = e.type !== "pointercancel";
    if (done && card && moved) controls.arrange(places());
    letGo();
    // Held and let go in place: what a long press does elsewhere.
    if (done && card && !moved && held !== undefined) props.onMenu(e, held);
  };
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) moveTo(zoomAt(view(), local(e), view().zoom * Math.exp(-Math.max(-0.5, Math.min(0.5, e.deltaY * 0.01)))));
    else moveTo({ ...view(), x: view().x - e.deltaX, y: view().y - e.deltaY });
  };

  const line = (edge: Edge) => {
    const a = places().get(edge.a), b = places().get(edge.b);
    return a && b && `M ${a.x + card.width / 2} ${a.y + card.height / 2} L ${b.x + card.width / 2} ${b.y + card.height / 2}`;
  };
  const hover = (edge: Edge) => ({
    onPointerEnter: (e: PointerEvent) => { if (e.pointerType === "mouse") setHoveredEdge(edgeKey(edge)); },
    onPointerLeave: () => setHoveredEdge(undefined),
  });
  const pickEdge = (edge: Edge) => !dragged && showLinks(edge, panels.toggle);

  return (
    <div class="overview-board" ref={board} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onWheel={onWheel}>
      <Show when={props.ready} fallback={<p class="overview-note"><span class="mw-spinner" aria-hidden="true" /> {props.loading}</p>}>
        <Show when={props.subjects.length > 0} fallback={<p class="overview-note">{props.empty}</p>}>
          <div class="overview-world mw-fade-in" classList={{ gliding: gliding(), focused: focused(), arranging: !!lifted() }}
            style={{ transform: `translate(${view().x}px, ${view().y}px) scale(${view().zoom})` }}>
            <svg class="overview-links" width="1" height="1" aria-hidden="true">
              <For each={edges()}>
                {(edge) => (
                  <g classList={{ near: strong().has(edgeKey(edge)), arranged: edge.links.every((l) => l.relation) }}>
                    <path class="overview-line" d={line(edge)} stroke-width={Math.min(8, 1.5 + Math.log2(edge.links.length))} />
                    {/* Wider than the line, so it can be hit. */}
                    <path class="overview-line-hit" d={line(edge)} onClick={() => pickEdge(edge)} {...hover(edge)} />
                  </g>
                )}
              </For>
            </svg>
            <For each={edges()}>
              {(edge) => (
                <Show when={labels().get(edge)}>
                  {(at) => (
                    <button type="button" class="overview-why mw-box" classList={{ near: strong().has(edgeKey(edge)) }}
                      style={{ "max-width": `${label.width}px`, height: `${label.height}px`, translate: `calc(${at().x}px - 50%) calc(${at().y}px - 50%)` }}
                      title={`${byId().get(edge.a)?.name} and ${byId().get(edge.b)?.name}: ${whys().get(edge)}`}
                      aria-pressed={selectedEdge() === edge} onClick={() => pickEdge(edge)} {...hover(edge)}>
                      {whys().get(edge)}
                    </button>
                  )}
                </Show>
              )}
            </For>
            <For each={ids()}>
              {(id) => (
                <Show when={byId().get(id) && shownPlaces().get(id)}>
                  {(place) => (
                    <button type="button" class="overview-card mw-box mw-fade-in" data-card={id} data-hold-drag=""
                      classList={{ selected: selected() === id, near: near().has(id), found: controls.current() === id, lifted: lifted()?.id === id }}
                      style={{ width: `${card.width}px`, height: `${card.height}px`, translate: `${place().x}px ${place().y}px` }}
                      aria-pressed={selected() === id} title="Click for details, double-click to open, drag to move"
                      onPointerEnter={(e) => e.pointerType === "mouse" && setHovered(id)} onPointerLeave={() => setHovered(undefined)}
                      onFocus={(e) => e.currentTarget.matches(":focus-visible") && reveal(id)}
                      onClick={(e) => !dragged && e.detail < 2 && showSubject(id, panels.toggle)}
                      onDblClick={() => !dragged && props.onOpen(id)}
                      onContextMenu={(e) => {
                        // A finger's hold picks the card up.
                        if (drag?.held === undefined) return props.onMenu(e, id);
                        e.preventDefault();
                        e.stopPropagation();
                      }}>
                      <Show when={byId().get(id)}>{(subject) => <CardBody workspaceId={props.workspaceId} subject={subject()} isNew={controls.isNew(subject())} />}</Show>
                    </button>
                  )}
                </Show>
              )}
            </For>
          </div>
          <Show when={props.edges.length === 0}><p class="overview-hint">{props.unlinked}</p></Show>
        </Show>
      </Show>
      <ZoomBar zoom={view().zoom} onZoomOut={() => zoomBy(1 / 1.25)} onZoomIn={() => zoomBy(1.25)} onActual={() => zoomBy(1 / view().zoom)}
        onFit={() => glideTo(fit())} fitLabel={`Show all ${props.noun}s`} />
      <Show when={props.status}><div class="overview-status mw-fade-in">{props.status}</div></Show>
    </div>
  );
}

function CardBody(props: { workspaceId: string; subject: Subject; isNew: boolean }) {
  const items = () => props.subject.summary?.content.flatMap((group) => group.items) ?? [];
  const members = () => props.subject.summary?.members ?? [];
  const stats = () => statsOf(props.subject);
  const count = () => ({ content: items(), members: members(), stats: stats() })[show()].length;
  const none = () => ({ content: "Nothing in it yet", members: "Nobody took part yet", stats: "No stats yet" })[show()];
  return (
    <>
      <span class="overview-card-title">
        <Icon name={props.subject.icon} size={18} />
        <span class="overview-card-name">{props.subject.name}</span>
        <Show when={props.isNew} fallback={<span class="overview-card-category">{props.subject.note}</span>}>
          <span class="overview-card-new mw-fade-in" title={`Changed ${new Date(props.subject.changed!).toLocaleString()}`}>
            {relativeTime(new Date(props.subject.changed!).toISOString())}
          </span>
        </Show>
      </span>
      <Show when={count() > 0} fallback={<span class="overview-card-more">{none()}</span>}>
        <Show when={show() === "content"}>
          <For each={items().slice(0, rowsPerCard)}>
            {(item) => <span class="overview-card-row mw-fade-in"><Icon name={item.icon ?? props.subject.icon} size={14} /><span>{item.title}</span></span>}
          </For>
        </Show>
        <Show when={show() === "members"}>
          <For each={members().slice(0, rowsPerCard)}>
            {(m) => (
              <span class="overview-card-row mw-fade-in">
                <MemberFace workspaceId={props.workspaceId} member={m} size={16} /><span>{memberName(props.workspaceId, m)}</span>
                <Show when={props.subject.summary?.contribution}><b>{m.count.toLocaleString()}</b></Show>
              </span>
            )}
          </For>
        </Show>
        <Show when={show() === "stats"}>
          <For each={stats().slice(0, rowsPerCard)}>
            {(stat) => <span class="overview-card-row mw-fade-in"><b><StatValue stat={stat} /></b><span>{stat.label}</span></span>}
          </For>
        </Show>
        <Show when={count() > rowsPerCard}>
          <span class="overview-card-more">{show() === "content" ? "and more" : `${(count() - rowsPerCard).toLocaleString()} more`}</span>
        </Show>
      </Show>
    </>
  );
}
