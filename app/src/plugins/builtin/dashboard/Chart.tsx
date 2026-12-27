import { For, Match, Show, Switch, createMemo, createSignal } from "solid-js";
import { cell, colors, display, fieldLabel, columnLayout, fields, filtered, alignSeries, formatValue, mostAxes, seriesOf, spiderOf, type Series, type Point, type RecordRow, type Widget } from "./model";
import type { Reading } from "./source";


const color = (key: string) => "var(--mw-" + key + ")";

export function DataTable(props: { rows: RecordRow[] }) {
  const columns = createMemo(() => {
    const names = fields(props.rows);
    return columnLayout(props.rows, names).map((layout, i) => ({ name: names[i]!, ...layout }));
  });
  const width = () => `calc(${columns().reduce((sum, c) => sum + c.width, 0)}ch + ${columns().length * 2} * var(--db-gap))`;
  const [page, setPage] = createSignal(0);
  const last = () => Math.max(0, Math.ceil(props.rows.length / 50) - 1);
  const current = () => Math.min(page(), last());
  return <div class="db-table">
    <Show when={last()}>
      <div class="db-strip">
        <button class="mw-button mw-box" disabled={!current()} onClick={() => setPage(current() - 1)}>Previous</button>
        <small>{current() + 1} / {last() + 1}</small>
        <button class="mw-button mw-box" disabled={current() === last()} onClick={() => setPage(current() + 1)}>Next</button>
      </div>
    </Show>
    <table style={{ width: width() }}>
      <colgroup><For each={columns()}>{(c) => <col style={{ width: `calc(${c.width}ch + 2 * var(--db-gap))` }} />}</For></colgroup>
      <thead><tr><For each={columns()}>{(c) => <th title={c.name} classList={{ number: c.number }}>{fieldLabel(c.name)}</th>}</For></tr></thead>
      <tbody><For each={props.rows.slice(current() * 50, current() * 50 + 50)}>{(row) =>
        <tr><For each={columns()}>{(c) => <td classList={{ number: c.number }}>{display(cell(row, c.name))}</td>}</For></tr>
      }</For></tbody>
    </table>
  </div>;
}

function Pie(props: { points: Point[]; color: string; format: (n: number) => string }) {
  const total = createMemo(() => props.points.reduce((sum, p) => sum + p.value, 0));
  const sectors = createMemo(() => {
    let start = 0;
    const sum = total();
    return props.points.map((p, i) => {
      const percent = 100 * p.value / sum;
      const fill = color(colors[(colors.indexOf(props.color) + i) % colors.length]);
      const sector = { ...p, fill, start, percent };
      start += percent;
      return sector;
    });
  });
  return <Show when={total() > 0 && props.points.every((p) => p.value >= 0)} fallback={<p>Pie charts need non-negative values with a positive total.</p>}>
    <div class="db-pie">
      <div class="db-ring" role="img" aria-label={"Total " + props.format(total())}
        style={{ background: "conic-gradient(" + sectors().map((s) => s.fill + " " + s.start + "% " + (s.start + s.percent) + "%").join(",") + ")" }}>
        <b>{props.format(total())}</b>
      </div>
      <div><For each={sectors()}>{(s) =>
        <div class="db-strip"><i style={{ background: s.fill }} /><span title={s.label}>{s.label}</span>
          <b>{props.format(s.value)}</b><small>{s.percent.toFixed(1)}%</small></div>
      }</For></div>
    </div>
  </Show>;
}

interface GraphProps {
  widget: Widget;
  series: Series[];
  categories: ReturnType<typeof alignSeries>;
}

function seriesColor(w: Widget, index: number) {
  return color(colors[(colors.indexOf(w.color) + index) % colors.length]);
}

function Bars(props: GraphProps) {
  const domain = createMemo(() => {
    const values = props.series.flatMap((s) => s.points.map((p) => p.value));
    const min = Math.min(0, ...values);
    return { min, range: Math.max(0, ...values) - min || 1 };
  });
  return <For each={props.categories}>{(row) =>
    <div class="db-bar">
      <span title={row.label}>{row.label}</span>
      <section>
        <For each={row.values}>{(value, i) =>
          <div class="db-bar-line" title={props.series[i()]?.name}>
            <div><i style={{ left: 100 * (Math.min(0, value ?? 0) - domain().min) / domain().range + "%",
              width: 100 * Math.abs(value ?? 0) / domain().range + "%", background: seriesColor(props.widget, i()) }} /></div>
            <b>{value === null ? "—" : formatValue(value, props.widget)}</b>
          </div>
        }</For>
      </section>
    </div>
  }</For>;
}

