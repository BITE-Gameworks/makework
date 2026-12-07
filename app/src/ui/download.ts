import { contentBlob } from "../core/content";
import { showToast } from "../core/notices";
import { saveBlob } from "./saveBlob";

export { saveBlob };

// Saves stored content through a blob: URL. A link straight to mwc:// is another origin, so its `download` is ignored
// and the click navigates the page, which leaves calls and rooms on `beforeunload`.
export function saveContent(url: string, fileName: string, mime: string): void {
  contentBlob(url, mime).then((blob) => saveBlob(blob, fileName), (e: unknown) => showToast(e instanceof Error ? e.message : String(e)));
}
