// What the code at the caret is about, in names and words: the line itself and what is said right above it count most, and
// lines further away less and less (docs/ai.md). Documentation is picked by them (docsFocus.ts).
import { nameWords, namePattern, type NameWords } from "../../../core/textRank";
import { commentOpener } from "./comments";

const wordsIn = (text: string): ReadonlySet<string> => new Set(text.split(" "));
// Words of a sentence that never name a thing.
const fillers = wordsIn("a an the this that these those it its is are be been was were will would can could should must may might do does did done has have had if then else "
  + "when while until for from to of in on at by with without into onto as and or not no yes but so than too very just also only each every all any some other another same such which "
  + "who what where why how here there now we you me my our your they them their up down out over under again once more most less few both own todo fixme note xxx hack etc via per "
  + "eg ie like using based new old first last next across below above between through inside outside after before during around against along beside near off within");
// What follows one of these is beside the point: "a line across the widget". Not "with", which names the means.
const turns = wordsIn("to of in on at by without into onto from for when while that which where across below above between through inside outside after before during around within as if so because");
// What is done with a thing. Beside a name they tell its passages apart, alone they would fit anything.
const doings = wordsIn("create make add get set put use show hide do take give let need want go call start begin end run change update remove delete check handle define declare "
  + "write init initialize setup implement return ensure allow try keep fix open opened close closed click clicked press pressed");
// Types and values, which are no subject in a sentence either.
const plainTypes = wordsIn("int bool char void const float null nullptr undefined true false none nil var elif fi fn def func uint usize size_t uint8_t int32_t int64_t uint32_t uint64_t std");
// They come with the language, unless they are members of something.
const keywords = wordsIn("abstract as assert async auto await base begin boolean break byte case catch class continue default defer delete do double echo else end enum except explicit "
  + "export extends extern final finally for foreach friend from function global goto if impl implements import in include inline instanceof interface internal is lambda let local long "
  + "loop main match mod module mut mutable namespace new not number object of operator or override package pass print private protected pub public raise ref require return sealed select "
  + "self short signed sizeof static string struct super switch template then this throw throws trait try type typedef typename typeof union unless unsigned use using val virtual volatile "
  + "when where while with yield define ifdef ifndef endif pragma");

const near = {
  // What the caret is in the brackets of.
  call: 1.5,
  // The line, the comment right above it and a `docs:` comment close by.
  line: 1,
  // Where a name of the line comes up first, which is where it is said what it is.
  origin: 0.6,
  // The line before the caret's, while that is still empty.
  before: 0.7,
  above: 0.5,
  below: 0.25,
  farDocs: 0.4,
};
const fading = 0.8;
const linesAbove = 12;
const linesBelow = 3;
const commentLines = 6;
const docsLines = 15;
// A variable's own name says less than what is called on it, and little where the line it comes from says what it is.
const variableShare = 0.6;
const knownShare = 0.3;
const besideShare = 0.7;
// Names of a line looked for further above.
const originsSought = 6;
// Characters of the file read for the names it uses: its beginning, which has the imports, and what is around the caret.
const mostFirst = 4000;
const mostBefore = 60_000;
const mostAfter = 20_000;

export interface SpotName extends NameWords {
  written: string;
  // How much it counts.
  weight: number;
  // It is on the line or said right above it. Only that starts a search; the rest tells passages apart.
  direct: boolean;
}

// A name of the file's code. `lines`: how many have it.
export interface UsedName extends NameWords { written: string; lines: number }
// `helpers`: words of what is done, with how much they count. `begun`: a name that is still being written at the caret.
export interface Spot { names: SpotName[]; helpers: Map<string, number>; used: UsedName[]; begun: string | null }

export interface CodeAround { language: string; before: string; after: string }
// `path`: null for a file opened alone, whose project isn't known.
export interface OpenCode extends CodeAround { name: string; path: string[] | null }

