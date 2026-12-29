import { decodeEmoji } from "../../../markdown/emoji";
import { counted, tally } from "../../overviewKit";
import type { OverviewProvider } from "../../types";
import { tables } from "./model";
import { platformOf } from "./platforms/list";

export const socialsOverview: OverviewProvider = async (context) => {
  const accounts = await context.rows(tables.accounts);
  const posts = await context.rows(tables.posts);
  const open = (await context.rows(tables.messages)).filter((m) => m.done !== true).length;
  return {
    content: [{ title: "Accounts", items: accounts.map((a) => ({ title: String(a.handle), detail: platformOf(String(a.platform))?.label ?? "", icon: "channel-socials" })) }],
    stats: [counted(posts.length, "post"), counted(accounts.length, "account"), { label: "to answer", value: open }],
    members: tally(posts.map((p) => p.author_id)),
    contribution: "post",
    texts: posts.map((p) => ({ text: decodeEmoji(String(p.text ?? "")) })),
  };
};
