import { Show } from "solid-js";
import { desktop } from "../core/desktop";

// For settings that apply when the desktop app starts (graphics): says so, with a button that restarts it.
export function RestartToApply(props: { when: boolean | undefined }) {
  return (
    <Show when={props.when}>
      <p class="hint">
        Applies when MakeWork starts again.
        <Show when={desktop?.restart}>
          {" "}<button class="mw-button mw-box" onClick={() => void desktop!.restart!()}>Restart now</button>
        </Show>
      </p>
    </Show>
  );
}
