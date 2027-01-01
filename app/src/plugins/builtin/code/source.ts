// Where a code view's files come from: the channel's shared files (channelSource.ts), or a folder or files of this
// computer opened in place (folderSource.ts). The view works the same on both.
import type * as Y from "yjs";
import type { FileChange } from "./lsp";
import type { CodeFile } from "./data";
import type { FileFix } from "./fixFiles";
import type { AloneFile } from "./folderTree";
import type { CodeTree } from "./tree";

// An open file's text. The editor binds to `ytext`; closing lets go of it. Opening a file whose text wasn't closed gives
// the same `ytext`.
export interface CodeText {
  doc: Y.Doc;
  ytext: Y.Text;
  flush(): Promise<void>;
  close(): Promise<void>;
}

// "unavailable": no member who has the content is online. "unsupported": not text, or too big.
export type OpenedText = { text: CodeText; readOnly: string | null } | "unavailable" | "unsupported" | "cancelled";
// "changed" and "gone": what is on disk isn't what the text was made from, so nothing was written.
export type SaveResult = "saved" | "changed" | "gone";

export interface Step {
  undo(): Promise<unknown>;
  redo(): Promise<unknown>;
}

export interface CodeSource {
  // The files are this computer's own: only this person sees them, and they are written when they save.
  local: boolean;
  tree: CodeTree;
  // Resolves once files can be opened, with the ones that belong in tabs: unsaved ones and files opened alone.
  ready: Promise<number[]>;
  // The tabs and opened folders of this view on this device.
  remembered: { open: number[]; expanded: number[] };
  rememberOpen(ids: number[]): void;
  rememberExpanded(ids: number[]): void;

  // An entry's name as it is on disk.
  diskName(file: CodeFile): string;
  // A file opened alone, outside any folder: where it is.
  alone(file: CodeFile): { path: string; shown: string } | null;

  addFile(parent: number | null, name: string): Promise<Step & { id: number }>;
  addFolder(parent: number | null, name: string): Promise<Step & { id: number }>;
  rename(file: CodeFile, name: string): Promise<Step>;
  move(file: CodeFile, parent: number | null): Promise<Step>;
  // Copies a file, or a folder with everything in it, under a name that is free there (freeCopyName). Unsaved edits to
  // files of this computer aren't in the copy.
  copy(file: CodeFile, parent: number | null): Promise<Step & { id: number }>;
  // null: it can't be undone here (it is in the system's trash).
  remove(file: CodeFile): Promise<Step | null>;
  setLanguage(file: CodeFile, language: string): Promise<unknown>;

  // Whether it can be shown as a picture, sound or video.
  hasContent(file: CodeFile): boolean;
  blob(file: CodeFile, mime: string): Promise<Blob>;
  // `fetching` is called when the content has to come from another member first.
  openText(file: CodeFile, cancelled: () => boolean, fetching: () => void): Promise<OpenedText>;
  // The text was edited here.
  edited(file: CodeFile, text: CodeText): void;
  // Text that isn't saved yet; reactive.
  dirty(id: number): boolean;
  // Saves a file's text if it has unsaved edits. `force` writes over what changed on disk since.
  save(id: number, force?: boolean): Promise<SaveResult>;

  prepareFix(fixes: FileFix[]): Promise<() => Promise<void>>;
  exchangeText(file: CodeFile, from: string, to: string): Promise<string>;
}

// What only a folder of this computer has.
export interface DiskSource extends CodeSource {
  dirtyIds(): number[];
  // Drops a file's unsaved edits and takes what is on disk.
  reload(id: number): Promise<void>;
  // Files changed on disk, as the desktop app's watch tells it; without them, everything known is looked at again.
  diskChanged(changes?: FileChange[]): Promise<void>;
  // Runs what may open or close folders. No unsaved text is kept meanwhile.
  whileLeaving(leave: () => Promise<void>): Promise<void>;
  // The entry at a path of the folder, also in a folder that isn't loaded.
  fileAt(path: string[]): CodeFile;
  pathOf(file: CodeFile): string[];
  // The id of what the desktop app names by its place.
  idAt(place: string[] | number): number;
  // Every file a search by name looks at.
  allFiles(): Promise<CodeFile[]>;
  // The files opened alone, as the desktop app has them now.
  setAlone(files: AloneFile[]): void;
  // Closes one.
  closeAlone(id: number): Promise<void>;
}

export const isDisk = (source: CodeSource): source is DiskSource => source.local;
