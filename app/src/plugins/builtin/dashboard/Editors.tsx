import { For, Show, createMemo, createResource, createSignal } from "solid-js";
import { Checkbox } from "../../../ui/Checkbox";
import { createStore } from "solid-js/store";
import { Icon } from "../../../theme/icons";
import Select from "../../../ui/Select";
import type { ChannelContext } from "../../types";
import { Chart, DataTable } from "./Chart";
import {
  byFields, cell, multiViews, colors, display, feedUrl, fieldLabel, fields, measures, newWidget, numeric, records, selectPath, snapshot, sourceKinds, views,
  type Source, type Widget,
} from "./model";
import { reason, type Feed } from "./source";

export interface Dataset { uid: string; source: Source; feed: Feed }
interface Edit<T> {
  draft: T;
  busy: boolean;
  close: () => void;
  save: (value: T) => void;
}

const options = <T extends string | number>(values: readonly T[]) => values.map((value) => ({ value, label: String(value) }));
const fieldOptions = (keys: string[]) => keys.map((value) => ({ value, label: fieldLabel(value) }));
const names = (keys: string[], empty: string) => [{ value: "", label: empty }, ...fieldOptions(keys)];

export function SourceEditor(props: Edit<Source> & { ctx: ChannelContext }) {
  const [s, set] = createStore({ ...props.draft });
  const [fileError, setFileError] = createSignal("");
  const channels = createMemo(() => props.ctx.datasets?.list() ?? []);
  const [credentialNames] = createResource(() => props.ctx.credentials?.names().catch(() => []));
  const selected = () => channels().find((d) => d.channelId === s.channelId && d.key === s.key);
  const [channelData] = createResource(() => s.kind === "Channel" && selected(), async (choice) => {
    try { return { rows: await props.ctx.datasets!.read(choice.channelId, choice.key) }; }
    catch (e) { return { error: reason(e) }; }
  });
  const sample = createMemo<{ rows?: ReturnType<typeof records>; error?: string; url?: string }>(() => {
    try {
      if (s.kind === "Channel") return !selected() ? { error: "Choose a channel dataset." } :
        channelData.loading ? { error: "Reading rows…" } : channelData() ?? {};
      if (s.kind === "Live JSON") {
        if (!s.text) return { error: "Enter an HTTPS address." };
        return { url: feedUrl(s.text) };
      }
      if (!s.text.trim()) return { error: "Paste data or choose a file." };
      const rows = records(selectPath(snapshot(s), s.path));
      return { rows };
    } catch (e) { return { error: reason(e) }; }
  });
  let file!: HTMLInputElement;
  async function read(input: File) {
    setFileError("");
    try {
      if (input.size > 512000) throw new Error("For snapshots over 500 KB, use a live JSON feed.");
      const text = await input.text();
      set({ text, kind: /\.csv$/i.test(input.name) ? "CSV" : "JSON", path: "",
        name: s.name || input.name.replace(/\.[^.]+$/, "") });
    } catch (e) { setFileError(reason(e)); }
  }
  const save = () => {
    if (sample().error || !s.name.trim()) return;
    props.save({ ...s, name: s.name.trim(), text: s.kind === "Channel" ? "" : sample().url ?? s.text,
      path: s.kind === "CSV" || s.kind === "Channel" ? "" : s.path.trim() });
  };
  return <div class="db-editor">
    <div class="db-fields">
      <label>Source name<input class="mw-input mw-box" value={s.name} placeholder="e.g. Weekly test runs"
        onInput={(e) => set("name", e.currentTarget.value)} /></label>
      <label>Source type<Select label="Source type" options={options(sourceKinds)} value={s.kind}
        onChange={(kind) => { set({ kind, text: "", path: "" }); setFileError(""); }} /></label>
      <Show when={s.kind === "Channel"}>
        <label>Channel data<Select label="Channel data" search options={channels().map((d) => ({
          value: d.channelId + "/" + d.key, label: d.label,
        }))} value={s.channelId + "/" + s.key} placeholder="Choose a dataset" onChange={(value) => {
          const choice = channels().find((d) => d.channelId + "/" + d.key === value);
          if (choice) set({ channelId: choice.channelId, key: choice.key, name: s.name || choice.label });
        }} /></label>
        <small>{channels().length ? "Updates as the channel changes. Each viewer needs access to that channel." :
          "No connected datasets here. Add a Tasks or Version control channel, or import a snapshot."}</small>
      </Show>
      <Show when={s.kind === "Live JSON"}>
        <label>HTTPS address<input class="mw-input mw-box" type="url" placeholder="https://…" value={s.text}
          onInput={(e) => set("text", e.currentTarget.value)} /></label>
        <label>Authentication<Select label="Authentication" value={s.auth} options={options(["None", "Bearer", "X-API-Key"] as const)}
          onChange={(auth) => set("auth", auth)} /></label>
        <Show when={s.auth !== "None" && props.ctx.credentials}>
          <label>Credential<Select label="Credential" value={s.credential} onChange={(credential) => set("credential", credential)}
            options={[{ value: "", label: "Ask when connecting" }, ...options(credentialNames() ?? [])]} /></label>
        </Show>
        <label>Refresh every<Select label="Refresh interval" value={s.seconds} onChange={(v) => set("seconds", v)}
          options={[30, 60, 300, 900, 3600].map((value) => ({ value, label: value < 60 ? "30 seconds" : value / 60 + " min" }))} /></label>
        <small>The address is shared. A workspace credential (Workspace settings &gt; Bots) connects members who hold it on their own; others see the last result they fetched. Without one, the token is asked for when connecting and stays in memory on this device. The endpoint must allow browser requests and the selected header.</small>
      </Show>
      <Show when={s.kind === "CSV" || s.kind === "JSON"}>
        <input hidden ref={file} type="file" accept=".csv,.json" onChange={(e) => {
          const chosen = e.currentTarget.files?.[0];
          if (chosen) void read(chosen);
          e.currentTarget.value = "";
        }} />
        <button class="mw-button mw-box" onClick={() => file.click()}><Icon name="upload" />Import JSON or CSV</button>
        <label>Shared snapshot<textarea class="mw-input mw-box" rows="9" spellcheck={false} value={s.text}
          placeholder={s.kind === "CSV" ? "date,passed,failed" : '[{"date":"Monday","passed":12,"failed":2}]'}
          onInput={(e) => { set("text", e.currentTarget.value); setFileError(""); }} /></label>
      </Show>
      <Show when={s.kind === "Live JSON" || s.kind === "JSON"}>
        <label>Path inside JSON<input class="mw-input mw-box" placeholder="Root, or e.g. data.results" value={s.path}
          onInput={(e) => set("path", e.currentTarget.value)} /></label>
      </Show>
      <small>{fileError() || sample().error}</small>
    </div>
    <div class="db-sample">
      <Show when={sample().rows} fallback={<div class="db-empty">
        <Icon name={s.kind === "Channel" ? "channel-table" : "layout-grid"} size={30} />
        <strong>{selected() && s.kind === "Channel" ? selected()?.label : s.name || "Source preview"}</strong>
        <small>{s.kind === "Live JSON" ? "Save and connect to preview the feed." :
          s.kind === "Channel" ? "Choose a channel dataset to preview its rows." : "Parsed rows will appear here."}</small>
      </div>}>{(rows) => <>
        <h3>Preview · {rows().length} rows</h3><DataTable rows={rows()} />
      </>}</Show>
    </div>
    <footer><button class="mw-button mw-box" onClick={props.close}>Cancel</button>
      <button class="mw-button primary mw-box" disabled={props.busy || !!fileError() || !!sample().error || !s.name.trim()} onClick={save}>Save source</button></footer>
  </div>;
}

