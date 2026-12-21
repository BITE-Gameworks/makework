// Language features run only while someone codes. Typing, moving the cursor, opening a file or coming back to a
// code view keeps them running in that channel. After the idle time (Settings > Plugins > Code) without any of that,
// the channel's language servers and TypeScript project stop, also while its view is kept hidden; once nobody coded in
// any channel for that long, the TypeScript worker and the page's own checks stop too. All start again with the next.
// Each channel can also turn them off on this device.
import { createSignal } from "solid-js";
import { createStore } from "solid-js/store";
import { readJson, writeJson } from "../../../core/storage";
import { codeSetting } from "./settings";

export const defaultIdleMinutes = 10;

// The idle time in ms, or null for never.
export function idleTime(value: unknown = codeSetting("idle")): number | null {
  if (value === "never") return null;
  const minutes = Number(value ?? defaultIdleMinutes);
  return (Number.isFinite(minutes) && minutes > 0 ? minutes : defaultIdleMinutes) * 60_000;
}

interface Clock {
  note(): void;
  rescheduled(): void;
  stop(): void;
}

// When someone last coded, and whether that is longer ago than the idle time (told through `setIdle`).
function createClock(isIdle: () => boolean, setIdle: (idle: boolean) => void): Clock {
  let last = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    clearTimeout(timer);
    const wait = idleTime();
    if (wait === null) return;
    timer = setTimeout(() => {
      const left = last + (idleTime() ?? Infinity) - Date.now();
      if (left > 0) return schedule();
      setIdle(true);
    }, Math.max(1000, last + wait - Date.now()));
  };
  return {
    note() {
      last = Date.now();
      if (isIdle()) setIdle(false);
      schedule();
    },
    rescheduled: () => (isIdle() ? undefined : schedule()),
    stop: () => clearTimeout(timer),
  };
}

const [idle, setIdle] = createSignal(false);
const everywhere = createClock(idle, setIdle);
const [idleIn, setIdleIn] = createStore<Record<string, boolean | undefined>>({});
const clocks = new Map<string, Clock>();

function clockOf(place: string): Clock {
  let clock = clocks.get(place);
  if (!clock) {
    clock = createClock(() => idleIn[place] === true, (now) => setIdleIn(place, now));
    clocks.set(place, clock);
  }
  return clock;
}

// Someone coded just now, in the channel at `place` (`workspaceId:channelId`).
export function noteActivity(place: string) {
  everywhere.note();
  clockOf(place).note();
}

// Nobody coded in any channel for the idle time: the TypeScript worker and the page's checks stop.
export const codingIdle = idle;

// Nobody coded in this channel for the idle time: its language servers and TypeScript project stop.
export const channelIdle = (place: string) => idleIn[place] === true;

// The channel's view is gone: its clock stops with it.
export function forgetChannel(place: string) {
  clocks.get(place)?.stop();
  clocks.delete(place);
  setIdleIn(place, undefined);
}

// The idle time changed in the settings.
export function idleTimeChanged() {
  everywhere.rescheduled();
  for (const clock of clocks.values()) clock.rescheduled();
}

// A channel's switch on this device: language features on unless turned off here.
const featuresKey = (place: string) => `code.features.${place}`;
const [switches, setSwitches] = createSignal<Record<string, boolean>>({});
export function featuresOn(place: string): boolean {
  const known = switches()[place];
  return known ?? readJson<boolean>(featuresKey(place), true);
}
export function setFeaturesOn(place: string, on: boolean) {
  writeJson(featuresKey(place), on);
  setSwitches((current) => ({ ...current, [place]: on }));
}
