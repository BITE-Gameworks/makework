// The Docs panel below a code channel's files: pages and headings of linked channels to tick for the AI, and how much of
// what is ticked it gets. What is sent is worked out in docsPassages.ts.
import { For, Index, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js";
import { showToast } from "../../../core/notices";
import { plural } from "../../../core/plural";
import { Icon } from "../../../theme/icons";
import { createProgressive, watchNear } from "../../../ui/progressive";
import ResizeHandle from "../../../ui/ResizeHandle";
import SearchField from "../../../ui/SearchField";
import Skeleton from "../../../ui/Skeleton";
import { Switch } from "../../../ui/Switch";
import { createTreeStop, keepRowFocused, treeKeys, treeRow } from "../../../ui/treeKeys";
import { NumberField } from "../design/fields";
import type { ChannelContext, MenuEntry } from "../../types";
import { docsRoom, suggestionChoice } from "./ai";
import { readingText } from "./AiStatus";
import { changeDocs, docsChoice, pressed, tickKey } from "./docsChoice";
import { fitting, totalTokens, type Passage } from "./docsPassages";
import { docsRows, type DocsRow } from "./docsRows";
import type { LinkedDocs } from "./linkedDocs";
import { docsHeight, saveDocsHeight, setDocsHeight } from "./panels";
import { suggestionsOn } from "./settings";
import "./DocsPanel.css";

// A row of the list of what is ticked. `from`: what the passage is part of.
interface PassageRow extends DocsRow { from?: string }
type Row = PassageRow;

const checked = { on: true, some: "mixed", off: false } as const;
const short = (tokens: number) => (tokens < 1000 ? String(tokens) : `${(tokens / 1000).toFixed(tokens < 10_000 ? 1 : 0)}k`);

const modelHints = {
  reading: readingText,
  ready: "The model has read the ticked docs, so suggestions come sooner.",
};

const missing = {
  gone: "It is no longer there. Click to untick it.",
  away: "It isn't on this device yet, and no member who has it is online.",
};

function passageRow({ tick, from, tokens }: Passage): Row {
  const parts = from.split(" > ");
  const title = parts.pop()!;
  return { key: tickKey(tick), depth: 0, title, from: parts.join(" > "), mark: "on", tick, tokens, channel: tick.channel, item: tick.item };
}

// `model`: whether the suggestions' model is reading what is ticked or holds it; null when that isn't known.
export default function DocsPanel(props: { ctx: ChannelContext; place: string; docs: LinkedDocs; model: "reading" | "ready" | null }) {
  const { ctx, docs, place } = props;
  const choice = () => docsChoice(place);
  const [tickedOnly, setTickedOnly] = createSignal(false);

  // What the suggestions' model has room for, asked again each time the view shows, when another one may answer, and when
  // it reads: its source may have been away before.
  const [room, setRoom] = createSignal<number | null>(null);
  createEffect(on(() => [ctx.active() && suggestionsOn(), suggestionChoice(ctx.workspace.id), props.model] as const, ([shown]) => {
    if (!shown) return void setRoom(null);
    let current = true;
    onCleanup(() => (current = false));
    void docsRoom(ctx.workspace.id).then((found) => current && setRoom(found));
  }));
  const limit = () => choice().limit ?? room();
  const sent = createMemo(() => new Set(fitting(docs.passages(), limit() ?? Infinity).map(({ tick }) => tickKey(tick))));
  const left = createMemo(() => docs.passages().filter(({ missing: gone, tick }) => !gone && !sent().has(tickKey(tick))));
  const byTick = createMemo(() => new Map(docs.passages().map((passage) => [tickKey(passage.tick), passage])));
  const warning = (row: Row) => {
    const passage = row.tick && byTick().get(tickKey(row.tick));
    if (!passage) return null;
    return passage.missing ? missing[passage.missing] : sent().has(tickKey(row.tick!)) ? null : "It doesn't fit any more, so it isn't sent.";
  };

  const rows = createMemo<Row[]>(() => (tickedOnly() ? docs.passages().map(passageRow) : docsRows({
    channels: docs.linked(), listed: docs.listed, sections: docs.sections, unfolded: docs.unfolded, ticks: choice().ticks, query: docs.query(),
  })));
  const list = createProgressive(rows, { from: "start", first: 60, limit: 300, key: () => `${tickedOnly()}${docs.query()}` });
  const stop = createTreeStop(() => rows().filter((row) => row.channel !== undefined).map((row) => row.key), () => null);
  let tree!: HTMLDivElement;
  let end!: HTMLDivElement;
  keepRowFocused(rows, () => tree);
  onMount(() => onCleanup(watchNear(end, tree, () => list.more()).stop));

  const press = ({ key, tick }: Row) => {
    if (!tick) return docs.fold(key);
    const sections = docs.sections(tick.channel, tick.item);
    changeDocs(place, { ticks: pressed(choice().ticks, tick, Array.isArray(sections) ? sections : []) });
  };
  const clear = () => {
    const { ticks } = choice();
    changeDocs(place, { ticks: [] });
    showToast(`Unticked ${plural(ticks.length, "passage")}.`, { ms: 8000, action: { label: "Undo", run: () => changeDocs(place, { ticks }) } });
  };

  const connections = (event: MouseEvent) => {
    const on = new Set(choice().channels);
    ctx.openContextMenu(event, docs.available().map((channel) => ({
      label: channel.category ? `${channel.category} / ${channel.name}` : channel.name, icon: on.has(channel.id) ? "check" : channel.icon,
      action: () => docs.connect(channel.id, !on.has(channel.id)),
    })));
  };
  const menu = (event: MouseEvent, row: Row) => {
    event.preventDefault();
    const { channel, item } = row;
    const name = docs.linked().find((each) => each.id === channel)?.name;
    if (channel === undefined || !name) return;
    ctx.openContextMenu(event, (item === undefined
      ? [{ label: "Disconnect", icon: "close", action: () => docs.connect(channel, false) }]
      : [{ label: `Show in ${name}`, icon: "forward", action: () => ctx.references!.open(channel, item) }]) as MenuEntry[]);
  };

  const total = () => totalTokens(docs.passages());
  const amount = () => {
    if (!choice().ticks.length) return "Nothing ticked";
    const most = limit();
    return `${total().toLocaleString()}${most === null ? "" : ` of ${most.toLocaleString()}`} tokens`;
  };
  const notes = createMemo(() => {
    const { ticks, paused, limit: own } = choice();
    if (!ticks.length) return [];
    const gone = docs.passages().filter((passage) => passage.missing === "gone").length;
    const away = docs.passages().filter((passage) => passage.missing === "away").length;
    const most = room();
    return [
      paused && "Paused: none of it is sent.",
      !paused && own !== null && most !== null && own > most && `More than the model has room for (about ${most.toLocaleString()}), so it may refuse requests.`,
      !paused && left().length > 0 && `${plural(left().length, "passage")} left out: no room.`,
      gone > 0 && `${plural(gone, "passage")} no longer there.`,
      away > 0 && `${plural(away, "passage")} not on this device yet.`,
      !paused && !suggestionsOn() && "Code suggestions are off, so only agents in the terminal get it.",
    ].filter((note): note is string => !!note);
  });

  return (
    <section class="code-docs" aria-label="Docs for the AI" style={{ height: docsHeight() === null ? undefined : `${docsHeight()}px` }}>
      <ResizeHandle edge="top" label="Resize the docs" setWidth={setDocsHeight} save={saveDocsHeight} />
      <div class="code-explorer-head">
        <span title="Documentation that goes to the AI with your code">Docs</span>
        <Show when={props.model}>{(model) =>
          <span class="code-docs-model mw-fade-in" role="status" title={modelHints[model()]}>
            <Show when={model() === "ready"} fallback={<><span class="mw-spinner" aria-hidden="true" />Reading</>}><Icon name="check" size={14} />Ready</Show>
          </span>}
        </Show>
        <button class="icon-button" classList={{ on: tickedOnly() }} title="Show only what is ticked" aria-label="Show only what is ticked" aria-pressed={tickedOnly()}
          onClick={() => setTickedOnly(!tickedOnly())}><Icon name="filter" /></button>
        <button class="icon-button" title="Connect a Write channel" aria-label="Connect a Write channel" disabled={!docs.available().length} onClick={connections}><Icon name="link" /></button>
      </div>
      <Show when={docs.linked().length && !tickedOnly()}>
        <SearchField class="code-docs-search" value={docs.query()} onInput={docs.setQuery} placeholder="Find a page" label="Find a page" />
      </Show>
      <div ref={tree} class="code-tree mw-scroll-fade" role="tree" aria-label="Documentation" aria-multiselectable="true">
        <Index each={list.shown()} fallback={
          <p class="code-hint">{tickedOnly() ? "Nothing ticked yet." : docs.available().length ? "Connect a Write channel to tick its pages and saved sites for the AI."
            : "This workspace has no Write channel to connect yet."}</p>
        }>{(row) => <TreeRow row={row()} />}</Index>
        <div ref={end} />
      </div>
      <Show when={docs.linked().length || choice().ticks.length}>
        <footer class="code-docs-foot">
          <div class="code-docs-line">
            <span class="code-docs-total" classList={{ over: left().length > 0 }}>{amount()}</span>
            <button class="mw-link-button" disabled={!choice().ticks.length} onClick={clear}>Clear</button>
          </div>
          <div class="code-docs-line">
            <NumberField label="Limit" suffix="tokens" placeholder="Automatic" min={1} step={100} decimals={0} value={choice().limit}
              title="Tokens sent at most. Empty: as many as the suggestions' model has room for, and everything for agents."
              onCommit={(value) => changeDocs(place, { limit: value })} onClear={() => changeDocs(place, { limit: null })} />
            <Switch checked={!choice().paused} onChange={(on) => changeDocs(place, { paused: !on })} title={choice().paused ? "Send the ticked docs again" : "Pause: send none of it for now"} />
          </div>
          <For each={notes()}>{(note) => <p class="code-docs-note mw-fade-in">{note}</p>}</For>
        </footer>
      </Show>
    </section>
  );

  function TreeRow(at: { row: Row }) {
    const row = () => at.row;
    const about = () => [row().from ? `${row().from} > ${row().title}` : row().title, row().tokens !== undefined && `About ${row().tokens!.toLocaleString()} tokens`, warning(row())];
    return (
      <Show when={row().channel !== undefined} fallback={
        <div class="code-tree-item code-tree-loading" style={{ "--depth": row().depth }}>
          <span class="code-tree-spacer" />
          <Show when={row().loading} fallback={<span class="code-docs-remark">{row().title}</span>}><Skeleton kind="line" /></Show>
        </div>
      }>
        <div class="code-tree-item code-docs-row" classList={{ heading: !row().icon }} role="treeitem" aria-level={row().depth + 1} aria-expanded={row().open}
          aria-checked={row().mark && checked[row().mark!]} tabIndex={stop.tabIndex(row().key)} ref={treeRow} onFocus={() => stop.focused(row().key)}
          style={{ "--depth": row().depth }} title={about().filter(Boolean).join("\n")} onClick={() => press(row())} onContextMenu={(event) => menu(event, row())}
          onKeyDown={(event) => treeKeys({ activate: () => press(row()), toggle: () => docs.fold(row().key), jumps: true })(event)}>
          <Show when={row().open !== undefined} fallback={<Show when={!tickedOnly()}><span class="code-tree-spacer" /></Show>}>
            <button class="mw-tree-toggle code-chevron" classList={{ open: row().open }} tabIndex={-1} aria-label={row().open ? "Collapse" : "Expand"}
              onClick={(event) => {
                event.stopPropagation();
                docs.fold(row().key);
              }}><Icon name="collapsed" size={12} /></button>
          </Show>
          {/* The row takes the click and the keys, and says whether it is ticked. */}
          <Show when={row().mark}>
            <input /* lint-allow: half ticked for a partly ticked page */ type="checkbox" inert checked={row().mark === "on"}
              ref={(box) => createEffect(() => (box.indeterminate = row().mark === "some"))} />
          </Show>
          <Show when={row().icon}>{(icon) => <Icon name={icon()} size={14} />}</Show>
          <span class="code-tree-name">{row().title}<Show when={row().from}>{(from) => <small>{from()}</small>}</Show></span>
          <Show when={warning(row())}><span class="code-docs-warning"><Icon name="warning" size={14} /></span></Show>
          <Show when={row().tokens !== undefined}><span class="code-docs-size">{short(row().tokens!)}</span></Show>
        </div>
      </Show>
    );
  }
}
