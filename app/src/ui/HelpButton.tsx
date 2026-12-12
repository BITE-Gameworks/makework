import { createSignal, type JSX } from "solid-js";
import { Icon } from "../theme/icons";
import Popover from "./Popover";
import "./HelpButton.css";

// A "?" next to a setting that opens its explanation, for text too long to show beside it all the time.
export default function HelpButton(props: { label: string; children: JSX.Element }) {
  const [open, setOpen] = createSignal(false);
  return (
    <span class="mw-help">
      <button type="button" class="icon-button" title={props.label} aria-label={props.label} aria-expanded={open()} onClick={() => setOpen(!open())}>
        <Icon name="help" size={15} />
      </button>
      <Popover open={open()} onClose={() => setOpen(false)} label={props.label} placement="below" align="end">
        <div class="mw-help-text">{props.children}</div>
      </Popover>
    </span>
  );
}
