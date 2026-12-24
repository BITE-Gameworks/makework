import { createKeymap } from "../../../core/keymap";
import { timelineKeys } from "../media/timelineKeys";

export const videoKeymap = createKeymap("video", "Video", [
  ...timelineKeys,
  { id: "title", label: "Add a title at the cursor", keys: ["T"] },
  { id: "transition", label: "Add a transition into the selected regions", keys: ["Mod+T"] },
  { id: "freeze", label: "Hold the frame at the cursor", keys: ["Shift+F"] },
  { id: "fullscreen", label: "Preview full screen", keys: ["F"] },
  { id: "camera", label: "Cut to camera 1 to 9 at the cursor", keys: ["1", "2", "3", "4", "5", "6", "7", "8", "9"] },
]);
