import { For } from "solid-js";
import { Icon } from "../theme/icons";
import TabUnderline from "./TabUnderline";

export type ModeOption<T extends string> = { value: T; label: string; icon: string };

// Two or more views of a channel, side by side in a tool group, with a highlight that slides to the chosen one.
export default function ModeSwitch<T extends string>(props: {
  value: T; options: ModeOption<T>[]; onChange: (value: T) => void; label: string; disabled?: boolean;
}) {
  return (
    <div class="view-tools mw-box mw-mode-switch" role="group" aria-label={props.label}>
      <For each={props.options}>{(option) =>
        <button type="button" class="mw-button" aria-current={props.value === option.value} aria-pressed={props.value === option.value}
          disabled={props.disabled && props.value !== option.value} onClick={() => props.value !== option.value && props.onChange(option.value)}>
          <Icon name={option.icon} size={16} />{option.label}
        </button>
      }</For>
      <TabUnderline active={props.value} />
    </div>
  );
}
