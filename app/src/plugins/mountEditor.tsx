// The app's rich text editor drawn for a channel view (ChannelContext.editor).
import { render } from "solid-js/web";
import RichEditor, { type EditorApi } from "../editor/RichEditor";
import MountPoint from "./MountPoint";
import type { EditorHandle, EditorOptions } from "./types";

export function mountEditor(element: HTMLElement, workspaceId: string, options: EditorOptions): EditorHandle {
  let api: EditorApi | undefined;
  const dispose = render(() => (
    <RichEditor workspaceId={workspaceId} value={options.value} placeholder={options.placeholder} minRows={options.minRows}
      onSubmit={options.onSubmit} onBlur={options.onBlur} onKeyDown={options.onKeyDown} onPasteFiles={options.onPasteFiles}
      actions={options.actions ? <MountPoint mount={options.actions} class="host-editor-actions" /> : undefined}
      ref={(editor) => (api = editor)} />
  ), element);
  return {
    focus: (atEnd) => api?.focus(atEnd),
    clear: () => api?.clear(),
    markdown: () => api?.markdown() ?? "",
    setMarkdown: (markdown) => api?.setMarkdown(markdown),
    insertText: (text) => api?.insertText(text),
    insertLink: (url, title) => api?.insertLink(url, title),
    dispose,
  };
}
