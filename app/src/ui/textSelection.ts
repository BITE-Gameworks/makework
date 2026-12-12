// Text the member selected on the page: views with their own copy (a layer, a picture) leave Ctrl+C and right-click to
// it, and the shell offers Copy for it on a right-click nothing else handles.
import { copyText } from "../core/clipboard";
import { openContextMenu } from "./contextMenu";

export function selectedText(): string {
  const selection = window.getSelection();
  return selection && !selection.isCollapsed ? selection.toString() : "";
}

export const hasTextSelection = () => selectedText().trim() !== "";

// On a right-click over selected text that no menu of its own took.
export function watchTextMenu(): () => void {
  const onMenu = (e: MouseEvent) => {
    if (e.defaultPrevented) return;
    const text = selectedText();
    if (!text.trim()) return;
    const range = window.getSelection()!.getRangeAt(0);
    const over = [...range.getClientRects()].some((r) => e.clientX >= r.left - 4 && e.clientX <= r.right + 4 && e.clientY >= r.top - 4 && e.clientY <= r.bottom + 4);
    if (!over) return;
    openContextMenu(e, [{ label: "Copy", icon: "copy", action: () => void copyText(text) }]);
  };
  document.addEventListener("contextmenu", onMenu);
  return () => document.removeEventListener("contextmenu", onMenu);
}
