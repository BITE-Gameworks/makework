// Web pages an AI Node opens for devices that can't show them themselves (docs/ai.md, Web pages): what the app asks and
// what comes back. The page runs on the AI Node; the app gets pictures of it and sends what the person does. The AI
// Node's side is ainode/pages.ts, the app's plugins/streamedPages.tsx.
import { webAddress } from "./searchResults";

// Keys held during a press or click, added up as Chromium's DevTools protocol does.
export const heldKeys = { alt: 1, ctrl: 2, meta: 4, shift: 8 } as const;

export interface PagePoint { x: number; y: number }

// What a person does on a page. Places are in the page's own pixels; `number`: the key's old `keyCode`, which editing keys
// need; `pick` answers a list (PageNews), null for none; `answer` a question.
export type PageAct =
  | ({ type: "mouse"; what: "move" | "down" | "up"; button: number; clicks: number; held: number } & PagePoint)
  | ({ type: "wheel"; dx: number; dy: number; held: number } & PagePoint)
  | { type: "touch"; points: ({ id: number } & PagePoint)[] }
  | { type: "key"; what: "down" | "up"; key: string; code: string; number: number; held: number; text?: string }
  | { type: "text"; text: string }
  | { type: "go"; way: "back" | "forward" | "reload" }
  | { type: "pick"; option: number | null }
  | { type: "answer"; yes: boolean; text?: string };

// The view a page is shown in. `scale`: how many of its device's pixels make one of the page's. `touch`: a phone or tablet.
export interface PageSize { width: number; height: number; scale: number; touch: boolean }

// `open` starts a private window, whose id the others name; `language` is what its pages are asked for in. `go` opens an
// address in it with a history of its own, `leave` closes what is open there and keeps the window. `next` waits for a newer
// picture or newer news than the asker has. `rest`: nobody looks at the page for now.
export type PageAsk =
  | { do: "open"; size: PageSize; language?: string }
  | { do: "go"; id: string; url: string }
  | { do: "size"; id: string; size: PageSize }
  | { do: "next"; id: string; picture: number; news: number }
  | { do: "act"; id: string; acts: PageAct[] }
  | { do: "copy" | "rest" | "leave" | "close"; id: string };

export const pageTroubles = ["refused", "unreachable", "certificate", "file", "crashed"] as const;
export type PageTrouble = typeof pageTroubles[number];

export interface PageNews {
  number: number;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  // Why there is no page to see.
  trouble?: PageTrouble;
  // The CSS cursor under the pointer, and whether what has the keyboard takes text.
  cursor: string;
  typing: boolean;
  // The page's alert, confirm or prompt, which it waits for.
  question?: { kind: "alert" | "confirm" | "prompt"; text: string; filled: string };
  // The options of a list the person opened, which the app shows.
  list?: { options: { label: string; off?: true }[]; picked: number };
  // How often the page tried to save a file or asked for one: neither works from an AI Node.
  files: number;
}

// `closed`: that window is gone. `text`: what `copy` found selected.
export interface PageAnswer {
  id?: string;
  picture?: { number: number; type: "image/jpeg"; data: string };
  news?: PageNews;
  text?: string;
  closed?: true;
}

// `next` answers within this, also when nothing happened.
export const pageWaitMs = 20_000;
export const maxPageText = 100_000;
export const maxActs = 200;
const maxPoints = 10;
const maxOptions = 1000;
const sides = { least: 100, most: 4000 };

type Fields = Record<string, unknown>;
const fieldsOf = (value: unknown): Fields => (value && typeof value === "object" ? value as Fields : {});
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isText = (value: unknown, max: number): value is string => typeof value === "string" && value.length <= max;
const oneOf = <T extends string>(value: unknown, list: readonly T[]): value is T => list.includes(value as T);
const isPoint = (p: Fields) => isNumber(p.x) && isNumber(p.y);
const isHeld = (value: unknown) => Number.isInteger(value) && Number(value) >= 0 && Number(value) < 16;

