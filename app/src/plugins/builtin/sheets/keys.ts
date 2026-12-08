// The sheets view's shortcuts (core/keymap.ts), rebound from its Shortcuts panel.
import { createKeymap } from "../../../core/keymap";

export const sheetsKeymap = createKeymap("sheets", "Sheets", [
  { id: "edit", label: "Edit the cell", keys: ["F2"] },
  { id: "clear", label: "Clear the cells", keys: ["Delete", "Backspace"] },
  { id: "bold", label: "Bold", keys: ["Mod+B"] },
  { id: "italic", label: "Italic", keys: ["Mod+I"] },
  { id: "underline", label: "Underline", keys: ["Mod+U"] },
]);

export const sheetsHints: [string, string][] = [
  ["Arrows, Tab, Enter", "Move to the next cell (Shift: select, or back for Enter)"],
  ["Typing", "Edit the cell"],
  ["Ctrl + click", "Add a cell to the selection"],
];
