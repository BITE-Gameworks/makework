// Colors tags and sheet tabs pick from.
export const tagColors = ["#e5484d", "#f76b15", "#ffc53d", "#46a758", "#12a594", "#3e63dd", "#8e4ec6", "#d6409f", "#8b8d98"];

// A tag's name as kept: lower case, without '#', spaces made '-'. Null when it isn't a-z, digits and '-' (up to 32).
export function tagNameOf(typed: string): string | null {
  const name = typed.trim().replace(/^#/, "").toLowerCase().replace(/\s+/g, "-");
  return /^[a-z0-9][a-z0-9-]{0,31}$/.test(name) ? name : null;
}

// The color a new tag starts with, the same for the same name.
export const tagColorFor = (name: string): string => tagColors[[...name].reduce((h, c) => h + c.charCodeAt(0), 0) % tagColors.length];
