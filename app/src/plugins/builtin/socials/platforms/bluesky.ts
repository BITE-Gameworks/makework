// Bluesky (AT Protocol), signed in with an app password.
import { cleanNumbers } from "../numbers";
import { bearer, chain, bytesOf, check, jsonInit, query, ServiceError, type Adapter, type Api, type Json, type Upload } from "./api";

const maxImageBytes = 950_000;
const videoHost = "https://video.bsky.app/xrpc/";
const jobPollMs = 2000;
const jobPolls = 150;

interface Session { did: string; handle: string; jwt: string; pds: string }

// Sessions are made new for each round of work: an app password doesn't run out.
const sessions = new WeakMap<Api, Promise<Session>>();
function session(api: Api): Promise<Session> {
  let open = sessions.get(api);
  if (!open) {
    open = (async () => {
      const made = check(await api.request(`${api.tokens.server || "https://bsky.social"}/xrpc/com.atproto.server.createSession`,
        jsonInit("POST", {}, { identifier: api.tokens.identifier, password: api.tokens.password })));
      const pds = made.didDoc?.service?.find((s: Json) => s.id === "#atproto_pds" || String(s.id).endsWith("#atproto_pds"))?.serviceEndpoint;
      return { did: made.did, handle: made.handle, jwt: made.accessJwt, pds: pds ?? api.tokens.server ?? "https://bsky.social" };
    })();
    open.catch(() => sessions.delete(api));
    sessions.set(api, open);
  }
  return open;
}

async function get(api: Api, method: string, params: string) {
  const { jwt, pds } = await session(api);
  return check(await api.request(`${pds}/xrpc/${method}?${params}`, { headers: bearer(jwt) }));
}

