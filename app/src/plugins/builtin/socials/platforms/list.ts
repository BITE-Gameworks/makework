// The kinds of accounts, and what the view needs to know of each without its adapter.
export type PlatformId = "bluesky" | "mastodon" | "youtube" | "instagram" | "x" | "tiktok" | "threads" | "facebook" | "linkedin" | "discord" | "reddit" | "steam" | "other";

export interface Platform {
  id: PlatformId;
  label: string;
  // Two letters at most, for its mark.
  mark: string;
  maxText: number;
  maxImages: number;
  needs?: "video" | "media";
  // The longest title, where posts have one.
  title?: number;
  // Posts by hand need one too.
  needsTitle?: boolean;
  // What a connected account does by itself. Without `posts`, posting is by hand.
  connects?: { posts: boolean; inbox: boolean };
  // Takes a chain of posts, each answering the one before.
  threads?: boolean;
  // About how much of a text shows before "more", and the shape pictures are cropped to in a feed (width by height).
  fold?: number;
  crop?: number;
  // Where a video may go differently than hoped: longer than `longest` seconds, or wide where tall is usual.
  video?: { longest?: number; longer?: string; tall?: string };
  // The platform's own page for writing a post, with the text filled in where it takes one.
  compose(text: string, more?: { server?: string; title?: string; handle?: string }): string;
}

const q = encodeURIComponent;
export const platforms: Platform[] = [
  { id: "bluesky", video: { longest: 180, longer: "Longer than 3 minutes, which Bluesky may refuse." }, label: "Bluesky", mark: "Bs", maxText: 300, maxImages: 4, threads: true, connects: { posts: true, inbox: true }, compose: (text) => `https://bsky.app/intent/compose?text=${q(text)}` },
  { id: "mastodon", label: "Mastodon", mark: "M", maxText: 500, maxImages: 4, threads: true, connects: { posts: true, inbox: true }, compose: (text, more) => `${more?.server || "https://mastodon.social"}/share?text=${q(text)}` },
  { id: "youtube", label: "YouTube", mark: "Yt", maxText: 5000, fold: 100, maxImages: 0, needs: "video", title: 100, video: { longest: 180, longer: "Longer than 3 minutes: an ordinary video, not a Short.", tall: "A wide video: an ordinary one, not a Short." }, connects: { posts: true, inbox: true }, compose: () => "https://studio.youtube.com/" },
  { id: "instagram", video: { tall: "A wide video shows small on phones. A tall one fills the screen." }, label: "Instagram", mark: "Ig", maxText: 2200, fold: 125, crop: 0.8, maxImages: 20, needs: "media", connects: { posts: false, inbox: true }, compose: () => "https://www.instagram.com/" },
  { id: "x", video: { longest: 140, longer: "Longer than 2:20, which X takes only from Premium accounts." }, label: "X (Twitter)", mark: "X", maxText: 280, crop: 1.78, maxImages: 4, threads: true, connects: { posts: true, inbox: true }, compose: (text) => `https://x.com/intent/post?text=${q(text)}` },
  { id: "tiktok", video: { longest: 600, longer: "Longer than 10 minutes, which TikTok may refuse.", tall: "A wide video shows small on phones. A tall one fills the screen." }, label: "TikTok", mark: "Tt", maxText: 2200, fold: 100, crop: 0.5625, maxImages: 0, needs: "video", connects: { posts: true, inbox: false }, compose: () => "https://www.tiktok.com/tiktokstudio/upload" },
  { id: "threads", label: "Threads", mark: "Th", maxText: 500, maxImages: 20, compose: (text) => `https://www.threads.net/intent/post?text=${q(text)}` },
  { id: "facebook", label: "Facebook", mark: "Fb", maxText: 63206, fold: 480, maxImages: 40, compose: () => "https://www.facebook.com/" },
  { id: "linkedin", label: "LinkedIn", mark: "in", maxText: 3000, fold: 210, maxImages: 20, compose: () => "https://www.linkedin.com/feed/?shareActive=true" },
  { id: "discord", label: "Discord", mark: "Dc", maxText: 2000, maxImages: 10, connects: { posts: true, inbox: false }, compose: () => "https://discord.com/channels/@me" },
  {
    id: "reddit", label: "Reddit", mark: "Rd", maxText: 40000, maxImages: 20, title: 300, needsTitle: true,
    compose: (text, more) => `https://www.reddit.com/${/^r\/\w+$/.test(more?.handle ?? "") ? `${more!.handle}/` : ""}submit?type=TEXT&title=${q(more?.title ?? "")}&text=${q(text)}`,
  },
  { id: "steam", label: "Steam", mark: "St", maxText: 100000, maxImages: 20, title: 80, needsTitle: true, compose: () => "https://partner.steamgames.com/" },
  { id: "other", label: "Another site", mark: "?", maxText: 100000, maxImages: 100, compose: () => "" },
];
const byId = new Map<string, Platform>(platforms.map((p) => [p.id, p]));
export const platformOf = (id: string): Platform | undefined => byId.get(id);
// Whether an account is posted to by a person: it isn't connected, or its platform takes no posts from the app.
// Instagram takes a single video from here when its sign-in allows it (config.videos), and pictures never.
export const byHand = (account: { platform: PlatformId; credentialId: number | null; config: { videos?: boolean } }, media: readonly { mime: string }[] = []) =>
  account.credentialId === null || !(platformOf(account.platform)?.connects?.posts || (account.config.videos && media.length === 1 && media[0].mime.startsWith("video/")));
