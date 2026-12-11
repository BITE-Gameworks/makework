import { createRoot, createSignal } from "solid-js";
import { plural } from "./plural";

// Ticks every 30 s so relative times stay current.
export const now = createRoot(() => {
  const [time, setTime] = createSignal(Date.now());
  setInterval(() => setTime(Date.now()), 30_000);
  return time;
});

export function relativeTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const seconds = Math.max(0, (now() - new Date(iso).getTime()) / 1000);
  if (seconds < 45) return "just now";
  const units: [number, string][] = [[60, "minute"], [3600, "hour"], [86400, "day"], [604800, "week"]];
  for (let i = units.length - 1; i >= 0; i--) {
    const [size, name] = units[i];
    if (seconds >= size * 0.9) {
      const n = Math.max(1, Math.round(seconds / size));
      return `${plural(n, name)} ago`;
    }
  }
  return "just now";
}

// "in 7 days" for a time ahead, "just now" when it has passed.
export function timeUntil(iso: string | null | undefined): string {
  if (!iso) return "";
  const seconds = (new Date(iso).getTime() - now()) / 1000;
  if (seconds < 45) return "now";
  const units: [number, string][] = [[60, "minute"], [3600, "hour"], [86400, "day"], [604800, "week"]];
  for (let i = units.length - 1; i >= 0; i--) {
    const [size, name] = units[i];
    if (seconds >= size * 0.9) {
      const n = Math.max(1, Math.round(seconds / size));
      return `in ${plural(n, name)}`;
    }
  }
  return "now";
}

// A time as a datetime-local field holds it, in local time.
export const localDateTimeInput = (at: Date) => new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

// "Today 14:30", "Tomorrow 09:00", "Mon 3 Dec 09:00", with the year when it isn't this one.
export function formatWhen(ms: number): string {
  const at = new Date(ms);
  const time = at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  const day = new Date(at);
  day.setHours(0, 0, 0, 0);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = Math.round((day.getTime() - today.getTime()) / 86_400_000);
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Tomorrow ${time}`;
  const date = at.toLocaleDateString(undefined, {
    weekday: "short", day: "numeric", month: "short", ...(at.getFullYear() !== today.getFullYear() ? { year: "numeric" } : {}),
  });
  return `${date} ${time}`;
}

export function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  // The unit is chosen by the value as shown (rounded), so 1023.7 KB reads "1.0 MB", never "1024 KB".
  const shown = (value: number, unit: number) => (value < 9.95 && unit > 0 ? Number(value.toFixed(1)) : Math.round(value));
  let value = bytes;
  let unit = 0;
  while (shown(value, unit) >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value < 9.95 && unit > 0 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

// When a synced row was made: its created_at, else the time its id starts with (ids are milliseconds times 2048 plus
// a random part), for rows written without one.
export function rowTime(row: Readonly<Record<string, unknown>>): string {
  if (row.created_at) return String(row.created_at);
  return new Date(Math.floor(Number(row.id) / 2048)).toISOString();
}
