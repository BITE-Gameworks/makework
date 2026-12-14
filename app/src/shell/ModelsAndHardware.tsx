// The button that opens an AI Node's page, the same wherever the AI Node is listed. `from`: where its page goes back to.
import { showOverlay, type Overlay } from "../core/ui";
import { Icon } from "../theme/icons";

export default function ModelsAndHardware(props: { sourceId: string; from?: Overlay }) {
  return (
    <button class="mw-button mw-box ai-node-open" onClick={() => showOverlay({ kind: "aiNode", sourceId: props.sourceId, from: props.from })}>
      <span class="ai-node-open-text">
        <span>Models and hardware</span>
        <span class="ai-node-open-hint">Get models, install llama.cpp and stable-diffusion.cpp, see what fits</span>
      </span>
      <Icon name="enter" size={22} />
    </button>
  );
}
