// A markdown page cut at its headings, so that a part of it can be named and read by itself.
import { parseBlocks } from "./parse";
import { plain } from "./plain";

export interface Section {
  // The headings that lead to it, one a line. It stays the same while other parts of the page change; of several alike
  // under one heading, the later ones carry their number.
  key: string;
  title: string;
  // From its heading to the next one of its level or above, with the sections in it.
  text: string;
  inside: Section[];
}

interface Heading { level: number; title: string; at: number }

// What a page or section says before its first heading inside is a section too, whose key ends in an empty line.
export const introTitle = "Introduction";
const longestTitle = 300;

const keyIn = (above: string | null, name: string) => (above === null ? name : `${above}\n${name}`);
const withoutFirstLine = (text: string) => text.slice(text.indexOf("\n") + 1 || text.length);

// `own`: the text up to the first heading inside. `titled`: it begins with a heading, which alone is no introduction.
function withIntro(own: string, titled: boolean, above: string | null, sections: Section[]): Section[] {
  if (!sections.length || !(titled ? withoutFirstLine(own) : own).trim()) return sections;
  return [{ key: keyIn(above, ""), title: introTitle, text: own.trim(), inside: [] }, ...sections];
}

// The sections `headings` make of the text up to `end`.
function cut(source: string, headings: Heading[], end: number, above: string | null): Section[] {
  const sections: Section[] = [];
  const alike = new Map<string, number>();
  for (let i = 0; i < headings.length;) {
    const { level, title, at } = headings[i];
    let next = i + 1;
    while (next < headings.length && headings[next].level > level) next++;
    const until = headings[next]?.at ?? end;
    const count = (alike.get(title) ?? 0) + 1;
    alike.set(title, count);
    const key = keyIn(above, count > 1 ? `${title}\t${count}` : title);
    const inner = headings.slice(i + 1, next);
    const inside = withIntro(source.slice(at, inner[0]?.at ?? until), true, key, cut(source, inner, until, key));
    sections.push({ key, title, text: source.slice(at, until).trim(), inside });
    i = next;
  }
  return sections;
}

// None for a page without headings, or with nothing but its title.
export function sectionsOf(markdown: string): Section[] {
  const source = markdown.replaceAll(/\r\n?/g, "\n");
  const starts = [0];
  for (const line of source.split("\n")) starts.push(starts.at(-1)! + line.length + 1);
  const headings: Heading[] = [];
  parseBlocks(source, (line, { level, text }) =>
    headings.push({ level, title: plain(text.slice(0, longestTitle)) || "Untitled", at: starts[line] }));
  const [first, ...rest] = headings;
  if (!first) return [];
  // Most pages begin with their title, which everything else is under: what is under it are the page's sections.
  const titled = !source.slice(0, first.at).trim() && rest.every((heading) => heading.level > first.level);
  const shown = titled ? rest : headings;
  return withIntro(source.slice(0, shown[0]?.at ?? source.length).trimStart(), titled, null, cut(source, shown, source.length, null));
}

// Whether a section (or, as null, the whole page) has this one in it, or is it.
export const holds = (whole: string | null, key: string | null): boolean =>
  whole === null || (key !== null && (key === whole || key.startsWith(`${whole}\n`)));

export function findSection(sections: readonly Section[], key: string): Section | undefined {
  const at = sections.find((section) => holds(section.key, key));
  return !at || at.key === key ? at : findSection(at.inside, key);
}

// A key as people read it: "Reference > Parameters".
export const sectionPath = (key: string): string =>
  key.split("\n").map((part) => part.replace(/\t(\d+)$/, " ($1)") || introTitle).join(" > ");
