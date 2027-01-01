// The command line other programs open files in the code editor with: `makework [--code] [folder] [files]`, with VS
// Code's arguments, so an app that can start VS Code can start this.
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Opens the editor also without a folder or file, and takes every argument that isn't a switch for one.
export const codeArg = "--code";
const gotoArgs = new Set(["--goto", "-g"]);
// Godot's custom C# editor counts lines and columns from 0.
const zeroBasedArg = "--zero-based";
const lineArgs = new Set(["--line", "--column"]);
// An address other than a file's; a drive's single letter isn't one.
const isLink = (text) => /^(?!file:)[a-z][\w+.-]+:\/\//i.test(text);

// "file:12:3" as the file and its position; a drive letter's colon isn't one.
function withPosition(text) {
  const [, file, line, column] = /^(.+?)(?::(-?\d+))(?::(-?\d+))?$/.exec(text) ?? [null, text];
  return { file, line: line === undefined ? undefined : Number(line), column: column === undefined ? undefined : Number(column) };
}

const pathOf = (text, windows) => {
  if (!text.startsWith("file://")) return text;
  try {
    return fileURLToPath(text, { windows });
  } catch {
    return text;
  }
};

// A start's arguments, the program itself left out: the app's own switches, which starting it again keeps, and what that
// start was to open. `defaultApp`: a dev run (`electron .`), whose first path is the app's own folder.
export function splitArgs(argv, defaultApp = process.defaultApp === true) {
  const own = [];
  const toOpen = [];
  let appFolder = defaultApp;
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (lineArgs.has(arg)) toOpen.push(arg, argv[++i]);
    else if (arg === codeArg || arg === zeroBasedArg || gotoArgs.has(arg)) toOpen.push(arg);
    else if (arg.startsWith("-")) own.push(arg);
    else if (appFolder) {
      own.push(arg);
      appFolder = false;
    } else toOpen.push(arg);
  }
  return { own, toOpen };
}

// What a start asks the editor to open, or null when it isn't one for the editor: absolute paths, lines and columns
// counted from 1. Without --code or --goto only a whole path counts, or the name of something that is there, so an
// argument that is neither still opens the main window. `paths` is node:path, or path.win32 in tests.
export function codeRequest(argv, cwd, { paths = path, exists = existsSync, defaultApp } = {}) {
  const args = splitArgs(argv, defaultApp).toOpen;
  const first = args.includes(zeroBasedArg) ? 0 : 1;
  const counted = (value) => (Number.isSafeInteger(value) && value >= first ? value - first + 1 : undefined);
  const positions = args.some((arg) => gotoArgs.has(arg));
  const forEditor = positions || args.includes(codeArg);
  const asked = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (lineArgs.has(arg)) {
      const value = Number(args[++i]);
      if (asked.length) asked.at(-1)[arg.slice(2)] = value;
    } else if (arg && !arg.startsWith("-") && !isLink(arg)) {
      const { file, line, column } = positions ? withPosition(arg) : { file: arg };
      const named = pathOf(file, paths === path.win32);
      const whole = paths.resolve(cwd, named);
      if (forEditor || paths.isAbsolute(named) || exists(whole)) asked.push({ path: whole, line, column });
    }
  }
  if (!asked.length && !args.includes(codeArg)) return null;
  return {
    paths: asked.map(({ path: file, line, column }) => {
      const [shownLine, shownColumn] = [counted(line), counted(column)];
      // Godot gives the first line and a column before the first for a file opened without a position.
      const nowhere = !shownLine || (shownLine === 1 && column !== undefined && !shownColumn);
      return nowhere ? { path: file } : { path: file, line: shownLine, column: shownColumn ?? 1 };
    }),
  };
}
