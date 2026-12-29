// Switches the model for code suggestions, or turns them off, from the code view's status bar. The same choice as in the
// code plugin's settings, with the models that respond and that this workspace's work can use.
import Select from "../../../ui/Select";
import { pickedModel } from "./ai";
import { pickOf } from "./modelChoices";
import { pickSuggestionModel } from "./settings";
import type { SuggestionModels } from "./suggestionModels";

// Lists longer than this get a search field.
const searchAbove = 12;

export default function ModelSwitch(props: { models: SuggestionModels }) {
  const away = () => props.models.awayText();
  return (
    <Select class={away() ? "code-model away" : "code-model"} label={away() || "Model for AI suggestions (the open file and the ticked docs are sent to it)"}
      value={props.models.value()} options={props.models.options()} placeholder={pickedModel()} note={away()}
      search={props.models.options().length > searchAbove} onChange={(value) => pickSuggestionModel(pickOf(value))} onOpen={props.models.refresh} />
  );
}
