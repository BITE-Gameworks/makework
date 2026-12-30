import { For } from "solid-js";
import { Icon } from "../theme/icons";
import TabUnderline from "./TabUnderline";

export type ModeOption<T extends string> = { value: T; label: string; icon: string; title?: string };

// Two or more views of a channel, side by side in a tool group, with a highlight that slides to the chosen one.
// `icons` is the variant for how a view lays out its items (grid, list): icons only, the label in a tooltip.
export default function ModeSwitch<T extends string>(props: {
  value: T; options: ModeOption<T>[]; onChange: (value: T) => void; label: string; disabled?: boolean; icons?: boolean;
}) {
  return (
    <div class="view-tools mw-box mw-mode-switch" classList={{ icons: props.icons }} role="group" aria-label={props.label}>
      <For each={props.options}>{(option) =>
        <button type="button" class="mw-button" aria-current={props.value === option.value} aria-pressed={props.value === option.value}
          title={option.title ?? (props.icons ? option.label : undefined)} aria-label={props.icons ? option.label : undefined}
          disabled={props.disabled && props.value !== option.value} onClick={() => props.value !== option.value && props.onChange(option.value)}>
          <Icon name={option.icon} size={16} />{props.icons ? null : option.label}
        </button>
      }</For>
      <TabUnderline active={props.value} />
    </div>
  );
}
