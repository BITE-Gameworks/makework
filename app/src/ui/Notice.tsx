import { createMemo } from "solid-js";
import { Icon } from "../theme/icons";
import Collapse from "./Collapse";

// A message over a view that stays until it is closed, so it can be read and copied. Styled in views.css.
export default function Notice(props: { message: string | null | undefined; onDismiss: () => void; tone?: "error" | "info" }) {
  // The last message stays shown while the notice folds away.
  const shown = createMemo<string>((last) => props.message || last, "");
  const error = () => (props.tone ?? "error") === "error";
  return (
    <Collapse open={!!props.message}>
      <div class="mw-notice mw-box" classList={{ info: !error() }} role={error() ? "alert" : "status"}>
        <Icon name={error() ? "warning" : "info"} size={16} />
        <span class="mw-notice-text">{shown()}</span>
        <button class="icon-button" title="Dismiss" aria-label="Dismiss" onClick={() => props.onDismiss()}><Icon name="close" size={14} /></button>
      </div>
    </Collapse>
  );
}
