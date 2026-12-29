// Types for scripts/lint.mjs, which runs as plain JavaScript.
export interface Problem { file: string; line: number; rule: string; message: string }
type Known = Record<string, Record<string, number>>;
export function lintText(file: string, text: string): Problem[];
export function newProblems(problems: Problem[], known: Known): Problem[];
export function lowered(problems: Problem[], known: Known): Known;