function Plot(props: GraphProps) {
  const [focus, setFocus] = createSignal("");
  const stacked = () => props.widget.view === "Stacked area";
  const scatter = () => props.widget.view === "Scatter";
  const fmt = (n: number) => stacked() && props.widget.normalize ? n.toLocaleString(undefined, { maximumFractionDigits: 1 }) + "%"
    : formatValue(n, props.widget);
  const extent = createMemo(() => {
    const data = props.categories;
    const xs = data.map((p, i) => scatter() ? Number(p.label) : i);
    const values = data.flatMap((row) => stacked() ? [row.values.reduce<number>((n, v) => n + (v ?? 0), 0)]
      : row.values.filter((v): v is number => v !== null));
    return {
      left: Math.min(...xs), right: Math.max(...xs),
      low: stacked() ? 0 : Math.min(...values), high: stacked() && props.widget.normalize ? 100 : Math.max(...values),
    };
  });
  const plots = createMemo(() => {
    const { left, right, low, high } = extent();
    const y = (n: number) => low === high ? 50 : 95 - 90 * (n - low) / (high - low);
    const bases = props.categories.map(() => 0);
    return props.series.map((line, i) => {
      const floor: string[] = [];
      const path: string[] = [];
      let gap = true;
      const points = props.categories.flatMap((row, j) => {
        const value = row.values[i];
        if (value == null && !stacked()) { gap = true; return []; }
        const x = left === right ? 50 : 2 + 96 * ((scatter() ? Number(row.label) : j) - left) / (right - left);
        floor.push(x + "," + y(bases[j]));
        bases[j] = (stacked() ? bases[j] : 0) + (value ?? 0);
        const top = y(bases[j]);
        path.push((gap ? "M" : "L") + x + "," + top);
        gap = false;
        return [{ x, y: top, label: row.label + " · " + line.name + " · " + fmt(value ?? 0) }];
      });
      return { points, line: path.join(" "), area: path.join(" ") + " L" + floor.reverse().join(" ") + " Z", color: seriesColor(props.widget, i) };
    });
  });
  return <div class="db-plot">
    <div class="db-axis"><span>{fmt(extent().high)}</span><span>{fmt(extent().low)}</span></div>
    <svg width="100%" height="100%" role="img" aria-label={props.widget.view} onMouseLeave={() => setFocus("")}>
      <For each={[5, 27.5, 50, 72.5, 95]}>{(y) =>
        <line x1="0" x2="100%" y1={y + "%"} y2={y + "%"} stroke="var(--mw-text-muted)" opacity=".2" />
      }</For>
      <Show when={!scatter()}>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" width="100%" height="100%">
          <For each={plots()}>{(plot) => <>
            <Show when={stacked()}><path d={plot.area} fill={plot.color} opacity=".75" /></Show>
            <path d={plot.line} fill="none" stroke={plot.color} stroke-width="2" vector-effect="non-scaling-stroke" />
          </>}</For>
        </svg>
      </Show>
      <For each={plots()}>{(plot) =>
        <For each={plot.points}>{(p) =>
          <circle cx={p.x + "%"} cy={p.y + "%"} r={plot.points.length > 100 ? 2 : 4} fill={plot.color}
            onMouseEnter={() => setFocus(p.label)} onClick={() => setFocus(p.label)}><title>{p.label}</title></circle>
        }</For>
      }</For>
    </svg>
    <div class="db-strip">
      <span>{scatter() ? extent().left : props.categories[0]?.label}</span>
      <strong title={focus()}>{focus()}</strong>
      <span>{scatter() ? extent().right : props.categories.at(-1)?.label}</span>
    </div>
  </div>;
}

const spiderRings = [0.25, 0.5, 0.75, 1];
const spiderRadius = 40;

