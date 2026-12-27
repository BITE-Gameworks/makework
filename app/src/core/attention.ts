// Something waits for the member's answer, such as a permission an agent asked for: a sound, a system notification, and
// the app's taskbar button asking for attention until the window is looked at.
import { playSound } from "../theme/sounds";
import { desktop } from "./desktop";
import { notificationsOn, notify, type Notice } from "./notifier";
import { onlineStatus } from "./onlineStatus";
import { isPopout } from "./popout";

export function needsAnswer(notice: Pick<Notice, "tag" | "title" | "body" | "onClick">): void {
  if (isPopout()) return;
  playSound("notification");
  if (!document.hasFocus() && notificationsOn() && onlineStatus() !== "dnd") desktop?.askAttention?.();
  notify({ kind: "workspace", ...notice });
}
