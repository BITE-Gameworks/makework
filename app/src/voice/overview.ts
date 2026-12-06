import { live, newest, tally } from "../plugins/overviewKit";
import type { OverviewProvider } from "../plugins/types";
import { partyLinkKind, watchApi } from "../watch/data";
import { participants } from "./state";

// Calls leave no record: what a voice channel has is who is in it now and its watch parties.
export const voiceOverview: OverviewProvider = async (context) => {
  const inCall = participants(context.workspace.id, context.channel.id);
  const parties = newest(live(await watchApi(context.workspace.id).read("watch_parties", { channel_id: context.channel.id })), "starts_at");
  const ahead = parties.filter((p) => p.ended !== true);
  const item = (p: (typeof parties)[number]) => ({ title: String(p.title), icon: "watch-party", target: { kind: partyLinkKind, id: p.id } });
  return {
    content: [
      { title: "Watch parties", items: ahead.map(item) },
      { title: "Past watch parties", items: parties.filter((p) => p.ended === true).map(item) },
    ],
    stats: [{ value: inCall.length, label: "in the call" }, { value: parties.length, label: parties.length === 1 ? "watch party" : "watch parties" }],
    members: tally([...inCall.map((p) => p.userId), ...parties.map((p) => p.host_id)]),
    contribution: "session",
  };
};
