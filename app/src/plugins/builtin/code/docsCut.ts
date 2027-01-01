// Pages cut into passages that a small model has room for: at their headings, around what they define, and between paragraphs.
import { bytesPerToken } from "../../../core/llm";
import { sectionsOf, type Section } from "../../../markdown/sections";
import type { ReferenceText } from "../../types";
import { itemKey } from "./docsChoice";
import { passageName, tokensOf, type Passage } from "./docsPassages";

// Tokens of a passage, at most.
const mostPiece = 400;
// Less than this is a heading with nothing under it, unless it is about a function.
const leastPiece = 12;

// Passages of at most so many tokens, cut between paragraphs, and inside one only when it is too long. Code in fences stays
// whole up to twice that.
export function cutText(text: string, most = mostPiece): string[] {
  const blocks: string[] = [];
  let fenced = false;
  for (const block of text.split(/\n{2,}/)) {
    if (fenced) blocks.push(`${blocks.pop()}\n\n${block}`);
    else blocks.push(block);
    if ((block.match(/^[ \t]*```/gm)?.length ?? 0) % 2) fenced = !fenced;
  }
  // A heading stays with what comes after it.
  const longest = (most - leastPiece) * bytesPerToken;
  const parts = blocks.flatMap((block): { text: string; joint: string }[] => {
    const whole = [{ text: block, joint: "\n\n" }];
    if (tokensOf(block) <= (block.includes("```") ? most * 2 : most)) return whole;
    const lines = block.split("\n").flatMap((line) => Array.from({ length: Math.max(1, Math.ceil(line.length / longest)) }, (_, i) => line.slice(i * longest, (i + 1) * longest)));
    return lines.map((line, i) => ({ text: line, joint: i ? "\n" : "\n\n" }));
  });
  const cut: string[] = [];
  let tokens = 0;
  for (const part of parts) {
    const own = tokensOf(part.text);
    if (cut.length && tokens + own <= most) cut.push(`${cut.pop()}${part.joint}${part.text}`);
    else {
      cut.push(part.text);
      tokens = 0;
    }
    tokens += own;
  }
  return cut.map((part) => part.trim()).filter(Boolean);
}

// `path`: the names that lead to it in its page: headings, and what it defines. `part`: which piece of a text that is too
// long for one passage.
export interface CutPassage extends Passage { path: string[]; part: number }
type Place = Pick<Passage, "at" | "web"> & Pick<CutPassage, "path">;

function cutPassages(from: string, key: string, text: string, place: Place): CutPassage[] {
  const parts = cutText(text);
  return parts.map((part, i) => ({
    key: parts.length > 1 ? `${key}\t${i + 1}` : key, from: parts.length > 1 ? `${from} (${i + 1})` : from, text: part, tokens: tokensOf(part), part: i, ...place,
  }));
}

// References of functions list them with what each does below it, as "- `json.dump(obj, fp)`". Not parameters, which have
// neither brackets nor a dot.
const defined = /^- `(?:[a-z]+ )*((?:[\w$]+(?:\.|::|#))*[\w$]+)(\(.*)?`$/;
const definedName = (line: string): string | null => {
  const [, name, brackets] = defined.exec(line) ?? [];
  return name && (brackets || /\W/.test(name)) ? name : null;
};
export const definitions = /^ *- `(?:[a-z]+ )*((?:[\w$]+(?:\.|::|#))*[\w$]+)(?:\([^\n]*)?`$/gm;

// `name`: null for the text between definitions.
interface Piece { name: string | null; text: string }

// A text cut before and after each definition in it that has a description. Several names right after each other share theirs.
function piecesOf(text: string): Piece[] {
  const pieces: Piece[] = [];
  let lines: string[] = [], name: string | null = null, described = false, fenced = false;
  const end = () => {
    if (lines.some((line) => line.trim())) pieces.push({ name: described ? name : null, text: lines.join("\n").trim() });
    lines = [];
    name = null;
    described = false;
  };
  for (const line of text.split("\n")) {
    const own = fenced ? null : definedName(line);
    if (own && (name === null || described)) end();
    else if (!fenced && name !== null && !own && /^\S/.test(line)) end();
    if (own) name ??= own;
    else if (name !== null && line.trim()) described = true;
    lines.push(line);
    if (/^[ \t]*```/.test(line)) fenced = !fenced;
  }
  end();
  return pieces;
}

const unindented = (text: string) => text.replaceAll(/^ {2}/gm, "");

function definedPassages(from: string, key: string, text: string, place: Place): CutPassage[] {
  const pieces = piecesOf(text);
  if (!pieces.some(({ name }) => name)) return cutPassages(from, key, text, place);
  const alike = new Map<string, number>();
  let between = 0;
  return pieces.flatMap(({ name, text: own }): CutPassage[] => {
    if (!name) return cutPassages(from, between++ ? `${key}\t\t${between}` : key, own, place);
    const count = (alike.get(name) ?? 0) + 1;
    alike.set(name, count);
    const [ownFrom, ownKey, ownPlace] = [`${from} > ${name}`, `${key}\t${name}${count > 1 ? ` ${count}` : ""}`, { ...place, path: [...place.path, name] }];
    if (tokensOf(own) <= mostPiece) return [{ key: ownKey, from: ownFrom, text: own, tokens: tokensOf(own), part: 0, ...ownPlace }];
    // A class with its methods.
    const [line, ...below] = own.split("\n");
    return definedPassages(ownFrom, ownKey, `${line.slice(2)}\n${unindented(below.join("\n"))}`, ownPlace);
  });
}

// By its sections, the smallest ones that are needed to stay short, and by what these define.
function pagePassages(title: string, key: string, text: string, where: (section: string | null) => Omit<Place, "path">): CutPassage[] {
  const placeOf = (section: string | null): Place => ({ ...where(section), path: section?.split("\n").filter(Boolean) ?? [] });
  const inSection = (section: Section): CutPassage[] => {
    if (section.inside.length && tokensOf(section.text) > mostPiece) return section.inside.flatMap(inSection);
    return definedPassages(passageName(title, section.key), `${key}\n${section.key}`, section.text, placeOf(section.key));
  };
  const sections = sectionsOf(text);
  const found = sections.length && tokensOf(text) > mostPiece ? sections.flatMap(inSection) : definedPassages(title, key, text, placeOf(null));
  return found.length > 1 ? found.filter(({ tokens, text: own }) => tokens >= leastPiece || definedName(own.split("\n", 1)[0])) : found;
}

export const markdownPassages = ({ title, text, web }: ReferenceText, channel: number, item: string): CutPassage[] =>
  pagePassages(title, itemKey({ channel, item }), text, (section) => ({ at: { channel, item, section }, ...(web && { web }) }));

// Of a page of the web, whose headings are marked where the desktop app read it (electron/webLookup.js).
export const webPassages = (title: string, url: string, text: string): CutPassage[] => pagePassages(title, `web ${url}`, text, () => ({ web: url }));
