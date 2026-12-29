// Types for scripts/release-check.mjs, which runs as plain JavaScript.
export function changelogProblems(version: string, text: string | undefined): string[];
export function docsProblems(plugins: string[], slugs: string[]): string[];
