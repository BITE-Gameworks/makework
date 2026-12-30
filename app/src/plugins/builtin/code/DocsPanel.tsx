// The Docs panel below a code channel's files: pages and headings of linked channels to tick for the AI, the topics it finds
// docs for by itself when it may (autoDocs.ts), and how much it gets. What is ticked is worked out in docsPassages.ts.
import { For, Index, Show, createEffect, createMemo, createSignal, mapArray, on, onCleanup, onMount } from "solid-js";
import { linkMenu } from "../../../core/links";
import { showToast } from "../../../core/notices";
import { plural } from "../../../core/plural";
import { formatBytes } from "../../../core/time";
import { Icon } from "../../../theme/icons";
import ModeSwitch, { type ModeOption } from "../../../ui/ModeSwitch";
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
import type { AutoDocs } from "./autoDocs";
import { bufferSize, clearBuffer, type BufferSize } from "./docsBuffer";
import { changeDocs, docsChoice, leaveOut, pressed, type DocsChoice } from "./docsChoice";
import { fitting, totalTokens, type Passage } from "./docsPassages";
import { docsRows, noChannel, passageRow, remark, topicKey, topicRows, type DocsRow } from "./docsRows";
import { sameList, type LinkedDocs } from "./linkedDocs";
import { docsHeight, saveDocsHeight, setDocsHeight } from "./panels";
import { suggestionsOn } from "./settings";
import "./DocsPanel.css";

const modes: ModeOption<DocsChoice["mode"]>[] = [
  { value: "manual", label: "Manual", icon: "check", title: "What you tick goes to the AI" },
  { value: "auto", label: "Auto", icon: "ai-generate", title: "The AI finds what fits the line you are on. Ticked pages go first." },
];
const foundKey = "found";

const checked = { on: true, some: "mixed", off: false } as const;
const short = (tokens: number) => (tokens < 1000 ? String(tokens) : `${(tokens / 1000).toFixed(tokens < 10_000 ? 1 : 0)}k`);

const modelHints = {
  reading: readingText,
  ready: "The model has read the docs, so suggestions come sooner.",
};

const missing = {
  gone: "It is no longer there. Click to untick it.",
  away: "It isn't on this device yet, and no member who has it is online.",
};

const progress = { reading: "Reading", searching: "Searching", checking: "Checking" };
const progressHints = {
  reading: "Reads the connected channels, to know what is in them",
  searching: "Searches the web for what the connected channels don't cover",
  checking: "The model checks which passages help with a topic",
};

