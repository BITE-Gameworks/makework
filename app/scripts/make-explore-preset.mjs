#!/usr/bin/env node
// Builds the "Explore MakeWork" preset's channel archives.
//
// Every file in src/presets/explore/channels/ is one channel in the format core/channelArchive.ts reads: a .zip
// holding channel.json ({ format, version, channel, tables, profiles }) and content/<sha256> for each file the rows
// point at (mwc:<sha256>). tables holds the rows the channel's plugin would keep, with an `id`, a placeholder
// `channel_id: 1` and placeholder references between rows; importing (core/explorePreset.ts) gives the channel and
// its rows fresh ids. Row ids are unique within an archive. profiles names the people the rows point at.
//
// Links between channels are written as makework://explore/<channel>[/<kind>/<row id>]; the import turns them into
// real links. Calendar items are placed in `calendarMonth` and moved to the current month on import.
//
// Run from app/ after changing the content below:
//   node scripts/make-explore-preset.mjs
// Then `npm test` checks the archives against the plugin manifests, or start the app and create the preset.

/* global Buffer, console, process */

import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import { strToU8, zipSync } from "fflate";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, "..", "src", "presets", "explore", "channels");
const examples = join(here, "..", "..", "examples", "plugins");

// The guide who left the notes: one fake member, user id 1. The bots' ids match preset.json.
const GUIDE = 1;
const REPLY_BOT = 2;
const ANNOUNCER_BOT = 3;
const guide = {
  user_id: GUIDE, username: "makework", display_name: "MakeWork Guide", color: "#3e63dd", avatar: "gen:makework",
  nickname: "", bio: "I set up this workspace to show you around. Everything here is yours to change.",
};
const botProfile = (user_id, type, nickname) => ({
  user_id, username: `${type}bot`, display_name: nickname, color: "", avatar: "", nickname, bio: "",
  bot: true, bot_type: type, bot_number: 1,
});
const replyProfile = botProfile(REPLY_BOT, "reply", "Echo");
const announcerProfile = botProfile(ANNOUNCER_BOT, "announcer", "Town Crier");

const link = (channel, target = "") => `makework://explore/${channel}${target}`;
const calendarMonth = "2026-10";

// Timestamps count up from a fixed minute so messages, pages and cards keep their order.
let minute = 0;
const at = () => new Date(Date.UTC(2026, 9, 1, 9, minute++)).toISOString().replace(/\.\d{3}Z$/, "Z");

const lines = (...text) => text.join("\n");
const archive = (name, type, tables, files = {}, profiles = [guide]) => ({
  json: { format: "makework-channel", version: 1, exportedAt: new Date().toISOString(), channel: { name, type }, tables, profiles },
  files,
});

// ---------- Pictures ----------
// Small PNGs drawn here so the preset needs no image files: a canvas of RGBA pixels and a minimal encoder.

function canvas(w, h) {
  const px = new Uint8Array(w * h * 4);
  const set = (x, y, [r, g, b], a = 1) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const i = (y * w + x) * 4;
    if (!px[i + 3]) {
      px.set([r, g, b, Math.round(255 * a)], i);
      return;
    }
    px[i] = px[i] * (1 - a) + r * a;
    px[i + 1] = px[i + 1] * (1 - a) + g * a;
    px[i + 2] = px[i + 2] * (1 - a) + b * a;
    px[i + 3] = 255;
  };
  const fill = (test, color) => {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const a = test(x / w, y / h);
      if (a) set(x, y, typeof color === "function" ? color(x / w, y / h) : color, a === true ? 1 : a);
    }
  };
  return { w, h, px, fill, set };
}

const hex = (s) => [1, 3, 5].map((i) => Number.parseInt(s.slice(i, i + 2), 16));
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * Math.min(1, Math.max(0, t))));
// Soft edge for a distance in pixels-ish units: 1 inside, fading out over `edge`.
const soft = (d, edge = 0.004) => (d < 0 ? 1 : d < edge ? 1 - d / edge : 0);

function png({ w, h, px }) {
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, "ascii");
    Buffer.from(data).copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(w, 0);
  header.writeUInt32BE(h, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const raw = Buffer.alloc(h * (w * 4 + 1));
  for (let y = 0; y < h; y++) Buffer.from(px.buffer, y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1);
  return new Uint8Array(Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0)),
  ]));
}

const brand = { navy: "#1d2b4f", amber: "#f2a541", foam: "#e8f1f2", coral: "#e4572e", teal: "#2a9d8f" };

function sunset(c) {
  const night = hex("#222855"), pink = hex("#e26d85"), gold = hex("#ffcd88");
  c.fill(() => true, (_, y) => y < 0.42 ? mix(night, pink, y / 0.42) : mix(pink, gold, (y - 0.42) / 0.2));
  for (let i = 0; i < 52; i++) {
    const x = (i * 0.618) % 1, y = (i * 0.1711) % 0.31;
    c.set(Math.floor(c.w * x), Math.floor(c.h * y), gold, 0.75);
  }
  c.fill((x, y) => soft(Math.hypot((x - 0.68) * 1.6, y - 0.46) - 0.127), hex("#fff1c1"));
  for (const [i, color] of ["#b85e78", "#764976", "#443c72"].entries()) {
    c.fill((x, y) => y > 0.38 + 0.062 * i + 0.16 * Math.sin(4.6 * x - 1.4) + 0.024 * Math.sin(31 * x + i * 4)
      + 0.008 * Math.sin(x * 112 + i), hex(color));
  }
  const water = hex("#283567"), rose = hex("#fc9984");
  c.fill((_, y) => y > 0.62, (x, y) => mix(rose, water, (y - 0.62) * 3.1 + 0.045 * Math.sin(y * 238 + 4 * Math.sin(x * 8))));
  for (let i = 0; i < 24; i++) {
    const level = 0.625 + i * 0.012;
    const center = 0.68 + 0.016 * Math.sin(i * 37);
    const width = (0.135 - i * 0.005) * (0.83 + 0.17 * Math.cos(i * 11));
    for (let x = Math.floor((center - width) * c.w); x < (center + width) * c.w; x++) {
      for (let j = 0; j < c.h * 0.004; j++) c.set(x, Math.floor(c.h * level) + j, gold, 1 - i / 32);
    }
  }
}

function headland(c) {
  const ink = hex("#151f40"), cream = hex("#fff0be");
  c.fill((x, y) => y > 0.71 + 0.32 * x + 0.015 * Math.sin(42 * x) && x < 0.47 + (y - 0.89) * 1.9, ink);
  c.fill((x, y) => x > 0.226 && x < 0.56 && Math.abs(y - 0.36 + (x - 0.22) * 0.12) < 0.013 + (x - 0.22) * 0.18 ? (0.56 - x) * 1.6 : 0, cream);
  c.fill((x, y) => y > 0.415 && y < 0.83 && Math.abs(x - 0.21) < 0.026 + (y - 0.415) * 0.068,
    (x, y) => mix(Math.floor((y - 0.415) * 14) % 2 ? hex("#f15d47") : cream, ink, x < 0.2 ? 0.36 : 0));
  c.fill((x, y) => Math.abs(x - 0.21) < 0.048 && y > 0.392 && y < 0.424, ink);
  c.fill((x, y) => Math.abs(x - 0.21) < 0.032 && y > 0.32 && y < 0.396, ink);
  c.fill((x, y) => Math.abs(x - 0.21) < 0.023 && y > 0.33 && y < 0.387, cream);
  c.fill((x, y) => y < 0.325 && y > 0.26 + Math.abs(x - 0.21) * 1.55, ink);
  c.fill((x, y) => y > 0.79 + (1 - x) * 0.96 + 0.02 * Math.sin(x * 48), ink);
  for (const [cx, cy] of [[0.46, 0.28], [0.51, 0.24], [0.54, 0.32]]) {
    c.fill((x, y) => Math.abs(x - cx) < 0.019 && Math.abs(y - cy + 0.78 * Math.abs(x - cx)) < 0.003, ink);
  }
}

