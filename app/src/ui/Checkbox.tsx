// A yes or no choice with its label. The box itself is themed for every native checkbox in theme/base.css.
// Something that starts and stops, such as a node run by this app, is a ui/Switch instead.
import { Show } from "solid-js";
import "./Checkbox.css";

export function Checkbox(props: {
  checked: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
  label?: string;
  title?: string;
}) {
  return (
    <label class="mw-checkbox" classList={{ disabled: props.disabled ?? false }} title={props.title}>
      <input type="checkbox" checked={props.checked} disabled={props.disabled ?? false} onChange={(e) => {
        const on = e.currentTarget.checked;
        props.onChange(on);
        // The caller may refuse the change; the box then shows what still holds.
        e.currentTarget.checked = props.checked;
      }} />
      <Show when={props.label}><span>{props.label}</span></Show>
    </label>
  );
}
