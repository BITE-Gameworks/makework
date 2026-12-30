// Something kept on this device for each code channel, as a signal. `place`: "workspace:channel", as in terminals.
import { createSignal, type Signal } from "solid-js";
import { readJson, writeJson } from "../../../core/storage";

export interface PlaceStore<T> { get(place: string): T; set(place: string, next: T): void }

// `read`: what is kept, made whole: older versions kept less, and most places have nothing.
export function createPlaceStore<T>(prefix: string, read: (stored: unknown) => T): PlaceStore<T> {
  const signals = new Map<string, Signal<T>>();
  const stored = (place: string) => read(readJson<unknown>(prefix + place, undefined));
  const signalOf = (place: string): Signal<T> => {
    let signal = signals.get(place);
    if (!signal) signals.set(place, (signal = createSignal(stored(place))));
    return signal;
  };
  // A channel can also be shown in a window of its own, where it can be changed too.
  if (typeof window !== "undefined") window.addEventListener("storage", ({ key }) => {
    const place = key?.startsWith(prefix) ? key.slice(prefix.length) : "";
    if (signals.has(place)) signalOf(place)[1](() => stored(place));
  });
  return {
    get: (place) => signalOf(place)[0](),
    set(place, next) {
      signalOf(place)[1](() => next);
      writeJson(prefix + place, next);
    },
  };
}