const pictures = {
  "sea-at-dusk.png": [640, 400, (c) => { sunset(c); headland(c); }],
  "lighthouse.png": [400, 560, (c) => {
    c.fill(() => true, (_, y) => mix(hex("#a8dadc"), hex(brand.foam), y));
    c.fill((x, y) => soft(Math.abs(y - 0.24 - (x - 0.5) * 0.25) - 0.03 * (1 - Math.abs(x - 0.5) * 2)) && x > 0.5, hex("#fff6d5"));
    c.fill((x, y) => y > 0.82 + 0.03 * Math.sin(x * 12), hex("#457b9d"));
    c.fill((x, y) => y > 0.75 && y < 0.86 && Math.abs(x - 0.5) < 0.3 - (0.86 - y), hex("#6c757d"));
    c.fill((x, y) => y > 0.3 && y < 0.78 && Math.abs(x - 0.5) < 0.06 + (y - 0.3) * 0.12,
      (_, y) => (Math.floor((y - 0.3) / 0.08) % 2 === 0 ? hex(brand.coral) : hex("#ffffff")));
    c.fill((x, y) => y > 0.22 && y < 0.3 && Math.abs(x - 0.5) < 0.07, hex(brand.amber));
    c.fill((x, y) => y > 0.17 && y < 0.22 && Math.abs(x - 0.5) < 0.1 - (0.22 - y) * 1.6, hex(brand.navy));
  }],
  "palette.png": [600, 200, (c) => {
    const colors = Object.values(brand).map(hex);
    c.fill(() => true, (x) => colors[Math.min(colors.length - 1, Math.floor(x * colors.length))]);
  }],
  "waves.png": [480, 320, (c) => {
    c.fill(() => true, hex(brand.foam));
    for (let band = 0; band < 6; band++) {
      const color = mix(hex(brand.teal), hex(brand.navy), band / 5);
      c.fill((x, y) => y > 0.2 + band * 0.13 + 0.04 * Math.sin(x * 9 + band), color);
    }
  }],
  "logo.png": [256, 256, (c) => {
    c.fill((x, y) => soft(Math.hypot(x - 0.5, y - 0.5) - 0.46), hex(brand.navy));
    c.fill((x, y) => x > 0.5 && soft(Math.abs(y - 0.42 - (x - 0.5) * 0.35) - 0.05 * (x - 0.5) * 2 - 0.01) && Math.hypot(x - 0.5, y - 0.5) < 0.44, hex("#fff1c1"));
    c.fill((x, y) => y > 0.38 && y < 0.8 && Math.abs(x - 0.5) < 0.05 + (y - 0.38) * 0.15,
      (_, y) => (Math.floor((y - 0.38) / 0.07) % 2 === 0 ? hex(brand.coral) : hex("#ffffff")));
    c.fill((x, y) => y > 0.32 && y < 0.38 && Math.abs(x - 0.5) < 0.06, hex(brand.amber));
  }],
};

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const drawn = new Map();
function picture(name, size) {
  const key = `${name}@${size ?? "full"}`;
  if (!drawn.has(key)) {
    const [w, h, draw] = pictures[name];
    const scale = size ? Math.min(1, size / Math.max(w, h)) : 1;
    const c = canvas(Math.round(w * scale), Math.round(h * scale));
    draw(c);
    drawn.set(key, { bytes: png(c), width: w, height: h });
  }
  return drawn.get(key);
}

// What a row needs to point at a file: its ref, size and, for pictures, the size and a small preview.
function stored(files, bytes) {
  const hash = sha(bytes);
  files[`content/${hash}`] = bytes;
  return { url: `mwc:${hash}`, size: bytes.length };
}
function storedPicture(files, name) {
  const { bytes, width, height } = picture(name);
  const thumb = `data:image/png;base64,${Buffer.from(picture(name, 240).bytes).toString("base64")}`;
  return { ...stored(files, bytes), mime: "image/png", thumb, width, height };
}

// ---------- Row helpers ----------

const message = (id, body, extra = {}) => ({
  id, channel_id: 1, author_id: GUIDE, thread_id: null, kind: "message", body, created_at: at(), edited_at: null, deleted: false, ...extra,
});
const reaction = (id, messageId, code, user = GUIDE) => ({ id, message_id: messageId, user_id: user, code });
const pin = (id, messageId) => ({ id, message_id: messageId, channel_id: 1, pinned_by: GUIDE, created_at: at() });

const page = (id, title, body, extra = {}) => ({
  id, channel_id: 1, parent_id: null, title, body, z: id, author_id: GUIDE, created_at: at(),
  updated_by: GUIDE, updated_at: at(), deleted: false, ...extra,
});

// ---------- Start here ----------

const welcome = () => {
  const files = {};
  return archive("welcome", "chat", {
    chat_attachments: [{ id: 31, message_id: 1, name: "First light.png", ...storedPicture(files, "sea-at-dusk.png") }],
    chat_messages: [
      message(1, lines(
        "# Welcome to MakeWork",
        "Our sample team is launching **Lighthouse**. You can change anything here. Create another Explore workspace for a fresh copy.",
      )),
      message(2, lines(
        "## Pick a starting point",
        "",
        `**Plan the launch** · Move a card in [roadmap](${link("roadmap")}) and check the status chart in [launch](${link("launch")}).`,
        "",
        `**Design the cover** · Switch [website](${link("website")}) to Night or paint on the sunset in [sprites](${link("sprites")}).`,
        "",
        `**Mix the music** · Open First light in [soundtrack](${link("soundtrack")}). Press Space, then mute the pulse to hear the difference.`,
      )),
      message(3, `See the [guide](${link("guide")}) for the full tour, or say hello below. :wave:`),
    ],
    chat_pins: [pin(10, 1)],
    chat_reactions: [reaction(20, 1, "wave"), reaction(21, 2, "sparkles")],
  }, files);
};

const guideDocs = () => archive("guide", "docs", {
  docs_pages: [
    page(1, "Welcome to MakeWork", lines(
      "# Welcome to MakeWork",
      "",
      "MakeWork is one place for a team to **talk**, **plan** and **make** things together. A workspace holds channels, and each channel is a tool: a chat, a call, a task board, a spreadsheet, a diagram, a document, a design and more.",
      "",
      "You can use it alone, as a private planner that never leaves your computer, or with the people you invite.",
      "",
      "## Where to go next",
      "",
      "- **A quick tour** lists every example channel in this workspace.",
      "- **How workspaces work** explains where your data lives.",
      "- **Accounts and offline use** covers working with or without an account.",
      "",
      `Pages like this one live in a **docs** channel. Pages nest, and everyone can edit the same page at the same time. The [handbook](${link("handbook")}) shows what a page can hold.`,
    )),
    page(2, "A quick tour", lines(
      "# A quick tour",
      "",
      "Each example channel shows off one built-in plugin. Open any of them; the first message, card or page explains what to try.",
      "",
      "## Talk",
      "",
      `- [general](${link("general")}): formatting, threads, a poll, pins and reactions.`,
      `- [lounge](${link("lounge")}): a voice channel. Click it to join a call with voice, camera and screen sharing.`,
      `- [bot-playground](${link("bot-playground")}): bots that answer in chat.`,
      "",
      "## Plan",
      "",
      `- [launch](${link("launch")}) combines live task counts with a sample week of website traffic. Open Sources to inspect the CSV or filter the charts by day.`,
      `- [roadmap](${link("roadmap")}): a task board with columns, tags, assignees and comments.`,
      `- [budget](${link("budget")}): spreadsheets with formulas, a checklist and a calendar.`,
      `- [flows](${link("flows")}): diagrams with shapes and connectors.`,
      "",
      "## Make",
      "",
      `- [handbook](${link("handbook")}): docs, with live embeds of other channels.`,
      `- [website](${link("website")}): a design canvas with frames, text and colors.`,
      `- [mood-board](${link("mood-board")}): a design canvas used as a mood board, to collect and arrange pictures.`,
      `- [lighthouses](${link("lighthouses")}): objects with typed fields and links between them, exported as JSON for games and tools.`,
      `- [soundtrack](${link("soundtrack")}) has three original sounds and an eight-second mix. Solo Beacon, bypass its echo on a region, then drag across the ruler and press L to loop the selection.`,
      `- [trailer](${link("trailer")}): a short video cut from pictures, titles and sound. Press Space to play it, then select a picture and move its keys.`,
      `- [socials](${link("socials")}): posts for several accounts, written once, with one inbox and how they did.`,
      `- [sprites](${link("sprites")}): pictures and pixel art with layers, brushes and palettes.`,
      `- [shared-files](${link("shared-files")}): folders and files everyone can open.`,
      "",
      "## Code and web",
      "",
      `- [hello-world](${link("hello-world")}): a Git repository's branches and history.`,
      `- [research](${link("research")}): a browser the whole channel shares (desktop app).`,
      `- [reading-list](${link("reading-list")}): bookmarks with tags, lists and saved copies to read offline.`,
      "",
      "Most things can be sent from one channel to another: right-click a message or use the Send button in a browser, and pick Send to.",
      "",
      "## Workspace",
      "",
      `- [workspace-handbook](${link("workspace-handbook")}): roles, invites, plugins, bots and nodes.`,
      "",
      "The examples follow a pretend team launching **Lighthouse**, a small app. None of it is real.",
    ), { parent_id: 1, z: 1 }),
    page(3, "How workspaces work", lines(
      "# How workspaces work",
      "",
      "There is no MakeWork server holding your workspace. **Every member keeps their own copy**, and changes travel directly between members who are online.",
      "",
      "- Each change is **signed** by the person who made it, so nobody can pretend to be someone else.",
      "- Every member checks each change against the workspace's **roles and permissions** before applying it. A change that breaks the rules is refused everywhere.",
      "- When you come back online, you catch up on what you missed from whoever is around.",
      "",
      `The [flows](${link("flows")}) channel has a diagram of this.`,
      "",
      "## When nobody else is online",
      "",
      "A workspace with one member works with no connection at all. For a team that is rarely online at the same time, add a **node**: a computer that stays on, keeps a copy and passes it on. See **Nodes** in the workspace handbook.",
    ), { parent_id: 1, z: 2 }),
    page(4, "Accounts and offline use", lines(
      "# Accounts and offline use",
      "",
      "MakeWork works without an account. Choose **Skip, use MakeWork offline** when signing in, and everything stays on this computer.",
      "",
      "Create an account when you want to work with others. Your workspaces and their history come with you, and then you can:",
      "",
      "- invite people to your workspaces and join theirs,",
      "- send private messages and add friends,",
      "- sign in on another computer.",
      "",
      "You can create one at any time in **Settings > Account**.",
    ), { parent_id: 1, z: 3 }),
  ],
});

