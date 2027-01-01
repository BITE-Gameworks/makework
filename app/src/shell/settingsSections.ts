// The sections of the app's settings and of a workspace's, for their menus and the search. The pages themselves
// (Settings.tsx, WorkspaceSettings.tsx) are fetched when first shown (Overlays.tsx).
import { aiEnabled } from "../core/ai";

export const settingsSections = [
  { id: "account", label: "Account", keywords: "email password sign out github recovery export" },
  { id: "profile", label: "Profile", keywords: "avatar name color status away privacy location typing" },
  { id: "appearance", label: "Appearance", keywords: "theme colors fonts icons sound pack credits" },
  { id: "audio", label: "Audio", keywords: "notifications volume microphone mic sounds push to talk noise" },
  { id: "application", label: "Application", keywords: "downloads tray startup files memory graphics wayland xwayland x11" },
  { id: "ai", label: "AI", keywords: "language models llm claude openai llama stable diffusion" },
  { id: "plugins", label: "Plugins", keywords: "install mwp" },
  { id: "server", label: "Connections", keywords: "user server turn" },
  { id: "about", label: "About", keywords: "version feedback bug crash report email" },
] as const;

// The sections shown now: AI only while AI features are on.
export const shownSettingsSections = () => settingsSections.filter((s) => s.id !== "ai" || aiEnabled());

export const workspaceSettingsSections = [
  { id: "profile", label: "Workspace members", keywords: "your profile nickname about" },
  { id: "personal", label: "For you", keywords: "leave delete priority memory personal" },
  { id: "overview", label: "Overview", keywords: "name icon color welcome" },
  { id: "roles", label: "Roles", keywords: "permissions administrator" },
  { id: "channels", label: "Channels", keywords: "visibility access private rules" },
  { id: "emoji", label: "Emoji", keywords: "custom" },
  { id: "members", label: "Members", keywords: "kick ban people" },
  { id: "plugins", label: "Plugins", keywords: "" },
  { id: "credentials", label: "Credentials", keywords: "secrets keys tokens passwords" },
  { id: "bots", label: "Bots", keywords: "agents" },
  { id: "invite", label: "Invite", keywords: "invites code link guest" },
  { id: "nodes", label: "Nodes", keywords: "storage copies" },
  { id: "ai", label: "AI", keywords: "language models llm servers roles" },
  { id: "history", label: "History", keywords: "undo revert snapshot archive log" },
] as const;

// The sections shown now: AI only while AI features are on.
export const shownWorkspaceSettingsSections = () => workspaceSettingsSections.filter((s) => s.id !== "ai" || aiEnabled());
