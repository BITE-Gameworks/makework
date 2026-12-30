import type { ChannelContext } from "../../types";
import { deleteObjects } from "./data";

type History = ChannelContext["history"];

// Redo assigns a fresh id. Later steps share the reference even when the view remounts.
const references = new WeakMap<History, Map<number, { id: number }>>();

export function objectHistory(history: History, api: ChannelContext["api"]) {
  const objects = references.get(history) ?? new Map<number, { id: number }>();
  references.set(history, objects);
  const reference = (id: number) => objects.get(id) ?? { id };
  const added = (label: string, id: number, recreate: () => Promise<{ id: number }>) => {
    const current = reference(id);
    objects.set(id, current);
    history.push({
      label,
      undo: async () => {
        await deleteObjects(api, [current.id]);
        objects.delete(current.id);
      },
      redo: async () => {
        current.id = (await recreate()).id;
        objects.set(current.id, current);
      },
    });
  };
  return { reference, added };
}