// ---------- Talk ----------

const general = () => archive("general", "chat", {
  chat_messages: [
    message(1, "This is a **chat channel**. Here is what a message can do. Hover one for reactions, replies and more, and right-click it for everything else."),
    message(2, lines(
      "Messages use Markdown: **bold**, *italic*, `code`, ~~struck~~ and [links](https://makework.dev).",
      "",
      "- lists",
      "- with items",
      "",
      "> and quotes, for the good bits.",
    )),
    message(3, lines(
      "Code keeps its spacing and gets colors:",
      "",
      "```js",
      "const launch = (date) => `Lighthouse ships on ${date}`;",
      "console.log(launch(\"Friday\"));",
      "```",
    )),
    message(4, "**Threads** keep side conversations out of the way. This message has one: click *2 replies* below to open it."),
    message(5, "Like this. The channel stays tidy while we talk here.", { thread_id: 4 }),
    message(6, "Reply here too, or start a thread on any message.", { thread_id: 4 }),
    message(7, "**Polls** settle things quickly. Which part of MakeWork will you try first?", { kind: "poll" }),
    message(8, `Link to anything in the workspace: the [roadmap](${link("roadmap")}), a [card on it](${link("roadmap", "/task/34")}), or a [diagram](${link("flows")}). Type \`#\` in the message box to search for one.`),
    message(9, "**Pinned** messages are kept in the channel's pin list, so they're easy to find again. This one is pinned."),
    message(10, "Drop files on the message box to share them, and use `:` to find an emoji :tada:"),
    message(11, lines(
      `![Reply](${link("general", "/message/7")})`,
      "**Replies** quote the message they answer, like this one. Click the quote to jump to it. Press *Reply* on any message to make one.",
    )),
    message(12, lines(
      `![Forwarded](${link("welcome", "/message/2")})`,
      "**Forward...** in a message's menu sends it to another channel. This one came from #welcome.",
    )),
    message(13, `Voice channels have a chat too: join [lounge](${link("lounge")}) and press the chat button to talk in writing beside the call.`),
  ],
  chat_polls: [{ id: 20, message_id: 7, multiple: false }],
  chat_poll_options: [
    { id: 21, message_id: 7, label: "Task boards", position: 0 },
    { id: 22, message_id: 7, label: "Spreadsheets", position: 1 },
    { id: 23, message_id: 7, label: "Diagrams and designs", position: 2 },
    { id: 24, message_id: 7, label: "Docs", position: 3 },
  ],
  chat_poll_votes: [{ id: 25, option_id: 21, user_id: GUIDE }],
  chat_pins: [pin(30, 9)],
  chat_reactions: [reaction(40, 1, "wave"), reaction(41, 2, "thumbsup"), reaction(42, 3, "fire"), reaction(43, 4, "eyes"), reaction(44, 10, "tada")],
});

// A voice channel keeps no rows: calls are live only.
const lounge = () => archive("lounge", "voice", {});

const botPlayground = () => archive("bot-playground", "chat", {
  chat_messages: [
    message(1, lines(
      "**Bots** are members that a program runs. They post, reply and react like anyone else, and are marked with a bot badge.",
      "",
      "This workspace has two example bots, set up in **Workspace settings > Bots**:",
      "",
      `- <@${REPLY_BOT}> (Reply) answers when you mention it, with your words backwards.`,
      `- <@${ANNOUNCER_BOT}> (Announcer) posts a reminder on a timer. It is turned off; turn it on in Bots.`,
    )),
    message(2, lines(
      "Bot types come from plugins. These two are in the **Bot examples** plugin:",
      "",
      `1. Download \`bots.mwp\` from the [Plugins folder in shared-files](${link("shared-files", "/file/30")}).`,
      "2. Install it in **Settings > Plugins** (Install from file, or drop it there).",
      `3. Come back and mention <@${REPLY_BOT}> with some text.`,
      "",
      "A bot runs on one member's computer at a time; whoever has the app open takes over when that one leaves.",
    )),
    message(3, `<@${REPLY_BOT}> hello there`),
    message(4, "ereht olleh", { author_id: REPLY_BOT }),
    message(5, "Stand-up starts in 10 minutes in the lounge. :coffee:", { author_id: ANNOUNCER_BOT }),
  ],
  chat_reactions: [reaction(10, 4, "joy")],
}, {}, [guide, replyProfile, announcerProfile]);

// ---------- Plan ----------

const task = (id, columnId, title, extra = {}) => {
  const { done, ...rest } = extra;
  return {
    id, channel_id: 1, column_id: columnId, title, notes: "", position: 0, assignee_id: null,
    author_id: GUIDE, created_at: at(), done_at: done ? at() : null, deleted: false, ...rest,
  };
};

const roadmap = () => archive("roadmap", "tasks", {
  tasks_columns: [
    { id: 1, channel_id: 1, name: "Ideas", position: 0, is_done: false, deleted: false },
    { id: 2, channel_id: 1, name: "To do", position: 1, is_done: false, deleted: false },
    { id: 3, channel_id: 1, name: "Doing", position: 2, is_done: false, deleted: false },
    { id: 4, channel_id: 1, name: "Done", position: 3, is_done: true, deleted: false },
  ],
  tasks_tags: [
    { id: 11, channel_id: 1, name: "design", color: "#8e4ec6", deleted: false },
    { id: 12, channel_id: 1, name: "website", color: "#3e63dd", deleted: false },
    { id: 13, channel_id: 1, name: "launch", color: "#e5484d", deleted: false },
    { id: 14, channel_id: 1, name: "tour", color: "#46a758", deleted: false },
  ],
  tasks_tasks: [
    task(31, 1, "Dark mode for the landing page", { notes: "Someone asked for it twice. Worth a look after launch.", position: 0 }),
    task(32, 2, "Try this board", {
      notes: lines(
        "A few things to try:",
        "",
        "- Drag this card to **Doing**, then to **Done**.",
        "- Click a card to open it: notes, tags, people and comments.",
        "- Right-click a card to move it, tag it or assign it.",
        "- Add a card with the **+** at the bottom of a column.",
      ),
      position: 0,
    }),
    task(33, 2, "Write the launch announcement", {
      notes: `Draft it in the [handbook](${link("handbook")}), then post it in [general](${link("general")}).`,
      position: 1,
    }),
    task(34, 3, "Finish the landing page", {
      notes: `The mockups are in [website](${link("website")}) and the pictures in [mood-board](${link("mood-board")}).`,
      position: 0, assignee_id: GUIDE,
    }),
    task(35, 3, "Keep the budget under 5,000", { notes: `See [budget](${link("budget")}).`, position: 1 }),
    task(36, 4, "Pick a name", { notes: "Lighthouse it is.", position: 0, done: true }),
    task(37, 4, "Set up the workspace", { notes: "Done cards remember when they were finished.", position: 1, done: true }),
  ],
  tasks_task_tags: [
    { id: 41, task_id: 31, tag_id: 11 }, { id: 42, task_id: 32, tag_id: 14 }, { id: 43, task_id: 33, tag_id: 13 },
    { id: 44, task_id: 34, tag_id: 12 }, { id: 45, task_id: 34, tag_id: 11 }, { id: 46, task_id: 35, tag_id: 13 },
    { id: 47, task_id: 37, tag_id: 14 },
  ],
  tasks_assignees: [{ id: 51, task_id: 34, user_id: GUIDE }],
  tasks_comments: [
    { id: 61, task_id: 32, author_id: GUIDE, body: "Comments go here. Mention someone with `@` to let them know.", created_at: at(), edited_at: null, deleted: false },
    { id: 62, task_id: 34, author_id: GUIDE, body: "Header and hero are done; the phone layout is next.", created_at: at(), edited_at: null, deleted: false },
  ],
  tasks_reactions: [{ id: 71, task_id: 36, user_id: GUIDE, code: "tada" }, { id: 72, task_id: 32, user_id: GUIDE, code: "thumbsup" }],
});

// Cells by row from A1: strings starting with = are formulas.
function cells(sheetId, firstId, grid, styles = {}) {
  const out = [];
  let id = firstId;
  grid.forEach((cols, row) => cols.forEach((value, col) => {
    if (value === null || value === undefined || value === "") return;
    const style = styles[`${row},${col}`] ?? (row === 0 ? styles.header : styles[`*,${col}`]);
    out.push({ id: id++, sheet_id: sheetId, row, col, value: String(value), style: style ? JSON.stringify(style) : null, author_id: GUIDE, updated_at: at() });
  }));
  return out;
}

const sheet = (id, name, z, extra = {}) => ({
  id, channel_id: 1, name, color: "", z, rows: null, cols: null, mode: "grid", calendar: "{}", locked: false,
  frozen_rows: 0, frozen_cols: 0, col_widths: "{}", row_heights: "{}", ...extra,
});

// Calendar items: [day of calendarMonth, text]; the view keeps itemsPerDay slots per day in column A.
function calendarCells(sheetId, firstId, perDay, items) {
  const [year, month] = calendarMonth.split("-").map(Number);
  const used = new Map();
  return items.map(([dayOfMonth, value], i) => {
    const epochDay = Date.UTC(year, month - 1, dayOfMonth) / 86_400_000;
    const slot = used.get(epochDay) ?? 0;
    used.set(epochDay, slot + 1);
    return { id: firstId + i, sheet_id: sheetId, row: epochDay * perDay + slot, col: 0, value, style: null, author_id: GUIDE, updated_at: at() };
  });
}

