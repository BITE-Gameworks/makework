import { createEffect, on, onCleanup, onMount, type JSX } from "solid-js";
import { solidMount } from "./solid";
import type { ChannelContext, EditorHandle, EditorOptions } from "./types";

// The app's rich text editor (ChannelContext.editor), for views that may run as a plugin package. `ref` gets its
// handle once it is drawn.
export default function HostEditor(props: Omit<EditorOptions, "actions"> & {
  context: Pick<ChannelContext, "editor">;
  actions?: () => JSX.Element;
  ref?: (editor: EditorHandle) => void;
  class?: string;
}) {
  let element!: HTMLDivElement;
  onMount(() => {
    const editor = props.context.editor(element, {
      value: props.value, placeholder: props.placeholder, minRows: props.minRows,
      onSubmit: props.onSubmit && ((markdown) => props.onSubmit?.(markdown)),
      onBlur: props.onBlur && ((markdown) => props.onBlur?.(markdown)),
      onKeyDown: props.onKeyDown && ((event) => props.onKeyDown?.(event)),
      onPasteFiles: props.onPasteFiles && ((files) => props.onPasteFiles?.(files)),
      actions: props.actions && solidMount(props.actions),
    });
    // Follow undo and redo without replacing a draft the user is still editing.
    createEffect(on(() => props.value, (next, previous) => {
      if (next !== undefined && editor.markdown() === previous) editor.setMarkdown(next);
    }, { defer: true }));
    props.ref?.(editor);
    onCleanup(editor.dispose);
  });
  return <div ref={element} class={props.class} />;
}