function isAct(value: unknown): value is PageAct {
  const a = fieldsOf(value);
  switch (a.type) {
    case "mouse": return isPoint(a) && oneOf(a.what, ["move", "down", "up"]) && oneOf(String(a.button), ["0", "1", "2"]) && isNumber(a.clicks) && isHeld(a.held);
    case "wheel": return isPoint(a) && isNumber(a.dx) && isNumber(a.dy) && isHeld(a.held);
    case "touch": return Array.isArray(a.points) && a.points.length <= maxPoints && a.points.map(fieldsOf).every((p) => isPoint(p) && Number.isInteger(p.id));
    case "key": return oneOf(a.what, ["down", "up"]) && isText(a.key, 32) && isText(a.code, 32) && isNumber(a.number) && isHeld(a.held)
      && (a.text === undefined || isText(a.text, 8));
    case "text": return isText(a.text, maxPageText);
    case "go": return oneOf(a.way, ["back", "forward", "reload"]);
    case "pick": return a.option === null || Number.isInteger(a.option);
    case "answer": return typeof a.yes === "boolean" && (a.text === undefined || isText(a.text, maxPageText));
    default: return false;
  }
}

function sizeOf(value: unknown): PageSize | null {
  const s = fieldsOf(value);
  if (!isNumber(s.width) || !isNumber(s.height) || !isNumber(s.scale)) return null;
  const side = (n: number) => Math.round(Math.min(sides.most, Math.max(sides.least, n)));
  return { width: side(s.width), height: side(s.height), scale: Math.min(3, Math.max(1, s.scale)), touch: s.touch === true };
}

// What an app or another member's device asks, or why it can't be done.
export function checkPageAsk(value: unknown): PageAsk | string {
  const a = fieldsOf(value);
  const id = isText(a.id, 64) && a.id ? a.id : null;
  if (a.do !== "open" && !id) return "Name the window.";
  if (a.do === "open" || a.do === "size") {
    const size = sizeOf(a.size);
    if (!size) return "The size is not valid.";
    if (a.do === "size") return { do: "size", id: id!, size };
    return { do: "open", size, ...(isText(a.language, 20) && /^[a-z]{2,3}(-[a-z\d]{2,8})*$/i.test(a.language) ? { language: a.language } : {}) };
  }
  if (a.do === "go") {
    const url = webAddress(a.url);
    return url ? { do: "go", id: id!, url } : "Give a web address to open.";
  }
  if (a.do === "next") return isNumber(a.picture) && isNumber(a.news) ? { do: "next", id: id!, picture: a.picture, news: a.news } : "Say what you have.";
  if (a.do === "act") {
    const acts = a.acts;
    return Array.isArray(acts) && acts.length <= maxActs && acts.every(isAct) ? { do: "act", id: id!, acts } : "That can't be done on a page.";
  }
  return oneOf(a.do, ["copy", "rest", "leave", "close"]) ? { do: a.do, id: id! } : "Unknown request.";
}

const isCursor = (value: unknown): value is string => isText(value, 20) && /^[a-z-]+$/.test(value);

// News as they arrive from an AI Node, with only what is well formed.
function readNews(value: unknown): PageNews | undefined {
  const n = fieldsOf(value);
  if (!isNumber(n.number)) return undefined;
  const question = fieldsOf(n.question);
  const list = fieldsOf(n.list);
  return {
    number: n.number, url: String(n.url ?? ""), title: String(n.title ?? "").slice(0, 300), loading: n.loading === true,
    canGoBack: n.canGoBack === true, canGoForward: n.canGoForward === true, cursor: isCursor(n.cursor) ? n.cursor : "default", typing: n.typing === true,
    files: isNumber(n.files) ? n.files : 0,
    ...(oneOf(n.trouble, pageTroubles) ? { trouble: n.trouble } : {}),
    ...(oneOf(question.kind, ["alert", "confirm", "prompt"])
      ? { question: { kind: question.kind, text: String(question.text ?? "").slice(0, 2000), filled: String(question.filled ?? "").slice(0, 2000) } } : {}),
    ...(Array.isArray(list.options) ? {
      list: {
        options: list.options.slice(0, maxOptions).map(fieldsOf).map((o) => ({ label: String(o.label ?? "").slice(0, 200), ...(o.off ? { off: true as const } : {}) })),
        picked: isNumber(list.picked) ? list.picked : -1,
      },
    } : {}),
  };
}

export function readPageAnswer(value: unknown): PageAnswer {
  const a = fieldsOf(value);
  const picture = fieldsOf(a.picture);
  const news = readNews(a.news);
  return {
    ...(isText(a.id, 64) ? { id: a.id } : {}),
    ...(isNumber(picture.number) && typeof picture.data === "string" && picture.type === "image/jpeg"
      ? { picture: { number: picture.number, type: picture.type, data: picture.data } } : {}),
    ...(news ? { news } : {}),
    ...(isText(a.text, maxPageText) ? { text: a.text } : {}),
    ...(a.closed === true ? { closed: true } : {}),
  };
}