const budget = () => {
  const money = { format: "currency", currency: "USD" };
  const header = { bold: true, background: "#e8f1f2" };
  const total = { bold: true, ...money };
  return archive("budget", "sheets", {
    sheets_sheets: [
      sheet(1, "Budget", 1, { frozen_rows: 1, col_widths: JSON.stringify({ 0: 200, 4: 220 }) }),
      sheet(2, "Checklist", 2, { frozen_rows: 1, col_widths: JSON.stringify({ 1: 240 }) }),
      sheet(3, "Launch calendar", 3, { mode: "calendar", calendar: JSON.stringify({ month: calendarMonth, itemsPerDay: 3, firstWeekday: 1 }) }),
    ],
    sheets_cells: [
      ...cells(1, 100, [
        ["Item", "Planned", "Spent", "Left", "Note"],
        ["Domain and hosting", 300, 240, "=B2-C2", "Paid for a year"],
        ["Design", 1500, 1650, "=B3-C3", "Over: red means below zero"],
        ["Photos", 400, 120, "=B4-C4", ""],
        ["Launch party", 800, 0, "=B5-C5", "Snacks matter"],
        ["Ads", 1200, 300, "=B6-C6", ""],
        ["Total", "=SUM(B2:B6)", "=SUM(C2:C6)", "=SUM(D2:D6)", "=IF(C7>B7, \"Over budget\", \"On budget\")"],
        ["Share spent", "", "=C7/B7", "", "Click a cell to see its formula"],
      ], {
        header, "*,1": money, "*,2": money, "*,3": money,
        "6,0": { bold: true }, "6,1": total, "6,2": total, "6,3": total, "6,4": { bold: true },
        "7,2": { format: "percent" },
      }),
      ...cells(2, 200, [
        ["Done", "Step", "Owner", "Status"],
        ["TRUE", "Pick a name", "Guide", "Done"],
        ["TRUE", "Set up the workspace", "Guide", "Done"],
        ["FALSE", "Finish the landing page", "Guide", "In progress"],
        ["FALSE", "Write the announcement", "", "Not started"],
        ["FALSE", "Launch", "", "Not started"],
        ["", "Progress", "", "=COUNTIF(D2:D6, \"Done\") & \" of 5 done\""],
      ], { header, "6,1": { bold: true } }),
      ...calendarCells(3, 300, 3, [
        [8, "Kickoff call"], [9, "Logo first drafts"], [12, "Pick photos"], [14, "Landing page review"],
        [14, "Budget check"], [16, "Announcement draft"], [19, "Test on phones"], [21, "Launch day"],
        [21, "Party at 6"], [23, "Look back"],
      ]),
    ],
    sheets_rules: [
      { id: 400, sheet_id: 1, range: "D2:D7", kind: "conditional", config: JSON.stringify({ condition: "<0", style: { color: "#e5484d", bold: true } }) },
      { id: 401, sheet_id: 2, range: "A2:A6", kind: "checkbox", config: "{}" },
      { id: 402, sheet_id: 2, range: "D2:D6", kind: "dropdown", config: JSON.stringify({ options: ["Not started", "In progress", "Done"] }) },
    ],
  });
};

const shape = (id, pageId, kind, x, y, w, h, text, style = {}, extra = {}) => ({
  id, page_id: pageId, parent_id: null, kind, x, y, w, h, rotation: 0, z: id, text, style: JSON.stringify(style), deleted: false, ...extra,
});
const edge = (id, pageId, from, fromPort, to, toPort, label = "", extra = {}) => ({
  id, page_id: pageId, from_id: from, from_port: fromPort, to_id: to, to_port: toPort, points: "[]", kind: "orthogonal",
  start_arrow: "", end_arrow: "arrow", label, style: "{}", deleted: false, ...extra,
});

const flows = () => {
  const good = { fill: "var(--mw-success)", textColor: "var(--mw-dark)" };
  const bad = { fill: "var(--mw-warning)", textColor: "var(--mw-dark)" };
  const accent = { fill: "var(--mw-accent)", textColor: "var(--mw-accent-text)" };
  return archive("flows", "diagram", {
    diagram_pages: [
      { id: 1, channel_id: 1, name: "How a change travels", z: 1, background: "", grid: true },
      { id: 2, channel_id: 1, name: "Launch flow", z: 2, background: "", grid: true },
    ],
    diagram_shapes: [
      shape(10, 1, "actor", 40, 110, 60, 100, "You"),
      shape(11, 1, "rounded", 160, 130, 160, 60, "Edit something"),
      shape(12, 1, "document", 380, 125, 160, 70, "Signed change"),
      shape(13, 1, "cloud", 600, 110, 190, 100, "Members online"),
      shape(14, 1, "diamond", 615, 280, 160, 120, "Allowed by the workspace's rules?"),
      shape(15, 1, "rounded", 860, 310, 160, 60, "Everyone applies it", good),
      shape(16, 1, "rounded", 370, 310, 170, 60, "Refused everywhere", bad),
      shape(17, 1, "cylinder", 860, 450, 160, 90, "Each member's copy"),
      shape(18, 1, "note", 40, 290, 260, 110, "No central server: every member keeps the whole history and checks every change."),
      shape(20, 2, "ellipse", 40, 140, 120, 60, "Idea", accent),
      shape(21, 2, "rounded", 220, 140, 140, 60, "Design"),
      shape(22, 2, "rounded", 420, 140, 140, 60, "Build"),
      shape(23, 2, "diamond", 620, 120, 140, 100, "Tested?"),
      shape(24, 2, "ellipse", 830, 140, 120, 60, "Ship it", good),
      shape(25, 2, "text", 220, 240, 340, 40, "Double-click a shape to change its text", { fontSize: 13, textColor: "var(--mw-text-muted)" }),
    ],
    diagram_edges: [
      edge(30, 1, 10, "e", 11, "w"),
      edge(31, 1, 11, "e", 12, "w"),
      edge(32, 1, 12, "e", 13, "w", "sent"),
      edge(33, 1, 13, "s", 14, "n", "each one checks"),
      edge(34, 1, 14, "e", 15, "w", "yes"),
      edge(35, 1, 14, "w", 16, "e", "no", { style: JSON.stringify({ dash: true }) }),
      edge(36, 1, 15, "s", 17, "n"),
      edge(40, 2, 20, "e", 21, "w"),
      edge(41, 2, 21, "e", 22, "w"),
      edge(42, 2, 22, "e", 23, "w"),
      edge(43, 2, 23, "e", 24, "w", "yes"),
      edge(44, 2, 23, "s", 22, "s", "not yet", { kind: "curved", style: JSON.stringify({ dash: true }) }),
    ],
  });
};

// ---------- Make ----------

const handbook = () => archive("handbook", "docs", {
  docs_pages: [
    page(1, "Writing docs", lines(
      "# Writing docs",
      "",
      "A docs channel is a tree of pages. Everyone can edit a page at the same time and sees the others' cursors.",
      "",
      "Write Markdown, or use the toolbar:",
      "",
      "| You type | You get |",
      "| --- | --- |",
      "| `**bold**` | **bold** |",
      "| `*italic*` | *italic* |",
      "| `` `code` `` | `code` |",
      "| `> quote` | a quote |",
      "| `- [ ] task` | a checkbox |",
      "",
      "Start a line with `#` for a heading, `-` for a list or `1.` for steps. Paste or drop pictures straight in.",
      "",
      "```js",
      "export const greet = (name) => `Hello, ${name}!`;",
      "```",
      "",
      `Type \`#\` to link to a channel or anything inside one, like the [roadmap](${link("roadmap")}).`,
    )),
    page(2, "Live embeds", lines(
      "# Live embeds",
      "",
      "Sheets and diagrams can be **embedded** in a page. An embed isn't a copy: change the source and the page follows.",
      "",
      `The budget table from [budget](${link("budget")}):`,
      "",
      `![Budget](${link("budget", "/export/table:1")})`,
      "",
      `And a diagram page from [flows](${link("flows")}):`,
      "",
      `![How a change travels](${link("flows", "/export/1")})`,
      "",
      "To embed one yourself, type `#`, search for a sheet or diagram page and pick the result marked *export*.",
    ), { z: 2 }),
    page(3, "Launch announcement (draft)", lines(
      "# Lighthouse is here",
      "",
      "*A draft for the launch post. Edit away.*",
      "",
      "Lighthouse helps small teams find their way through busy weeks. Today it is open to everyone.",
      "",
      "## What's inside",
      "",
      "- A calm home screen",
      "- Reminders that don't nag",
      "- Works on phones and computers",
      "",
      "## Before we post",
      "",
      "- [x] Pick a name",
      "- [ ] Final screenshots",
      "- [ ] Check the links",
    ), { z: 3 }),
    page(4, "Sub-pages", lines(
      "# Sub-pages",
      "",
      "This page lives under **Launch announcement (draft)**. Drag pages in the tree to nest or reorder them.",
      "",
      "A whole tree can be exported as `.md` files, with sub-pages in folders.",
    ), { parent_id: 3, z: 1 }),
  ],
});

