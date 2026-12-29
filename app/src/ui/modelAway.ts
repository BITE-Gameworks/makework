// What to tell when the model someone picked isn't responding: that, and where it is hosted.
import { createResource } from "solid-js";
import { aiChoice, aiPlaceName } from "../core/ai";

export interface PickedModel { model: string; place?: string }

// `host`: undefined while it is looked up, null when the source it was picked at was removed. `here`: said of one
// workspace, where a model that responds elsewhere may not be usable; `rule` says why when the user set that.
export function awayText({ model, place }: PickedModel, host: string | null | undefined, here = false, rule = ""): string {
  const where = !place ? "No AI source that responds has it."
    : host === null ? "The AI source it was picked at was removed."
      : host ? `Hosted on ${host}.` : "";
  return [`${model} is unavailable${here ? " here" : ""}.`, where, rule].filter(Boolean).join(" ");
}

function ruleOf(place: string | undefined, workspaceId: string): string {
  const choice = aiChoice(workspaceId);
  if (choice === "workspace" && place?.startsWith("own:")) return "This workspace uses only its own AI (Settings > AI).";
  if (choice === "own" && place?.startsWith(`${workspaceId}/`)) return "This workspace uses only your own AI (Settings > AI).";
  return "";
}

// The text for a pick that is away, "" while `pick` gives null.
export function createAwayText(pick: () => PickedModel | null, workspaceId?: string): () => string {
  const [host] = createResource(() => pick()?.place, (place) => aiPlaceName(place).catch(() => null));
  return () => {
    const picked = pick();
    return picked ? awayText(picked, host.loading ? undefined : host(), !!workspaceId, workspaceId ? ruleOf(picked.place, workspaceId) : "") : "";
  };
}
