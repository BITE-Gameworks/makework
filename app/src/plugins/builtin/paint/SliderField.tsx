// A number as a slider with its field beside it. `curved` gives small numbers more of the slider, for sizes.
import { rangeFill } from "../../../ui/range";
import { NumberField } from "../design/fields";

export default function SliderField(props: {
  label: string; title: string; value: number; min: number; max: number; onChange(v: number): void;
  scale?: number; decimals?: number; step?: number; suffix?: string; curved?: boolean; disabled?: boolean;
}) {
  const power = () => (props.curved ? 3 : 1);
  const span = () => props.max - props.min;
  const place = () => ((Math.min(props.max, Math.max(props.min, props.value)) - props.min) / span()) ** (1 / power());
  const grain = () => (props.step ?? 10 ** -(props.decimals ?? 0)) / (props.scale ?? 1);
  const valueAt = (at: number) => {
    const v = props.min + at ** power() * span();
    return Math.min(props.max, Math.max(props.min, Math.round(v / grain()) * grain()));
  };
  return (
    <div class="paint-adjust-row">
      <input type="range" aria-label={props.label} title={props.title} min={0} max={1} step={props.curved ? 0.001 : grain() / span()} value={place()}
        disabled={props.disabled} style={rangeFill(place(), 0, 1)} onInput={(e) => props.onChange(valueAt(Number(e.currentTarget.value)))} />
      <NumberField label={props.label} title={props.title} value={props.value} min={props.min} max={props.max} scale={props.scale} decimals={props.decimals ?? 0}
        step={props.step} suffix={props.suffix} onPreview={props.onChange} onCommit={props.onChange} />
    </div>
  );
}
