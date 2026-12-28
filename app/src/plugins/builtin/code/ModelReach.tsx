// Says where the model picked for code suggestions can't be used, and why: in the workspace given, else in each one.
import { For, Show, createResource } from "solid-js";
import { aiChoice, aiModelReach } from "../../../core/ai";
import { workspaceList } from "../../../core/workspaces";

export default function ModelReach(props: { model: string; workspaceId?: string }) {
  const places = () => workspaceList().filter((w) => !props.workspaceId || w.id === props.workspaceId);
  const [reach] = createResource(
    () => ({ model: props.model, places: places().map((w) => ({ id: w.id, name: w.info.name, choice: aiChoice(w.id) })) }),
    ({ model, places: asked }) => Promise.all(asked.map(async ({ id, name }) => ({ name, reach: await aiModelReach(model, id).catch(() => "none" as const) }))));
  const lacking = () => (reach() ?? []).filter((place) => place.reach !== "offered");
  // A model of one workspace is missing in the others by nature; one that is nowhere is worth a warning.
  const missing = () => !reach()?.some((place) => place.reach === "offered");
  return (
    <Show when={reach()} fallback={<Show when={!props.workspaceId}><span class="hint">Checking...</span></Show>}>
      <For each={lacking()} fallback={<Show when={!props.workspaceId}><span class="hint">All your workspaces.</span></Show>}>{(place) =>
        <p class={place.reach === "own" || missing() ? "warning" : "hint"}>
          {place.reach === "own"
            ? `${place.name} uses only the workspace's AI on this device, so ${props.model} isn't asked there. Change that in Settings > AI, In workspaces.`
            : `No AI source offers ${props.model} in ${place.name} now, so the Code role's model is asked there.`}
        </p>}
      </For>
    </Show>
  );
}
