// Finding text in a PDF: a page's text is many small pieces, and what is searched for can run over several of them.
export interface TextPiece { str: string; hasEOL: boolean }

export interface PageText {
  text: string;
  // Where each piece starts in `text`.
  starts: number[];
}

// The end of a line counts as a space, so words on two lines are found together.
export function pageText(pieces: readonly TextPiece[]): PageText {
  let text = "";
  const starts: number[] = [];
  for (const piece of pieces) {
    starts.push(text.length);
    text += piece.str;
    if (piece.hasEOL) text += " ";
  }
  return { text, starts };
}

// Lower case without changing the length, so places in it are places in the text.
const folded = (text: string) => {
  const lower = text.toLowerCase();
  return lower.length === text.length ? lower : [...text].map((c) => (c.toLowerCase().length === c.length ? c.toLowerCase() : c)).join("");
};

export function findIn(text: string, query: string): number[] {
  const wanted = folded(query.trim());
  if (!wanted) return [];
  const all = folded(text);
  const found: number[] = [];
  for (let at = all.indexOf(wanted); at >= 0; at = all.indexOf(wanted, at + wanted.length)) found.push(at);
  return found;
}

// The parts of the pieces from `from` to `to`: which piece, and where in it.
export function partsOf(page: PageText, pieces: readonly TextPiece[], from: number, to: number): { piece: number; start: number; end: number }[] {
  const parts: { piece: number; start: number; end: number }[] = [];
  for (let i = 0; i < pieces.length && page.starts[i] < to; i++) {
    const start = Math.max(0, from - page.starts[i]);
    const end = Math.min(pieces[i].str.length, to - page.starts[i]);
    if (start < end) parts.push({ piece: i, start, end });
  }
  return parts;
}
