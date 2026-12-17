// Files being copied into the content store before they are posted, per place (what shows them, such as
// "<workspace>:<channel>:<folder>" for a Files folder), so views can show their progress and a cancel button. Cancelling stops the copy and deletes what was copied.
// The app's other windows show them too (core/windowTransfers.ts): a tab popped out while its upload runs keeps the card.
import { createStore, produce } from "solid-js/store";
import { transferShare } from "./windowTransfers";

export interface RunningUpload {
  // Unique across the app's windows.
  id: string;
  place: string;
  // Only on uploads this window runs.
  file?: File;
  name: string;
  size: number;
  progress: number;
}

const [uploads, setUploads] = createStore<RunningUpload[]>([]);
const controllers = new Map<string, AbortController>();
let nextId = 1;

function share() {
  transferShare().setUploads(uploads.map(({ id, place, name, size, progress }) => ({ id, place, name, size, progress })));
}

transferShare().onEvent((event) => {
  if (event.kind === "cancelUpload") controllers.get(event.id)?.abort();
});

export function startUpload(place: string, file: File) {
  const id = `${transferShare().windowId}-${nextId++}`;
  const controller = new AbortController();
  controllers.set(id, controller);
  setUploads(uploads.length, { id, place, file, name: file.name, size: file.size, progress: 0 });
  share();
  return {
    signal: controller.signal,
    setProgress: (progress: number) => {
      setUploads((u) => u.id === id, "progress", progress);
      share();
    },
    finish: () => {
      controllers.delete(id);
      setUploads(produce((list) => {
        const i = list.findIndex((u) => u.id === id);
        if (i >= 0) list.splice(i, 1);
      }));
      share();
    },
  };
}

// This window's uploads in `place`, then the other windows'.
export const uploadsIn = (place: string): RunningUpload[] => [
  ...uploads.filter((u) => u.place === place),
  ...transferShare().otherUploads(place),
];

// Cancels it here, or asks the window that runs it.
export function cancelUpload(id: string): void {
  const controller = controllers.get(id);
  if (controller) controller.abort();
  else transferShare().announce({ kind: "cancelUpload", id });
}

// Every upload this window runs (the tray shows their total progress, core/trayStatus.ts).
export const runningUploads = (): readonly RunningUpload[] => uploads;
