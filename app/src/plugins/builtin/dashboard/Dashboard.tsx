import { For, Match, Show, Switch, createEffect, createMemo, createSignal, mapArray, on, onCleanup, onMount } from "solid-js";
import { Icon } from "../../../theme/icons";
import ConfirmPrompt from "../../../ui/ConfirmPrompt";
import ModeSwitch from "../../../ui/ModeSwitch";
import { holdToDrag } from "../../../ui/touchDrag";
import { createLive } from "../../live";
import { addStyle } from "../../packageKit";
import { solidMount } from "../../solid";
import type { ChannelContext, HomeCardContext } from "../../types";
import DashboardFilters, { filterCount } from "./Filters";
import { Connection } from "./Connection";
import { Chart, DataTable } from "./Chart";
import { SourceEditor, WidgetEditor } from "./Editors";
import {
  applyFilters, noFilters, movePosition, newSource, newWidget, sourceConfig, sourcesTable, widgetConfig, widgetsTable, type Source, type Widget,
} from "./model";
import { createReading, reason } from "./source";
import css from "./dashboard.css?inline";
import views from "../views.css?inline";

type Edit = { id?: number } & ({ kind: "source"; draft: Source } | { kind: "widget"; draft: Widget });
type Tile = { id: number; config: Widget; position: number };

function dashboardData(ctx: HomeCardContext | ChannelContext) {
  addStyle("makework-dashboard-style", views + css);
  const { api } = ctx;
  const where = { channel_id: ctx.channel.id };
  const sources = createLive(api, [], () => ctx.channel.id, async () =>
    (await api.read(sourcesTable, where)).map((row) => ({ id: row.id, uid: String(row.uid), source: sourceConfig(row.config) })));
  const widgets = createLive<Tile[]>(api, [], () => ctx.channel.id, async () =>
    (await api.read(widgetsTable, where)).map((row) => ({ id: row.id, config: widgetConfig(row.config), position: Number(row.position) }))
      .sort((a, b) => a.position - b.position || a.id - b.id));
  const [filters, setFilters] = createSignal(noFilters());
  const datasets = mapArray(() => sources.value, (entry) => {
    const [access, setAccess] = createSignal<{ key: string; token: string }>();
    const key = () => entry.source.kind === "Live JSON" ? JSON.stringify([entry.uid, entry.source.auth, entry.source.text]) : "";
    createEffect(on(key, () => setAccess(undefined), { defer: true }));
    const connected = () => access()?.key === key();
    const feed = createReading(ctx, () => entry.source, () => connected() && (access()?.token || true));
    const reading = createMemo(() => {
      const data = feed.data();
      if (!data) return;
      const rows = applyFilters(data.rows, filters());
      return rows === data.rows ? data : { ...data, rows, raw: rows, unfiltered: data.rows };
    });
    return {
      get id() { return entry.id; },
      get uid() { return entry.uid; },
      get source() { return entry.source; },
      feed, reading, connected,
      connection: () => <Show when={key()} keyed>{(_key) =>
        <Connection source={entry.source} connected={connected()} connect={(token) => setAccess({ key: key(), token })}
          disconnect={() => setAccess(undefined)} />
      }</Show>,
    };
  });
  return { sources, widgets, datasets, filters, setFilters, api, where };
}

export function metricsCard(context: HomeCardContext) {
  return solidMount(() => <Metrics context={context} />);
}

function Metrics(props: { context: HomeCardContext }) {
  const { sources, widgets, datasets, filters, setFilters } = dashboardData(props.context);
  const error = () => sources.error || widgets.error;
  return <div class="dashboard db-preview">
    <Switch>
      <Match when={error()}><p class="view-error">{reason(error())}</p></Match>
      <Match when={!sources.loaded || !widgets.loaded}><p class="view-note">Loading metrics…</p></Match>
      <Match when={!widgets.value.length}>
        <div class="db-empty">
          <span class="muted">No widgets on this dashboard yet.</span>
          <button class="mw-button mw-box" onClick={props.context.open}>Open dashboard</button>
        </div>
      </Match>
      <Match when={true}>
        <DashboardFilters datasets={datasets()} filters={filters()} change={setFilters} />
        <div class="db-grid">
          <For each={widgets.value}>{(tile) => {
            const w = () => tile.config;
            const dataset = createMemo(() => datasets().find((d) => d.uid === w().source));
            const feed = () => dataset()?.feed;
            return <section class="db-tile mw-box mw-fade-in"
              style={{ "--column": w().start || "auto", "--width": w().width, "--height": w().height }}>
              <div class="db-name">
                <strong title={w().title}>{w().title}</strong>
                <small>{dataset()?.source.name || "Missing source"} · {w().view}</small>
              </div>
              <Show when={dataset()?.source.kind === "Live JSON"}>
                {dataset()?.connection()}
              </Show>
              <Show when={feed()?.error()}><small class="view-error">{feed()?.error()}</small></Show>
              <Show when={feed()?.busy() && !feed()?.data()}><small>Loading…</small></Show>
              <Show when={dataset()?.reading()}>{(data) => <Chart data={data()} widget={w()} />}</Show>
            </section>;
          }}</For>
        </div>
      </Match>
    </Switch>
  </div>;
}

