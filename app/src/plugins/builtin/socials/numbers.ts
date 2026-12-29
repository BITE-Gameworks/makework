// What platforms tell beyond likes, replies, shares and views. Each gives some of these; a name means the same everywhere.
export const numberNames = {
  reach: "People reached", interactions: "Interactions", engaged: "People who interacted", minutes: "Minutes watched", seconds: "Average seconds watched",
  percent: "Average part watched (%)", saves: "Saves", quotes: "Quotes", clicks: "Link clicks", visits: "Profile visits", gained: "Followers gained", lost: "Followers lost",
} as const;
// What a day added, on platforms that tell it.
const added = { new_likes: "New likes", new_replies: "New replies", new_shares: "New shares", new_views: "New views" } as const;
export type NumberKey = keyof typeof numberNames | keyof typeof added;
export type Numbers = Partial<Record<NumberKey, number>>;
export const numberKeys = Object.keys({ ...numberNames, ...added }) as NumberKey[];

export const cleanNumbers = (values: Record<string, unknown>): Numbers =>
  Object.fromEntries(numberKeys.flatMap((key) => (typeof values[key] === "number" && Number.isFinite(values[key]) ? [[key, values[key]]] : [])));

export const audienceKinds: Record<string, string> = { country: "Country", city: "City", age: "Age", gender: "Gender", source: "Found through", device: "Device" };

const regions = new Intl.DisplayNames(undefined, { type: "region", fallback: "code" });
const genders: Record<string, string> = { M: "male", F: "female", U: "unknown" };
export function partName(kind: string, name: string): string {
  if (kind === "gender") return genders[name] ?? name;
  return kind === "country" && /^[A-Z]{2}$/.test(name) ? (name === "ZZ" ? "Unknown" : regions.of(name) ?? name) : name;
}
