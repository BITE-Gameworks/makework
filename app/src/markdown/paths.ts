// A link in a document at `from` to another file by its path from the root, without its #part or ?query; null when it
// leaves the root.
export function resolvePath(from: string, href: string): string | null {
  const target = decodeURI(href.split(/[?#]/)[0]!);
  if (!target) return null;
  const parts = target.startsWith("/") ? [] : from.split("/").slice(0, -1);
  for (const part of target.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(part);
  }
  return parts.join("/") || null;
}
