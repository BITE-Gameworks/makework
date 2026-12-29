// Which pictures have changes on their way to storage, for the star beside their names. Kept outside the editor: it
// goes on saving after its picture was closed.
import { createStore } from "solid-js/store";

const [saving, setSaving] = createStore<Record<number, boolean>>({});

export const isSaving = (fileId: number): boolean => saving[fileId] === true;
export const markSaving = (fileId: number, on: boolean): void => {
  if (isSaving(fileId) !== on) setSaving(fileId, on);
};