// Design layers: x and y are relative to the parent frame.
const node = (id, parentId, kind, name, x, y, width, height, props = {}, extra = {}) => ({
  id, channel_id: 1, parent_id: parentId, kind, name, z: id, x, y, width, height, rotation: 0,
  props: JSON.stringify(props), url: null, thumb: null, author_id: GUIDE, created_at: at(), deleted: false, ...extra,
});
const solid = (color) => ({ color, ref: color === brand.navy ? 51 : color === brand.foam ? 52 : color === brand.coral ? 53 : undefined, opacity: 1, visible: true });
const text = (value, size, color, extra = {}) => ({
  fills: [solid(color)], text: value, sizing: "height", textStyle: { family: "Inter", size, weight: 400, ...extra },
});

const website = () => {
  const files = {};
  const hero = storedPicture(files, "sea-at-dusk.png");
  const logo = storedPicture(files, "logo.png");
  const image = (id, parentId, name, x, y, w, h, pic) =>
    node(id, parentId, "image", name, x, y, w, h, { radius: 12 }, { url: pic.url, thumb: pic.thumb });
  return archive("website", "design", {
    design_pages: [{ id: 1, channel_id: 1, name: "Page 1", background: "", z: 1, palette_id: 61 }],
    design_nodes: [
      node(10, null, "frame", "Home, desktop", 0, 0, 1200, 760, { fills: [solid(brand.foam)], clip: true }),
      node(11, 10, "rect", "Header", 0, 0, 1200, 72, { fills: [solid(brand.navy)] }),
      image(12, 10, "Logo", 32, 12, 48, 48, logo),
      node(13, 10, "text", "Brand", 92, 22, 200, 28, text("Lighthouse", 22, brand.foam, { weight: 700 })),
      node(14, 10, "text", "Nav", 820, 26, 340, 24, text("Features     Pricing     About", 16, brand.foam, { align: "right" })),
      node(15, 10, "text", "Headline", 80, 170, 480, 140, text("Find your way through busy weeks", 44, brand.navy, { weight: 700, lineHeight: 1.15 })),
      node(16, 10, "text", "Subhead", 80, 330, 440, 80, text("Lighthouse keeps your team's plans, notes and reminders in one calm place.", 18, brand.navy, { lineHeight: 1.5 })),
      node(17, 10, "rect", "Button", 80, 440, 200, 52, { fills: [solid(brand.coral)], radius: 26 }),
      node(18, 10, "text", "Button label", 80, 455, 200, 24, text("Get started", 17, "#121820", { weight: 600, align: "center" }), { z: 18.5 }),
      image(19, 10, "Hero picture", 620, 140, 500, 312, hero),
      node(20, 10, "ellipse", "Accent dot", 1080, 470, 60, 60, { fills: [solid(brand.amber)] }),
      ...["Plan together", "Design in context", "Share the result"].flatMap((title, i) => [
        node(80 + i * 2, 10, "text", "Step " + (i + 1), 80 + i * 360, 615, 310, 34, text("0" + (i + 1) + "    " + title, 21, brand.navy, { weight: 700 })),
        node(81 + i * 2, 10, "rect", "Rule " + (i + 1), 80 + i * 360, 590, 310, 3, { fills: [solid(brand.coral)] }),
      ]),
      node(30, null, "frame", "Home, phone", 1300, 0, 390, 760, { fills: [solid(brand.foam)], clip: true }),
      node(31, 30, "rect", "Header", 0, 0, 390, 64, { fills: [solid(brand.navy)] }),
      image(32, 30, "Logo", 16, 12, 40, 40, logo),
      node(33, 30, "text", "Brand", 66, 20, 200, 26, text("Lighthouse", 20, brand.foam, { weight: 700 })),
      image(34, 30, "Hero picture", 16, 88, 358, 224, hero),
      node(35, 30, "text", "Headline", 16, 336, 358, 110, text("Find your way through busy weeks", 32, brand.navy, { weight: 700, lineHeight: 1.15 })),
      node(36, 30, "rect", "Button", 16, 480, 358, 52, { fills: [solid(brand.coral)], radius: 26 }),
      node(37, 30, "text", "Button label", 16, 495, 358, 24, text("Get started", 17, "#121820", { weight: 600, align: "center" }), { z: 37.5 }),
      node(40, null, "text", "Note", 0, 800, 900, 60, text(
        "Select a layer to change it in the panel on the right. Drag to move it and use the corners to resize it.",
        16, "#6b7280", { lineHeight: 1.5 })),
    ],
    design_colors: [
      { id: 51, channel_id: 1, name: "Ink", z: 1, deleted: false },
      { id: 52, channel_id: 1, name: "Paper", z: 2, deleted: false },
      { id: 53, channel_id: 1, name: "Accent", z: 3, deleted: false },
    ],
    design_palettes: [
      { id: 61, channel_id: 1, name: "Day", z: 1, deleted: false },
      { id: 62, channel_id: 1, name: "Night", z: 2, deleted: false },
    ],
    design_color_values: [
      { id: 71, channel_id: 1, palette_id: 61, color_id: 51, value: brand.navy },
      { id: 72, channel_id: 1, palette_id: 61, color_id: 52, value: brand.foam },
      { id: 73, channel_id: 1, palette_id: 61, color_id: 53, value: brand.coral },
      { id: 74, channel_id: 1, palette_id: 62, color_id: 51, value: brand.foam },
      { id: 75, channel_id: 1, palette_id: 62, color_id: 52, value: brand.navy },
      { id: 76, channel_id: 1, palette_id: 62, color_id: 53, value: brand.amber },
    ],
  }, files);
};

// A reference board in a design channel: pictures turned a little, and a sticky note (a group of paper and text).
const moodBoard = () => {
  const files = {};
  // Placed by its middle, like pinning a picture up.
  const pinned = (id, name, cx, cy, scale, rotation = 0) => {
    const pic = storedPicture(files, name);
    const w = Math.round(pic.width * scale);
    const h = Math.round(pic.height * scale);
    return node(id, null, "image", name.replace(/\.png$/, ""), cx - w / 2, cy - h / 2, w, h, {}, { url: pic.url, thumb: pic.thumb, rotation });
  };
  return archive("mood-board", "design", {
    design_pages: [{ id: 1, channel_id: 1, name: "Page 1", background: "", z: 1, palette_id: null }],
    design_nodes: [
      node(19, null, "text", "Title", -620, -332, 960, 64, text("LIGHTHOUSE     /     Coastal studies", 42, "#ec9667", { weight: 700 })),
      pinned(11, "sea-at-dusk.png", 0, 0, 1),
      pinned(12, "lighthouse.png", 520, 40, 0.8, 4),
      pinned(13, "waves.png", -465, 182, 0.52, -3),
      pinned(14, "palette.png", 60, 360, 0.9),
      pinned(15, "logo.png", -470, -106, 0.78),
      node(16, null, "group", "Note 1", 380, 300, 200, 160),
      node(17, 16, "rect", "Paper", 0, 0, 200, 160, { fills: [solid("#ffe58f")], radius: 2 }),
      node(18, 16, "text", "Text", 12, 12, 176, 100, text(
        "Drop pictures here, then select a few and right-click > Arrange. N adds a note like this one.", 15, "#262626", { lineHeight: 1.4 })),
    ],
  }, files);
};

const sharedFiles = () => {
  const files = {};
  const entry = (id, parentId, kind, name, extra = {}) => ({
    id, channel_id: 1, parent_id: parentId, kind, name, mime: "", size: 0, url: null, thumb: null, width: null, height: null,
    author_id: GUIDE, created_at: at(), deleted: false, ...extra,
  });
  const file = (id, parentId, name, mime, bytes) => entry(id, parentId, "file", name, { mime, ...stored(files, bytes) });
  const pic = (id, parentId, name) => entry(id, parentId, "file", name, storedPicture(files, name));
  return {
    files,
    async build() {
      const bots = new Uint8Array(await readFile(join(examples, "bots.mwp")));
      const pingpong = new Uint8Array(await readFile(join(examples, "pingpong.mwp")));
      return archive("shared-files", "files", {
        files_entries: [
          entry(1, null, "folder", "Brand kit"),
          entry(2, null, "folder", "Plugins"),
          file(3, null, "README.md", "text/markdown", strToU8(lines(
            "# Shared files",
            "",
            "Files here are shared with everyone in the workspace. Drop files or whole folders onto this channel to add them.",
            "",
            "- Click a file to preview it, right-click it to download, rename or move it.",
            "- Pictures, video, audio, PDFs, text and code open right here.",
            "- In the desktop app, right-click the channel and choose Sync channel to keep it as a normal folder on your computer.",
            "",
            "Brand kit holds the pictures used in the website and mood-board channels.",
            "Plugins holds two example plugins to install in Settings > Plugins.",
            "",
          ))),
          file(4, null, "contacts.csv", "text/csv", strToU8(lines(
            "name,role,email",
            "Ada,Design,ada@example.com",
            "Grace,Engineering,grace@example.com",
            "Linus,Marketing,linus@example.com",
            "",
          ))),
          pic(10, 1, "logo.png"),
          pic(11, 1, "palette.png"),
          pic(12, 1, "sea-at-dusk.png"),
          pic(13, 1, "lighthouse.png"),
          file(30, 2, "bots.mwp", "application/zip", bots),
          file(31, 2, "pingpong.mwp", "application/zip", pingpong),
          file(32, 2, "About these plugins.md", "text/markdown", strToU8(lines(
            "# Example plugins",
            "",
            "Download a .mwp file and install it in Settings > Plugins.",
            "",
            "- bots.mwp: the Reply, Announcer and Tester bot types used in #bot-playground.",
            "- pingpong.mwp: a two-player Ping-pong channel. After installing it, add a channel of type Ping-pong.",
            "",
            "Plugins run inside MakeWork and can add channel types, bots, viewers and more.",
            "",
          ))),
        ],
      }, files);
    },
  };
};

