// Types for electron/textSearch.js, which the main process runs as plain JavaScript and the page bundles.
export interface TextHit {
  offset: number;
  length: number;
  line: number;
  before: string;
  match: string;
  after: string;
}

export const searchLimit: number;
export const maxHits: number;
export function findIn(text: string, needle: string, room?: number): TextHit[];
