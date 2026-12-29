// The channel's numbers as rows, for dashboards, with the graphs a new dashboard starts with.
import type { DatasetProvider, DatasetWidget, LinkContext } from "../../types";
import { dayStats, outPosts, rateOf, reactions, summaryOf } from "./metrics";
import { loadSocials, readWith, type Account } from "./model";
import { audienceKinds, numberKeys, partName, type Numbers } from "./numbers";
import { platformOf } from "./platforms/list";

const load = ({ api, channel }: LinkContext) => loadSocials(readWith(api), channel.id, () => false);
const labelOf = (a: Account) => platformOf(a.platform)!.label;
// Unique in a legend: one name can be used on several platforms.
const nameOf = (a: Account) => `${a.handle} (${labelOf(a)})`;
// Every row has every column, so a source's columns don't depend on which accounts are connected.
const columnNames: Record<string, string> = {
  minutes: "minutes_watched", seconds: "average_seconds_watched", percent: "average_percent_watched", clicks: "link_clicks", visits: "profile_visits", gained: "followers_gained",
  lost: "followers_lost", engaged: "people_who_interacted",
};
const columns = (numbers: Numbers, skip: (key: string) => boolean) => Object.fromEntries(numberKeys.filter((key) => !skip(key)).map((key) => [columnNames[key] ?? key, numbers[key] ?? null]));
const weekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const hourMs = 3600_000;

const number = (title: string, value: string, more: Partial<DatasetWidget> = {}): DatasetWidget => ({ title, view: "Number", measure: "Sum", value, width: 3, height: 2, ...more });

export const socialsDatasets: Record<string, DatasetProvider> = {
  accounts: {
    label: "Accounts now",
    widgets: [
      number("Followers", "followers"), number("Followers gained, 30 days", "followers_change"), number("Views, 30 days", "new_views"), number("Posts, 30 days", "posts"),
    ],
    async read(context) {
      const socials = await load(context);
      return socials.accounts.map((a) => {
        const { numbers, ...s } = summaryOf(socials, a, 30, Date.now());
        // Views of the account where its platform tells them, else those of its posts.
        return { account: nameOf(a), platform: labelOf(a), followers: s.followers, followers_change: s.change, posts: s.posts, likes: s.likes, replies: s.replies, shares: s.shares, views: s.views,
          ...columns(numbers, () => false), new_views: numbers.new_views ?? s.views };
      });
    },
  },
  days: {
    label: "Accounts by day",
    widgets: [
      { title: "Followers", view: "Line", group: "day", split: "account", measure: "Maximum", value: "followers", width: 12, height: 4 },
      { title: "New views each day", view: "Stacked area", group: "day", split: "platform", measure: "Sum", value: "new_views", width: 6, height: 4 },
      { title: "New reactions each day", view: "Line", group: "day", measure: "Sum", value: "new_likes", series: ["new_replies", "new_shares"], width: 6, height: 4 },
      { title: "Followers gained and lost", view: "Line", group: "day", measure: "Sum", value: "followers_gained", series: ["followers_lost"], width: 6, height: 4 },
      { title: "Minutes watched each day", view: "Line", group: "day", measure: "Sum", value: "minutes_watched", width: 6, height: 4, color: "success" },
    ],
    async read(context, categories) {
      const socials = await load(context);
      categories?.({ account: socials.accounts.map(nameOf), platform: [...new Set(socials.accounts.map(labelOf))] });
      return dayStats(socials, socials.accounts).map((d) => ({
        day: d.day, account: nameOf(d.account), platform: labelOf(d.account), followers: d.followers, ...columns(d.numbers, (key) => key === "quotes" || key === "percent"),
      }));
    },
  },
  posts: {
    label: "Posts",
    widgets: [
      { title: "Reactions by platform", view: "Bar", group: "platform", measure: "Sum", value: "likes", series: ["replies", "shares"], width: 6, height: 4 },
      { title: "Average reactions by weekday", view: "Bar", group: "weekday", measure: "Average", value: "reactions", sort: "Highest first", decimals: 1, width: 6, height: 4 },
      { title: "Average reactions by hour", view: "Bar", group: "hour", measure: "Average", value: "reactions", sort: "Label", decimals: 1, width: 6, height: 4 },
      { title: "Average reactions by campaign", view: "Bar", group: "campaign", measure: "Average", value: "reactions", sort: "Highest first", decimals: 1, width: 6, height: 4 },
    ],
    async read(context, categories) {
      const socials = await load(context);
      categories?.({ weekday: weekdays, platform: [...new Set(socials.accounts.map(labelOf))] });
      return outPosts(socials, socials.accounts).filter((p) => Date.parse(p.at)).map((p) => {
        const at = new Date(p.at);
        return {
          post: p.text.slice(0, 80), account: nameOf(p.account), platform: labelOf(p.account), day: p.at.slice(0, 10), weekday: weekdays[(at.getDay() + 6) % 7], hour: at.getHours(),
          campaign: p.campaign || "No campaign", made_here: p.postId !== null, likes: p.likes, replies: p.replies, shares: p.shares, views: p.views, reactions: reactions(p), reactions_per_100_views: rateOf(p),
          ...columns(p.numbers, (key) => key.startsWith("new_") || key === "lost"), link: p.url,
        };
      });
    },
  },
  audience: {
    label: "Audience",
    widgets: [
      { title: "Countries", view: "Bar", group: "name", measure: "Sum", value: "value", filter: "kind", match: "Country", sort: "Highest first", width: 6, height: 4 },
      { title: "Age", view: "Bar", group: "name", measure: "Sum", value: "value", filter: "kind", match: "Age", sort: "Label", width: 6, height: 4 },
      { title: "How people found it", view: "Pie", group: "name", measure: "Sum", value: "value", filter: "kind", match: "Found through", sort: "Highest first", width: 6, height: 4 },
    ],
    async read(context, categories) {
      const { accounts, audience } = await load(context);
      const byId = new Map(accounts.map((a) => [a.id, a]));
      categories?.({ kind: Object.values(audienceKinds) });
      return audience.flatMap((a) => {
        const account = byId.get(a.accountId);
        return account ? Object.entries(a.parts).map(([name, value]) => ({
          account: nameOf(account), platform: labelOf(account), kind: audienceKinds[a.kind] ?? a.kind, name: partName(a.kind, name), value, measured: a.at.slice(0, 10),
        })) : [];
      });
    },
  },
  messages: {
    label: "Inbox",
    widgets: [
      number("Waiting for an answer", "waiting"),
      number("Hours until answered, median", "hours_to_answer", { measure: "Median", decimals: 1 }),
      { title: "Messages each day", view: "Line", group: "day", split: "platform", measure: "Count", sort: "Label", width: 6, height: 4 },
    ],
    async read(context) {
      const { accounts, messages } = await load(context);
      const byId = new Map(accounts.map((a) => [a.id, a]));
      return messages.flatMap((m) => {
        const account = byId.get(m.accountId);
        const answer = m.replies.find((r) => r.status === "sent");
        return account ? [{
          day: m.at.slice(0, 10), account: nameOf(account), platform: labelOf(account), kind: m.kind, done: m.done, waiting: m.done ? 0 : 1, answered_by: answer ? context.users.get(answer.userId).displayName : null,
          hours_to_answer: answer ? Math.round(((Date.parse(answer.at) - Date.parse(m.at)) / hourMs) * 10) / 10 : null,
        }] : [];
      });
    },
  },
};
