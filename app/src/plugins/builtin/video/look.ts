// What the preview and the panels change of the picked regions.
import type { Look, Region } from "./model";

export interface LookEdit {
  regions(): Region[];
  // The key time under the cursor, kept inside the region.
  localOf(r: Region): number;
  set(change: (look: Look, u: number) => Look, label: string): void;
  // Shows a change while it is dragged; `cancel` takes it back.
  show(change: (look: Look, u: number) => Look): void;
  cancel(): void;
  canEdit(): boolean;
}
