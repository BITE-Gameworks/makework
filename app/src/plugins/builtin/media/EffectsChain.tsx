import { For, Show, createSignal } from "solid-js";
import { Icon } from "../../../theme/icons";
import Select from "../../../ui/Select";
import StackList from "../../../ui/StackList";
import { effectGroups, effectKinds, isSampleEffect, isSampleEffectType, kindOf, newEffect, type Effect, type Param } from "./audioEffects";
import Slider from "./Slider";

const paramSlider = (q: Param, value: number, disabled: boolean, commit: (v: number) => void, preview: (v: number) => void, cancel: () => void) =>
  <Slider label={q.label} value={value} min={q.min} max={q.max} step={q.step ?? 1} curved={q.curved} disabled={disabled}
    scale={q.unit === "%" ? 100 : 1} suffix={q.unit === "%" ? "%" : q.unit ? " " + q.unit : ""} decimals={q.unit === "%" ? 0 : (q.step ?? 1) < 0.01 ? 3 : (q.step ?? 1) < 1 ? 2 : 0}
    onCommit={commit} onPreview={preview} onCancel={cancel} />;

// An effect chain, processed top to bottom, listed like layers with the selected effect's settings below.
// Sample effects change a region's decoded sound, so track and master chains (`live`) offer only the others.
export default function EffectsChain(props: {
  effects: Effect[]; disabled: boolean; live?: boolean; onChange(effects: Effect[], label: string): void; onPreview(effects: Effect[]): void; onCancel(): void;
}) {
  const [selected, setSelected] = createSignal(0);
  const options = effectGroups.flatMap((g) => effectKinds.filter((k) => k.group === g && !(props.live && isSampleEffect(k)))
    .map((k) => ({ value: k.type, label: k.label, detail: g })));
  const current = () => props.effects[Math.min(selected(), props.effects.length - 1)];
  const index = () => props.effects.indexOf(current()!);
  const change = (i: number, e: Partial<Effect>, label: string) =>
    props.onChange(props.effects.map((x, j) => (j === i ? { ...x, ...e } : x)), label);
  const move = (from: number, to: number) => {
    const list = [...props.effects];
    list.splice(to, 0, ...list.splice(from, 1));
    props.onChange(list, "Reorder effects");
    if (selected() === from) setSelected(to);
  };
  return (
    <div class="media-effects">
      <Select label="Add effect" placeholder="Add effect" value={null} options={options} search disabled={props.disabled}
        onChange={(type) => { props.onChange([...props.effects, newEffect(type)], "Add effect"); setSelected(props.effects.length); }} />
      <Show when={props.effects.length} fallback={<p class="media-hint">No effects yet.</p>}>
        <p class="media-hint">Effects run from top to bottom.</p>
        <StackList items={props.effects} selected={index()} disabled={props.disabled} visible={(e) => e.on}
          label={(e) => kindOf(e.type)!.label + (e.on ? "" : " (bypassed)") + (props.live && isSampleEffectType(e.type) ? " (regions only, off here)" : "")} onSelect={setSelected}
          onToggle={(i) => change(i, { on: !props.effects[i]!.on }, kindOf(props.effects[i]!.type)!.label)}
          onRemove={(i) => props.onChange(props.effects.filter((_, j) => j !== i), "Remove effect")} onMove={move} />
        <Show when={current()}>{(e) => {
          const kind = () => kindOf(e().type)!;
          return (
            <div class="media-effect-params">
              <For each={kind().params}>{(q) => paramSlider(q, e().values[q.id] ?? q.value, props.disabled,
                (v) => change(index(), { values: { ...e().values, [q.id]: v } }, kind().label),
                (v) => props.onPreview(props.effects.map((x, j) => (j === index() ? { ...x, values: { ...x.values, [q.id]: v } } : x))),
                props.onCancel)}</For>
              <Show when={kind().params.length}>
                <button class="mw-button mw-box" disabled={props.disabled} onClick={() => change(index(), { values: newEffect(e().type).values }, "Reset effect")}><Icon name="undo" size={14} />Defaults</button>
              </Show>
            </div>
          );
        }}</Show>
      </Show>
    </div>
  );
}