// Objects: typed records with fields and links between them.
const lighthouses = () => {
  const files = {};
  const type = (id, name, color, z) => ({ id, channel_id: 1, name, color, icon: "", icon_svg: "", z });
  const field = (id, typeId, name, kind, config, z) => ({ id, channel_id: 1, type_id: typeId, name, kind, config: JSON.stringify(config), z });
  const object = (id, typeId, name) => ({
    id, channel_id: 1, type_id: typeId, key: name.toLowerCase().replace(/[^a-z0-9]+/g, "_"), name, author_id: GUIDE, created_at: at(), updated_at: at(),
  });
  let valueId = 300;
  const values = (typeId, objectId, byField) => Object.entries(byField).map(([fieldId, value]) => ({
    id: valueId++, channel_id: 1, type_id: typeId, object_id: objectId, field_id: Number(fieldId), value: JSON.stringify(value), updated_at: at(),
  }));
  const pic = storedPicture(files, "lighthouse.png");
  const picture = { url: pic.url, name: "lighthouse.png", mime: pic.mime, size: pic.size, thumb: pic.thumb };
  return archive("lighthouses", "objects", {
    makework_objects_types: [type(1, "Lighthouse", "#e5484d", 1), type(2, "Keeper", "#3e63dd", 2)],
    makework_objects_fields: [
      field(11, 1, "Description", "longtext", {}, 1),
      field(12, 1, "First lit", "number", { min: 1700, max: 2100, step: 1 }, 2),
      field(13, 1, "Still lit", "bool", { default: true }, 3),
      field(14, 1, "Coast", "choice", { options: ["North", "East", "South", "West"] }, 4),
      field(15, 1, "Keeper", "link", { target: null }, 5),
      field(16, 1, "Picture", "file", {}, 6),
      field(21, 2, "Role", "choice", { options: ["Head keeper", "Assistant", "Volunteer"] }, 1),
      field(22, 2, "Years on duty", "number", { min: 0 }, 2),
      field(23, 2, "Notes", "text", {}, 3),
    ],
    makework_objects_objects: [
      object(101, 1, "Northpoint"), object(102, 1, "Gull Rock"), object(103, 1, "Harbor Light"),
      object(201, 2, "Ada Marsh"), object(202, 2, "Tom Reyes"),
    ],
    makework_objects_values: [
      ...values(1, 101, {
        11: "This is an **objects** channel: records of the types on the left, each with its own fields. Fields add more, links point at other objects, and Export gives the whole set as JSON for a game or a tool.",
        12: 1858, 13: true, 14: "North", 16: picture,
      }),
      ...values(1, 102, { 11: "A small light on a rock off the east coast.", 12: 1902, 13: false, 14: "East" }),
      ...values(1, 103, { 11: "Guides boats into the harbor.", 12: 1931, 13: true, 14: "South" }),
      ...values(2, 201, { 21: "Head keeper", 22: 12, 23: "Keeps the logbook." }),
      ...values(2, 202, { 21: "Volunteer", 22: 2 }),
    ],
    makework_objects_links: [
      { id: 401, channel_id: 1, type_id: 1, object_id: 101, field_id: 15, target_id: 201, target_type_id: 2, z: 1 },
      { id: 402, channel_id: 1, type_id: 1, object_id: 103, field_id: 15, target_id: 202, target_type_id: 2, z: 1 },
    ],
  }, files);
};

// Paint: pictures made of layers. Pixel art drawn from rows of characters, one per pixel.
const sprites = () => {
  const files = {};
  const colors = { R: hex("#e5484d"), W: hex("#f5f5f5"), D: hex("#2a2f45"), Y: hex("#ffc53d"), G: hex("#8b8d98"), B: hex("#3e63dd"), L: hex("#8fb3ff") };
  const draw = (c, rows) => rows.forEach((row, y) => [...row].forEach((ch, x) => colors[ch] && c.set(x, y, colors[ch])));
  const tower = [
    "......YYYY......",
    ".....YYYYYY.....",
    "......DDDD......",
    "......DYYD......",
    "......DDDD......",
    ".....RRRRRR.....",
    "......RRRR......",
    "......WWWW......",
    "......RRRR......",
    ".....WWWWWW.....",
    ".....RRRRRR.....",
    ".....WWWWWW.....",
    "....RRRRRRRR....",
    "....GGGGGGGG....",
    "...GGGGGGGGGG...",
    "..GGGGGGGGGGGG..",
  ];
  const sky = (c) => c.fill(() => true, (x, y) => mix(hex("#1d2b53"), hex("#f76b15"), y * 1.2));
  const waves = (c) => c.fill(() => true, (x, y) => (Math.sin((x * 2 + y) * Math.PI * 2) > 0.3 ? colors.L : colors.B));
  const png16 = (...steps) => {
    const c = canvas(16, 16);
    for (const step of steps) step(c);
    return stored(files, png(c)).url;
  };
  const skyLayer = png16(sky);
  const towerLayer = png16((c) => draw(c, tower));
  const lighthouse = png16(sky, (c) => draw(c, tower));
  const waveTile = png16(waves);
  const picture = (id, parentId, kind, name, image = "") => ({
    id, channel_id: 1, parent_id: parentId, kind, name, width: 16, height: 16, scale: 1, background: "", pixel_art: true, grid: true,
    palette_id: null, image, author_id: GUIDE, created_at: at(), updated_by: GUIDE, updated_at: at(), deleted: false,
  });
  const layer = (id, fileId, name, z, hash) => ({
    id, channel_id: 1, file_id: fileId, name, z, visible: true, opacity: 1, blend: "normal", locked: false, alpha_lock: false, hash,
    author_id: GUIDE, created_at: at(), updated_at: at(), deleted: false,
  });
  const landscape = (draw) => {
    const c = canvas(640, 400);
    draw(c);
    return stored(files, png(c)).url;
  };
  return archive("sprites", "paint", {
    makework_paint_files: [
      { ...picture(4, null, "file", "First light", storedPicture(files, "sea-at-dusk.png").url),
        width: 640, height: 400, pixel_art: false, grid: false },
      picture(1, null, "file", "Lighthouse", lighthouse),
      picture(2, null, "folder", "Tiles"),
      picture(3, 2, "file", "Waves", waveTile),
    ],
    makework_paint_layers: [
      layer(14, 4, "Sunset and water", 1, landscape(sunset)),
      layer(15, 4, "Lighthouse and birds", 2, landscape(headland)),
      layer(11, 1, "Sky", 1, skyLayer),
      layer(12, 1, "Lighthouse", 2, towerLayer),
      layer(13, 3, "Layer 1", 1, waveTile),
    ],
  }, files);
};

// Bookmarks: links, notes and pictures with tags and lists; one link has a saved copy to read offline.
const readingList = () => {
  const files = {};
  const item = (id, kind, extra) => ({
    id, channel_id: 1, kind, url: "", title: "", description: "", note: "", excerpt: "", site: "", image: "", icon: "", file: "", file_name: "",
    mime: "", thumb: "", width: null, height: null, saved: "", saved_at: "", fetched: "ok", favorite: false, archived: false, auto_tagged: false,
    author_id: GUIDE, created_at: at(), updated_at: at(), deleted: false, ...extra,
  });
  const site = (url) => new URL(url).hostname.replace(/^www\./, "");
  const linkItem = (id, url, title, description, extra = {}) => item(id, "link", { url, title, description, excerpt: description, site: site(url), ...extra });
  const savedCopy = stored(files, strToU8(lines(
    "<!DOCTYPE html><meta charset=\"utf-8\"><title>MakeWork</title>",
    "<header data-title=\"MakeWork\" data-byline=\"\" data-site=\"makework.dev\" data-url=\"https://makework.dev/\"></header>",
    "<h2>One place to talk, plan and make</h2>",
    "<p>This is a saved copy: what the page said when it was saved, kept in the workspace so it opens without a connection and after the page changes.</p>",
    "<p>Press Save page on any link to keep one. Pages that are articles are kept as text and pictures; other pages are kept as they looked.</p>",
  ))).url;
  const pic = storedPicture(files, "sea-at-dusk.png");
  const tag = (id, name, color) => ({ id, channel_id: 1, name, color, author_id: GUIDE, created_at: at(), deleted: false });
  const list = (id, name, z) => ({ id, channel_id: 1, name, z, author_id: GUIDE, created_at: at(), deleted: false });
  let joinId = 100;
  const tagged = (itemId, tagId) => ({ id: joinId++, channel_id: 1, item_id: itemId, tag_id: tagId, auto: false, author_id: GUIDE, created_at: at() });
  const listed = (listId, itemId) => ({ id: joinId++, channel_id: 1, list_id: listId, item_id: itemId, author_id: GUIDE, created_at: at() });
  return archive("reading-list", "bookmarks", {
    makework_bookmarks_items: [
      item(20, "note", {
        title: "Start here", favorite: true,
        note: lines(
          "This is a **bookmarks** channel: links, notes and pictures to keep, search and tag.",
          "",
          "- Paste or drop a link, a picture or a saved .html page to add it.",
          "- Click a card for its details, tags and lists; click its title to read it.",
          "- Search with words, #tag, site: and is:starred.",
          "- Click tags in the sidebar to combine them: click once to show what has a tag, again to leave it out. Try *inspiration* and *tools*.",
          `- In [research](${link("research")}), the Send button sends the open page here.`,
        ),
      }),
      linkItem(21, "https://makework.dev/", "MakeWork", "One place for a team to talk, plan and make things together.", { saved: savedCopy, saved_at: at(), favorite: true }),
      linkItem(22, "https://en.wikipedia.org/wiki/Lighthouse", "Lighthouse", "A tower that gives off light to guide ships at sea."),
      linkItem(23, "https://developer.mozilla.org/", "MDN Web Docs", "Documentation for web developers."),
      linkItem(24, "https://www.openstreetmap.org/", "OpenStreetMap", "The free map of the world, made by volunteers."),
      item(25, "image", { title: "Colors for the launch", file: pic.url, file_name: "sea-at-dusk.png", mime: pic.mime, thumb: pic.thumb, width: pic.width, height: pic.height }),
    ],
    makework_bookmarks_tags: [tag(1, "inspiration", "#8e4ec6"), tag(2, "docs", "#3e63dd"), tag(3, "tools", "#46a758")],
    makework_bookmarks_item_tags: [tagged(22, 1), tagged(25, 1), tagged(24, 1), tagged(23, 2), tagged(23, 3), tagged(21, 3), tagged(24, 3)],
    makework_bookmarks_lists: [list(10, "Launch research", 1), list(11, "To read", 2)],
    makework_bookmarks_list_items: [listed(10, 22), listed(10, 24), listed(10, 25), listed(11, 23)],
  }, files);
};

