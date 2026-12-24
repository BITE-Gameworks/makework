import { Show, createEffect, createSignal, on } from "solid-js";
import StackList from "../../../ui/StackList";
import type { EffectValues } from "../../types";
import type { EffectKind, EffectSetting } from "./effectSettings";
import EffectFields, { type InputParameter, type KeyedSettings } from "./EffectFields";

// Effects run from top to bottom, listed like layers, with the picked one's settings below. A new one is picked.
export default function EffectStack<E extends EffectSetting>(props: {
  effects: E[]; kindOf(type: string): EffectKind | undefined; disabled: boolean;
  // Said after an effect's name, such as why it doesn't run here.
  note?(effect: E): string;
  onChange(effects: E[], label: string): void; onPreview(effects: E[]): void; onCancel(): void;
  inputs?(parameter: InputParameter): { value: number; label: string }[];
  // For effects whose settings can change over time, and what those settings are now.
  keyed?(index: number): KeyedSettings;
  valuesOf?(effect: E): EffectValues;
}) {
  const [picked, setPicked] = createSignal(0);
  createEffect(on(() => props.effects.length, (now, before) => { if (before !== undefined && now > before) setPicked(now - 1); }));
  const index = () => Math.min(picked(), props.effects.length - 1);
  const kind = () => { const e = props.effects[index()]; return e && props.kindOf(e.type); };
  const labelOf = (e: E) => props.kindOf(e.type)?.label ?? e.type;
  const changed = (i: number, part: Partial<E>) => props.effects.map((e, j) => (j === i ? { ...e, ...part } : e));
  function move(from: number, to: number) {
    if (from === to || to < 0 || to >= props.effects.length) return;
    const list = [...props.effects];
    const current = list[index()]!;
    list.splice(to, 0, ...list.splice(from, 1));
    setPicked(list.indexOf(current));
    props.onChange(list, "Reorder effects");
  }
  function remove(i: number) {
    if (i < index()) setPicked(index() - 1);
    props.onChange(props.effects.filter((_, j) => j !== i), "Remove effect");
  }
  return (
    <Show when={props.effects.length}>
      <p class="media-hint">Effects run from top to bottom.</p>
      <StackList items={props.effects} selected={index()} disabled={props.disabled} visible={(e) => e.on}
        label={(e) => labelOf(e) + (props.kindOf(e.type) ? "" : " (unavailable)") + (e.on ? "" : " (bypassed)") + (props.note?.(e) ?? "")}
        onSelect={setPicked} onToggle={(i) => props.onChange(changed(i, { on: !props.effects[i]!.on } as Partial<E>), labelOf(props.effects[i]!))}
        onRemove={remove} onMove={move} />
      <Show when={kind()}>{(k) =>
        <EffectFields kind={k()} values={props.valuesOf?.(props.effects[index()]!) ?? props.effects[index()]!.values} disabled={props.disabled} inputs={props.inputs} keyed={props.keyed?.(index())}
          onChange={(values, label) => props.onChange(changed(index(), { values } as Partial<E>), label)}
          onPreview={(values) => props.onPreview(changed(index(), { values } as Partial<E>))} onCancel={props.onCancel} />
      }</Show>
    </Show>
  );
}
