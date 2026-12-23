import { Show, createEffect, createMemo, createSignal } from "solid-js";
import { Checkbox } from "../../../ui/Checkbox";
import ConfirmPrompt from "../../../ui/ConfirmPrompt";
import type { ChannelContext } from "../../types";
import { countImages, type Task } from "./data";

// Asks before a task or issue is deleted, and whether its images go with it.
export default function DeletePrompt(props: {
  context: ChannelContext; task: Task | null; open: boolean; anchor?: HTMLElement; onDelete: (withImages: boolean) => void; onCancel: () => void;
}) {
  const [images, setImages] = createSignal(0);
  const [withImages, setWithImages] = createSignal(false);
  const id = () => (props.open ? props.task?.id : undefined);
  // Still named while the prompt fades out.
  const task = createMemo<Task | null>((last) => (props.open ? props.task : last), null);
  createEffect(() => {
    const asked = id();
    if (asked === undefined) return;
    setImages(0);
    setWithImages(false);
    void countImages(props.context.api, asked).catch(() => 0).then((count) => id() === asked && setImages(count));
  });
  return (
    <ConfirmPrompt open={props.open} anchor={props.anchor} question={`Are you sure you want to delete "${task()?.title ?? ""}"?`}
      confirmLabel="Delete" onConfirm={() => props.onDelete(withImages())} onCancel={props.onCancel}>
      <Show when={images() > 0}>
        <div class="task-delete-images mw-fade-in">
          <Checkbox checked={withImages()} onChange={setWithImages} label={images() === 1 ? "Also delete its image" : `Also delete its ${images()} images`} />
          <span class="hint">For everyone, except where they are used elsewhere. Undo brings the {task()?.kind} back, but not its images.</span>
        </div>
      </Show>
    </ConfirmPrompt>
  );
}