// Socials: accounts posted to by hand, so nothing here can go out by itself.
const socials = () => {
  const files = {};
  const account = (id, platform, handle, z) => ({
    id, channel_id: 1, platform, handle, name: "Lighthouse", url: "", remote_id: null, config: "{}", credential_id: null, bot_id: null, followers: null, checked_at: "", error: "", z,
  });
  const post = (id, text, extra = {}) => ({ id, channel_id: 1, author_id: GUIDE, text, title: "", campaign: "Launch", scheduled_at: "", created_at: at(), ...extra });
  const target = (id, post_id, account_id, status, extra = {}) => ({
    id, channel_id: 1, post_id, account_id, text: null, options: "{}", status, error: "", remote_id: null, url: "", sent_at: "", likes: null, replies: null, shares: null, views: null,
    numbers: "{}", measured_at: "", ...extra,
  });
  const pic = storedPicture(files, "lighthouse.png");
  return archive("socials", "socials", {
    makework_socials_accounts: [account(1, "bluesky", "lighthouse.example", 1), account(2, "youtube", "Lighthouse", 2), account(3, "instagram", "lighthouse.example", 3)],
    makework_socials_posts: [
      post(10, "The light is on! Lighthouse comes out this autumn."),
      post(11, lines(
        "This is a draft. Press the pencil to change it, pick its accounts and see how it looks on each.", "",
        "These accounts are made up and posted to by hand: MakeWork opens the site with your text and you press Post there. Add your own with Add account.",
      )),
      post(12, "Our trailer is ready. In the trailer channel, open Export, pick the shape Tall and choose Send to... to bring it here.", { title: "Lighthouse trailer" }),
    ],
    makework_socials_media: [{
      id: 20, channel_id: 1, post_id: 10, name: "lighthouse.png", url: pic.url, mime: pic.mime, size: pic.size, thumb: pic.thumb, width: pic.width, height: pic.height,
      seconds: 0, source: "{}", alt: "A lighthouse at night", z: 0,
    }],
    makework_socials_targets: [
      target(30, 10, 1, "sent", { sent_at: at(), likes: 42, replies: 5, shares: 11 }), target(31, 10, 3, "sent", { sent_at: at(), likes: 63, replies: 8 }),
      target(32, 11, 1, "draft"), target(33, 12, 2, "draft"),
    ],
    makework_socials_snippets: [{ id: 40, channel_id: 1, text: "Thank you! It means a lot to us.", z: 1 }],
  }, files);
};

// ---------- Code and web ----------

// The repository's history is read from GitHub when someone presses Update in the channel.
const helloWorld = () => archive("hello-world", "git", {
  git_repos: [{
    id: 1, channel_id: 1, provider: "github", host: "github.com", path: "octocat/Hello-World",
    url: "https://github.com/octocat/Hello-World", default_branch: "master", imported_by: GUIDE, imported_at: null,
  }],
});

const research = () => archive("research", "browser", {
  browser_pages: [{ id: 1, channel_id: 1, url: "https://en.wikipedia.org/wiki/Lighthouse", title: "Lighthouse - Wikipedia", changed_by: GUIDE, changed_at: at() }],
  browser_bookmarks: [
    { id: 11, channel_id: 1, url: "https://en.wikipedia.org/wiki/Lighthouse", title: "Lighthouses", z: 1, author_id: GUIDE, created_at: at(), deleted: false },
    { id: 12, channel_id: 1, url: "https://www.openstreetmap.org", title: "OpenStreetMap", z: 2, author_id: GUIDE, created_at: at(), deleted: false },
    { id: 13, channel_id: 1, url: "https://developer.mozilla.org", title: "MDN Web Docs", z: 3, author_id: GUIDE, created_at: at(), deleted: false },
  ],
});

// ---------- Workspace ----------

const workspaceHandbook = () => archive("workspace-handbook", "docs", {
  docs_pages: [
    page(1, "Your workspace", lines(
      "# Your workspace",
      "",
      "A workspace holds **categories**, and categories hold **channels**. Each channel's type decides what it is: chat, voice, tasks, sheets, diagram, docs, design, files, Git or browser. Plugins can add more.",
      "",
      "- **Add a channel**: right-click a category and choose Add channel.",
      "- **Rearrange**: drag channels and categories in the list.",
      "- **Settings**: click the workspace name at the top of the channel list for Workspace settings.",
      "- **Export**: right-click a channel and choose Export as .zip to save it, or to import it into another workspace.",
    )),
    page(2, "Roles and permissions", lines(
      "# Roles and permissions",
      "",
      "The owner can do anything. Everyone else has **@everyone**, plus any roles you give them in **Workspace settings > Roles**.",
      "",
      "A role grants permissions such as:",
      "",
      "- **Send messages**: write in chat, react, vote and comment.",
      "- **Edit content**: change tasks, sheets, files, designs and diagrams.",
      "- **Manage channels**: add, rename and remove channels.",
      "- **Manage bots** and **Manage plugins**.",
      "- **Kick**, **Ban** and **Mute members**.",
      "",
      "Right-click a channel or category and choose **Permissions** to hide it from a role or a person, or to make it read-only for them.",
    ), { z: 2 }),
    page(3, "Inviting people", lines(
      "# Inviting people",
      "",
      "Open **Workspace settings > Invite** and send the code to the person you want. They paste it in **Add workspace > Join a workspace**.",
      "",
      "Inviting and joining need an account, so others can find you. Working offline? Create one in Settings > Account and your workspaces come along.",
      "",
      "Kicked members can join again with a new invite; banned members can't.",
    ), { z: 3 }),
    page(4, "Plugins and bots", lines(
      "# Plugins and bots",
      "",
      "Every channel type here is a **plugin**. More can be installed from `.mwp` files in **Settings > Plugins**; they can add channel types, bots, file viewers and more.",
      "",
      "A plugin with its own data can also be added to a workspace in **Workspace settings > Plugins**, so every member gets it.",
      "",
      `**Bots** are created in **Workspace settings > Bots** from the bot types that installed plugins provide. Try them in [bot-playground](${link("bot-playground")}); the example plugins are in [shared-files](${link("shared-files")}).`,
    ), { z: 4 }),
    page(5, "Nodes", lines(
      "# Nodes",
      "",
      "A **node** is a computer that stays on and keeps a copy of the workspace and its files. Members can then catch up and download files even when the person who added them is offline.",
      "",
      "Nodes wait to be approved in **Workspace settings > Nodes**. A node can read everything in the workspace, so only add one you trust.",
      "",
      "Big files can be split across several nodes, so no single node holds the whole file.",
    ), { z: 5 }),
    page(6, "Your data on disk", lines(
      "# Your data on disk",
      "",
      "In the desktop app a workspace can live in a folder you choose. That makes it easy to back up or move to another computer, and to open again with **Add workspace > Open a saved workspace**.",
      "",
      "Channels can also be kept as ordinary files: right-click a channel and choose **Sync channel**. Docs become Markdown, sheets and diagrams get their exports, and shared files keep their real bytes.",
      "",
      "**Workspace settings > History** shows every change and who made it.",
    ), { z: 6 }),
  ],
});