export function WidgetEditor(props: Edit<Widget> & { datasets: Dataset[] }) {
  const [w, set] = createStore({ ...props.draft });
  const selected = () => props.datasets.find((d) => d.uid === w.source);
  const reading = () => selected()?.feed.data();
  const columns = createMemo(() => fields(reading()?.rows ?? []));
  const numbers = createMemo(() => columns().filter((k) => reading()?.rows.some((r) => Number.isFinite(numeric(cell(r, k))))));
  const grouping = () => ["status", "type", "category", "sheet", "kind", "author"].find((key) => columns().includes(key))
    ?? columns().find((key) => !numbers().includes(key));
  const dateField = () => columns().find((key) => /^(date|created|day|timestamp)$/i.test(key));
  const suggest = (view: Widget["view"], group = "", value = "") => set({
    ...newWidget(), title: w.title, source: w.source, width: w.width, height: w.height, start: w.start,
    view, group, value, measure: value ? "Sum" : "Count",
  });
  const chart = () => !["Table", "JSON"].includes(w.view);
  const multi = () => multiViews.includes(w.view);
  // Fields worth comparing with each other, not names or numbers of rows.
  const stats = createMemo(() => numbers().filter((key) => !/^(row|id|.*_id|index|position|date|year)$/i.test(key) && key !== grouping()));
  const units = ["FPS", "ms", "s", "MB", "GB", "%", "Fraction to %"];
  const additional = () => numbers().filter((v) => v !== w.value && !w.series.includes(v));
  const choices = createMemo(() => [...new Set(reading()?.rows.map((r) => display(cell(r, w.filter))) ?? [])]);
  const title = () => w.title.trim() || (chart() ? (w.measure === "Count" ? "Count" : (w.measure === "Percentile" ? "P" + w.percentile : w.measure) + " of " + fieldLabel(w.value))
    + (w.group && w.view !== "Number" ? " by " + fieldLabel(w.group) : "") : selected()?.source.name ?? w.view);
  const valid = () => !!selected() && (!chart() || w.measure === "Count" || !!w.value) && (w.view !== "Scatter" || !!w.group);
  return <div class="db-editor">
    <div class="db-fields">
      <label>Title<input class="mw-input mw-box" placeholder={title()} value={w.title} onInput={(e) => set("title", e.currentTarget.value)} /></label>
      <label>Data source<Select label="Data source" value={w.source}
        options={props.datasets.map((d) => ({ value: d.uid, label: d.source.name }))}
        onChange={(source) => set({ source, group: "", value: "", series: [], split: "", filter: "", match: "" })} /></label>
      <Show when={!props.draft.title && columns().length}>
        <div class="db-types" role="group" aria-label="Suggested widgets">
          <strong>Suggested</strong>
          <button class="mw-button mw-box" onClick={() => suggest("Number")}>Row count</button>
          <Show when={grouping()}>{(key) =>
            <button class="mw-button mw-box" onClick={() => suggest("Bar", key())}>Count by {fieldLabel(key())}</button>
          }</Show>
          <Show when={dateField()}>{(key) =>
            <button class="mw-button mw-box" onClick={() => suggest("Line", key())}>Trend by {fieldLabel(key())}</button>
          }</Show>
          <Show when={stats().length >= 3 && grouping()}>{(key) =>
            <button class="mw-button mw-box" title="A spider graph with an axis for each field" onClick={() => {
              suggest("Spider", key(), stats()[0]);
              set({ measure: "Average", series: stats().slice(1, 6), fieldAxes: true });
            }}>Compare each {fieldLabel(key())}</button>
          }</Show>
          <Show when={numbers().find((key) => key !== "row")}>{(key) =>
            <button class="mw-button mw-box" onClick={() => suggest("Number", "", key())}>Sum of {fieldLabel(key())}</button>
          }</Show>
        </div>
      </Show>
      <div class="db-types"><For each={views}>{(view) =>
        <button class="mw-button mw-box" aria-pressed={view === w.view} onClick={() => set({
          view, measure: view === "Scatter" || view === "Stacked area" && w.measure === "Count" ? "Values" : view === "Number" && w.measure === "Values" ? "Sum" : w.measure,
          group: view === "Scatter" ? numbers()[0] || "" : w.group,
          value: view === "Scatter" ? numbers()[1] || numbers()[0] || "" : w.value || numbers()[0] || "",
          series: view === "Scatter" ? [] : w.series,
        })}>{view}</button>
      }</For></div>
      <Show when={chart()}>
        <Show when={w.view !== "Number"}>
          <label>{w.view === "Scatter" ? "X field" : "Group or label by"}<Select label="Group or label by" value={w.group}
            options={w.view === "Scatter" ? fieldOptions(numbers()) : names(columns(), "Row number")} onChange={(v) => set("group", v)} /></label>
        </Show>
        <Show when={w.view !== "Scatter"}>
          <label>Measure<Select label="Measure" value={w.measure} options={options(measures.filter((m) => w.view !== "Number" || m !== "Values"))}
            onChange={(measure) => set({ measure, value: w.value || numbers()[0] || "" })} /></label>
        </Show>
        <Show when={w.measure === "Count" && w.group && w.view !== "Number" && w.view !== "Scatter"}>
          <Checkbox class="db-check" checked={w.showEmpty} onChange={(on) => set("showEmpty", on)} label="Show empty categories" />
        </Show>
        <Show when={w.measure === "Percentile"}>
          <label>Percentile<input class="mw-input mw-box" type="number" min="0" max="100" step="0.1" value={w.percentile}
            onChange={(e) => set("percentile", Math.max(0, Math.min(100, Number(e.currentTarget.value))))} /></label>
        </Show>
        <Show when={w.measure !== "Count"}>
          <label>Value field<Select label="Value field" value={w.value} placeholder="Select a numeric field" options={fieldOptions(numbers())}
            onChange={(value) => set({ value, series: w.series.filter((v) => v !== value) })} /></label>
        </Show>
        <Show when={multi()}>
          <Show when={w.view === "Spider" && w.measure !== "Count"}>
            <Checkbox class="db-check" checked={w.fieldAxes} onChange={(on) => set({ fieldAxes: on, ...(on && { split: "" }) })} label="An axis for each value field" />
          </Show>
          <Show when={!w.split && w.measure !== "Count"}>
            <For each={w.series}>{(field) =>
              <button class="mw-button mw-box" title="Remove series" onClick={() => set("series", w.series.filter((v) => v !== field))}>
                {fieldLabel(field)}<Icon name="close" size={14} />
              </button>
            }</For>
            <Show when={additional().length && w.series.length < 5}>
              <Select label="Add series" value={null} placeholder="Add numeric series" options={fieldOptions(additional())}
                onChange={(v) => set("series", [...w.series, v])} />
            </Show>
          </Show>
          <Show when={!byFields(w) && (!w.series.length || w.measure === "Count")}>
            <label>Split series by<Select label="Split series by" value={w.split} options={names(columns(), "None")}
              onChange={(split) => set({ split, series: [] })} /></label>
          </Show>
          <Show when={w.view === "Stacked area"}>
            <Checkbox class="db-check" checked={w.normalize} onChange={(on) => set("normalize", on)} label="Show shares of 100%" />
          </Show>
        </Show>
        <Show when={w.view !== "Stacked area" || !w.normalize}>
          <div class="db-layout">
            <label>Units<Select label="Units" value={w.unit} options={names(units, "None")} onChange={(v) => set("unit", v)} /></label>
            <label>Decimals<Select label="Decimals" value={w.decimals} options={[{ value: -1, label: "Auto" }, ...options([0, 1, 2, 3, 4, 5, 6])]}
              onChange={(v) => set("decimals", v)} /></label>
          </div>
        </Show>
        <Show when={w.view !== "Number" && w.view !== "Scatter"}>
          <label>Order<Select label="Order" value={w.sort} options={options(["Source order", "Highest first", "Lowest first", "Label"] as const)}
            onChange={(v) => set("sort", v)} /></label>
        </Show>
        <div class="db-colors"><For each={colors}>{(key) =>
          <button class="mw-box" title={key} aria-label={key} aria-pressed={w.color === key} style={{ background: "var(--mw-" + key + ")" }}
            onClick={() => set("color", key)} />
        }</For></div>
      </Show>
      <label>Filter rows<Select label="Filter rows" value={w.filter} options={names(columns(), "All rows")}
        onChange={(filter) => { set("filter", filter); set("match", choices()[0] ?? ""); }} /></label>
      <Show when={w.filter}><label>Equals<Select search label="Equals" value={w.match}
        options={choices().map((value) => ({ value, label: value || "(empty)" }))} onChange={(v) => set("match", v)} /></label></Show>
      <strong>Layout</strong>
      <div class="db-layout">
        <label>Width<Select label="Width" value={w.width} options={options(Array.from({ length: 11 }, (_, i) => i + 2))}
          onChange={(width) => set({ width, start: Math.min(13 - width, w.start) })} /></label>
        <label>Height<Select label="Height" value={w.height} options={options(Array.from({ length: 11 }, (_, i) => i + 2))}
          onChange={(v) => set("height", v)} /></label>
        <label>Start column<Select label="Start column" value={w.start}
          options={[{ value: 0, label: "Auto" }, ...options(Array.from({ length: 13 - w.width }, (_, i) => i + 1))]}
          onChange={(v) => set("start", v)} /></label>
      </div>
    </div>
    <div class="db-sample">
      <h3>{title()}</h3>
      <Show when={reading()} fallback={<p class="view-note">{selected()?.feed.error() || "Connect the data in Sources to see a preview."}</p>}>
        {(data) => <Chart data={data()} widget={w} />}
      </Show>
    </div>
    <footer><button class="mw-button mw-box" onClick={props.close}>Cancel</button>
      <button class="mw-button primary mw-box" disabled={props.busy || !valid()} onClick={() => props.save({ ...w, title: title() })}>Save widget</button></footer>
  </div>;
}
