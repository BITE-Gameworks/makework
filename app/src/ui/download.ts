import { contentBlob, refHash } from "../core/content";
import { desktop } from "../core/desktop";
import { showToast } from "../core/notices";
import { chooseFile } from "../core/save";
import { saveBlob } from "./saveBlob";

export { saveBlob };

// Saves stored content through a blob: URL. A link straight to mwc:// is another origin, so its `download` is ignored
// and the click navigates the page, which leaves calls and rooms on `beforeunload`.
// On desktop stored content is copied straight to the picked file instead.
export function saveContent(url: string, fileName: string, mime: string): void {
  const hash = refHash(url);
  if (hash && desktop?.save) {
    void saveStored(hash, fileName).catch((e: unknown) => showToast(e instanceof Error ? e.message : String(e)));
    return;
  }
  contentBlob(url, mime).then((blob) => saveBlob(blob, fileName), (e: unknown) => showToast(e instanceof Error ? e.message : String(e)));
}

async function saveStored(hash: string, fileName: string): Promise<void> {
  const target = await chooseFile(fileName);
  if (!target) return;
  try {
    await target.write([fileName], hash);
  } finally {
    target.done();
  }
}
