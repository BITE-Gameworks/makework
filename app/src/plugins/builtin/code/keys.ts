// The code view's shortcuts (core/keymap.ts), rebound from its Shortcuts panel. The editor's own keys are its own.
import { createKeymap } from "../../../core/keymap";

export const codeKeymap = createKeymap("code", "Code", [
  { id: "find", label: "Find in files", keys: ["Mod+Shift+F"] },
]);
