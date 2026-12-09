import { solidView } from "../plugins/solid";
import type { ClientPlugin } from "../plugins/types";
import { voiceOverview } from "./overview";
import VoiceView from "./VoiceView";
import { partyLinkKind, watchApi } from "../watch/data";
import { appVersion } from "../core/version";

// Voice itself is built in; this only puts its view on voice channels.
export const voicePlugin: ClientPlugin = {
  manifest: {
    id: "makework.voice",
    icon: "channel-voice",
    name: "Voice",
    version: appVersion,
    description: "Voice channels: calls, screen sharing and camera.",
    author: "MakeWork",
    contributes: {
      channelTypes: [
        { id: "voice", label: "Voice", description: "Calls with voice, camera and screen sharing", icon: "channel-voice", loader: "voice", ownWindow: false },
      ],
    },
  },
  channelViews: { voice: solidView(VoiceView) },
  overview: { voice: voiceOverview },
  links: {
    voice: {
      async resolve(target, ctx) {
        if (target.kind !== partyLinkKind) return null;
        const { party } = await watchApi(ctx.workspace.id).call<{ party: { title: string } }>("get-party", { party_id: Number(target.id) });
        return { title: `Watch party: ${party.title}`, icon: "watch-party" };
      },
    },
  },
};
