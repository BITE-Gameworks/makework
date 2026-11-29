import { contentBlob } from "../core/content";
import { showToast } from "../core/notices";

// Hands the user a file to save (a save dialog on desktop, the downloads folder in a browser).
export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// Saves stored content through a blob: URL. A link straight to mwc:// is another origin, so its `download` is ignored
// and the click navigates the page, which leaves calls and rooms on `beforeunload`.
export function saveContent(url: string, fileName: string, mime: string): void {
  contentBlob(url, mime).then((blob) => saveBlob(blob, fileName), (e: unknown) => showToast(e instanceof Error ? e.message : String(e)));
}
