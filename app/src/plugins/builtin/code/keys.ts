// The code view's shortcuts (core/keymap.ts), rebound from its Shortcuts panel. The editor's own keys are its own.
import { createKeymap } from "../../../core/keymap";

export const codeKeymap = createKeymap("code", "Code", [
  { id: "find", label: "Find in files", keys: ["Mod+Shift+F"] },
  // VS Code's other "Go to file" key: Mod+P is the app's quick switcher.
  { id: "find-file", label: "Find a file by name", keys: ["Mod+E"] },
  { id: "save", label: "Save the open file", keys: ["Mod+S"] },
  { id: "suggest", label: "Suggest code now (AI)", keys: ["Alt+\\"] },
]);
