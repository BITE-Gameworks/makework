// The model for code suggestions, in the code plugin's settings: any that the AI settings' roles can use.
import { aiWorkspaceRoles, ownRoles } from "../../../core/ai";
import { createResource } from "solid-js";
import ModelPicker, { createEveryModel } from "../../../ui/ModelPicker";
import { codeSetting, setCodeSetting } from "./settings";

export default function CodeModel() {
  const list = createEveryModel("text");
  const [workspaces] = createResource(() => aiWorkspaceRoles().catch(() => []));
  const own = () => ownRoles().code || ownRoles().smart;
  const now = () => own() ? `Now ${own()}` : (workspaces() ?? []).map((w) => `${w.name}: ${w.model("code") || "none picked"}`).join(", ");
  return (
    <ModelPicker label="Model" list={list} model={String(codeSetting("ai.model") ?? "")} place={String(codeSetting("ai.place") ?? "") || undefined}
      empty="The Code role's model (Settings > AI)" emptyDetail={now()}
      onPick={(model, place) => {
        setCodeSetting("ai.model", model || undefined);
        setCodeSetting("ai.place", model ? place : undefined);
      }} />
  );
}
