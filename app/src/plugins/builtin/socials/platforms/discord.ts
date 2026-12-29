// One Discord channel, through a webhook that its owner makes: posts there, and reads the reactions.
import { check, jsonInit, multipart, ServiceError, type Adapter, type Api } from "./api";

export function hookOf(text: string): string {
  const found = /^https:\/\/(?:\w+\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/(\d+)\/([\w-]+)/.exec(text.trim());
  if (!found) throw new ServiceError("That isn't a Discord webhook address.", 0, true);
  return `https://discord.com/api/webhooks/${found[1]}/${found[2]}`;
}
const about = async (api: Api) => check(await api.request(api.tokens.webhook));

export const discord: Adapter = {
  async profile(api) {
    const hook = await about(api);
    return { remoteId: String(hook.id), handle: hook.name || "Webhook", name: hook.name || "Webhook", url: `https://discord.com/channels/${hook.guild_id}/${hook.channel_id}`, followers: null };
  },
  async publish(api, post) {
    const hook = await about(api);
    // Text from here never pings a server's members.
    const body = { content: post.text, allowed_mentions: { parse: [] }, attachments: post.media.map((m, id) => ({ id, filename: m.name, ...(m.alt && { description: m.alt.slice(0, 1024) }) })) };
    const init = post.media.length
      ? await multipart({ payload_json: JSON.stringify(body), ...Object.fromEntries(post.media.map((m, i) => [`files[${i}]`, { blob: m.blob, name: m.name }])) }, {})
      : jsonInit("POST", {}, body);
    await api.posting();
    const sent = check(await api.request(`${api.tokens.webhook}?wait=true`, init));
    return { remoteId: String(sent.id), url: `https://discord.com/channels/${hook.guild_id}/${sent.channel_id ?? hook.channel_id}/${sent.id}` };
  },
  async measure(api, _self, posts) {
    const found = [];
    for (const { remoteId, url } of posts.slice(0, 30)) {
      const reply = await api.request(`${api.tokens.webhook}/messages/${encodeURIComponent(remoteId)}`);
      if (reply.status === 404) continue;
      const reactions: { count: number }[] = check(reply).reactions ?? [];
      found.push({ remoteId, url, likes: reactions.reduce((sum, r) => sum + r.count, 0), replies: null, shares: null, views: null });
    }
    return found;
  },
};