export default function Dashboard(props: { context: ChannelContext }) {
  const ctx = props.context;
  const { sources, widgets, datasets, filters, setFilters, api, where } = dashboardData(ctx);
  const [tab, setTab] = createSignal<"Sources" | "Metrics">();
  const page = () => tab() ?? (datasets().length ? "Metrics" : "Sources");
  const [edit, setEdit] = createSignal<Edit>();
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const [confirm, setConfirm] = createSignal<number>();
  const [preview, setPreview] = createSignal<number>();
  const [drag, setDrag] = createSignal<number>();
  const [over, setOver] = createSignal<number>();
  const [fullscreen, setFullscreen] = createSignal<number>();
  const [layout, setLayout] = createSignal(false);
  const [filtering, setFiltering] = createSignal(false);
  const close = () => { setEdit(undefined); setError(""); setConfirm(undefined); };
  const navigate = (next: "Sources" | "Metrics") => { close(); setTab(next); setFullscreen(undefined); };
  const addSource = () => setEdit({ kind: "source", draft: newSource() });
  const addWidget = (uid = datasets()[0]?.uid) => {
    if (!uid) { navigate("Sources"); addSource(); return; }
    const dataset = datasets().find((d) => d.uid === uid);
    const first = dataset?.feed.data()?.rows[0] ?? {};
    const column = ["status", "type", "date", "category", "sheet", "kind"].find((k) => Object.hasOwn(first, k)) ?? Object.keys(first)[0];
    setEdit({ kind: "widget", draft: { ...newWidget(), source: uid, group: column || "" } });
  };
  async function run(action: () => Promise<void>) {
    if (busy()) return;
    setBusy(true);
    setError("");
    try { await action(); }
    catch (e) { setError(reason(e)); }
    finally { setBusy(false); }
  }
  function save(item: Edit, value: Widget | Source) {
    void run(async () => {
      const config = JSON.stringify(value);
      if (new Blob([config]).size > 600000) throw new Error("Snapshot too large. Use a smaller dataset or a live feed.");
      if (item.id !== undefined) {
        const table = item.kind === "source" ? sourcesTable : widgetsTable;
        if (!await api.update(table, { config }, { id: item.id })) throw new Error("This item is no longer available.");
      } else if (item.kind === "source") {
        await api.insert(sourcesTable, { ...where, uid: crypto.randomUUID(), config });
      } else {
        await api.insert(widgetsTable, { ...where, config, position: (widgets.value.at(-1)?.position ?? 0) + 1 });
      }
      if (item.kind === "source") await sources.refresh();
      else await widgets.refresh();
      navigate(item.kind === "source" ? "Sources" : "Metrics");
    });
  }
  const remove = (table: string, id: number) => void run(async () => {
    await api.delete(table, { id });
    setConfirm(undefined);
    setFullscreen(undefined);
  });
  const move = (id: number, to: number) => {
    const from = widgets.value.findIndex((w) => w.id === id);
    if (from < 0 || from === to || to < 0 || to >= widgets.value.length) return;
    const position = movePosition(widgets.value, from, to);
    void run(async () => { await api.update(widgetsTable, { position }, { id }); });
  };
  function stopDrag() { setDrag(undefined); setOver(undefined); }
  function drop(target: number | undefined) {
    const id = drag();
    if (id !== undefined && target !== undefined) move(id, widgets.value.findIndex((w) => w.id === target));
    stopDrag();
  }
  const refresh = () => {
    void sources.refresh();
    void widgets.refresh();
    datasets().forEach((d) => d.feed.refresh());
  };
  const issue = () => error() || (sources.error || widgets.error ? reason(sources.error || widgets.error) : "");
  const showGrid = () => page() === "Metrics" && !!widgets.value.length;
  return <div class="view dashboard">
    <header class="view-header">
      <ModeSwitch label="Dashboard page" value={page()} onChange={navigate} options={[
        { value: "Metrics", label: "Metrics", icon: "metrics" },
        { value: "Sources", label: "Sources", icon: "channel-table" },
      ]} />
      <Show when={edit()}><strong>{edit()?.id ? "Edit" : "New"} {edit()?.kind}</strong></Show>
      <Show when={!edit()}>
        <div class="view-tools mw-box db-tools">
          <button class="icon-button" aria-label="Refresh data" title="Refresh data" onClick={refresh}><Icon name="refresh" /></button>
          <Show when={showGrid() && !fullscreen()}>
            <button class="icon-button" classList={{ on: filtering() || !!filterCount(filters()) }} aria-pressed={filtering()}
              title={filterCount(filters()) ? `Filters (${filterCount(filters())})` : "Filters"} aria-label="Filters"
              onClick={() => setFiltering(!filtering())}><Icon name="filter" /></button>
            <button class="icon-button" classList={{ on: layout() }} aria-pressed={layout()} title={layout() ? "Done arranging" : "Arrange widgets"}
              aria-label="Arrange widgets" onClick={() => setLayout(!layout())}><Icon name="paint-move" /></button>
          </Show>
          <button class="icon-button" title={page() === "Sources" || !datasets().length ? "Add source" : "Add widget"}
            aria-label={page() === "Sources" || !datasets().length ? "Add source" : "Add widget"}
            onClick={() => page() === "Sources" || !datasets().length ? addSource() : addWidget()}><Icon name="add" /></button>
        </div>
      </Show>
    </header>
    <Show when={issue()}><p role="alert" class="view-error">{issue()}</p></Show>
    <Show when={edit()} keyed fallback={
      <Switch>
        <Match when={!sources.loaded && !sources.error || !widgets.loaded && !widgets.error}><p class="view-note">Loading dashboard…</p></Match>
        <Match when={page() === "Sources"}>
          <div class="db-sources">
            <For each={datasets()} fallback={
              <div class="db-empty mw-fade-in">
                <Icon name="channel-table" size={36} />
                <h2>Where is your data?</h2>
                <p>Connect a channel, import a snapshot or follow a live feed. Then build widgets in Metrics.</p>
                <button class="mw-button primary mw-box" onClick={addSource}><Icon name="add" />Add first source</button>
              </div>
            }>{(d) => {
              const connected = () => d.source.kind !== "Live JSON" || d.connected();
              const uses = () => widgets.value.filter((w) => w.config.source === d.uid).length;
              return <section class="db-source mw-box mw-fade-in">
                <div class="db-strip">
                  <Icon name={d.source.kind === "Channel" ? "channel-table" : "view-list"} />
                  <div class="db-name"><strong>{d.source.name}</strong>
                    <small>{d.source.kind} · {uses()} {uses() === 1 ? "widget" : "widgets"}</small>
                  </div>
                  <Show when={d.feed.data()}>{(data) =>
                    <small>{data().rows.length} rows · {data().updated.toLocaleTimeString()}</small>
                  }</Show>
                  <div class="db-actions">
                    <button class="icon-button" title="Refresh" aria-label="Refresh" disabled={!connected() || d.feed.busy()} onClick={d.feed.refresh}><Icon name="refresh" /></button>
                    <button class="icon-button" title="Edit source" aria-label="Edit source" onClick={() => setEdit({ id: d.id, kind: "source", draft: { ...d.source } })}><Icon name="rename" /></button>
                    <button class="icon-button" title={uses() ? "Remove or change dependent widgets first" : "Remove source"} aria-label="Remove source"
                      disabled={!!uses()} onClick={() => setConfirm(d.id)}><Icon name="delete" /></button>
                  </div>
                </div>
                <Show when={d.source.kind === "Live JSON"}>{d.connection()}</Show>
                <Show when={d.feed.error()}><span class="view-error">{d.feed.error()}</span></Show>
                <Show when={d.feed.busy()}><small>Reading data…</small></Show>
                <Show when={d.feed.data()}>{(data) => <>
                  <div class="db-actions">
                    <button class="mw-button mw-box" onClick={() => setPreview(preview() === d.id ? undefined : d.id)}>
                      {preview() === d.id ? "Hide rows" : "Preview rows"}
                    </button>
                    <button class="mw-button mw-box" onClick={() => addWidget(d.uid)}><Icon name="add" size={16} />Add widget</button>
                  </div>
                  <Show when={preview() === d.id}><DataTable rows={data().rows} /></Show>
                </>}</Show>
                <ConfirmPrompt open={confirm() === d.id && !uses()} question={"Remove " + d.source.name + "?"} confirmLabel="Remove"
                  onCancel={() => setConfirm(undefined)} onConfirm={() => remove(sourcesTable, d.id)} />
              </section>;
            }}</For>
          </div>
        </Match>
        <Match when={!widgets.value.length}>
          <div class="db-empty mw-fade-in"><Icon name="layout-grid" size={36} /><h2>Build your first view</h2>
            <p>Start with a number, chart, table or raw JSON. Arrange widgets on a shared 12-column grid.</p>
            <button class="mw-button primary mw-box" onClick={() => addWidget()}>{datasets().length ? "Add widget" : "Add source"}</button>
          </div>
        </Match>
        <Match when={true}>
          <DashboardFilters datasets={datasets()} filters={filters()} change={setFilters} expanded={filtering()} />
          <Show when={layout()}><small class="db-hint">Drag by the grip or use the arrows to reorder. Edit a widget to set its size and starting column.</small></Show>
          <div class="db-grid" classList={{ focused: widgets.value.some((w) => w.id === fullscreen()) }}>
            <For each={widgets.value}>{(tile, index) => {
              const w = () => tile.config;
              const dataset = createMemo(() => datasets().find((d) => d.uid === w().source));
              const feed = () => dataset()?.feed;
              const target = (x: number, y: number) => Number(document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-tile]")?.dataset.tile);
              let grip!: HTMLButtonElement;
              onMount(() => onCleanup(holdToDrag(grip, {
                start: () => setDrag(tile.id), move: (x, y) => setOver(target(x, y)), drop: (x, y) => drop(target(x, y)), cancel: stopDrag,
              })));
              return <section class="db-tile mw-box mw-fade-in" data-tile={tile.id}
                classList={{ target: over() === tile.id, large: fullscreen() === tile.id }}
                style={{ "--column": w().start || "auto", "--width": w().width, "--height": w().height }}
                onDragOver={(e) => { if (drag()) { e.preventDefault(); setOver(tile.id); } }}
                onDrop={(e) => { if (drag()) { e.preventDefault(); drop(tile.id); } }}>
                <div class="db-strip">
                  <div class="db-name"><strong title={w().title}>{w().title}</strong>
                    <small>{dataset()?.source.name || "Missing source"} · {w().view}</small></div>
                  <div class="db-actions">
                    <button hidden={!layout()} ref={grip} class="icon-button db-grip" draggable title="Drag to reorder" aria-label="Drag to reorder"
                      onDragStart={(e) => { setDrag(tile.id); e.dataTransfer?.setData("text/plain", w().title); }} onDragEnd={stopDrag}><Icon name="grip" /></button>
                    <Show when={layout()} fallback={
                      <button class="icon-button" title={fullscreen() === tile.id ? "Restore grid" : "Expand"} aria-label="Toggle expanded view"
                        onClick={() => setFullscreen(fullscreen() === tile.id ? undefined : tile.id)}>
                        <Icon name={fullscreen() === tile.id ? "layout-grid" : "normalize-width"} />
                      </button>
                    }>
                      <button class="icon-button" title="Move earlier" aria-label="Move earlier" disabled={index() === 0} onClick={() => move(tile.id, index() - 1)}><Icon name="back" /></button>
                      <button class="icon-button" title="Move later" aria-label="Move later" disabled={index() === widgets.value.length - 1} onClick={() => move(tile.id, index() + 1)}><Icon name="forward" /></button>
                      <button class="icon-button" title="Remove widget" aria-label="Remove widget" onClick={() => setConfirm(tile.id)}><Icon name="delete" /></button>
                    </Show>
                    <button class="icon-button" title="Edit widget" aria-label="Edit widget"
                      onClick={() => setEdit({ id: tile.id, kind: "widget", draft: { ...w() } })}><Icon name="rename" /></button>
                  </div>
                </div>
                <ConfirmPrompt open={confirm() === tile.id} question="Remove this widget?" confirmLabel="Remove"
                  onCancel={() => setConfirm(undefined)} onConfirm={() => remove(widgetsTable, tile.id)} />
                <Show when={feed()?.error()}><small class="view-error">{feed()?.error()} {feed()?.data() && "Showing the last result."}</small></Show>
                <Show when={dataset()?.reading()} fallback={
                  <Show when={!feed()?.busy()} fallback={<small>Loading data…</small>}>
                    <button class="mw-button mw-box" onClick={() => navigate("Sources")}>Check source</button>
                  </Show>
                }>{(data) => <Chart data={data()} widget={w()} />}</Show>
              </section>;
            }}</For>
          </div>
        </Match>
      </Switch>
    }>
      {(item) => item.kind === "source"
        ? <SourceEditor draft={item.draft} ctx={ctx} busy={busy()} close={close} save={(value) => save(item, value)} />
        : <WidgetEditor draft={item.draft} datasets={datasets()} busy={busy()} close={close} save={(value) => save(item, value)} />}
    </Show>
  </div>;
}
