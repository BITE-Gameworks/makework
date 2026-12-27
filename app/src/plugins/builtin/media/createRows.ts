// A channel's rows as reactive lists, and changes to them that can be undone. Each action is one commit and one undo
// step. Deleting only marks rows, so undo and redo keep every id.
import { batch, createSignal, onCleanup } from "solid-js";
import { createStore, reconcile, unwrap } from "solid-js/store";
import type { ApiValue, Row } from "../../../api/types";
import { Changes } from "../../batch";
import type { ChannelContext } from "../../types";

export type Columns = Record<string, ApiValue>;
export type Ref = ReturnType<Changes["insert"]>;

export interface RowList<T extends { id: number }> {
  table: string;
  read(row: Row): T;
  // A row's fields as its columns.
  columns(values: Partial<T>): Columns;
  order?(a: T, b: T): number;
}

// The changes of one action, collected before they are sent.
export class Draft {
  readonly changes = new Changes();
  readonly inserts: { table: string; ref: Ref }[] = [];
  readonly updates: { table: string; id: number; before: Columns; after: Columns }[] = [];
  constructor(private readonly before: (table: string, id: number) => Columns, private readonly where: Columns) {}

  // Values may hold another insert's ref, such as a region on a new track.
  insert(table: string, values: Record<string, ApiValue | Ref>): Ref {
    const ref = this.changes.insert(table, { ...this.where, ...values });
    this.inserts.push({ table, ref });
    return ref;
  }
  update(table: string, id: number, after: Columns) {
    const old = this.before(table, id);
    this.updates.push({ table, id, after, before: Object.fromEntries(Object.keys(after).map((k) => [k, old[k] ?? null])) });
    this.changes.update(table, after, { id });
  }
  remove(table: string, id: number) {
    this.update(table, id, { deleted: true });
  }
}

export function createRows<T extends Record<string, { id: number }>>(ctx: ChannelContext, lists: { [K in keyof T]: RowList<T[K]> }) {
  type State = { [K in keyof T]: T[K][] };
  const { api, history } = ctx;
  const where = { channel_id: ctx.channel.id };
  const entries = Object.entries(lists) as [keyof T & string, RowList<{ id: number }>][];
  const [state, setState] = createStore(Object.fromEntries(entries.map(([key]) => [key, []])) as unknown as State);
  // The store's setter can't follow keys that are only known here.
  const setList = setState as unknown as (key: string, ...change: unknown[]) => void;
  const [loaded, setLoaded] = createSignal(false);
  let revision = 0;

  async function load() {
    const current = ++revision;
    const read = await Promise.all(entries.map(([, list]) => api.read(list.table, where)));
    if (current !== revision) return;
    replaced.clear();
    entries.forEach(([key, list], i) => {
      const rows = read[i]!.filter((r) => !r.deleted).map(list.read);
      setList(key, reconcile(list.order ? rows.sort(list.order) : rows, { key: "id" }));
    });
    for (const key of [...previewed.keys()]) if (!pending.has(key)) previewed.delete(key);
    setLoaded(true);
  }
  void load();
  onCleanup(api.onEvent(() => void load()));

  // Rows shown with values that aren't saved yet (a slider being dragged), and their saved columns for undo.
  const previewed = new Map<string, Columns>();
  // The fields a preview replaced, until the rows are read again.
  const replaced = new Map<string, { table: string; id: number; values: object }>();
  const pending = new Set<string>();
  const listOf = (table: string) => entries.find(([, list]) => list.table === table)!;
  function savedColumns(table: string, id: number): Columns {
    const saved = previewed.get(`${table}:${id}`);
    if (saved) return saved;
    const [key, list] = listOf(table);
    const row = (state[key] as { id: number }[]).find((r) => r.id === id);
    return { deleted: false, ...(row ? list.columns(row) : {}) };
  }
  function preview(table: string, id: number, values: object) {
    const key = `${table}:${id}`;
    if (!previewed.has(key)) previewed.set(key, savedColumns(table, id));
    pending.add(key);
    const [name] = listOf(table);
    const row = unwrap(state[name] as { id: number }[]).find((r) => r.id === id) as Record<string, unknown> | undefined;
    const old = replaced.get(key)?.values;
    if (row) replaced.set(key, { table, id, values: { ...Object.fromEntries(Object.keys(values).map((k) => [k, row[k]])), ...old } });
    setList(name, (r: { id: number }) => r.id === id, values);
  }

  // Drops values shown but not saved. The rows are back at once, so another preview can start from them.
  async function endPreview() {
    batch(() => { for (const { table, id, values } of replaced.values()) setList(listOf(table)[0], (r: { id: number }) => r.id === id, values); });
    replaced.clear();
    pending.clear();
    previewed.clear();
  }

  // Runs an action as one commit and records it as one undo step. Returns the ids its inserts got.
  async function act(label: string, icon: string, build: (d: Draft) => void): Promise<number[]> {
    const draft = new Draft(savedColumns, where);
    build(draft);
    if (!draft.inserts.length && !draft.updates.length) return [];
    let ids: (number | null)[];
    try { ids = await draft.changes.send(api); }
    finally {
      for (const u of draft.updates) pending.delete(`${u.table}:${u.id}`);
    }
    for (const u of draft.updates) previewed.delete(`${u.table}:${u.id}`);
    await load();
    const steps = wholeSteps(draft.updates);
    const inserted = draft.inserts.map((i) => ({ table: i.table, id: ids[i.ref.$id]! }));
    const apply = async (undo: boolean) => {
      const c = new Changes();
      for (const i of inserted) c.update(i.table, { deleted: undo }, { id: i.id });
      const rows = new Map(await Promise.all([...new Set(steps.map((s) => s.table))].map(async (table) => [table, new Map((await api.read(table, where)).map((r) => [r.id, r]))] as const)));
      for (const { table, id, before, after } of steps) {
        const now = rows.get(table)!.get(id);
        const [from, to] = undo ? [after, before] : [before, after];
        // A column someone changed since keeps their value.
        const values = Object.fromEntries(Object.entries(to).filter(([column]) => now && same(now[column], from[column])));
        if (Object.keys(values).length) c.update(table, values, { id });
      }
      await c.send(api);
      await load();
    };
    history.push({ label, icon, undo: () => apply(true), redo: () => apply(false) });
    return inserted.map((i) => i.id);
  }

  return { state, loaded, load, act, preview, endPreview };
}

// One step for each row, from what it was before the action to what it was after.
function wholeSteps(updates: Draft["updates"]) {
  const steps = new Map<string, Draft["updates"][number]>();
  for (const u of updates) {
    const step = steps.get(`${u.table}:${u.id}`);
    if (!step) steps.set(`${u.table}:${u.id}`, { ...u });
    else Object.assign(step, { before: { ...u.before, ...step.before }, after: { ...step.after, ...u.after } });
  }
  return [...steps.values()];
}
const plain = (value: ApiValue | undefined) => (typeof value === "boolean" ? Number(value) : value ?? null);
const same = (a: ApiValue | undefined, b: ApiValue | undefined) => plain(a) === plain(b);

// A name no thing in the list has yet: "beep.wav", then "beep 2.wav".
export function freeName(name: string, taken: readonly { name: string }[]) {
  const names = new Set(taken.map((thing) => thing.name));
  const stem = name.replace(/\.[^.]+$/, "");
  const extension = name.slice(stem.length);
  for (let i = 2; names.has(name); i++) name = `${stem} ${i}${extension}`;
  return name;
}
