// What an AI Node works on now and did last, on its page: for whom, with which model and on which card, how far it is, and
// a way to stop it.
import { For, Show, createSignal } from "solid-js";
import type { AiNodeActivity } from "../core/ai/aiNode";
import Collapse from "../ui/Collapse";
import Disclosure from "../ui/Disclosure";
import { ProgressBar } from "../ui/UploadList";

const kinds: Record<AiNodeActivity["kind"], string> = {
  text: "Writing", embeddings: "Reading for search", image: "Making pictures", upscale: "Upscaling a picture", layers: "Taking a picture apart", video: "Making a video", audio: "Making sound",
};
const ends: Partial<Record<AiNodeActivity["state"], string>> = { failed: "failed", stopped: "stopped" };
const stages: Record<string, string> = { loading: "loading the model", vae_decode: "finishing", tiling: "finishing" };

function timeText(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes} min ${seconds % 60} s` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export default function AiNodeActivityCard(props: { activity: AiNodeActivity[]; onStop: (id: string) => void }) {
  const [recentOpen, setRecentOpen] = createSignal(false);
  const running = () => props.activity.filter((a) => a.state === "waiting" || a.state === "working");
  const recent = () => props.activity.filter((a) => a.state !== "waiting" && a.state !== "working");
  const now = (a: AiNodeActivity) => (a.state === "waiting" ? "waiting its turn" : stages[a.stage]);
  return (
    <section class="ai-node-card mw-box">
      <h3>Activity</h3>
      <For each={running()} fallback={<p class="hint">Nothing is running.</p>}>
        {(a) => (
          <div class="ai-node-task">
            <div class="ai-node-row">
              <strong>{a.who}</strong>
              <span class="hint">{timeText(a.seconds)}</span>
              <button class="mw-button mw-box ai-node-row-end" onClick={() => props.onStop(a.id)}>Stop</button>
            </div>
            <span>{kinds[a.kind]}{a.model ? ` with ${a.model}` : ""}</span>
            <Show when={a.card || now(a)}><span class="hint">{[a.card, now(a)].filter(Boolean).join(", ")}</span></Show>
            <Show when={a.share !== null}>
              <div class="ai-node-progress"><ProgressBar value={a.share!} label={`${kinds[a.kind]} for ${a.who}`} /><span class="hint">{Math.floor(a.share! * 100)}%</span></div>
            </Show>
          </div>
        )}
      </For>
      <Show when={recent().length}>
        <div>
          <Disclosure open={recentOpen()} onToggle={() => setRecentOpen(!recentOpen())}>Done lately</Disclosure>
          <Collapse open={recentOpen()}>
            <div class="ai-node-programs">
              <For each={recent()}>
                {(a) => <><span>{a.who}: {[kinds[a.kind].toLowerCase(), a.model, a.card].filter(Boolean).join(", ")}</span><span class="hint">{ends[a.state] ?? timeText(a.seconds)}</span></>}
              </For>
            </div>
          </Collapse>
        </div>
      </Show>
    </section>
  );
}