function Spider(props: GraphProps) {
  const [focus, setFocus] = createSignal("");
  const spider = createMemo(() => spiderOf(props.series, props.categories, props.widget));
  const axes = () => spider().axes;
  const at = (axis: number, share: number) => {
    const angle = 2 * Math.PI * axis / axes().length - Math.PI / 2;
    return { x: spiderRadius * share * Math.cos(angle), y: spiderRadius * share * Math.sin(angle) };
  };
  const outline = (share: (axis: number) => number) => axes().map((_, i) => { const p = at(i, share(i)); return p.x + "," + p.y; }).join(" ");
  const shapes = createMemo(() => spider().shapes.map((name, shape) => {
    const share = (i: number) => axes()[i].most ? (axes()[i].values[shape] ?? 0) / axes()[i].most : 0;
    const points = axes().map((axis, i) => {
      const value = axis.values[shape];
      return { ...at(i, share(i)), label: name + " · " + axis.label + " · " + (value === null ? "no value" : formatValue(value, props.widget)) };
    });
    return { name, points, outline: outline(share), color: seriesColor(props.widget, shape) };
  }));
  const problem = () => axes().length < 3 ? "Spider graphs need at least three axes."
    : axes().length > mostAxes ? `Spider graphs take up to ${mostAxes} axes. Group or filter rows.`
    : axes().some((axis) => axis.values.some((v) => (v ?? 0) < 0)) ? "Spider graphs need non-negative values." : "";
  return <Show when={!problem()} fallback={<p>{problem()}</p>}>
    <div class="db-legend">
      <Show when={shapes().length > 1}>
        <For each={shapes()}>{(s) => <span><i style={{ background: s.color }} />{s.name}</span>}</For>
      </Show>
      <Show when={spider().left}><span>{spider().left} more not shown</span></Show>
    </div>
    <div class="db-spider">
      <svg viewBox="-72 -50 144 100" role="img" aria-label="Spider" onMouseLeave={() => setFocus("")}>
        <For each={spiderRings}>{(ring) => <polygon class="db-spider-web" points={outline(() => ring)} />}</For>
        <For each={axes()}>{(axis, i) => {
          const end = () => at(i(), 1);
          const text = () => at(i(), 1.1);
          return <>
            <line class="db-spider-web" x1="0" y1="0" x2={end().x} y2={end().y} />
            <text x={text().x} y={text().y} dominant-baseline="middle"
              text-anchor={Math.abs(text().x) < 1 ? "middle" : text().x > 0 ? "start" : "end"}>
              {axis.label.length > 18 ? axis.label.slice(0, 17) + "..." : axis.label}
              <title>{axis.label + ", up to " + formatValue(axis.most, props.widget)}</title>
            </text>
          </>;
        }}</For>
        <For each={shapes()}>{(s) => <polygon class="db-spider-shape" points={s.outline} fill={s.color} stroke={s.color} />}</For>
        <For each={shapes()}>{(s) =>
          <For each={s.points}>{(p) =>
            <circle cx={p.x} cy={p.y} r="1.3" fill={s.color} onMouseEnter={() => setFocus(p.label)} onClick={() => setFocus(p.label)}><title>{p.label}</title></circle>
          }</For>
        }</For>
      </svg>
      <strong title={focus()}>{focus()}</strong>
    </div>
  </Show>;
}

export function Chart(props: { widget: Widget; data: Reading }) {
  const w = () => props.widget;
  const rows = createMemo(() => filtered(props.data.rows, w()));
  const labels = createMemo(() => {
    const { group, showEmpty, measure, view } = w();
    if (!group || !showEmpty || measure !== "Count" || view === "Number") return [];
    const data = props.data;
    const known = data.categories && Object.hasOwn(data.categories, group) ? data.categories[group] : [];
    return [...new Set([...known, ...(data.unfiltered ?? data.rows).map((row) => display(cell(row, group)) || "(empty)")])];
  });
  const series = createMemo(() => seriesOf(rows(), w(), labels()));
  const points = () => series()[0]?.points ?? [];
  const categories = createMemo(() => alignSeries(series(), w()));
  const count = () => series().reduce((n, s) => n + s.points.length, 0);
  const fmt = (n: number) => formatValue(n, w());
  return <div class="db-chart" style={{ "--series": color(w().color) }}>
    <Switch>
      <Match when={w().view === "JSON"}><pre>{JSON.stringify(w().filter ? rows() : props.data.raw, null, 2)}</pre></Match>
      <Match when={w().view === "Table"}><DataTable rows={rows()} /></Match>
      <Match when={!series().length && rows().length}><p>Filter to six or fewer series.</p></Match>
      <Match when={!count()}><p class="view-note">{rows().length ? "Choose a numeric field to plot." : "No matching rows."}</p></Match>
      <Match when={w().view === "Number"}><strong class="db-number">{fmt(points()[0].value)}</strong></Match>
      <Match when={count() > 2000}><p>Over 2,000 points. Group or filter rows to narrow the chart.</p></Match>
      <Match when={w().view === "Pie"}><Pie points={points()} color={w().color} format={fmt} /></Match>
      <Match when={w().view === "Spider"}>
        <div class="db-graph"><Spider widget={w()} series={series()} categories={categories()} /></div>
      </Match>
      <Match when={w().view === "Stacked area" && series().some((s) => s.points.some((p) => p.value < 0))}>
        <p>Stacked areas require non-negative values.</p>
      </Match>
      <Match when={true}>
        <div class="db-graph">
          <Show when={series().length > 1}>
            <div class="db-legend"><For each={series()}>{(s, i) =>
              <span><i style={{ background: seriesColor(w(), i()) }} />{s.name}</span>
            }</For></div>
          </Show>
          <Show when={w().view === "Bar"} fallback={<Plot widget={w()} series={series()} categories={categories()} />}>
            <Bars widget={w()} series={series()} categories={categories()} />
          </Show>
        </div>
      </Match>
    </Switch>
  </div>;
}