const isProse = (language: string) => language === "markdown" || language === "plaintext";
const strings = /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\\n])*`/g;
const importLine = /^\s*(?:#\s*include\b|import\b|from\b|using\b|use\b|export\b.*\bfrom\b|.*\brequire\()/;
const memberBefore = /(?:\.|->|::)\s*$/;

interface Line { code: string; comment: string; docs: boolean }
// `names`: of its code, or of what a `docs:` comment asks for, without those of the language.
interface ReadLine extends Line { names: readonly string[] }

// The lines and names of the last look: most are the same at the next.
let last: { language: string; lines: ReadonlyMap<string, ReadLine>; names: ReadonlyMap<string, NameWords | null> } = { language: "", lines: new Map(), names: new Map() };

function createReader(language: string): { read(line: string): ReadLine; wordsOf(name: string): NameWords | null } {
  const opener = new RegExp(String.raw`(?:^|[\s;{}(),])(?:${commentOpener(language)})`);
  const before = last.language === language ? last.lines : new Map<string, ReadLine>();
  const known = last.names;
  const lines = new Map<string, ReadLine>(), names = new Map<string, NameWords | null>();
  last = { language, lines, names };
  const parted = (line: string): Line => {
    if (isProse(language)) return { code: "", comment: line, docs: false };
    const at = opener.exec(line);
    const comment = at ? line.slice(at.index + at[0].length).replace(/\*\/.*|-->.*/, "") : "";
    const code = at ? line.slice(0, at.index) : line;
    const docs = /^[ \t]*docs:/i.test(comment);
    return { code: importLine.test(code) ? code : code.replaceAll(strings, '""'), comment: docs ? comment.replace(/^[ \t]*docs:/i, "") : comment, docs };
  };
  return {
    read(text) {
      let line = lines.get(text) ?? before.get(text);
      if (!line) {
        const parts = parted(text);
        const found = new Set((parts.docs ? parts.comment : parts.code).match(namePattern));
        line = { ...parts, names: [...found].filter((name) => !keywords.has(name) && !plainTypes.has(name)) };
      }
      lines.set(text, line);
      return line;
    },
    wordsOf(name) {
      const words = known.has(name) ? known.get(name)! : nameWords(name);
      names.set(name, words);
      return words;
    },
  };
}

interface Said { name: NameWords & { written: string }; share: number }

// The things a comment names. The more there are, the less each says about what comes next.
function inComment({ comment, docs }: Line): { said: Said[]; doing: string[] } {
  const tokens = [...comment.matchAll(namePattern)].map(([written]) => ({ written, low: written.toLowerCase() }));
  const said: Said[] = [], doing: string[] = [];
  let share = 1;
  for (const [i, { written, low }] of tokens.entries()) {
    if (said.length && turns.has(low)) share = besideShare;
    const name = nameWords(written);
    if (!name || plainTypes.has(low) || (!docs && fillers.has(low))) continue;
    if (!docs && doings.has(low)) {
      // "a check button", not "check whether the button".
      const next = tokens[i + 1]?.low;
      if (next && !fillers.has(next) && !doings.has(next)) doing.push(...name.parts);
      continue;
    }
    // A name from code is meant as such, wherever it is.
    said.push({ name: { ...name, written }, share: docs || name.parts.length > 1 ? 1 : share });
  }
  const crowd = docs ? 1 : Math.min(1, 1.5 / Math.sqrt(said.length || 1));
  return { said: said.map(({ name, share: own }) => ({ name, share: name.parts.length > 1 ? own : own * crowd })), doing };
}

function inCode(code: string): { said: Said[]; doing: string[] } {
  const said: Said[] = [], doing: string[] = [];
  for (const { 0: written, index } of code.matchAll(namePattern)) {
    const low = written.toLowerCase(), name = nameWords(written);
    const member = memberBefore.test(code.slice(Math.max(0, index - 4), index));
    if (!name || plainTypes.has(low) || (!member && keywords.has(low))) continue;
    if (doings.has(low)) doing.push(...name.parts);
    else said.push({ name: { ...name, written }, share: member || name.parts.length > 1 || code[index + written.length] === "(" ? 1 : variableShare });
  }
  return { said, doing };
}

// The name of the function whose brackets the caret is in, on its line.
function callAt(line: string): string | null {
  let closed = 0;
  for (let at = line.length - 1; at >= 0; at--) {
    if (line[at] === ")") closed++;
    else if (line[at] === "(" && closed-- === 0) return /[\p{L}_$][\p{L}\p{M}\p{N}_$]*$/u.exec(line.slice(0, at).trimEnd())?.[0] ?? null;
  }
  return null;
}

const isBlank = (line: string) => !/[\p{L}\p{N}]/u.test(line);

export function spotOf({ language, before, after }: CodeAround): Spot {
  const { read, wordsOf } = createReader(language);
  const first = before.length > mostBefore ? before.slice(0, Math.min(mostFirst, before.length - mostBefore)).split("\n") : [];
  const above = [...first, ...before.slice(-mostBefore).split("\n")], below = after.slice(0, mostAfter).split("\n");
  const left = above.pop()!, own = left + below.shift()!;
  const names = new Map<string, SpotName>();
  const helpers = new Map<string, number>();
  const note = (line: Line, weight: number, direct: boolean) => {
    for (const { said, doing } of [inComment(line), inCode(line.code)]) {
      for (const { name, share } of said) {
        const known = names.get(name.whole), counted = weight * share;
        if (!known || known.weight < counted) names.set(name.whole, { ...name, weight: counted, direct: direct || !!known?.direct });
        else if (direct) known.direct = true;
      }
      for (const word of doing) helpers.set(word, Math.max(helpers.get(word) ?? 0, weight));
    }
  };

  const line = read(own);
  note(line, near.line, true);
  const call = callAt(read(left).code);
  if (call && !keywords.has(call)) note({ code: `${call}()`, comment: "", docs: false }, near.call, true);
  let last = above.length - 1;
  if (isBlank(own)) {
    while (last >= 0 && last > above.length - 3 && isBlank(above[last])) last--;
    const previous = read(above[last] ?? "");
    if (!isBlank(previous.code)) note(previous, near.before, true);
  }
  for (let i = last; i >= 0 && i > last - commentLines; i--) {
    const said = read(above[i]);
    if (!isBlank(said.code) || isBlank(said.comment)) break;
    note(said, near.line, true);
  }

  const sought = new Set(inCode(line.code).said.slice(0, originsSought).map(({ name }) => name.written));
  const used = new Map<string, UsedName>();
  const use = ({ names: all }: ReadLine) => {
    for (const written of all) {
      const known = used.get(written), name = known ? null : wordsOf(written);
      if (known) known.lines++;
      else if (name) used.set(written, { ...name, written, lines: 1 });
    }
  };
  let docsAbove = -1;
  for (const [i, text] of above.entries()) {
    if (isBlank(text)) continue;
    const found = read(text);
    const distance = above.length - i;
    if (distance <= linesAbove) note(found, near.above * fading ** (distance - 1), false);
    if (found.docs) docsAbove = i;
    for (const written of sought) {
      if (used.has(written) || !found.names.includes(written)) continue;
      const others = inCode(found.code).said.filter(({ name }) => name.written !== written);
      note(found, near.origin, true);
      const own = names.get(nameWords(written)!.whole);
      if (others.length && own && own.weight <= variableShare) Object.assign(own, { weight: knownShare, direct: false });
    }
    use(found);
  }
  if (docsAbove >= 0) note(read(above[docsAbove]), above.length - docsAbove <= docsLines ? near.line : near.farDocs, above.length - docsAbove <= docsLines);
  for (const [i, text] of below.entries()) {
    const found = read(text);
    if (i < linesBelow) note(found, near.below, false);
    use(found);
  }
  use(line);
  use(read(language));

  const begun = /[\p{L}_$][\p{L}\p{M}\p{N}_$]{2,}$/u.exec(left)?.[0];
  return { names: [...names.values()], helpers, used: [...used.values()], begun: begun && !/^[\p{L}\p{N}_$]/u.test(after) ? begun : null };
}
