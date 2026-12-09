// Members whose display name or username contains the query, the ones starting with it first, then by name. Used by
// every member picker (@mentions, ui/MemberSearch).
export function matchMembers<T extends { displayName: string; username: string }>(list: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  const starts = (m: T) => m.displayName.toLowerCase().startsWith(q) || m.username.toLowerCase().startsWith(q);
  return list
    .filter((m) => m.displayName.toLowerCase().includes(q) || m.username.toLowerCase().includes(q))
    .sort((a, b) => Number(starts(b)) - Number(starts(a)) || a.displayName.localeCompare(b.displayName));
}
