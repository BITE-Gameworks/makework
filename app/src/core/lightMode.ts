// Lightweight mode (Settings > Application): this device loads only chat, voice and tasks channels, besides private
// messages. The code of the other types is never fetched (plugins/builtin/index.ts); their data still syncs, so nothing
// is missing once it is off. On by default on phones.
import { reloadOnPurpose } from "./leaving";
import { readJson, writeJson } from "./storage";

const key = "mw.lightMode";
const lightTypes = new Set(["chat", "voice", "tasks"]);
// The shorter side of a phone's screen; tablets are wider.
const phoneSide = 600;

function isPhone(): boolean {
  if (typeof matchMedia !== "function" || typeof screen === "undefined") return false;
  return matchMedia("(pointer: coarse)").matches && Math.min(screen.width, screen.height) < phoneSide;
}

const on = readJson<unknown>(key, null) ?? isPhone();

export const lightMode = (): boolean => on === true;

// Whether channels of this type can be opened here.
export const typeLoads = (type: string): boolean => !lightMode() || lightTypes.has(type);

// Reloads the app: code that was loaded can't be unloaded.
export function setLightMode(value: boolean): void {
  writeJson(key, value);
  reloadOnPurpose();
}
