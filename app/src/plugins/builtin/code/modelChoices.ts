// The entries of the code view's model picker (ModelSwitch.tsx) and what each stands for.
import { isEmbeddingModel, type AiModelEntry } from "../../../core/ai";
import type { SelectOption } from "../../../ui/Select";

export interface PickedModel { model: string; place?: string }

// A model's value is JSON with its place, so these two are never one.
export const offChoice = "off";
export const roleChoice = "role";
const valueOf = ({ model, place }: PickedModel) => JSON.stringify(place === undefined ? [model] : [model, place]);

// null: suggestions off. An empty model: the Code role's.
export function pickOf(value: string): PickedModel | null {
  if (value === offChoice) return null;
  if (value === roleChoice) return { model: "" };
  const [model, place] = JSON.parse(value) as [string, string?];
  return { model, place };
}

// `offered` is empty until sources answer; `asked` says that all have, once. `role`: the model the Code role goes to.
export function modelChoices({ on, picked, offered, asked, role }: {
  on: boolean; picked: PickedModel; offered: AiModelEntry[]; asked: boolean; role: string;
}): { value: string; options: SelectOption<string>[] } {
  const chat = offered.filter((entry) => !isEmbeddingModel(entry.model));
  const alike = chat.filter((entry) => entry.model === picked.model);
  // Without a place, any source with the model answers.
  const chosen = alike.find((entry) => entry.place === picked.place) ?? (picked.place === undefined ? alike[0] : undefined);
  const missing = !!picked.model && !chosen;
  return {
    value: !on ? offChoice : !picked.model ? roleChoice : valueOf(chosen ?? picked),
    options: [
      { value: offChoice, label: "Off", selectedLabel: "AI off" },
      { value: roleChoice, label: role ? `Code role (${role})` : "Code role's model" },
      ...(missing ? [{ value: valueOf(picked), label: picked.model, detail: !asked ? undefined : alike.length ? "not offered there now" : "not offered now" }] : []),
      ...chat.map((entry) => ({ value: valueOf(entry), label: entry.model, detail: entry.from })),
    ],
  };
}

// `next` with the objects of `before` where nothing changed, so an open list keeps its rows, and the keyboard's place in
// them, while sources answer.
export function keptOptions(before: SelectOption<string>[], next: SelectOption<string>[]): SelectOption<string>[] {
  const known = new Map(before.map((option) => [option.value, option]));
  return next.map((option) => {
    const old = known.get(option.value);
    return old?.label === option.label && old.detail === option.detail ? old : option;
  });
}
