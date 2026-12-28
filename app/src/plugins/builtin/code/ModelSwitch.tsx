// Switches the model for code suggestions, or turns them off, from the code view's status bar. The same choice as in the
// code plugin's settings, with the models this workspace's work can use.
import { createMemo, createResource, createSignal } from "solid-js";
import { aiAnswerer, aiChoice, ownRolePlace, ownRoles, ownSources } from "../../../core/ai";
import { createEveryModel } from "../../../ui/ModelPicker";
import Select, { type SelectOption } from "../../../ui/Select";
import { pickedModel, pickedPlace } from "./ai";
import { keptOptions, modelChoices, pickOf } from "./modelChoices";
import { pickSuggestionModel, suggestionsOn } from "./settings";

// Lists longer than this get a search field.
const searchAbove = 12;

export default function ModelSwitch(props: { workspaceId: string }) {
  const list = createEveryModel("text", { workspaceId: props.workspaceId, onRequest: true });
  const [opened, setOpened] = createSignal(false);
  // Finding the role's model asks the sources, so only once it is shown: on the button, or in the opened list.
  const [role, { refetch: findRole }] = createResource(
    () => (opened() || (suggestionsOn() && !pickedModel()))
      && JSON.stringify([aiChoice(props.workspaceId), ownRoles().code, ownRolePlace("code"), ownRoles().smart, ownRolePlace("smart"), ownSources()]),
    () => aiAnswerer({ workspaceId: props.workspaceId, role: "code" }).then((by) => by.model, () => ""));
  const choices = createMemo(() => modelChoices({
    on: suggestionsOn(), picked: { model: pickedModel(), place: pickedPlace() }, offered: list.entries(), asked: list.asked(), role: role.latest ?? "",
  }));
  const options = createMemo<SelectOption<string>[]>((before) => keptOptions(before, choices().options), []);
  return (
    <Select class="code-model" label="Model for AI suggestions (the open file is sent to it)" value={choices().value} options={options()}
      search={options().length > searchAbove} onChange={(value) => pickSuggestionModel(pickOf(value))}
      onOpen={() => {
        setOpened(true);
        list.refresh();
        void findRole();
      }} />
  );
}
