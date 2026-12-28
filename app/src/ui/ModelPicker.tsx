// A model from this device's sources or any of its workspaces', each listed with where it is (core/ai aiEveryModel). The
// first entry leaves the choice to someone else, which `empty` names.
import { Show, createEffect, createSignal, on, onCleanup } from "solid-js";
import { aiEveryModel, ownSources, type AiModelEntry } from "../core/ai";
import { workspaceList } from "../core/workspaces";
import Combobox, { type Suggestion } from "./Combobox";

// Sources come and go while the settings are open. core/ai keeps their answers a while, so asking often costs little.
const againMs = 15_000;

export interface EveryModel { entries: () => AiModelEntry[]; asked: () => boolean; refresh: () => void }

const keyOf = (entry: AiModelEntry) => `${entry.model}|${entry.place}`;
const ownFirst = (a: AiModelEntry, b: AiModelEntry) =>
  Number(b.place.startsWith("own:")) - Number(a.place.startsWith("own:")) || a.from.localeCompare(b.from) || a.model.localeCompare(b.model);

// The list several pickers share. It grows as sources answer; `asked`: all have, once. `workspaceId`: only the models that
// workspace's work may use. `onRequest`: sources are asked by `refresh` alone, for a view that stays open.
export function createEveryModel(kind: "text" | "image", options: { workspaceId?: string; onRequest?: boolean } = {}): EveryModel {
  const [entries, setEntries] = createSignal<AiModelEntry[]>([]);
  const [asked, setAsked] = createSignal(false);
  let latest = 0;
  let running = false;
  const load = async () => {
    const id = ++latest;
    running = true;
    const found = new Map<string, AiModelEntry>();
    const show = (more: AiModelEntry[]) => id === latest && setEntries([...new Map([...more.map((e) => [keyOf(e), e] as const), ...found]).values()].sort(ownFirst));
    await aiEveryModel(kind, (added) => {
      for (const entry of added) found.set(keyOf(entry), entry);
      show(entries());
    }, options.workspaceId).catch(() => {});
    if (id !== latest) return;
    show([]);
    setAsked(true);
    running = false;
  };
  const refresh = () => { if (!running) void load(); };
  if (options.onRequest) return { entries, asked, refresh };
  createEffect(on(() => JSON.stringify([ownSources(), workspaceList().map((w) => w.id)]), () => void load()));
  const timer = setInterval(refresh, againMs);
  onCleanup(() => clearInterval(timer));
  return { entries, asked, refresh };
}

export default function ModelPicker(props: {
  label: string; list: EveryModel; model: string; place?: string; empty: string; emptyDetail?: string; onPick: (model: string, place?: string) => void;
}) {
  const offered = () => props.list.entries().filter((e) => e.model === props.model);
  const there = () => offered().find((e) => e.place === props.place);
  const away = () => !!props.model && props.list.asked() && (props.place ? !there() : !offered().length);
  const sources = () => offered().map((e) => e.from).join("; ");
  const suggestions = (): Suggestion[] => [
    { value: "", label: props.empty, detail: props.emptyDetail },
    ...(props.model && props.list.asked() && !offered().length ? [{ value: props.model, detail: "not offered now" }] : []),
    ...props.list.entries().map((e) => ({ value: e.model, detail: e.from, key: e.place })),
  ];
  return (
    <span class="mw-model-picker">
      <Combobox label={props.label} value={props.model} chosen={props.place} suggestions={suggestions()} emptyLabel={props.empty}
        onOpen={props.list.refresh} onCommit={(model, place) => props.onPick(model.trim(), place)} />
      <Show when={props.model} fallback={<Show when={props.emptyDetail}><span class="hint">{props.emptyDetail}</span></Show>}>
        <Show when={away()} fallback={<Show when={there()?.from ?? sources()}>{(from) => <span class="hint">{from()}</span>}</Show>}>
          <span class="warning">{offered().length ? `Not offered there now. Used instead: ${sources()}` : "Not offered now"}</span>
        </Show>
      </Show>
    </span>
  );
}
