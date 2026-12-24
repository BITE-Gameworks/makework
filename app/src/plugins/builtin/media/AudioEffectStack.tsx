import { Show } from "solid-js";
import Select from "../../../ui/Select";
import { effectGroups, effectKinds, isSampleEffect, isSampleEffectType, kindOf, newEffect, type Effect } from "./audioEffects";
import EffectStack from "./EffectStack";

// The effects of a region, track or mix. Sample effects change a region's decoded sound, so track and master chains
// (`live`) offer only the others.
export default function AudioEffectStack(props: {
  effects: Effect[]; disabled: boolean; live?: boolean; onChange(effects: Effect[], label: string): void; onPreview(effects: Effect[]): void; onCancel(): void;
}) {
  const options = effectGroups.flatMap((g) => effectKinds.filter((k) => k.category === g && !(props.live && isSampleEffect(k)))
    .map((k) => ({ value: k.type, label: k.label, detail: g })));
  return (
    <div class="media-effects">
      <Select label="Add effect" placeholder="Add effect" value={null} options={options} search disabled={props.disabled}
        onChange={(type) => props.onChange([...props.effects, newEffect(type)], "Add effect")} />
      <Show when={!props.effects.length}><p class="media-hint">No effects yet.</p></Show>
      <EffectStack effects={props.effects} kindOf={kindOf} disabled={props.disabled} onChange={props.onChange} onPreview={props.onPreview} onCancel={props.onCancel}
        note={(e) => (props.live && isSampleEffectType(e.type) ? " (regions only, off here)" : "")} />
    </div>
  );
}
