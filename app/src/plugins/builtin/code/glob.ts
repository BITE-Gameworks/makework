// Glob patterns as language servers send them for the files they watch (workspace/didChangeWatchedFiles): `*` and
// `?` within a path segment, `**` across segments, `{a,b}` for either, `[a-z]` and `[!a-z]` for one character.
export function globMatcher(pattern: string): (path: string) => boolean {
  let source = "";
  let braces = 0;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "*" && pattern[i + 1] === "*") {
      i++;
      if (pattern[i + 1] === "/") {
        i++;
        source += "(?:[^/]*/)*";
      } else source += ".*";
    } else if (ch === "*") source += "[^/]*";
    else if (ch === "?") source += "[^/]";
    else if (ch === "{") {
      braces++;
      source += "(?:";
    } else if (ch === "}" && braces) {
      braces--;
      source += ")";
    } else if (ch === "," && braces) source += "|";
    else if (ch === "[" && pattern.indexOf("]", i + 2) > i) {
      const end = pattern.indexOf("]", i + 2);
      const set = pattern.slice(i + 1, end);
      source += `[${set.startsWith("!") ? `^${escapeSet(set.slice(1))}` : escapeSet(set)}]`;
      i = end;
    } else source += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  const expression = new RegExp(`^${source}${")".repeat(braces)}$`);
  return (path) => expression.test(path);
}

const escapeSet = (set: string) => set.replace(/[\\\]^]/g, "\\$&");