const encoder = new TextEncoder();
const patterns: { find: RegExp; feature: (match: string) => Json }[] = [
  { find: /https?:\/\/[^\s]+[^\s.,;:!?)\]"']/g, feature: (uri) => ({ $type: "app.bsky.richtext.facet#link", uri }) },
  { find: /(?<=^|\s)#[\p{L}\p{N}_]*[\p{L}_][\p{L}\p{N}_]*/gu, feature: (tag) => ({ $type: "app.bsky.richtext.facet#tag", tag: tag.slice(1) }) },
];

// Links, tags and mentions are ranges of the text's UTF-8 bytes.
export async function facetsOf(text: string, resolve: (handle: string) => Promise<string | null>): Promise<Json[]> {
  const at = (index: number) => encoder.encode(text.slice(0, index)).length;
  const range = (match: RegExpMatchArray) => ({ byteStart: at(match.index!), byteEnd: at(match.index! + match[0].length) });
  const facets = patterns.flatMap(({ find, feature }) => [...text.matchAll(find)].map((m) => ({ index: range(m), features: [feature(m[0])] })));
  for (const match of text.matchAll(/(?<=^|\s)@([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi)) {
    const did = await resolve(match[1]);
    if (did) facets.push({ index: range(match), features: [{ $type: "app.bsky.richtext.facet#mention", did }] });
  }
  return facets;
}

const facetsFor = (api: Api, text: string) => facetsOf(text, (handle) =>
  get(api, "com.atproto.identity.resolveHandle", query({ handle })).then((r) => r.did as string, () => null));

// Pictures over the limit are drawn again as JPEG, smaller until they fit.
async function fitted(image: Upload): Promise<{ blob: Blob; width: number; height: number }> {
  if (image.blob.size <= maxImageBytes) return image;
  const bitmap = await createImageBitmap(image.blob);
  for (let side = 2000; side >= 500; side *= 0.75) {
    const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
    const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
    const paper = canvas.getContext("2d")!;
    paper.fillStyle = "white"; // lint-allow: what is behind a transparent picture once it is a JPEG
    paper.fillRect(0, 0, canvas.width, canvas.height);
    paper.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.88 });
    if (blob.size <= maxImageBytes) return { blob, width: canvas.width, height: canvas.height };
  }
  throw new ServiceError(`${image.name} is too large for Bluesky.`, 0, true);
}

async function videoBlob(api: Api, video: Upload): Promise<Json> {
  const { did, pds } = await session(api);
  const auth = async (lxm: string, aud: string) => (await get(api, "com.atproto.server.getServiceAuth", query({ aud, lxm, exp: Math.floor(Date.now() / 1000) + 1800 }))).token as string;
  const token = await auth("com.atproto.repo.uploadBlob", `did:web:${new URL(pds).host}`);
  const reply = await api.request(`${videoHost}app.bsky.video.uploadVideo?${query({ did, name: `${crypto.randomUUID()}.mp4` })}`,
    { method: "POST", headers: { ...bearer(token), "Content-Type": "video/mp4" }, body: await bytesOf(video.blob) });
  // An earlier try's copy answers with its finished job.
  const first = reply.status === 409 ? JSON.parse(reply.body) : check(reply);
  let job = first.jobStatus ?? first;
  for (let i = 0; !job.blob && i < jobPolls; i++) {
    if (job.state === "JOB_STATE_FAILED") throw new ServiceError(job.error || job.message || "Bluesky couldn't process the video.", 0, true);
    await api.sleep(jobPollMs);
    job = check(await api.request(`${videoHost}app.bsky.video.getJobStatus?${query({ jobId: job.jobId })}`)).jobStatus;
  }
  if (!job.blob) throw new ServiceError("Bluesky took too long to process the video.", 0, true);
  return job.blob;
}

async function embedOf(api: Api, media: Upload[]): Promise<Json | undefined> {
  if (!media.length) return undefined;
  const [first] = media;
  if (first.mime.startsWith("video/")) return {
    $type: "app.bsky.embed.video", video: await videoBlob(api, first), ...(first.alt && { alt: first.alt }),
    ...(first.width && first.height && { aspectRatio: { width: first.width, height: first.height } }),
  };
  const { jwt, pds } = await session(api);
  const images = [];
  for (const image of media) {
    const { blob, width, height } = await fitted(image);
    const { blob: stored } = check(await api.request(`${pds}/xrpc/com.atproto.repo.uploadBlob`,
      { method: "POST", headers: { ...bearer(jwt), "Content-Type": blob.type || image.mime }, body: await bytesOf(blob) }));
    images.push({ image: stored, alt: image.alt, ...(width && height && { aspectRatio: { width, height } }) });
  }
  return { $type: "app.bsky.embed.images", images };
}

const webUrl = (handle: string, uri: string) => `https://bsky.app/profile/${handle}/post/${uri.split("/").at(-1)}`;

async function create(api: Api, text: string, extra: Json) {
  const { did, handle, jwt, pds } = await session(api);
  const facets = await facetsFor(api, text);
  const record = { $type: "app.bsky.feed.post", text, createdAt: new Date().toISOString(), ...(facets.length && { facets }), ...extra };
  await api.posting();
  const { uri, cid } = check(await api.request(`${pds}/xrpc/com.atproto.repo.createRecord`, jsonInit("POST", bearer(jwt), { repo: did, collection: "app.bsky.feed.post", record })));
  return { remoteId: uri as string, url: webUrl(handle, uri), ref: { uri, cid } };
}

export const bluesky: Adapter = {
  async profile(api) {
    const { did, handle } = await session(api);
    const p = await get(api, "app.bsky.actor.getProfile", query({ actor: did }));
    return { remoteId: did, handle, name: p.displayName || handle, url: `https://bsky.app/profile/${handle}`, followers: p.followersCount ?? null };
  },
  async publish(api, post) {
    const embed = await embedOf(api, post.media);
    const first = await create(api, post.text, embed ? { embed } : {});
    return chain(first, post.more, (before, text) => create(api, text, { reply: { root: first.ref, parent: before.ref } }));
  },
  async inbox(api) {
    const { notifications } = await get(api, "app.bsky.notification.listNotifications", "limit=50&reasons=mention&reasons=reply&reasons=quote");
    return (notifications ?? []).filter((n: Json) => ["mention", "reply", "quote"].includes(n.reason)).map((n: Json) => ({
      remoteId: n.uri, kind: n.reason === "reply" ? "comment" : "mention", fromName: n.author.displayName || n.author.handle, fromHandle: n.author.handle,
      text: n.record?.text ?? "", url: webUrl(n.author.handle, n.uri), at: n.indexedAt,
      context: { parent: { uri: n.uri, cid: n.cid }, root: n.record?.reply?.root ?? { uri: n.uri, cid: n.cid } },
    }));
  },
  reply: (api, message, text) => create(api, text, { reply: { root: message.context.root, parent: message.context.parent } }),
  async measure(api, self, posts) {
    const { feed } = await get(api, "app.bsky.feed.getAuthorFeed", query({ actor: self.remoteId, filter: "posts_no_replies", limit: 50 }));
    const found: Json[] = (feed ?? []).filter((f: Json) => !f.reason).map((f: Json) => f.post);
    const have = new Set(found.map((p) => p.uri));
    posts = posts.filter((p) => !have.has(p.remoteId));
    for (let i = 0; i < posts.length; i += 25) {
      const { posts: some } = await get(api, "app.bsky.feed.getPosts", posts.slice(i, i + 25).map((p) => query({ uris: p.remoteId })).join("&"));
      found.push(...some);
    }
    return found.map((p: Json) => ({ remoteId: p.uri, url: webUrl(p.author?.handle ?? self.remoteId, p.uri), text: p.record?.text ?? "", at: p.record?.createdAt ?? p.indexedAt ?? "",
       likes: p.likeCount ?? null, replies: p.replyCount ?? null, shares: (p.repostCount ?? 0) + (p.quoteCount ?? 0), views: null,
      numbers: cleanNumbers({ quotes: p.quoteCount, saves: p.bookmarkCount }) }));
  },
};
