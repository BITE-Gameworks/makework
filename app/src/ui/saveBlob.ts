// Hands the user a file to save (a save dialog on desktop, the downloads folder in a browser). Kept apart from
// ui/download.ts (stored content) so plugin packages can use it without the app's content code.
export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
