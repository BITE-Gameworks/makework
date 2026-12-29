// Messages between the code view's TypeScript workers and the page, over a BroadcastChannel named after the worker
// (Monaco owns the worker's own messages). File names are canonical URIs (projects.ts).
import type { Entry, LoadRequest } from "./projects";

export type WorkerMessage =
  // A worker started: the page sends it the state.
  | { type: "hello" }
  | ({ type: "load"; id: number } & LoadRequest);

export type PageMessage =
  // The code channels' folders, and whether language features are paused (turned off, or stopped while idle): a
  // paused worker drops what it loaded and answers nothing.
  | { type: "state"; roots: string[]; off: string[]; paused: boolean }
  | { type: "loaded"; id: number; lists: Record<string, Entry[] | null>; files: Record<string, string | null> }
  // Files that changed, came or went since they were read; `below`: everything under them too.
  | { type: "changed"; fileNames: string[]; below?: boolean };

// A place in a file, as the page's providers need it (lines and characters from 0).
export interface Place {
  fileName: string;
  start: { line: number; character: number };
  end: { line: number; character: number };
}

// A TypeScript diagnostic without its source file, which can't be sent: positions in the asked file are offsets,
// related places carry their own lines.
export interface Diagnostic {
  start?: number;
  length?: number;
  code: number;
  category: number;
  messageText: string | MessageChain;
  reportsUnnecessary?: unknown;
  reportsDeprecated?: unknown;
  related: { message: string | MessageChain; place: Place | null }[];
}
export interface MessageChain {
  messageText: string;
  next?: MessageChain[];
}

// A quick fix as TypeScript made it: what it changes in each file, with the text it was made for.
export interface Fix {
  name: string;
  title: string;
  // Repairs every error of its kind in the file, when it can.
  all?: { id: string; title: string };
  files: FixedFile[];
}
export interface FixedFile { fileName: string; base: string; edits: (Omit<Place, "fileName"> & { newText: string })[] }

// A node of the file's navigation tree (TypeScript's navtree), the outline VS Code builds from.
export interface NavigationNode {
  text: string;
  kind: string;
  kindModifiers: string;
  spans: { start: Place["start"]; end: Place["end"] }[];
  nameSpan?: { start: Place["start"]; end: Place["end"] };
  childItems?: NavigationNode[];
}
