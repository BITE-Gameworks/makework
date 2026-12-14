// The app's rich text editor drawn for a channel view (ChannelContext.editor).
import { render } from "solid-js/web";
import RichEditor, { type EditorApi } from "../editor/RichEditor";
import { createFileDrop, DropHint } from "../ui/FileDrop";
import MountPoint from "./MountPoint";
import type { EditorHandle, EditorOptions } from "./types";

export function mountEditor(element: HTMLElement, workspaceId: string, options: EditorOptions): EditorHandle {
  let api: EditorApi | undefined;
  const drop = createFileDrop((data) => options.onPasteFiles?.([...data.files]));
  const dispose = render(() => (
    <div class="host-editor" {...(options.onPasteFiles ? drop.on : {})}>
    <RichEditor workspaceId={workspaceId} value={options.value} placeholder={options.placeholder} minRows={options.minRows}
      onSubmit={options.onSubmit} onBlur={options.onBlur} onKeyDown={options.onKeyDown} onPasteFiles={options.onPasteFiles}
      actions={options.actions ? <MountPoint mount={options.actions} class="host-editor-actions" /> : undefined}
      ref={(editor) => (api = editor)} />
    <DropHint show={drop.over()} label="Drop to add" />
    </div>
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