function launch() {
  const traffic = lines("day,visits,signups,referrals", "Mon,86,12,5", "Tue,128,24,9", "Wed,114,19,11",
    "Thu,196,42,18", "Fri,248,68,34", "Sat,209,51,28", "Sun,305,86,46");
  const source = (id, uid, config) => ({ id, channel_id: 1, uid, config: JSON.stringify(config) });
  const widget = (id, source, title, view, width, height, color, options = {}) => ({
    id, channel_id: 1, position: id, config: JSON.stringify({ title, source, view, width, height, color, ...options }),
  });
  return archive("launch", "dashboard", {
    makework_dashboard_sources: [
      source(1, "board", { name: "Roadmap", kind: "Channel", channelId: "roadmap", key: "work" }),
      source(2, "week", { name: "Launch week · sample data", kind: "CSV", text: traffic }),
    ],
    makework_dashboard_widgets: [
      widget(10, "board", "Launch tasks", "Number", 4, 3, "accent"),
      widget(11, "week", "Website visits", "Number", 4, 3, "link", { measure: "Sum", value: "visits" }),
      widget(12, "week", "New signups", "Number", 4, 3, "success", { measure: "Sum", value: "signups" }),
      widget(13, "week", "Signups and referrals", "Line", 8, 5, "success", { group: "day", measure: "Sum", value: "signups", series: ["referrals"] }),
      widget(14, "board", "Tasks by status", "Pie", 4, 5, "accent", { group: "status" }),
      widget(15, "week", "Visits by day", "Bar", 5, 5, "link", { group: "day", measure: "Sum", value: "visits" }),
      widget(16, "week", "Daily results", "Table", 7, 5, "accent"),
      widget(17, "week", "Shape of the week", "Spider", 5, 5, "success", { group: "day", measure: "Sum", value: "signups", series: ["referrals"] }),
    ],
  });
}

function audioClip(seconds, sample) {
  const rate = 22050;
  const size = Math.round(seconds * rate) * 2;
  const wav = Buffer.alloc(44 + size);
  wav.write("RIFF");
  wav.writeUInt32LE(size + 36, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(size, 40);
  for (let i = 0; i < size / 2; i++) {
    const t = i / rate;
    const envelope = Math.min(1, t * 120, (seconds - t) * 35);
    wav.writeInt16LE(Math.round(30000 * envelope * sample(t)), 44 + i * 2);
  }
  return wav;
}

function soundtrack() {
  const files = {};
  const wave = (hz, t) => Math.sin(2 * Math.PI * hz * t);
  const clip = (id, name, duration, sample) => ({
    id, channel_id: 1, name, duration, mime: "audio/wav", deleted: false, ...stored(files, audioClip(duration, sample)),
  });
  const track = (id, name, color, pan) => ({
    id, channel_id: 1, timeline_id: 10, position: id, name, color, gain: 0.8, pan, mute: 0, solo: 0, mono: 0, effects: "[]", deleted: false,
  });
  const region = (id, track_id, clip_id, start, length, rate = 1, effects = []) => ({
    id, channel_id: 1, timeline_id: 10, track_id, clip_id, start, length, rate, gain: 1, offset: 0, fade_in: 0.01,
    fade_out: Math.min(length / 4, 0.4), effects: JSON.stringify(effects), deleted: false,
  });
  const echo = { type: "echo", on: true, values: { time: 0.375, feedback: 0.24, mix: 0.25 } };
  return archive("soundtrack", "sound", {
    makework_sound_clips: [
      clip(1, "Glass bell.wav", 2, (t) => Math.exp(-2.5 * t) * (0.55 * wave(440, t) + 0.2 * wave(884, t) + 0.1 * wave(1320, t))),
      clip(2, "Horizon.wav", 5, (t) => (0.24 + 0.06 * wave(0.5, t)) * (wave(110, t) + 0.65 * wave(165, t) + 0.5 * wave(220.4, t))),
      clip(3, "Buoy pulse.wav", 2, (t) => {
        const beat = t % 0.5;
        return Math.exp(-13 * beat) * wave(62 + 32 * Math.exp(-25 * beat), beat) * (t % 1 < 0.5 ? 0.64 : 0.32);
      }),
    ],
    makework_sound_timelines: [{ id: 10, channel_id: 1, name: "First light", bpm: 120, gain: 0.72, effects: "[]", deleted: false }],
    makework_sound_tracks: [track(11, "Beacon", "#f6ad55", 0.2), track(12, "Tide", "#44b9ac", -0.15), track(13, "Pulse", "#937ce3", 0)],
    makework_sound_regions: [
      ...[1, 1.125, 1.25, 1.5, 1.25, 1.125, 1].map((pitch, i) => region(20 + i, 11, 1, i + 0.5, i === 6 ? 1.5 : 0.92, pitch, [echo])),
      region(30, 12, 2, 0, 4), region(31, 12, 2, 4, 4, 0.75),
      ...[1, 3, 5].map((start, i) => region(40 + i, 13, 3, start, 2)),
    ],
  }, files);
}

// A twelve-second trailer cut from the drawn pictures, so it needs no video file.
function trailer() {
  const files = {};
  const wave = (hz, t) => Math.sin(2 * Math.PI * hz * t);
  const clip = (id, name, kind, mime, extra) => ({
    id, channel_id: 1, name, kind, mime, preview_url: "", duration: 0, width: 0, height: 0, fps: 0, has_sound: kind === "audio",
    made: "{}", author_id: GUIDE, deleted: false, ...extra,
  });
  const still = (id, name) => {
    const { bytes, width, height } = picture(name);
    return clip(id, name, "image", "image/png", { width, height, ...stored(files, bytes) });
  };
  const track = (id, name, position, color) => ({
    id, channel_id: 1, timeline_id: 10, name, position, color, gain: 1, pan: 0, mute: 0, solo: 0, mono: 0, hidden: 0, effects: "[]", deleted: false,
  });
  const region = (id, track_id, clip_id, start, length, look = {}, extra = {}) => ({
    id, channel_id: 1, timeline_id: 10, track_id, clip_id, kind: "clip", start, offset: 0, length, gain: 1, fade_in: 0, fade_out: 0, rate: 1,
    effects: "[]", look: JSON.stringify(look), steady: "null", deleted: false, ...extra,
  });
  const moving = (from, to, length) => [{ t: 0, v: from, ease: "smooth" }, { t: length, v: to, ease: "smooth" }];
  const title = (id, start, length, text, look = {}, style = {}) => region(id, 11, null, start, length, {
    ...look,
    title: {
      text, font: "sans-serif", size: 84, weight: 700, italic: false, color: "#fff1c1", align: "center", outline: 0, outlineColor: "#000000",
      shadow: 0.5, box: 0, boxColor: "#000000", lineHeight: 1.2, width: 0.85, caption: false, ...style,
    },
  }, { kind: "title", fade_in: 0.6, fade_out: 0.6 });
  return archive("trailer", "video", {
    makework_video_clips: [
      still(1, "waves.png"), still(2, "sea-at-dusk.png"), still(3, "lighthouse.png"),
      clip(4, "Night tide.wav", "audio", "audio/wav", {
        duration: 12,
        ...stored(files, audioClip(12, (t) => (0.2 + 0.05 * wave(0.25, t)) * (wave(110, t) + 0.6 * wave(165, t) + 0.4 * wave(220.4, t)))),
      }),
    ],
    makework_video_timelines: [{
      id: 10, channel_id: 1, name: "Lighthouse trailer", width: 1280, height: 720, fps: 30, background: "#0d1326", bpm: 120, gain: 0.8, effects: "[]", deleted: false,
    }],
    makework_video_tracks: [track(11, "Titles", 0, "#f6ad55"), track(12, "Pictures", 1, "#44b9ac"), track(13, "Sound", 2, "#937ce3")],
    makework_video_regions: [
      region(20, 12, 1, 0, 3.5, { fit: "fill", keys: { scale: moving(1, 1.15, 3.5) } }, { fade_in: 0.8 }),
      region(21, 12, 2, 3.5, 5, { fit: "fill", transition: { type: "dissolve", length: 1 }, keys: { scale: moving(1.25, 1, 5), x: moving(-90, 0, 5) } }),
      region(22, 12, 3, 8.5, 3.5, { fit: "fill", transition: { type: "wipe-right", length: 0.8 }, keys: { y: moving(160, 60, 3.5) } }, { fade_out: 1 }),
      title(30, 0.8, 2.5, "Every light has a story"),
      title(31, 4.6, 3.4, "Lighthouse", { keys: { scale: moving(0.9, 1.05, 3.4) } }, { size: 130 }),
      title(32, 9.2, 2.6, "This autumn", { y: 240 }, { size: 64 }),
      region(40, 13, 4, 0, 12, {}, { fade_in: 0.5, fade_out: 1.5 }),
    ],
  }, files);
}

async function main() {
  const files = sharedFiles();
  const channels = [
    welcome(), guideDocs(), general(), lounge(), botPlayground(), roadmap(), budget(), flows(),
    handbook(), website(), moodBoard(), lighthouses(), sprites(), await files.build(), helloWorld(), research(), readingList(),
    workspaceHandbook(), launch(), soundtrack(), trailer(), socials(),
  ];
  await mkdir(outDir, { recursive: true });
  for (const old of await readdir(outDir)) if (old.endsWith(".zip")) await rm(join(outDir, old));
  for (const { json, files: content } of channels) {
    const zip = zipSync({ "channel.json": strToU8(JSON.stringify(json, null, 1)), ...content }, { level: 6 });
    await writeFile(join(outDir, `${json.channel.name}.zip`), zip);
    console.log(`${json.channel.name}.zip (${zip.length} bytes)`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
