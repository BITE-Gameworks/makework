// Whether this is a development run: the dev server, or a built page in a desktop app that isn't installed. It runs next
// to the installed app on the same account, so it reads what the account keeps on the user server (the workspace list,
// preferences) but never changes it: what is tried here stays on this device.
// It reads the desktop bridge itself: core/desktop imports api/client, which imports this.
import type { DesktopBridge } from "./desktop";

const desktop = typeof window !== "undefined" ? (window as { makeworkDesktop?: DesktopBridge }).makeworkDesktop : undefined;
export const devBuild = import.meta.env.DEV || desktop?.dev === true;
