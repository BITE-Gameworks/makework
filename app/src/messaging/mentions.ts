import { roleBySlug, rolesOf } from "../core/roles";
import type { MentionLookup } from "../markdown/Markdown";
import type { ChannelContext } from "../plugins/types";

// Shows a mention as the member's display name; your own name stands out. <@id> and @username name a member;
// @everyone, @here and @role_name show as group mentions.
export function mentionLookup(ctx: Pick<ChannelContext, "users" | "workspace" | "openUserMenu">): MentionLookup {
  return (username) => {
    if (typeof username === "number")
      return { name: ctx.users.get(username).displayName, me: username === ctx.users.me(), openMenu: (e) => ctx.openUserMenu(e, username) };
    const user = ctx.users.list().find((u) => u.username.toLowerCase() === username);
    if (user) return { name: user.displayName, me: user.id === ctx.users.me(), openMenu: (e) => ctx.openUserMenu(e, user.id) };
    if (username === "everyone" || username === "here") return { name: username, me: false, group: true };
    const role = roleBySlug(ctx.workspace.id, username);
    if (!role) return undefined;
    const me = ctx.users.me();
    return { name: String(role.name), me: me !== null && rolesOf(ctx.workspace.id, me).some((r) => r.id === role.id), group: true, color: String(role.color || "") };
  };
}
