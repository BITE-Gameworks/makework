// AI suggestions in the code view's status bar: whether the model answers, which one it is and where it runs, and a
// button to ask for a suggestion now.
import { Match, Show, Switch as Choose, createResource, createSignal } from "solid-js";
import { aiAnswerer } from "../../../core/ai";
import { chordLabel } from "../../../core/keymap";
import { Icon } from "../../../theme/icons";
import Popover from "../../../ui/Popover";
import { pickedModel, suggestionTarget, type SuggestionState } from "./ai";
import { codeKeymap } from "./keys";

type Shown = SuggestionState | { status: "reading" };
export const readingText = "The model is reading the ticked docs. Suggestions come once it is done.";

const shortText: Partial<Record<Shown["status"], string>> = { loading: "Starting the model", reading: "Reading the docs", failed: "No answer" };

function describe(state: Shown): string {
  switch (state.status) {
    case "idle": return "Suggestions come when you pause while typing. Tab takes one.";
    case "reading": return readingText;
    case "asking": return "Asking the model.";
    case "loading": return "The model is starting. Suggestions come once it is loaded.";
    case "ready": return "Ready. Tab takes a suggestion.";
    case "none": return "The model had nothing to add at this place.";
    case "failed": return state.message;
  }
}

// `reading`: the model reads the ticked docs, and what is asked meanwhile waits.
export default function AiStatus(props: { workspaceId: string; state: SuggestionState; reading: boolean; away: string; canAsk: boolean; onAsk: () => void }) {
  const state = (): Shown => (props.reading && props.state.status !== "loading" ? { status: "reading" } : props.state);
  const [open, setOpen] = createSignal(false);
  // Looked up each time it opens and when the picked model changes: sources come and go.
  const [answerer] = createResource(() => open() && { model: pickedModel() }, () => aiAnswerer(suggestionTarget(props.workspaceId)).catch(() => null));
  const failed = () => state().status === "failed";
  return (
    <span class="code-language">
      <button class="code-problems-button" classList={{ on: open(), warning: failed() }} aria-expanded={open()} aria-label={`AI suggestions: ${describe(state())}`}
        title={`AI suggestions: ${describe(state())}`} onClick={() => setOpen(!open())}>
        <Choose fallback={<Icon name="ai-generate" size={14} />}>
          <Match when={["asking", "loading", "reading"].includes(state().status)}><span class="mw-spinner" aria-hidden="true" /></Match>
        </Choose>
        <Show when={shortText[state().status]}>{(text) => <span>{text()}</span>}</Show>
      </button>
      <Popover open={open()} onClose={() => setOpen(false)} label="AI suggestions" placement="above" align="end">
        <div class="code-language-panel">
          <div class="code-language-head">
            <span class="code-language-name">AI suggestions</span>
            <Show when={answerer()}>{(by) =>
              <span class="code-language-message">{by().model || "The server's own model"} on {by().source}{by().shared ? " (the workspace's)" : ""}</span>}
            </Show>
          </div>
          <p class="code-language-state" classList={{ warning: failed() }}>{describe(state())}</p>
          <Show when={props.away}><p class="code-language-state mw-model-away">{props.away}</p></Show>
          <div class="code-language-actions">
            <button class="mw-button mw-box" disabled={!props.canAsk} title={chordLabel(codeKeymap.keysOf("suggest")[0] ?? "") || undefined}
              onClick={() => { setOpen(false); props.onAsk(); }}>
              <Icon name="ai-generate" />Try now
            </button>
          </div>
        </div>
      </Popover>
    </span>
  );
}
