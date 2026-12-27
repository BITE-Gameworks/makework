// Faces for coding agent bots, by the program they work for, so members can tell them apart at a glance. Drawn like
// the other robot faces, in colors that bring the program to mind, never its logo. A bot's avatar names one
// ("gen:claude"); without that its name does.
export interface BotPreset {
  label: string;
  colors: { body: string; shade: string; accent: string; glow: string };
  // Index into BotIcon's heads.
  head: number;
  ears: "round" | "phones" | "none";
  antenna: "burst" | "ball" | "twin" | "none";
  eyes: "block" | "prompt" | "goggles" | "brackets";
}

export const botPresets: Record<string, BotPreset> = {
  claude: { label: "Claude", colors: { body: "#d97757", shade: "#b85c3e", accent: "#e58a68", glow: "#ffd9b8" }, head: 1, ears: "none", antenna: "burst", eyes: "block" },
  codex: { label: "Codex", colors: { body: "#eef1f0", shade: "#cbd3d0", accent: "#19a184", glow: "#5ff0c8" }, head: 3, ears: "round", antenna: "ball", eyes: "prompt" },
  copilot: { label: "Copilot", colors: { body: "#7a5cf0", shade: "#5b3fc9", accent: "#4fc3f7", glow: "#8fe9ff" }, head: 3, ears: "phones", antenna: "none", eyes: "goggles" },
  opencode: { label: "OpenCode", colors: { body: "#6b7078", shade: "#50555c", accent: "#f2c14e", glow: "#ffffff" }, head: 2, ears: "none", antenna: "twin", eyes: "brackets" },
};

// An avatar that asks for a generated face, whatever the bot is called.
export const plainFace = (seed: string) => `gen:plain.${seed}`;
export const presetFace = (preset: string) => `gen:${preset}`;
// An avatar that leaves it to the bot's name.
export const faceByName = "gen:auto";

// The preset an avatar names, "plain" for a generated face, or "" when the name decides.
export function chosenFace(avatar: string): string {
  const [name] = avatar.replace(/^gen:/, "").split(".");
  return name === "plain" || Object.hasOwn(botPresets, name) ? name : "";
}

export function presetFor(avatar: string, name: string): BotPreset | undefined {
  const chosen = chosenFace(avatar);
  if (chosen) return botPresets[chosen];
  const words = name.toLowerCase().replace(/open\s+code/, "opencode").split(/[^a-z]+/);
  const found = Object.keys(botPresets).find((preset) => words.includes(preset));
  return found ? botPresets[found] : undefined;
}
