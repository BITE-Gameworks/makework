// The models a code view can switch its suggestions to, and whether the picked one responds.
import { createEffect, createMemo, createResource, createSignal, on, onCleanup } from "solid-js";
import { aiAnswerer, aiChoice, ownRolePlace, ownRoles, ownSources } from "../../../core/ai";
import { createAwayText } from "../../../ui/modelAway";
import { createEveryModel } from "../../../ui/ModelPicker";
import type { SelectOption } from "../../../ui/Select";
import { pickedModel, pickedPlace, type SuggestionState } from "./ai";
import { keptOptions, modelChoices } from "./modelChoices";
import { suggestionsOn } from "./settings";

// How often a model that is away is looked for: its host may still be starting or connecting.
const lookAgainMs = 15_000;

export type SuggestionModels = ReturnType<typeof createSuggestionModels>;

// `seen`: the view is on screen. `status`: how the last suggestion went.
export function createSuggestionModels(workspaceId: string, seen: () => boolean, status: () => SuggestionState["status"]) {
  const list = createEveryModel("text", { workspaceId, onRequest: true });
  const [opened, setOpened] = createSignal(false);
  // Finding the role's model asks the sources, so only once it is shown: on the button, or in the opened list.
  const [role, { refetch: findRole }] = createResource(
    () => (opened() || (suggestionsOn() && !pickedModel()))
      && JSON.stringify([aiChoice(workspaceId), ownRoles().code, ownRolePlace("code"), ownRoles().smart, ownRolePlace("smart"), ownSources()]),
    () => aiAnswerer({ workspaceId, role: "code" }).then((by) => by.model, () => ""));
  const choices = createMemo(() => modelChoices({
    on: suggestionsOn(), picked: { model: pickedModel(), place: pickedPlace() }, offered: list.entries(), asked: list.asked(), role: role.latest ?? "",
  }));
  const options = createMemo<SelectOption<string>[]>((before) => keptOptions(before, choices().options), []);
  const away = createMemo(() => choices().away);

  // Nothing is asked on a timer while the pick responds: only when the view shows or the pick changes, and once a
  // suggestion was asked for.
  const watching = () => seen() && suggestionsOn() && !!pickedModel();
  createEffect(on(() => [watching(), pickedModel(), pickedPlace(), aiChoice(workspaceId), status()] as const, ([watched, , , , now]) => {
    if (watched && now !== "asking" && now !== "loading") list.refresh();
  }));
  createEffect(() => {
    if (!away() || !watching()) return;
    const timer = setInterval(() => !document.hidden && list.refresh(), lookAgainMs);
    onCleanup(() => clearInterval(timer));
  });

  return {
    value: () => choices().value,
    options,
    // Why the pick can't be used now, "" while it can.
    awayText: createAwayText(() => (away() ? { model: pickedModel(), place: pickedPlace() } : null), workspaceId),
    refresh: () => {
      setOpened(true);
      list.refresh();
      void findRole();
    },
  };
}