// `model`: whether the suggestions' model is reading the docs or holds them; null when that isn't known.
export default function DocsPanel(props: { ctx: ChannelContext; place: string; docs: LinkedDocs; auto: AutoDocs; model: "reading" | "ready" | null }) {
  const { ctx, docs, auto, place } = props;
  const choice = () => docsChoice(place);
  const isAuto = () => choice().mode === "auto";
  const [tickedOnly, setTickedOnly] = createSignal(false);
  const filterLabel = () => (isAuto() ? "Show only what is sent" : "Show only what is ticked");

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
  // What goes along. In Auto only what fits the line, for which ticked pages go first.
  const passages = createMemo(() => (isAuto() ? auto.sent().map(({ passage }) => passage) : docs.passages()));
  const sent = createMemo(() => new Set(fitting(passages(), limit() ?? Infinity).map(({ key }) => key)));
  const left = createMemo(() => passages().filter(({ missing: gone, key }) => !gone && !sent().has(key)));
  const ticked = createMemo(() => new Map(docs.passages().map((passage) => [passage.key, passage])));
  const warning = ({ key }: DocsRow) => {
    const passage = ticked().get(key);
    if (!passage) return null;
    return passage.missing ? missing[passage.missing] : isAuto() || sent().has(key) ? null : "It doesn't fit any more, so it isn't sent.";
  };

  const [foundOpen, setFoundOpen] = createSignal(true);
  const openTopics = createMemo(() => (isAuto() && foundOpen() ? auto.topics().map(({ key }) => key).filter((topic) => docs.unfolded(topicKey(topic))) : []), [], { equals: sameList });
  const onTopics = createMemo(mapArray(openTopics, (topic) => {
    const [found, setFound] = createSignal<readonly Passage[]>();
    createEffect(on(auto.shelves, () => void auto.passagesOf(topic).then(setFound)));
    return { topic, found };
  }));
  const passagesOn = (topic: string) => onTopics().find((one) => one.topic === topic)?.found()?.filter((passage) => auto.helps(topic, passage));
  // In place of topics, or after them.
  const foundRemark = () => {
    if (!suggestionsOn()) return "Code suggestions are off. Agents in the terminal search by themselves.";
    if (choice().paused) return "Paused.";
    if (!docs.linked().length && !choice().web) return "Connect a Write channel with documentation, or turn on the web search.";
    return auto.topics().length ? null : "Topics come up here as you write.";
  };
  const foundRows = createMemo<DocsRow[]>(() => {
    const said = foundRemark();
    return [{ key: foundKey, depth: 0, title: "Found by the AI", icon: "ai-generate", open: foundOpen(), channel: noChannel }, ...(foundOpen() ? [
      ...topicRows({ topics: auto.topics(), passages: passagesOn, sent: auto.sent(), unfolded: docs.unfolded, leftOut: choice().leftOut }, 1),
      ...(said ? [remark(foundKey, 1, said)] : []),
    ] : [])];
  });
  const rows = createMemo<DocsRow[]>(() => (tickedOnly() ? passages().map((passage) => passageRow(passage, 0, true)) : [
    ...(isAuto() && !docs.query().trim() ? foundRows() : []),
    ...docsRows({ channels: docs.linked(), listed: docs.listed, sections: docs.sections, unfolded: docs.unfolded, ticks: choice().ticks, query: docs.query() }),
  ]));
  const list = createProgressive(rows, { from: "start", first: 60, limit: 300, key: () => `${tickedOnly()}${docs.query()}` });
  const stop = createTreeStop(() => rows().filter((row) => row.channel !== undefined).map((row) => row.key), () => null);
  let tree!: HTMLDivElement;
  let end!: HTMLDivElement;
  keepRowFocused(rows, () => tree);
  onMount(() => onCleanup(watchNear(end, tree, () => list.more()).stop));

  const fold = (key: string) => void (key === foundKey ? setFoundOpen(!foundOpen()) : docs.fold(key));
  const press = ({ key, tick, found, mark }: DocsRow) => {
    if (found) return leaveOut(place, found.key, mark === "on");
    if (!tick) return fold(key);
    const sections = docs.sections(tick.channel, tick.item);
    changeDocs(place, { ticks: pressed(choice().ticks, tick, Array.isArray(sections) ? sections : []) });
  };
  const undoable = (text: string, run: () => void) => showToast(text, { ms: 8000, action: { label: "Undo", run } });
  const untickAll = () => {
    const { ticks } = choice();
    changeDocs(place, { ticks: [] });
    undoable(`Unticked ${plural(ticks.length, "passage")}.`, () => changeDocs(place, { ticks }));
  };
  const forgetAll = () => undoable(`Forgot ${plural(auto.topics().length, "topic")}.`, auto.forget());

  const connections = (event: MouseEvent) => {
    const on = new Set(choice().channels);
    ctx.openContextMenu(event, docs.available().map((channel) => ({
      label: channel.category ? `${channel.category} / ${channel.name}` : channel.name, icon: on.has(channel.id) ? "check" : channel.icon,
      action: () => docs.connect(channel.id, !on.has(channel.id)),
    })));
  };
  const menu = (event: MouseEvent, row: DocsRow) => {
    event.preventDefault();
    const { channel, item, found, topic, title } = row;
    if (topic) return ctx.openContextMenu(event, [{ label: "Forget", icon: "delete", action: () => undoable(`Forgot ${title}.`, auto.forget(topic)) }]);
    if (found?.web && !found.at) return ctx.openContextMenu(event, linkMenu(found.web));
    const name = docs.linked().find((each) => each.id === channel)?.name;
    if (channel === undefined || !name) return;
    ctx.openContextMenu(event, (item === undefined
      ? [{ label: "Disconnect", icon: "close", action: () => docs.connect(channel, false) }]
      : [{ label: `Show in ${name}`, icon: "forward", action: () => ctx.references!.open(channel, item) }]) as MenuEntry[]);
  };

  const working = () => {
    const at = auto.state();
    return at === "idle" ? null : at;
  };
  // Counted again when a search is over.
  const [buffer, setBuffer] = createSignal<BufferSize | null>(null);
  const countBuffer = () => void bufferSize().then(setBuffer);
  createEffect(on(() => isAuto() && auto.state() === "idle", (shown) => shown && countBuffer()));
  const emptyBuffer = () => void clearBuffer().then(countBuffer);

  const amount = () => {
    const tokens = totalTokens(passages()).toLocaleString(), most = limit();
    if (isAuto()) return passages().length ? `${tokens} tokens` : "Nothing fits";
    return passages().length ? `${tokens}${most === null ? "" : ` of ${most.toLocaleString()}`} tokens` : "Nothing ticked";
  };
  const notes = createMemo(() => {
    const { paused, limit: own } = choice();
    if (isAuto()) return paused ? ["Paused: none of it is sent."] : [choice().web && auto.problem()].filter((note) => !!note);
    if (!passages().length) return [];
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
        <button class="icon-button" classList={{ on: tickedOnly() }} title={filterLabel()} aria-label={filterLabel()} aria-pressed={tickedOnly()}
          onClick={() => setTickedOnly(!tickedOnly())}><Icon name="filter" /></button>
        <button class="icon-button" title="Connect a Write channel" aria-label="Connect a Write channel" disabled={!docs.available().length} onClick={connections}><Icon name="link" /></button>
      </div>
      <div class="code-docs-mode">
        <ModeSwitch label="Who picks the docs" value={choice().mode} options={modes} onChange={(mode) => changeDocs(place, { mode })} />
        <Show when={isAuto()}>
          <Switch label="Search the web" checked={choice().web} onChange={(web) => changeDocs(place, { web })}
            title={choice().web ? "Your web search is asked for what the connected channels don't cover" : "Off: only the connected channels are searched"} />
        </Show>
      </div>
      <Show when={docs.linked().length && !tickedOnly()}>
        <SearchField class="code-docs-search" value={docs.query()} onInput={docs.setQuery} placeholder="Find a page" label="Find a page" />
      </Show>
      <div ref={tree} class="code-tree mw-scroll-fade" role="tree" aria-label="Documentation" aria-multiselectable="true">
        <Index each={list.shown()} fallback={
          <p class="code-hint">{tickedOnly() ? (isAuto() ? "Nothing fits the line you are on." : "Nothing ticked yet.") : docs.available().length ? "Connect a Write channel to tick its pages and saved sites for the AI."
            : "This workspace has no Write channel to connect yet."}</p>
        }>{(row) => <TreeRow row={row()} />}</Index>
        <div ref={end} />
      </div>
      <Show when={isAuto() || docs.linked().length || choice().ticks.length}>
        <footer class="code-docs-foot">
          <div class="code-docs-line">
            <span class="code-docs-total" classList={{ over: left().length > 0 }} title={isAuto() ? "What goes along with the line you are on" : undefined}>{amount()}</span>
            <Show when={isAuto()} fallback={<button class="mw-link-button" disabled={!choice().ticks.length} onClick={untickAll}>Clear</button>}>
              <button class="mw-link-button" disabled={!auto.topics().length} title="Forget the topics that came up in this channel" onClick={forgetAll}>Forget topics</button>
            </Show>
          </div>
          <div class="code-docs-line">
            <NumberField label="Limit" suffix="tokens" placeholder="Automatic" min={1} step={100} decimals={0} value={choice().limit}
              title={isAuto() ? "Tokens sent at most. Empty: 400, and up to 800 for what comes up often." : "Tokens sent at most. Empty: as many as the suggestions' model has room for, and everything for agents."}
              onCommit={(value) => changeDocs(place, { limit: value })} onClear={() => changeDocs(place, { limit: null })} />
            <Switch checked={!choice().paused} onChange={(on) => changeDocs(place, { paused: !on })} title={choice().paused ? "Send the docs again" : "Pause: send none of it for now"} />
          </div>
          <Show when={isAuto()}>
            <Show when={buffer()?.pages}>{(pages) =>
              <div class="code-docs-line mw-fade-in">
                <span title="Pages the AI read on the web, kept on this device. They also work offline.">{plural(pages(), "page")} kept ({formatBytes(buffer()!.bytes)})</span>
                <button class="mw-link-button" title="Delete the kept web pages" onClick={emptyBuffer}>Clear</button>
              </div>}
            </Show>
            <p class="code-docs-note">
              Steer it with a comment: <code>docs: solid createResource</code>.
              <Show when={choice().web}> Those words, and the names of public libraries the file imports, go to your web search.</Show>
            </p>
          </Show>
          <For each={notes()}>{(note) => <p class="code-docs-note mw-fade-in">{note}</p>}</For>
        </footer>
      </Show>
    </section>
  );

  function TreeRow(at: { row: DocsRow }) {
    const row = () => at.row;
    const about = () => [
      row().from ? `${row().from} > ${row().title}` : row().title, row().uses && `Came up ${plural(row().uses!, "time")} lately`,
      row().tokens !== undefined && `About ${row().tokens!.toLocaleString()} tokens`, row().sent && "Goes along with the line you are on", warning(row()),
    ];
    return (
      <Show when={row().channel !== undefined} fallback={
        <div class="code-tree-item code-tree-loading" classList={{ "code-docs-remark": !row().loading }} style={{ "--depth": row().depth }}>
          <span class="code-tree-spacer" />
          <Show when={row().loading} fallback={row().title}><Skeleton kind="line" /></Show>
        </div>
      }>
        <div class="code-tree-item code-docs-row" classList={{ heading: !row().icon }} role="treeitem" aria-level={row().depth + 1} aria-expanded={row().open}
          aria-checked={row().mark && checked[row().mark!]} tabIndex={stop.tabIndex(row().key)} ref={treeRow} onFocus={() => stop.focused(row().key)}
          style={{ "--depth": row().depth }} title={about().filter(Boolean).join("\n")} onClick={() => press(row())} onContextMenu={(event) => menu(event, row())}
          onKeyDown={(event) => treeKeys({ activate: () => press(row()), toggle: () => fold(row().key), jumps: true })(event)}>
          <Show when={row().open !== undefined} fallback={<Show when={!tickedOnly()}><span class="code-tree-spacer" /></Show>}>
            <button class="mw-tree-toggle code-chevron" classList={{ open: row().open }} tabIndex={-1} aria-label={row().open ? "Collapse" : "Expand"}
              onClick={(event) => {
                event.stopPropagation();
                fold(row().key);
              }}><Icon name="collapsed" size={12} /></button>
          </Show>
          {/* The row takes the click and the keys, and says whether it is ticked. */}
          <Show when={row().mark}>
            <input /* lint-allow: half ticked for a partly ticked page */ type="checkbox" inert checked={row().mark === "on"}
              ref={(box) => createEffect(() => (box.indeterminate = row().mark === "some"))} />
          </Show>
          <Show when={row().icon}>{(icon) => <Icon name={icon()} size={14} />}</Show>
          <span class="code-tree-name">{row().title}<Show when={row().from}>{(from) => <small>{from()}</small>}</Show></span>
          <Show when={row().key === foundKey && working()}>{(at) =>
            <span class="code-docs-model" role="status" title={progressHints[at()]}><span class="mw-spinner" aria-hidden="true" />{progress[at()]}</span>}
          </Show>
          <Show when={row().sent}><span class="code-docs-sent mw-fade-in"><Icon name="send" size={12} /></span></Show>
          <Show when={warning(row())}><span class="code-docs-warning"><Icon name="warning" size={14} /></span></Show>
          <Show when={row().tokens !== undefined}><span class="code-docs-size">{short(row().tokens!)}</span></Show>
          <Show when={row().uses}><span class="code-docs-size">{row().uses}×</span></Show>
        </div>
      </Show>
    );
  }
}
