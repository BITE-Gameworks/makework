// Low memory (Settings > Application): workspaces not on screen are closed once they have caught up, and opened
// again now and then to catch up (core/serverless.ts). Per device: a small laptop wants it, a desktop doesn't.
import { createSignal } from "solid-js";
import { readJson, writeJson } from "./storage";

const key = "mw.lowMemory";
const [on, setOn] = createSignal(readJson<unknown>(key, false) === true);

export const lowMemory = on;

export function setLowMemory(value: boolean): void {
  setOn(value);
  writeJson(key, value);
}
