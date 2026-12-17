import { For, Show, createMemo, createSignal } from "solid-js";
import Select from "../../../ui/Select";
import { Icon } from "../../../theme/icons";
import type { Dataset } from "./Editors";
import { cell, display, fieldLabel, fields, noFilters, type Filters } from "./model";

export const filterCount = (f: Filters) => f.rules.length + Number(!!(f.date && (f.from || f.to)));

export default function DashboardFilters(props: { datasets: Dataset[]; filters: Filters; change: (value: Filters) => void; expanded?: boolean }) {
  // Without `expanded` from the view's tools, the filters bring their own toggle.
  const [open, setOpen] = createSignal(false);
  const expanded = () => props.expanded ?? open();
  const [field, setField] = createSignal("");
  const all = createMemo(() => expanded() ? props.datasets.flatMap((d) => d.feed.data()?.rows ?? []) : []);
  const columns = createMemo(() => fields(all()));
  const choices = createMemo(() => {
    const key = field();
    if (!key) return [];
    return [...new Set(all().filter((r) => Object.hasOwn(r, key)).map((r) => display(cell(r, key))))];
  });
  const dates = createMemo(() => columns().filter((k) => all().some((r) => /^\d{4}-\d\d-\d\d/.test(display(cell(r, k))))));
  const f = () => props.filters;
  const update = (value: Partial<Filters>) => props.change({ ...f(), ...value });
  const count = () => filterCount(f());
  const range = (days: number) => {
    const latest = all().reduce((day, row) => {
      const value = display(cell(row, f().date)).slice(0, 10);
      return /^\d{4}-\d\d-\d\d$/.test(value) && value > day && Number.isFinite(Date.parse(value)) ? value : day;
    }, "");
    if (latest) update({ from: new Date(Date.parse(latest) - (days - 1) * 86400000).toISOString().slice(0, 10), to: latest });
  };
  return <Show when={props.expanded === undefined || expanded() || count()}><div class="db-filters">
    <div class="db-actions">
      <Show when={props.expanded === undefined}>
        <button class="mw-button mw-box" aria-expanded={expanded()} onClick={() => setOpen(!open())}>
          <Icon name={expanded() ? "expanded" : "collapsed"} size={14} />Filters{count() ? " (" + count() + ")" : ""}
        </button>
      </Show>
      <For each={f().rules}>{(rule) =>
        <button class="mw-button mw-box" onClick={() => update({ rules: f().rules.filter((r) => r !== rule) })}>
          {fieldLabel(rule.field)} · {rule.value || "(empty)"} <Icon name="close" size={14} />
        </button>
      }</For>
      <Show when={f().date && (f().from || f().to)}>
        <button class="mw-button mw-box" onClick={() => update({ from: "", to: "" })}>
          {fieldLabel(f().date)} · {f().from || "Start"} to {f().to || "Latest"} <Icon name="close" size={14} />
        </button>
      </Show>
      <Show when={count()}><button class="mw-button mw-box" onClick={() => props.change(noFilters())}>Reset</button></Show>
    </div>
    <Show when={expanded()}>
      <div class="db-filter-fields mw-fade-in">
        <Show when={dates().length}>
          <Select label="Date field" value={f().date} placeholder="Date field" options={dates().map((value) => ({ value, label: fieldLabel(value) }))}
            onChange={(date) => update({ date })} />
          <Show when={f().date}>
            <input class="mw-input mw-box" type="date" aria-label="From" value={f().from} max={f().to} onInput={(e) => update({ from: e.currentTarget.value })} />
            <input class="mw-input mw-box" type="date" aria-label="Through" value={f().to} min={f().from} onInput={(e) => update({ to: e.currentTarget.value })} />
            <For each={[30, 60, 90]}>{(days) => <button class="mw-button mw-box" title="Ending at the latest observation" onClick={() => range(days)}>{days}d</button>}</For>
          </Show>
        </Show>
        <Select label="Filter field" value={field()} placeholder="Filter by field" search
          options={columns().map((value) => ({ value, label: fieldLabel(value) }))} onChange={setField} />
        <Show when={field()}>
          <Select label="Filter value" value={null} search placeholder="Choose value"
            options={choices().map((value) => ({ value, label: value || "(empty)" }))}
            onChange={(value) => {
              update({ rules: [...f().rules.filter((r) => r.field !== field()), { field: field(), value }] });
              setField("");
            }} />
        </Show>
        <small>Applies to widgets with matching fields in this view.</small>
      </div>
    </Show>
  </div></Show>;
}
