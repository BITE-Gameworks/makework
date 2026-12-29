// Connecting an account: signs in to the platform, asks it who that is, and keeps the sign-in as a workspace credential
// that only the channel's bot gets. Sign-in pages open in the system browser and come back to this computer.
import { ShownError } from "../../../api/client";
import type { ChannelServices } from "../../types";
import type { NewAccount } from "./data";
import { adapters } from "./platforms";
import { bearer, check, expiry, formInit, jsonInit, query, type Api, type Json, type Tokens } from "./platforms/api";
import { hookOf } from "./platforms/discord";
import { platformOf, type PlatformId } from "./platforms/list";
import { mastodonScopes } from "./platforms/mastodon";
import { tiktokScopes } from "./platforms/tiktok";
import { xClient, xScopes } from "./platforms/x";
import { youtubeScopes } from "./platforms/youtube";

type Connect = NonNullable<ChannelServices["connect"]>;
export interface Field { key: string; label: string; secret?: boolean; optional?: boolean; placeholder?: string }
export interface Way { fields: Field[]; steps: string[]; page: { label: string; url: string }; signIn(connect: Connect, values: Record<string, string>): Promise<Tokens> }

const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
const random = () => encode(crypto.getRandomValues(new Uint8Array(48)));
const hash = async (text: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
export const challengeOf = async (verifier: string, as: "base64url" | "hex") => {
  const bytes = await hash(verifier);
  return as === "hex" ? [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("") : encode(bytes);
};

// Opens the sign-in page; resolves with the code it came back with.
async function codeFrom(connect: Connect, page: string, params: Record<string, string>): Promise<string> {
  const state = random();
  const back = new URL(await connect.signIn(`${page}?${query({ ...params, redirect_uri: connect.redirect, response_type: "code", state })}`, state));
  const code = back.searchParams.get("code");
  if (!code) throw new ShownError(back.searchParams.get("error_description") || "The sign-in was cancelled.");
  return code;
}

export function serverOf(text: string): string {
  const host = text.trim().replace(/^https?:\/\//, "").replace(/^@?[^@/]*@/, "").replace(/\/.*$/, "").toLowerCase();
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?$/.test(host)) throw new ShownError("Write the server's address, like mastodon.social.");
  return `https://${host}`;
}

const appKeys: Field[] = [{ key: "clientId", label: "Client ID" }, { key: "clientSecret", label: "Client secret", secret: true }];

// Instagram through its Facebook page: a token that lasts, for the page the account is linked to.
async function pageTokens(connect: Connect, v: Record<string, string>): Promise<Tokens> {
  if (!v.clientId || !v.clientSecret) throw new ShownError("Posting videos needs both the app's ID and its secret.");
  const graph = "https://graph.facebook.com/v27.0/";
  const long = check(await connect.request(`${graph}oauth/access_token?${query({ grant_type: "fb_exchange_token", client_id: v.clientId, client_secret: v.clientSecret, fb_exchange_token: v.token })}`));
  const { data } = check(await connect.request(`${graph}me/accounts?${query({ fields: "access_token,instagram_business_account{id,username}", limit: 100 })}`, { headers: bearer(long.access_token) }));
  const linked = ((data ?? []) as Json[]).filter((page) => page.instagram_business_account);
  const wanted = (v.handle ?? "").replace(/^@/, "").toLowerCase();
  const found = wanted ? linked.filter((page) => String(page.instagram_business_account.username).toLowerCase() === wanted) : linked;
  if (!found.length) throw new ShownError(wanted ? `@${wanted} isn't linked to a Facebook page this token can use.` : "No Instagram account is linked to a Facebook page this token can use.");
  if (found.length > 1) throw new ShownError(`Write which account: ${found.map((page) => `@${page.instagram_business_account.username}`).join(", ")}.`);
  return { access: found[0].access_token, page: String(found[0].instagram_business_account.id) };
}

export const ways: Partial<Record<PlatformId, Way>> = {
  bluesky: {
    fields: [{ key: "handle", label: "Handle", placeholder: "studio.bsky.social" }, { key: "password", label: "App password", secret: true, placeholder: "xxxx-xxxx-xxxx-xxxx" }],
    steps: ["In Bluesky, make an app password. It can't change your account and you can take it back there at any time."],
    page: { label: "Bluesky's app passwords", url: "https://bsky.app/settings/app-passwords" },
    signIn: async (_connect, v) => {
      if (!/^[a-z0-9]{4}(-[a-z0-9]{4}){3}$/i.test(v.password)) throw new ShownError("Use an app password, not your account's password.");
      return { identifier: v.handle.replace(/^@/, ""), password: v.password, server: "https://bsky.social" };
    },
  },
  mastodon: {
    fields: [{ key: "server", label: "Server", placeholder: "mastodon.social" }],
    steps: ["Your server's page opens in your browser and asks whether MakeWork may post and read mentions."],
    page: { label: "About Mastodon servers", url: "https://joinmastodon.org/servers" },
    signIn: async (connect, v) => {
      const server = serverOf(v.server);
      const app = check(await connect.request(`${server}/api/v1/apps`, jsonInit("POST", {}, { client_name: "MakeWork", redirect_uris: connect.redirect, scopes: mastodonScopes })));
      const code = await codeFrom(connect, `${server}/oauth/authorize`, { client_id: app.client_id, scope: mastodonScopes });
      const made = check(await connect.request(`${server}/oauth/token`, formInit({
        grant_type: "authorization_code", code, client_id: app.client_id, client_secret: app.client_secret, redirect_uri: connect.redirect, scope: mastodonScopes,
      })));
      return { server, access: made.access_token };
    },
  },
  discord: {
    fields: [{ key: "webhook", label: "Webhook address", secret: true, placeholder: "https://discord.com/api/webhooks/..." }],
    steps: ["In Discord, open the channel's settings > Integrations > Webhooks, make one and copy its address. Its name and picture are what people see. It is free."],
    page: { label: "About Discord's webhooks", url: "https://support.discord.com/hc/en-us/articles/228383668" },
    signIn: async (_connect, v) => ({ webhook: hookOf(v.webhook) }),
  },
  youtube: {
    fields: appKeys,
    steps: [
      "In Google Cloud, make a project, turn on the YouTube Data API v3 and the YouTube Analytics API, and set up the consent screen with yourself as a test user.",
      "Make an OAuth client of the type Desktop app and paste its ID and secret here. It is free.",
      "While the consent screen is in testing, Google ends the sign-in after 7 days. Publish it to keep it.",
    ],
    page: { label: "Google Cloud credentials", url: "https://console.cloud.google.com/apis/credentials" },
    signIn: async (connect, v) => {
      const verifier = random();
      const code = await codeFrom(connect, "https://accounts.google.com/o/oauth2/v2/auth", {
        client_id: v.clientId, scope: youtubeScopes, access_type: "offline", prompt: "consent", code_challenge: await challengeOf(verifier, "base64url"), code_challenge_method: "S256",
      });
      const made = check(await connect.request("https://oauth2.googleapis.com/token", formInit({
        grant_type: "authorization_code", code, client_id: v.clientId, client_secret: v.clientSecret, redirect_uri: connect.redirect, code_verifier: verifier,
      })));
      return { clientId: v.clientId, clientSecret: v.clientSecret, access: made.access_token, refresh: made.refresh_token, expires: expiry(made.expires_in) };
    },
  },
  instagram: {
    fields: [
      { key: "token", label: "Access token", secret: true },
      { ...appKeys[0], label: "App ID, to post videos", optional: true }, { ...appKeys[1], label: "App secret, to post videos", optional: true },
      { key: "handle", label: "Instagram handle, with several accounts", optional: true },
    ],
    steps: [
      "The account has to be a professional one (Business or Creator, free to switch).",
      "Only comments and numbers: make a Business app on Meta for Developers, open Instagram > API setup with Instagram login, add the account with the rights for comments and insights, and press Generate token.",
      "Posting videos too: link the account to a Facebook page and make the token in Meta's Graph API Explorer with your app, with instagram_basic, instagram_content_publish, instagram_manage_comments, instagram_manage_insights, pages_show_list and pages_read_engagement. Give the app's ID and secret as well.",
      "Pictures are always posted by hand: Instagram takes them only from public web addresses.",
    ],
    page: { label: "Meta for Developers", url: "https://developers.facebook.com/apps" },
    signIn: async (connect, v) => v.clientId || v.clientSecret ? pageTokens(connect, v) : ({ access: v.token, made: String(Date.now()), expires: expiry(86400 * 2) }),
  },
  x: {
    fields: [appKeys[0], { ...appKeys[1], optional: true }],
    steps: [
      "X charges its API's users: about $0.015 for a post, $0.20 for one with a link, and $0.001 for each mention read. By hand is free.",
      "In X's developer console, make an app with OAuth 2.0 as a native app, with permission to read and write.",
    ],
    page: { label: "X's developer console", url: "https://console.x.com/" },
    signIn: async (connect, v) => {
      const verifier = random();
      const code = await codeFrom(connect, "https://x.com/i/oauth2/authorize", {
        client_id: v.clientId, scope: xScopes, code_challenge: await challengeOf(verifier, "base64url"), code_challenge_method: "S256",
      });
      const made = check(await connect.request("https://api.x.com/2/oauth2/token", formInit(
        { grant_type: "authorization_code", code, client_id: v.clientId, redirect_uri: connect.redirect, code_verifier: verifier }, xClient(v as never))));
      return { clientId: v.clientId, clientSecret: v.clientSecret ?? "", access: made.access_token, refresh: made.refresh_token, expires: expiry(made.expires_in) };
    },
  },
  tiktok: {
    fields: [{ key: "clientId", label: "Client key" }, appKeys[1]],
    steps: [
      "On TikTok for Developers, make an app with Login Kit (desktop) and the Content Posting API with direct posting.",
      "Until TikTok has audited the app, it can only post while the account is private. TikTok offers no way to read comments.",
    ],
    page: { label: "TikTok for Developers", url: "https://developers.tiktok.com/apps" },
    signIn: async (connect, v) => {
      const verifier = random();
      const code = await codeFrom(connect, "https://www.tiktok.com/v2/auth/authorize/", {
        client_key: v.clientId, scope: tiktokScopes, code_challenge: await challengeOf(verifier, "hex"), code_challenge_method: "S256",
      });
      const made = check(await connect.request("https://open.tiktokapis.com/v2/oauth/token/", formInit({
        grant_type: "authorization_code", code, client_key: v.clientId, client_secret: v.clientSecret, redirect_uri: connect.redirect, code_verifier: verifier,
      })));
      if (!made.access_token) throw new ShownError(made.error_description || "TikTok refused the sign-in.");
      return { clientId: v.clientId, clientSecret: v.clientSecret, access: made.access_token, refresh: made.refresh_token, expires: expiry(made.expires_in) };
    },
  },
};
// Platforms whose app has to know where the sign-in page comes back to.
export const needsRedirect = (platform: PlatformId) => platform === "x" || platform === "tiktok";

export async function connectAccount(connect: Connect, platform: PlatformId, values: Record<string, string>): Promise<NewAccount> {
  const way = ways[platform]!;
  const trimmed = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value.trim()]));
  const missing = way.fields.find((f) => !f.optional && !trimmed[f.key]);
  if (missing) throw new ShownError(`${missing.label} is missing.`);
  const api: Api = {
    request: connect.request, tokens: await way.signIn(connect, trimmed), save: async (tokens) => { api.tokens = tokens; }, posting: async () => {},
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
  const profile = await adapters[platform]!.profile(api);
  const botId = await connect.bot();
  const credentialId = await connect.keep(`${platformOf(platform)!.label} ${profile.handle}`, JSON.stringify(api.tokens), botId);
  return {
    platform, handle: profile.handle, name: profile.name, url: profile.url, remoteId: profile.remoteId, credentialId, botId, followers: profile.followers,
    config: { ...(profile.videos && { videos: true }), ...(api.tokens.server && { server: api.tokens.server }), ...(profile.maxText && { maxText: profile.maxText }), ...(profile.privacy && { privacy: profile.privacy }) },
  };
}
