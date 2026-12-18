// Which messages run together under one header, and where a new day starts. Used by every message list.
const groupMs = 5 * 60_000;

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

export function startsNewDay(previous: { createdAt: string } | undefined, createdAt: string): boolean {
  return !previous || !sameDay(new Date(previous.createdAt), new Date(createdAt));
}

export function continuesFrom(previous: { authorId: unknown; createdAt: string } | undefined, message: { authorId: unknown; createdAt: string }): boolean {
  if (!previous || previous.authorId !== message.authorId) return false;
  const gap = new Date(message.createdAt).getTime() - new Date(previous.createdAt).getTime();
  return gap >= 0 && gap < groupMs && !startsNewDay(previous, message.createdAt);
}

export function clockTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

// Beside a message joined to the one above: the hour and minute alone, to fit the avatar's column.
export function gutterTime(iso: string): string {
  return clockTime(iso).replace(/\s?[ap]\.?\s?m\.?$/i, "");
}

// The time a message was sent, for lists without day dividers: the clock today, "yesterday, 11:01 AM" or "3 days ago,
// 11:01 AM" this week, "last week" or "3 weeks ago" within a month (in the user's language), else the date.
export function sentTime(iso: string, today = new Date()): string {
  const day = new Date(iso);
  if (sameDay(day, today)) return clockTime(iso);
  const days = Math.round((startOfDay(today) - startOfDay(day)) / 86_400_000);
  const relative = new Intl.RelativeTimeFormat([], { numeric: "auto" });
  if (days > 0 && days < 7) return `${relative.format(-days, "day")}, ${clockTime(iso)}`;
  if (days >= 7 && days < 30) return relative.format(-Math.round(days / 7), "week");
  const date = day.toLocaleDateString([], { month: "short", day: "numeric", year: day.getFullYear() === today.getFullYear() ? undefined : "numeric" });
  return `${date}, ${clockTime(iso)}`;
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function dayLabel(iso: string, today = new Date()): string {
  const day = new Date(iso);
  if (sameDay(day, today)) return "Today";
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (sameDay(day, yesterday)) return "Yesterday";
  return day.toLocaleDateString([], {
    weekday: "long", month: "long", day: "numeric", ...(day.getFullYear() !== today.getFullYear() && { year: "numeric" }),
  });
}
