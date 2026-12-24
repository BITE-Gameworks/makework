import { createEffect, createSignal, on } from "solid-js";
import { rangeFill } from "../../../ui/range";
import { NumberField } from "../design/fields";

// `onPreview` shows and plays each value while dragging; `onCommit` saves the final one, or `onCancel` ends an
// unchanged drag.
export default function Slider(props: { label: string; value: number; min: number; max: number; step?: number; suffix?: string; decimals?: number;
  curved?: boolean; scale?: number; disabled?: boolean; onCommit(v: number): void; onPreview?(v: number): void; onCancel?(): void; title?: string }) {
  const [live, setLive] = createSignal<number | null>(null);
  let start: number | null = null;
  createEffect(on(() => props.value, () => { if (start === null) setLive(null); }, { defer: true }));
  const value = () => live() ?? props.value;
  const power = () => (props.curved ? 3 : 1);
  const span = () => props.max - props.min;
  const place = () => ((Math.min(props.max, Math.max(props.min, value())) - props.min) / span()) ** (1 / power());
  const at = (p: number) => {
    const v = props.min + p ** power() * span();
    const grain = props.step ?? 0.01;
    return Math.min(props.max, Math.max(props.min, Math.round(v / grain) * grain));
  };
  const input = (v: number) => {
    start ??= props.value;
    setLive(v);
    props.onPreview?.(v);
  };
  const commit = () => {
    const from = start;
    const v = live();
    start = null;
    if (from === null || v === null) return;
    if (v !== from) props.onCommit(v);
    else props.onCancel?.();
  };
  return (
    <label class="media-slider" title={props.title ?? props.label}>
      <span>{props.label}</span>
      <input type="range" min={0} max={1} step={0.001} value={place()} disabled={props.disabled} style={rangeFill(place(), 0, 1)} aria-label={props.label}
        onInput={(e) => input(at(e.currentTarget.valueAsNumber))} onPointerUp={commit} onKeyUp={commit} onBlur={commit} />
      <NumberField label="" title={props.label} value={value()} min={props.min} max={props.max} step={props.step} scale={props.scale}
        decimals={props.decimals ?? 2} suffix={props.suffix} onPreview={input} onCommit={(v) => { input(v); commit(); }} />
    </label>
  );
}
