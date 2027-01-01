// The code view's shortcuts (core/keymap.ts), rebound from its Shortcuts panel. The editor's own keys are its own.
import { createKeymap, isMac } from "../../../core/keymap";

const isWindows = typeof navigator !== "undefined" && /^Win/.test(navigator.platform);

export const codeKeymap = createKeymap("code", "Code", [
  { id: "find", label: "Find in files", keys: ["Mod+Shift+F"] },
  // VS Code's other "Go to file" key: Mod+P is the app's quick switcher.
  { id: "find-file", label: "Find a file by name", keys: ["Mod+E"] },
  { id: "save", label: "Save the open file", keys: ["Mod+S"] },
  { id: "suggest", label: "Suggest code now (AI)", keys: ["Alt+\\"] },
  { id: "files", label: "Go to the file list", keys: ["Mod+Shift+E"] },
  { id: "next-file", label: "Next open file", keys: ["Mod+Space+ArrowRight", "Mod+PageDown"] },
  { id: "previous-file", label: "Previous open file", keys: ["Mod+Space+ArrowLeft", "Mod+PageUp"] },
  // VS Code's other key for it: Mod+W closes the app's own tab.
  { id: "close-file", label: "Close the open file", keys: ["Mod+F4"] },
  { id: "problems", label: "Show or hide the problems", keys: ["Mod+Shift+M"] },
  // A Mac switches windows with Cmd+`.
  { id: "terminal", label: "Show or hide the terminal", keys: [isMac ? "Ctrl+`" : "Mod+`"] },
]);

// What the list of files does while it has the keyboard. Renaming and deleting are the same in every channel.
export const filesKeymap = createKeymap("code-files", "Files", [
  { id: "cut", label: "Cut", keys: ["Mod+X"] },
  { id: "copy", label: "Copy", keys: ["Mod+C"] },
  { id: "paste", label: "Paste", keys: ["Mod+V"] },
  { id: "cancel-cut", label: "Cancel the cut", keys: ["Escape"] },
  // Ctrl+Alt is AltGr on Windows, which types letters.
  { id: "copy-path", label: "Copy the path", keys: [isWindows ? "Alt+Shift+C" : "Mod+Alt+C"] },
  { id: "collapse", label: "Close all folders", keys: ["Mod+ArrowLeft"] },
]);
