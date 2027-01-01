# Design decisions

The decisions that shape the code, with what was rejected and why. Code comments cite them as "ADR nnnn". Numbers
are never reused; 0018 was never used here. A new decision gets the next number and a short section in the same
shape: what was decided, why, what was considered, what follows.

## 0001 Map answers from members who don't share their location

Everyone in a workspace answers the Nodes page's map ask (a signed `map-place` message) with their primary node and
direct peers. Only members who opted in to sharing their rough location include a `place`. The opt-in is about
location, and node use or direct links aren't location; the asker still needs Manage nodes and every answer is
signed. An absent place is an empty segment in the signed text, so older apps' signatures stay valid.

## 0002 Forgotten channels are device-local only

"Remove from this device" marks a channel forgotten on this device: its sync marks are cleared, its content is freed
once nothing else keeps it, readable-folder copies the app wrote are removed, nothing more is fetched, and the channel
stays dimmed in the bar until it is synced again. The signed rows are never touched: every member replays the whole
log to check permissions, so deleting commits would fork the workspace.

## 0003 Preferences follow the account

The profile (display name, color, avatar) and a set of preferences follow the account to every computer. The profile
carries `updatedAt` and the user server keeps the newest. Preferences live in the encrypted `prefs` vault document
(`core/vault.ts`, `core/syncedPrefs.ts`): theme, icon and sound packs, volume, editor mode, notifications, typing and
online indicators, workspace order and groups. Only changed keys are written, two seconds after a change stops, so
two computers never overwrite each other's unrelated changes. Device-bound choices (audio devices, per-member
volumes, panel widths, readable-folder setup) stay on the computer.

## 0004 All rooms pin one relay list

Every Trystero room uses the same fixed relay list from `p2p/relays.ts`. Trystero's defaults differ per app id and
version, and two devices that share no relay never meet. The list is shared state on purpose; the mesh test reads the
same file.

## 0005 Calls through a self-hosted SFU on nodes

Calls above a size (default 5) or in a workspace that asks for it go through a mediasoup SFU on an authorized node,
not a full mesh or a hosted media service. Nodes are always on and every member already reaches them. The node is the
single arbiter of a call's mode, so all callers agree on the transport; the node is picked by rendezvous hashing of
the channel id over the authorized nodes. Rejected: LiveKit or Cloudflare Calls (a hosted dependency that sees
everyone's media) and a mesh at every size (uploads grow with callers). A call through a node isn't end to end: the
node terminates SRTP.

## 0006 Screen-share quality is tuned on the sender

Splitting media into parallel streams adds no bandwidth: a call's streams share one connection and congestion
controller. The share is tuned where it is encoded, through the `MediaLink` seam, so a mesh call and a call through a
node apply the same model. Through a node the sharer uploads one copy, which is the way to many viewers. Partly
superseded by 0011 and 0025.

## 0007 A call split across nodes is bridged

A node serves at most `sfu_capacity` members of a call; the next ones go to the next node in the call's order. The
nodes serving a call link to each other with mediasoup pipe transports (plain RTP over the `--rtc-ports` range, RTX,
SRTP), and each node pipes only its own members' producers, so nothing loops and a node going away takes only its own
members. Capacity is counted and the member joined in one step. When every node a member reaches is full, the first
takes it anyway (`SfuJoin.last`): capacity decides where members go first, not whether they get in. Nodes talk over
`sfu-bridge` (`serving`, `link`, `pipe`, `unpipe`, `unlink`); the node with the smaller user number links. A node
without a public address doesn't bridge. Rejected: a mesh fallback over capacity, capacity for new calls only, and a
cascade through one primary node.

## 0008 Policy rules read the commit's time

Every member replays each commit through the same policy and must reach the same verdict, so a rule never reads the
clock. `PolicyContext.time` is the commit's signed time; a local write stamps it once and signs the same time. The time
is the author's claim and is only checked to be a number, so a future time can at most stretch a rule for someone who
already has the permission.

## 0009 Windows are independent app instances

Each desktop window runs the same client and connects as its own peer; windows share no renderer state. A popped-out
tab becomes a view window that attaches only its own workspace and hands everything else to the main window, which
alone owns account-wide effects (notifications, sounds, badge, private messages, calls, bots) and the saved tabs. A view
window takes no part in call presence, and voice channels never pop out. A code channel's terminal can move to a
terminal window, which opens no workspace and takes over the running process from the main process. Two windows on
one channel are two peers, so presence and typing show twice. A private conversation can have a view window too, which
works through the main window (0031).

## 0010 Channel views are kept

Channel views stay mounted, hidden, after the member leaves the channel, so coming back doesn't refetch and replay the
gradual reveal. At most eight are kept (least recently shown go first, ones with an open tab never); a type may opt
out. A hidden view goes quiet: events only mark it stale, and showing it refreshes it once. Panels still close on
leave.

## 0011 Voice goes first in calls

Every sender carries a priority: microphones high, a share's sound medium, pictures low, in a mesh and through a node
alike (`voice/shareQuality.ts`). The copies of a shared picture share an upload budget (8 Mbit/s), since a congested
upload delays every packet whatever its priority.

## 0012 Custom emoji are workspace content

A custom emoji is a small image stored as workspace content (`mwc:` ref) with a row in the `emoji` plugin; its
shortcode name is what travels in text and reactions. Names are 2 to 32 of `a-z0-9_`, never a standard shortcode, and
stay reserved after removal (removing hides it, so old messages still render). Managing them needs `manage_emojis`.

## 0013 Workspace order follows the account

The workspace bar order is a personal preference in the `prefs` vault document (and on each device under the account),
never in the signed log. Left workspaces keep their slot, unknown ones go after. The category order uses the same path.

## 0014 Workspace groups follow the account

Workspaces can be folded into groups in the bar: one tile, opening inline, no nesting, a workspace in at most one
group. Groups are personal (`mw.workspaceGroups` in `prefs`); a group's place in the order is a `group:<id>` token.
Whether a group is open is a device setting.

## 0015 Routes carry their whole path

Members reach each other through more than one go-between (node groups, the grid). Peers that relay (`shareRoutes`)
send their route table: each peer with the go-betweens on the way. A receiver takes a route only when it names no peer
twice, doesn't name the receiver, leads to a peer it doesn't reach directly, and has at most three go-betweens; it keeps
the shortest. Lists are numbered and sent as changes (`base`, `add`, `remove`), with a periodic "nothing changed" and a
full list on a mismatch. A route that went round is visible and dropped, which ended the ghost members of the earlier
far lists.

## 0016 Conflicts are resolved before the merge

A merge from a version control channel that would conflict is resolved before the working copy changes: the member
picks lines or sides per conflict from the three versions, then the merge tree is built on a scratch index, committed
with `commit-tree` and the branch fast-forwarded. The working copy is never left half merged. Merges started outside
the app are left to the member's own tools.

## 0017 A reading place is a message the reader chose

A message list opens at its newest message and follows growth until the member scrolls up themselves. From then on
the reading place is the message at the top of the view and its offset, and every growth puts it back. A place is
remembered for the session only once the list has settled; a pixel offset was wrong whenever the list was rebuilt.

## 0019 P2p calls go only over direct links between callers

Nobody passes media on, member or node: a stream goes only over the direct link to its receiver. A go-between had to
decode and encode every copy and overloaded. The call's room links every pair of callers, with TURN. Pictures go only
to their viewers (callers whose call view shows them, kept 10 s after looking away); the others get the share's sound.
A screen's copies share 8 Mbit/s (at least 0.5 each), a camera's 3 Mbit/s. Messages still pass through go-betweens.
A pair with neither a direct path nor TURN hears nothing.

## 0020 Component instances are linked copies

A design component instance is a frame (`props.instanceOf`) whose layers are ordinary rows copying the main's layers
(`props.master`, `props.overrides`). Whoever changes a document brings every instance up to date (`planSync`,
`design/components.ts`); the sync is idempotent and runs after each change, undo and redo of that member. Rejected:
drawing instances from their main at render time (every row-based feature would need a second path).

## 0021 Chat is encrypted with channel keys

Every member device gets all of a workspace's data, so chat text (and poll answers, attachment names and previews, a
bot's steps) is sealed with its channel's key (AES-256-GCM, bound to channel and author) before it enters the ledger.
Keys come in epochs (`chat_keys`), each granted to the members who may read the channel, sealed to their account key
(`chat_key_grants`). Any member who can read a channel keeps its keys moving (`p2p/chatKeyring.ts`) and starts a new
epoch when someone loses access. Guests (`members_invites.guest`) only get epochs from after they joined. Attached
files themselves aren't encrypted; nodes can't read chat.

## 0022 Artboards fold into design

Artboard features (notes, arrange, normalize, rotate) moved into design channels, and the artboard view and type are
gone. Old artboard channels aren't converted; the data side (`system/artboard.ts`) and its policy rule stay, because
every member replays the commits in the signed history.

## 0023 Release builds from any project

A git channel's New release page builds from the chosen branch as committed, in a temporary worktree. Common project
kinds are known (`electron/release.js`); anything else uses build configurations saved in the channel (`git_builds`).
They run commands on other members' computers, so every device asks before running one someone else changed last
(`core/approvedCommands.ts`).

## 0024 Watch parties play local copies

A watch party plays video files from a files channel on every member's device and only keeps the copies in step. The
party is a synced row (`watch` plugin); while it plays, members keep in step through the voice channel's events. The
playing member with the lowest id answers newcomers; copies more than 0.75 s off jump back in step.

## 0025 A share's chosen bitrate is its whole upload

A member picks resolution (720p, 1080p, 1440p), frame rate (30, 60), what to favour, and a bitrate (Auto, or 1 to 30
Mbit/s). In a mesh a chosen bitrate is the whole upload, split between the copies (each at least 0.5 Mbit/s); Auto
keeps 0019's per-copy rates within 8 Mbit/s. Through a node the one copy gets all of it (no simulcast yet).

## 0026 Recovery copies are opt-in, and accounts can be deleted

A recovery copy (the account key encrypted with the user server's `RECOVERY_SECRET`) lets whoever runs the server act
as the account, so no account gets one unless its owner turns it on. A forgotten password then needs the recovery key
or another computer still signed in. Accounts can be deleted (`DELETE /me`); the id stays in `deleted_accounts` so it
can't be published again.

## 0027 Password sign-ins need a second step

The password alone doesn't get an account's key from the user server. A password sign-in on a computer that doesn't
hold the account also takes a code from the account's authenticator app (TOTP, RFC 6238, with ten one-time backup
codes) when the owner turned one on, else a code mailed to the account's email. With an authenticator app the recovery
copy takes its code too, or the email alone would get the key. Sign-ins on a computer that already holds the account
are local and ask for nothing. Google and GitHub sign-ins are left to those providers. Accounts from before emails,
without an authenticator app, have nowhere to send a code and sign in with the password.

## 0028 Submodules live in their repository's channel

A version control channel can hold its repository's git submodules too, at every level, instead of a channel for
each. They are further rows of `git_repos`, named by their path from the main repository's root (`sub_path`, "" for
the main one), which is the same on every device and is the folder under a working copy; ids would have to be kept
before their commits settle. Imports from a link bring them when ticked at setup; a folder on the computer always
brings them. A submodule that can't be read here stays listed for a member who can. In a folder on the computer the app
clones the submodules that are missing and puts each on its branch (the one `.gitmodules` names, else its remote's
default), so they can be worked in like the main repository; only where that changes no file, otherwise it stays on its
pinned commit and says why. Releases, build configurations and adding or moving submodules stay outside the app.

## 0029 Some SonarQube rules don't fit this code

SonarQube (`app/sonar-project.properties`) runs with these rules off, because following them would break things:
optional chaining in comparisons (S6582: `x?.a !== b` passes when both sides are undefined, and these checks guard
policy and keys), "opposite operators" for `!(x > 0)` (S1940: the negation also rejects NaN), `codePointAt` for
`charCodeAt` (S7758: byte conversions and hashes that members must agree on), and `structuredClone` for JSON copies
(S7784: it refuses Solid store proxies). React-only rules (keys, JSX spacing), copies made before a loop changes the
collection, the "next free name" loop and fire-and-forget promises are off as noise. Complexity, nesting and size
warnings stay on as debt; the code is refactored when it is next worked on, not to meet a threshold.

## 0030 Links are cloned to the computer and imported whole

Committing, branching and pushing need a working copy, which an import through the host's API doesn't give, so a
channel set up from a link on the desktop app also clones the repository, by default into
`~/MakeWork/Repositories/<name>` (the user can pick another parent folder), and uses it as the working copy there.
Members and devices without a copy get "Clone to this computer" instead of cloning by hand and linking it. The first
import right after a clone reads the clone's origin branches rather than the host's API: the same branches, without
the API's rate limit, which a whole history would run into. Later updates read the host again (a clone's origin
branches are only as fresh as its last fetch). Imports bring the whole history, 1,000 commits per branch at a time
until nothing is left; channels imported before get the rest on their next update. The web app keeps importing the
history only.

## 0031 A conversation's view window works through the main window

A private conversation can be popped out like a channel, but the main window still runs private messages: the
rooms, the user server's inbox, unread counts, sounds, notifications and the saved conversation list. The view window
shows the conversation from what this device stored and what the main window tells it over a `BroadcastChannel`
(`dm/windows.ts`), and asks the main window to send, edit, react, download and change friends. While it has the
focus, messages from that person don't count as unread in the main window. Every view window also gets the main
window's friends, so member menus there are right. Rejected: the view window joining the pair's room itself, as
another device of the account. The room can't tell the account's own devices from the other side, so each window
would show the person as online whenever the other window was open and wait out the delivery ack on every send, and
unread counts and the list would have two writers.

## 0032 The phone notifies only for mentions and the first private message

The Android app shows a system notification only for a mention of you (you, @everyone/@here, a role of yours) and
for a private message from someone, once: more messages from that person stay quiet until the conversation is read
on the phone (what was read elsewhere isn't known there). Replies in your threads, new commits, friend requests and
workspace news don't notify there; workspace problems (an update needed, a refused join) show in the app instead.
The desktop shows them all, because a focused window already hides what you are looking at, but the phone is always
at hand with the app out of view, so everything that notifies there interrupts. One rule in `core/notifier.ts`
(`phoneShows`) decides it from the notice's kind. Rejected: a setting per kind of notice (more choices than people
need for now), and mentions only (a private message would go unnoticed until the app was opened).

## 0033 Discarded changes are a patch kept for undo

A working copy's uncommitted changes can be discarded, whole files or the lines picked in a file's diff, and undo
brings them back until the app closes. Every other git write in the app is built so it can't lose work, so a discard
is one patch: the chosen changes against the last commit (binary, in bytes), which git applies in reverse all or
nothing after checking that it fits, and which the channel's history keeps; undo applies it forward, redo in reverse
again. Nothing leaves the files that isn't in that patch, and a patch that no longer fits (the file changed since)
touches nothing. Picked lines make a smaller patch of their own (`pickedPatch` in plugins/builtin/git/diff.ts).
Rejected: `restore`, `checkout` or `clean` (nothing to bring back, and outside the rule that writes can't lose work),
and keeping discards as stashes (picked lines can't be stashed, and the list would fill with them). Changes too big
to keep (over 32 MB) are refused; stashing and deleting the stash does it on purpose.

## 0034 Android's Back steps out one layer, then shows the channel list

On a phone the channel list is a drawer over the view (shell.css `.narrow`). It opens with a swipe to the right that
starts anywhere on the view, unless what is under the finger takes sideways drags itself (a canvas, a slider, a code
block that scrolls sideways; `shell/drawerSwipe.ts`), or at the left edge. With Android's gesture navigation the
edges belong to the system's Back, so Back opens the list too (`shell/backButton.ts`): it closes the top layer first
(a menu, a dialog, the file viewer, a settings page, the side panel), then opens the channel list, and on the list it
sends the app to the background. Rejected: Android's own Back (it left the app from any view, so the edge swipe
couldn't open the list), the edge swipe alone (the system takes it before the page sees it), and routing Back
through browser history (the app keeps no history entries, and every layer would need one).

## 0035 A finger drags by holding

Lists that move with HTML drag-and-drop (the task board first) move on touch screens by holding an item: after 400
ms it lifts, a copy follows the finger, the scrollers under it scroll near their edges, and lifting the finger drops
it where the mouse would (`holdToDrag`, `ui/touchDrag.ts`). A move before then is an ordinary scroll, and a hold there
no longer opens the item's menu, so such items get a three-dots button on touch screens instead. Rejected: the
WebView's own drag of `draggable` elements (unreliable on Android, no scrolling while dragging, and it fights the
long-press menu), a drag-and-drop polyfill library (a dependency for one gesture), and moving only through the menu's
"Move to" (no order within a column).

## 0036 Android lists cameras from the system

The Android app's camera menu lists the cameras the system says an app can stream from (`CamerasPlugin.java`, read by
`voice/cameras.ts`), named by side: "Front camera", "Back camera", "Back camera 2". The WebView's own list also has
depth and infrared sensors that give no picture, and its device ids change with every launch, so a chosen camera is
kept by the system's camera id and matched to the WebView's device by its label ("camera2 <id>, facing ...") when it
opens. Until the WebView names its cameras (after one has been open) the camera opens by its side and switches to the
exact one. Calls on a phone start with the front camera. Switching cameras while one is on stops the old one first
when the new one is busy, as phones open one camera at a time. Rejected: the WebView's list (cameras that never open,
a choice lost at every launch) and opening each camera to test it (it lights the camera, takes about a second each,
and can't run while a camera is on). Other platforms keep the browser's list and its device ids, which last.

## 0037 A busy node is not a gone node

A member knows a node is there by its answers to pings (`NodeLink`, every 5 s, silent after 15 s). Those answers waited
in the per-peer outbox behind whatever the node relayed to that member, and the member's own pings waited behind its
upload, so a node busy with a burst (members joining a call, a member uploading over a slow uplink) went silent for
members that were still connected to it. They then showed uploads as waiting, left its calls all at once and joined
again, and other nodes dropped its call bridges and sent it their whole file lists again: more load on a node already
busy. Now pings, answers and hellos skip the outbox (`Mesh.channel` `urgent`; they still wait for the data channel
like any send in flight), content moving with a node counts as an answer (`ContentStreams` `onActivity`), and a node
that is silent but still connected stays a node: its calls keep their members while media works, and its return is
no new meeting. Rejected: a second data channel for pings (Trystero has one per connection; a fork of its wire
format for one signal), a longer silence before a node counts as gone (members would wait longer for a node that
really died, the reason for 15 s), and answering pings from inside Trystero (the vendored core changes only for its
own bugs).

## 0038 Scheduled messages: the user server holds private ones, chat ones wait on the device

A scheduled private message is sealed when it is scheduled and waits on the user server, which delivers it at its time
even while the sender is offline. A workspace has no such server, and a node can't post for a member: every commit is
signed by its author. A commit signed ahead and held by a node could be passed over by a snapshot taken meanwhile, so
that would need ledger changes. Scheduled chat messages wait on the sender's device and are posted when due, or when the
app next runs. Scheduled messages are text only, since attachments stream from the sender's device.

## 0039 Copied design layers are read with a schema interpreter

Layers copied in other design apps come as a "fig-kiwi" buffer in the clipboard's HTML: a kiwi schema and a message,
each compressed with deflate or zstd (`fzstd`). The kiwi library decodes by compiling the schema with `new Function`,
which the CSP blocks, so `design/kiwi.ts` interprets the schema instead. Layers map onto the design model
(`design/kiwiPaste.ts`); vector networks become editable paths. Images aren't in the copy: an image fill comes in as a
flat placeholder. The copy's metadata links to the source app's storage, but that is an undocumented internal path,
so the app doesn't fetch from it. Layers are placed from their transforms on the source page, so a mirrored group
mirrors the vectors inside it (the design model has no mirrored groups). Masks stay masks: a layer with `mask` hides
itself and clips the visible layers above it in its frame or group, up to the next mask (drawn with a clip path on
each clipped layer, so the layer tree keeps its shape). The copy has no outlines for booleans, only their parts, so
`design/kiwiShapes.ts` combines them with Paper.js, which keeps curves exact and editable; it is loaded only for copies
with booleans. Rejected: `polygon-clipping` (smaller, but curves become many short lines). A part with a stroke and no
fill takes part with its stroke's area; Paper.js can't outline strokes, so `strokeShape` builds it from the flattened
path (dashes, caps and inside or outside strokes included), which makes those results dense point paths. Dashed
strokes and round or square caps are kept on strokes (`dash`, `cap`). Polygons and stars are built from their point
count. Instances show their component when it was copied along, and per-character text styles take the layer's own.

## 0040 Nodes wait longer for ICE consent answers (werift bundled with a change)

werift, the node's WebRTC, checks every 4 to 6 s that each peer still wants its packets (ICE consent, RFC 7675) and
fails a connection after 30 s without an answer in time. It waited only max(500 ms, 2 x RTT + 200 ms) per answer,
with the RTT of the idle link when the connection formed, and that RTT changed only with answers in time. A long
upload that fills the node's downlink (or uplink) makes every answer late, so every member connected before it was
dropped about 30 s in, all at once, and joined again (`tests/vendor/weriftLoad.test.ts`, "node-downlink"; with the
uploader's own uplink full, only the uploader). Now the node waits up to 4 s, just under the shortest time to the next
check, which cancels the last: slow answers count, and a peer that is really gone still fails after 30 s. werift has
no option for it, so the node build bundles werift and changes the two waits (`app/vite.werift.ts`, failing the build
if the code isn't found, like `nodeAnnounces`), and the tests load werift through the same change. Rejected: a copy of
werift in `app/vendor` like Trystero's core (20,000 lines to compare at every update for two numbers), a smaller
receive window so uploads queue less (caps each uploader at window / RTT), and keeping the node's connections alive
from the app (consent failing is inside werift's ICE, which closes the connection).

## 0041 The Nodes globe's surface is a map on a sphere (WebGL2)

The Nodes page's globe drew the land as polygons flattened onto a 2D canvas each frame: points behind the globe were
pushed onto its edge and joined by straight lines, so a coastline ring partly behind it could cut across the disk or
turn its winding, and the fill painted the sea as land or left holes, changing as it turned (45° from the north
showed it well). Now a WebGL2 shader draws the sphere (`app/src/shell/globeSurface.ts`): for each pixel of the disk it
finds the point of the sphere under it, turns it into longitude and latitude and reads an equirectangular map of the
land there, made once from the same `land-110m` data. The map holds coverage only and the shader colors it, so the
theme's colors still apply; the graticule is worked out in the shader. Points, lines and labels stay on a 2D canvas
over it, placed by d3's projection, which turns the same way (`tests/shell/globeSurface.test.ts`). Without WebGL2 the
globe is a plain disk. Rejected: d3's `geoPath` with its clipping (about 7 ms a frame), the same per pixel on the CPU
(15 to 25 ms a frame at 560 px), and a fixed picture of the Earth (doesn't follow the theme).

## 0042 Windows share their running transfers

Each window of the app runs the transfers started in it (0009): the copy into the content store before a post
(`core/uploads.ts`) and the sends to the nodes and members after it (`p2p/content.ts`). A tab popped out while its
upload ran showed no progress in its view window, and a bar stuck at "Uploading to the node" until the window's next
check with the nodes, up to 15 s after the upload was done. Now every window tells the others over a `BroadcastChannel`
what it is copying in and sending, and how far a node got (`core/windowTransfers.ts`), and cards show the furthest of
all windows. New uploads, deliveries, holds and "finished" marks go to every window as they happen, and a cancel goes
to the window that runs the transfer, which decides how (a send to a member just ends, one to a node is held back). A
window sends its state again every 5 s while it has any, and the others forget one they haven't heard from in 15 s, so
a crashed window leaves no card behind. Downloads aren't shared. Rejected: running uploads in Electron's main process
(a large change, and nothing for browser tabs), and reading the localStorage the windows already share (written at
most once a second, and only for what quitting needs to know).

## 0043 The node's Linux download carries its runtime and a call worker built for old glibc

A node used to need Node.js 22 (most server distributions ship 18) and an `npm install` on its computer, whose
mediasoup install script downloads the call worker from mediasoup's releases. That prebuilt needs glibc 2.38, so calls
through a node failed on Debian 12, Ubuntu 22.04 and RHEL 9. Now `makework-node-linux-x64.tar.gz` and
`-linux-arm64.tar.gz` hold everything (`app/scripts/pack-node.mjs`): the bundle, its packages installed at the
lockfile's versions without install scripts, a worker built from that mediasoup in a manylinux_2_28 container
(`app/scripts/mediasoup-worker.sh`, glibc 2.28 like Node.js itself), and Node.js (the newest release of one LTS major,
checked against nodejs.org's SHA-256 sums, so each release brings its fixes). `install.sh` runs it as a systemd service
under its own user, with the start options in `/etc/makework-node/options` and the data in `/var/lib/makework-node`.
`makework-node.tar.gz` stays for other systems. Rejected: bundling mediasoup into `makework-node.mjs` (it finds its
worker with `require.resolve` and `__dirname` when loaded, which an ES module bundle doesn't have), mediasoup's
prebuilt worker (glibc 2.38), a worker built on an ordinary Debian or Ubuntu image (each sets its own glibc as the
floor), and a single executable made with Node's SEA (mediasoup's worker is a separate program either way).

## 0044 Leaving a workspace counts for the account, and dev builds don't write account data

The account's workspace list on the user server marks a left workspace instead of dropping it. Devices that already had
the workspace ignored the mark, so it stayed there, and a leave the list missed (offline, the app closed) brought it back.

- A leave is kept on the device until the list has it, and recorded before the workspace closes.
- A device that still has a workspace left elsewhere removes it when it holds no data for it. With data it asks first,
  because it may hold the last copy: leave, leave and delete the data, or keep it.
- Devices read the list at start, on focus and every few minutes, so joins and leaves arrive while the app is open.
- Explore MakeWork is claimed in the same list (`explore`), so an account gets it once, not once per device.
- A dev build (`core/devBuild.ts`) runs beside the installed app on the same account. It reads the list and the synced
  preferences and never writes them. What it changes inside a shared workspace is still an ordinary signed change.

## 0045 The node installer opens a terminal when started without one

`install.sh` asks for the sudo password and a few questions, and prints the node's code at the end. Opened from a file
manager it had no terminal: sudo couldn't ask for the password, so nothing happened and nothing said why. Now, started
without a terminal in a desktop session, it runs again in a terminal window with `--keep-open`, which asks for the
password with `sudo -v` first and waits for Enter before the window closes, after the code or an error. Run from a
terminal, over SSH or with `--yes`, it works as before. Rejected: a `.desktop` launcher (its command needs an absolute
path, and GNOME asks to trust it before it runs), and a graphical dialog with zenity or kdialog and pkexec (not
installed everywhere, and the questions and the service's log on failure still need a terminal).

## 0046 Coding agents work in a workspace as a bot, through a local MCP server

A coding agent such as Claude Code, run in a workspace's readable folder (the workspace console), reaches the channels
that have no files (chat, tasks, git) through the workspace connector: a local MCP server in the desktop app's main
process (`electron/connector.js`, streamable HTTP on 127.0.0.1 with JSON answers), entered in the folder's `.mcp.json`
with a token per workspace. It acts as a Coding agent bot hosted by that device, whose tools are the agent skills its
permissions allow (`agents/connector.ts`), so members see its work as the bot's and those who manage bots limit what it
may do. Rejected: acting as the member's own account (no setup, but nothing limits it and nobody can tell its work
apart), and a stdio server the agent starts itself (it would need its own copy of the workspace and the member's keys,
where the running app already has both).

## 0047 Objects channels keep one row per value and export by type and key

An objects channel (`plugins/builtin/objects/`) holds types, their fields, objects and links between them, for game
data (items, upgrades, enemies) and for writers (characters, places). Each value is a row of its own and each link
too, so two members changing different fields of one object both keep their change; a JSON blob per object would lose
one of them. Objects have a key, unique in the channel and made from the name, which exports and links go by: the
export is `{ Type: { key: { name, field: value } } }` with every field filled (its default when the object has none),
so a game reads a fixed shape. JSON5 is the default format (bare keys, trailing commas, easy to diff); JSON is one
setting away, and the readable folder writes one file per type in the channel's format. A field that changes kind
keeps its stored values and shows them as the new kind where they fit, so changing it back loses nothing. Rejected: a
sheet with a column per field (no links, kinds or defaults), and keys per type (links to any type would need the type
in every reference).

## 0048 New built-in channel types are declared plugins that ship a package

A built-in channel type whose data fits declared tables (`system/declared.ts`: flat tables with `channel_id`, checked
by "Edit content" and an optional author column) is built as a declared plugin, not a data plugin in `system/`. Its
first channel adds the plugin to the workspace (`addPluginToWorkspace`, "Manage plugins") with a `.mwp` built from the
same sources (`vite.packages.ts`, `package.ts` in the plugin's folder). Apps that have it built in use the built-in;
older apps already replay declared tables and offer to install a channel's plugin from the workspace, so they keep
syncing and can open the channel. No log version change is needed. An app that has it built in drops a copy it once
installed from a workspace (`loadInstalledPlugins`).

What it costs: the plugin's logic runs on the device making a change, through plain reads and writes (no data
functions), and every member checks its rows with the generic rule only, so built-in rules must not be stricter. An
action's changes go as one commit through the declared plugins' `batch`; apps from before it replay those commits
like any other, and the package falls back to one change at a time there. The
package carries its own copy of Solid and the shared UI it uses, so its view gives the app's menus plain actions
only (no markup) and follows app signals it needs itself (`package.ts`); the build fails if the package would carry
app state such as sync, calls or the theme store. Its tables can only grow (decision 0049). Rejected: a log version raise per new channel type (members on older apps stop syncing until they
update), and a sandboxed workspace UI (`client-ui`), which can't use the app's components or the plugin contract.

## 0049 Plugin updates may add tables and columns

A workspace plugin's tables used to be fixed when it was first added: every update had to declare exactly the same
schema, so a built-in channel type could never gain a field (type icons for objects were the first). An update
(`update-plugin`, "Manage plugins") may now add tables and columns, never remove one or change its type, parent,
channel, author or owner rules (`extendsDeclaredSchema`). Every member's ledger loads the new tables and replays the
history with them, so rows from before the update read null in the new columns and every old commit still applies.
Older apps refuse those updates and writes to the new columns, so the log version went to 12, once. A built-in that
ships a package is updated in the workspace by the first member with "Manage plugins" who opens it in a newer app;
since an update can only add, this never breaks the workspace's data, and nobody has to find the package file.
Rejected: a new plugin id per schema change (channels would have to move their data), and versioned schemas that
apply per commit (more state in every replay for no gain while columns are only added).

## 0050 Object files live in the channel's content; freeing space is per device

A File field of an objects channel holds `{ url, name, mime, size, thumb }`: the file itself is content (an mwc: ref),
uploaded through the channel context's `files`, so it moves between members and nodes like any channel file and the
signed rows stay small; the export writes the file's name. Images show as images, from the stored preview until the
content is here. Files dragged in from outside the app go into a File field, or become new objects of the type shown.
Old watch parties and synced channels can hold gigabytes on a device with no item there to delete, so the Overview's
stats offer "Free ... on this device" per channel: the files become pointers again (`ContentSync.free`, saved so they
are not fetched back on the next start) until opened, own uploads included, with a warning for files no node keeps.
Deleting for everyone stays with each channel's own Delete. Rejected: files as blobs in the rows (every member and
node would carry them in the history forever).

## 0051 Exports have their own picker, and every object is one

`#` links anything; `$` finds only exports and embeds the pick, so showing a design frame or an object in a page needs
no editing of the link (a hand-changed `/node/` link stays a chip without the `!`). Tab completes the word being typed
instead of linking, so `channel/name` can be typed out by completion. Not before a digit, so prices stay text. Every
object of an objects channel is an export drawn as its card, live, with images from the source channel's content (the
link context carries `files`). Rejected: a per-object "exported" switch like design's (objects are small and always
worth showing).

## 0052 Atlases draw their layers, and whoever changes a layer resizes them

An atlas is a frame with `props.atlas` listing the layers it shows; the canvas and the export draw those layers again
where the packing puts them (`design/atlas.ts`), never stored copies, so a layer changed is changed in every atlas at
once. Unlike instances (ADR 0020) nothing in an atlas is edited on its own, so no row-based feature needs the drawn
copies. Its size is stored like any frame's: the member whose change moves, resizes or removes a layer in it puts the
atlas's new size into the same change (`withAtlases`, `design/editor.ts`), so undo restores both and nobody else writes
it. Animations cut their frames from the exported image of the layer, so a sheet imported as an image and an atlas play
the same way. Rejected: copying the layers into the atlas (a second set of rows to keep in step); computing the size
on every member (each would write it).

## 0053 A paint layer is a base image and the strokes painted since

A paint project's layer is its base image (a PNG in content) with strokes on top; each stroke is a patch, its pixels
as a PNG over a rectangle (inline in the row while small) with how it lands: painted on, erased, or replacing the
rectangle (`paint/data.ts`, `paint/raster.ts`; a declared plugin, decision 0048). Every member paints the strokes in the same order (time, then id), so
strokes made at the same time by several members all land, the way code edits merge. Once a layer holds many strokes,
the next member who paints there bakes them into a new base and drops them in one change. Undo paints back the pixels
the stroke covered, so it works after a bake too. Resolution is pixels per unit of size: changing it resamples the
layers and drops their strokes. Rejected: one PNG per layer rewritten on each stroke (members painting together would
overwrite each other's strokes); storing brush input to replay (every device would have to paint the same pixels from
it, brushes and pressure included).

A stroke shows, and can be undone, before it is saved; until its row comes back it is drawn on top of whatever the rows give.
A layer is baked only when all its strokes are saved, and a layer whose image can't be read yet isn't painted on, baked or
saved: it is read again until it is there. Importing images is one undo step and leaves the open picture open.

The picture is also kept flattened (`paint_files.image`): the painting member saves one PNG a few seconds after
painting stops, for the readable folder and agents, which then need neither the layers nor the strokes. `$` embeds draw
from the layers instead, so they follow painting at once.

## 0054 View shortcuts are keymaps that people rebind per device

Every view with shortcuts names its actions and their default keys in a keymap (`core/keymap.ts`), and its Shortcuts
panel rebinds them by pressing the new keys. Bindings are kept per device (`keymap.overrides`), since keyboards, pens and
drawing pads differ between devices. Keys are named by their place on the keyboard (`KeyboardEvent.code`), so
Shift+1 is the same chord on every layout. Pen and mouse buttons are chords too ("Pen button", "Pen eraser", "Middle
button"); a drawing pad's buttons send keys, so they bind like any key. Rejected: bindings synced with the account (one
person's pad buttons mean nothing on another device), and the browser's `key` (it changes with Shift and the layout).

## 0055 Vulnerable build tools get patched dependencies through overrides

The audit warnings in glob, minimatch, parse5, semver and tar come only from electron-builder, the Capacitor CLI and the
Solid compiler; nothing that ships uses them. Overrides in `app/package.json` lift them to patched versions. Two of the
fixes are new major versions:

- tar 8 has a new API. app-builder-lib and the Capacitor CLI only call it with a `file`, which works the same. node-gyp
  takes it from 13.2 on, so `@electron/rebuild`, which asks for node-gyp 12, gets that one; it needs Node 22.22.2, or
  24.15 on Node 24. Forcing tar 8 on node-gyp 12 would break the first native module to compile (none needs it:
  node-pty ships built, adblock-rs builds with cargo).
- parse5 8 comes as ES modules only, which Node loads for the Solid compiler's `require` from 20.19 and 22.12 on, the
  versions Vite asks for too.

dompurify does ship, in Bookmarks and as a copy inside Monaco's own files, which neither the audit nor an override
reaches. An alias in `app/vite.config.ts` gives builds one version for both, the one in `app/package.json`.

Rejected: Electron Forge (it uses the same `@electron` packages and node-gyp); electron-builder 27 (still an alpha with
node-gyp; its stable release can replace most of these overrides).

## 0056 Stash conflicts are resolved before the restore

A stash whose files changed in the branch since is resolved like a merge (0016): its conflicts are read with
`merge-tree` against the commit the stash was made on, and the member decides per file in the same resolver before
anything changes. The result comes back through `git stash apply` of a stash made from the resolved files on the
current commit, so it can't conflict, files come back unstaged and new ones staged as in a clean restore, and git
still refuses to write over anything. The original stash leaves the list only after that. Rejected: applying the
stash and leaving conflict markers in the files, as git's own `stash apply` does (the working copy would hold a
half-done restore); writing the resolved files with `git restore --source` (it skips git's checks against
overwriting changes and its staging of new files).

## 0057 Copies already on the computer are offered, not linked

Each profile keeps its own channel folders, so another profile (the Flatpak and the AppImage have one each), a reset or
another computer with the same folders saw no working copy and offered "Clone to this computer" for a repository
already there; cloning again made "name 2" next to it. A channel without a usable folder now looks at the
folders this profile was given and the ones in `~/MakeWork/Repositories`, and offers the one whose origin is the
channel's repository with one click. It is never linked by itself: for a repository imported from a folder, linking
imports that folder's commits, unpushed branches included, into the workspace, and linking clones missing submodules
into it. Rejected: linking a found copy by itself (for the reasons above); searching the whole home folder (slow, and
wider than what the user handed the app).

## 0058 Docs, design, diagram, sheets and tasks ship packages over their built-in tables

Docs, design, diagram, sheets and tasks change often, so like declared plugins (decision 0048) a workspace keeps each of them as a
plugin with a package, and members whose app has an older copy install the newer one from the workspace. They keep
the tables they already had (`docs_pages`, `design_nodes`, ...): the registration's plugin id is the type itself, its
columns keep the built-in types, and it may only add tables and columns (`system/packaged.ts`). The built-in tables are
fixed as of log version 13; a workspace serves them with what its registration adds, never what the member's app
knows, so every member serves the same columns. Their existing rules stay built in, sheet locks and task rows included: every app
from version 13 has them for these tables. New tables and columns follow the declared rules only, since apps that
only know them from the registration can't check more. The plugin logic runs on the device making a change, through
plain reads and writes. Raises the log version to 13, since older apps would refuse these registrations; the five
names are fixed with it, so adding another built-in this way needs another raise. An app takes a newer package in
place of its built-in only when it is signed with MakeWork's release key, whose public half the app carries: any
member with Manage plugins can upload a package, and one that replaced built-ins on its own would run that member's
code on every device. Rejected: asking each member before every update. Rejected: copying each channel's
rows into new declared tables (a migration of live data, and rows authored by others can't be inserted as them), and
converting every built-in channel type (git and code depend on the desktop side, and the rest change rarely).

## 0059 Core owns AI, and workspaces share it only through nodes

AI was set up per plugin: the code plugin had its own provider, address and key, the agents plugin kept the
workspace's server, and the bookmarks tagger read the agents plugin's setting, so one feature depended on another.
Core now owns AI (`ai.md`): one provider that lists the models a member can use from all sources, set up in
Settings > AI and Workspace settings > AI. Plugins pick a model by name (an agentic bot's, an image edit tool's) or
ask for a role (`fast`, `smart`, `code`, `embed`, `vision`, `image`) mapped to a default model; core picks the source.
Its workspace settings go in a core key and value table, one log version raise for all later core settings. This is the one
exception to core and shell having no settings for what plugins use: AI is shared infrastructure like the account,
and a setting per plugin would bring back the duplication. AI is off until a member turns on "Use AI features" on the
device. A workspace never syncs an AI key, since the ledger reaches every member's device: a node holding the key
passes requests on, and the ledger only records what it offers. Local models run in the AI Node, a separate
download, because the computer with a graphics card is often not the one that stays on, and installing builds and
models doesn't fit the hardened node service; it pairs its own way (0060). Rejected: AI settings per
plugin (the current duplication); an AI plugin that others use (plugins don't depend on each other); keys in
workspace settings (every member could read them); local models as a module of the node (above).

## 0060 The AI Node pairs with a code for a token, over HTTP

0059 planned for the AI Node to reuse the node's pairing (a signed room on the mesh). It pairs more simply: it shows
a code, the app sends it over HTTP and gets a token, and the code changes. To the app and to nodes the AI Node is then
an OpenAI-compatible server with a key, so the provider, spreading the work and nodes passing requests on need nothing
new, and a node takes it with `makework-node ai add`. It is reached on the user's own computer or network, so the mesh
would only add a connection step; the token is kept only as a hash, and wrong codes are limited to five a minute. The
app on the same computer pairs without a code, from a file only its user can read. Rejected: the mesh pairing (a
second way for every client to reach models, and nodes would need a mesh client for the AI Node); no pairing on the
local network (anyone on a shared network could use the graphics card).

## 0061 Agents use MCP servers the workspace lists, with a permission each

Agents use MCP servers' tools as skills. The workspace keeps one list of servers, and a bot uses a server only with
its permission `mcp:<name>`, so a member who manages bots decides which agent reaches which outside service, the same
way as for channels. Keys are workspace credentials, so they are sealed to their holders and never synced in the clear.
A local program is part of that list but runs only after the user of the computer that hosts the bot approved its
command in a main-process dialog: otherwise a member who manages bots could run any command on another member's
computer. Rejected: servers per bot (the same server set up again for every agent, keys included); local programs set
up only on each device (members who manage bots could not see or grant them); MCP in core AI (tools are what agents
do, not models).

## 0062 Some bot permissions bring workspace permissions

A bot's changes pass the same rules as a member's, so creating channels needed both its bot permission (Change
channels and categories) and a role with Manage channels: the same thing set twice, in two places, and a bot that has
the first and not the second fails without its card saying why. Now a bot permission can bring workspace permissions
(`botPermissionGrants`): every member's app adds them to the bot's standing from its row in bots_bots, and only a
member who holds them, or a leader that has them for its own helpers, may tick it. Older apps would refuse those
bots' changes, so it is part of log version 14. Rejected: offering a role from the bot's card (still two concepts);
dropping the bot permission for such actions (the setting would move to Roles, away from the bot).

## 0063 A bot asked by a member works with only what both may do

Bots act with their own permissions, so any member who could mention one could have it do what they can't: change
channels, read channels hidden from them, or use the workspace's keys for the web and MCP servers. Now a task runs for
the member who asked. Its changes must pass the workspace's rules as theirs too, checked by the host's ledger with the
same policy, so every kind of change is covered without a list. Its reads are kept to their channels by the bot's API
client, and outside tools need a new workspace permission, Use bots' outside tools. The check runs only on the host,
not in the log: the host could make the bot do anything anyway, and older apps need nothing new. Rejected: a
"members may use this" setting per MCP server and web (a setting per tool, and nothing for changes or reads); checking
in every member's policy (the asker would have to be in the commit and trusted from the host, which proves nothing).


## 0064 An account's devices sync private messages peer to peer

Private messages lived only on the device that sent or picked them up: the user server deletes a waiting message once
one device confirms it, so the account's other devices never saw it. Now the account's devices meet in a room of their
own, found with keys only the account can make, and swap what the other is missing while two are online. Nothing new
is kept on the user server and it needs no change. Rejected: the user server holding each message until every device
confirmed it (it would have to know the account's devices, and messages would stay on it longer); both together (more
to build for little gain while people mostly have their devices online at some point together).

## 0065 Images through stable-diffusion.cpp's own server

The AI Node makes images with stable-diffusion.cpp, running one `sd-server` for every image model and naming the
model in each job, with the AI Node's own JSON route in front (`/v1/images/generations`). Like llama.cpp it is one
program with no Python, and its server already has jobs with progress and stopping, recipes with each model family's
defaults, LoRAs and masks. It makes no CUDA build for Linux, so Linux takes the Vulkan build, which ran well on an
NVIDIA card. Rejected: one server per model as for text (it keeps one model loaded anyway, and switching is its own
job); running `sd-cli` per image (loads the model every time); ComfyUI first (Python and a large install, kept for
people who have it); sd-server's OpenAI route (uses its current model, so requests for two models would trip over
each other).


## 0066 Segment Anything with ONNX Runtime's WebAssembly, on the AI Node and on the device

Masks from clicks and boxes in paint use Segment Anything 2.1 (tiny), like SwarmUI's editor. stable-diffusion.cpp
has no Segment Anything (only YOLO boxes), so it runs on ONNX Runtime's web build, the same code (`core/segment.ts`)
on an AI Node and in the app. The app's copy is downloaded only when asked for in Settings > AI, the graphics card's
variant (fp16, WebGPU) when the browser has WebGPU, else the processor's (int8); the AI Node downloads its own the first
time it's asked. Files come from pinned addresses (jsDelivr for ONNX Runtime, a fixed Hugging Face revision for the
model) and are checked against SHA-256s in the code; the build leaves ONNX Runtime's 15 to 30 MB WebAssembly out
(`vite.config.ts`). Rejected: `onnxruntime-node` on the AI Node (300 MB for every system, and a native module beside a
one-file program); YOLO detectors (only `.pt` files exist, which need Python to convert, and boxes aren't what SwarmUI's
tools do). On the AI Node, Node can't start ONNX Runtime's threads, so looking at a picture takes about eight seconds
on one core; the masks after it take a tenth of a second.

## 0067 Image models of several files: known companion files, shared

FLUX.1, SD 3.5, Z-Image Turbo, MiniMax H3 Image and newer image models are a diffusion model plus text encoders and
a VAE. stable-diffusion.cpp's recipes name the slots but not where the files come from, and Civitai lists these models
in ComfyUI's packings, often without the other files. So the AI Node keeps a short list of families
(`ainode/imageFamilies.ts`) with known files for the other slots, from open Hugging Face repos (not the makers' gated
ones), checked against SHA-256s in the code, a few sizes each so the largest that fits on the card is taken. The
diffusion model comes from Civitai or a Hugging Face GGUF repo whose `base_model` is the family's original. The other
files are shared between models of a family and removed with the last one. Rejected: asking members to pick each
file (they would need to know which text encoder goes with which model), and taking every recipe sd-server offers
(each needs its own files found and checked; families are added one at a time).

## 0068 Removing backgrounds with BiRefNet on the device's graphics card, and by color

Image models make pictures with a background, and sprites and cut-outs need it gone without clicking around the
subject. Paint removes it two ways: BiRefNet lite (MIT, pinned Hugging Face revision, checked SHA-256s), which finds
the subject with soft edges, on this device's graphics card through ONNX Runtime's WebGPU build; and a color key that
needs no model, which agents pair with a prompt for a flat green backdrop. BiRefNet doesn't run on ONNX Runtime's
WebAssembly build at its 1024 by 1024 input: it needs more than the 4 GB that build can address (measured:
`bad_alloc` at 4 GB, with the arena and memory patterns off too), so a device without WebGPU, and the AI Node, have
only the color key. Rejected: ISNet (AGPL) and RMBG (non-commercial licence); Segment Anything with the whole picture
as its box (rough edges, no hair); `onnxruntime-node` on the AI Node (as in 0066).

## 0069 2D rigs live in their frame's props, and layers keep the pose they show

A design frame becomes a 2D character rig with a tree of bones in `props.rig` (each bone's head, turn and length
relative to its parent), and a layer inside it follows one bone through `props.bone` (`design/rig.ts`). A layer's
saved box is always where it is shown: turning a bone moves the layers on it by as much as the bone moved, in the same
change, so drawing, exporting and older apps need nothing new, and one undo step takes back the bone and its layers.
The Bone tool sets bones up without moving layers; the Move tool poses them. Rejected: bones as `design_nodes` rows
of a new kind (apps without it read unknown kinds as rectangles, and older members would draw them); a stored rest
pose with layers transformed while drawn (every place that reads a layer's box, from hit tests to exports, would have
to apply it). Meshes that bend (a later stage) need a bind pose of their own, stored with their mesh.

## 0070 Rig animations show as an unsaved pose; meshes bend from their own bind pose

A rigged frame's animations and parameters are part of its rig (`props.rig.animations`, `props.rig.params`). While a
rig is animated, the editor shows the pose at the moment and slider values picked over the saved layers
(`setPose` in `design/editor.ts`, `design/rigView.ts`): nothing is saved while scrubbing or playing, the saved layers
stay the setup pose, and posing a bone sets keys in the animation, or in the parameter being edited, instead.
Parameters add their pose at their value less their pose at their default, so several add up, and an animation can
key them. A mesh (`props.mesh`, `design/mesh.ts`) stores its corners, two bone weights each and the bones' places when
it was made, so it bends by how far each bone moved from there; it is drawn as one clipped copy of the picture per
triangle, the same on the canvas and in exports. The Godot scene uses the saved pose as Godot's rest pose and bakes
animations at their frame rate, so easing and parameters look the same there. Rejected: saving poses while
scrubbing (every member would see them and the history would fill); a WebGL view for meshes (exports and older apps
draw from SVG, which would then differ).

Meshes keep where each corner is on the picture (`uv`) apart from where it sits (`points`), and scale with their
layer's box. Moving corners and painting weights first rebind the mesh to the setup pose shown (its corners where
they show, the bones' places now), so it looks the same and the change starts from what is on screen. Keys and
parameters name layers by `props.rigKey`, given when first keyed and kept by copies, so a copied rig keeps its keys.
Keying an animation stores the pose less what parameters add at that moment, since they add on top again. Rejected:
rebinding on every rig edit (a mesh would then never bend from its first shape); naming layers by id (copies get new
ids).

## 0071 Animated WebP is put together from the browser's still WebP frames

Animated exports default to animated WebP: much smaller than GIF, with full color and real transparency. Browsers can
encode a still WebP (canvas `toBlob`) but not an animated one, so each frame is encoded as a still and its image
chunks are put into an animated WebP container (`canvas/animatedWebp.ts`): no encoder is shipped. GIF and APNG stay
for programs that can't read animated WebP. Rejected: a WebAssembly libwebp (a large download for one feature);
GIF as the default (256 colors and one-bit transparency look poor for painted art).

## 0072 Coding agents' long calls answer as still running and can be waited on

The connector gives a tool call 90 seconds. A call still running then is answered as running and keeps going; the
same call again (same tool, same arguments) waits for that run and gets its result, instead of starting it twice. A
plain repeat of a finished call runs again. The agent stays shown in the channels it worked in for 20 seconds after
its last call. Rejected: a longer limit (the agent's own client gives up first); ending the call at the limit (work
such as painting hidden areas was then done twice).

## 0073 Rig states are a group whose layers show one at a time

Parts that change shape rather than move (mouths, eyes, hands) are a group marked as holding states (`props.states`):
one of its layers shows, as its saved visibility says. Animations key a `state` track on the group (its layer's
number from the bottom, always stepped) and parameter keys hold `states`, the nearest key's state showing. The pose
sets the layers' visibility, so the canvas, exports and play mode need nothing new; Godot gets every state as a node
with visibility tracks. Rejected: hiding parts by scaling bones to nothing (a bone per state, and blends show both);
opacity keys per layer (two keys per switch, and blending fades states through each other).

## 0074 Backgrounds are removed by shape without AI by default

Connected areas of the backdrop's color are found from the picture's edges, and the subject's outline is kept as a
distance field, which smooths, grows and shrinks cleanly (`paint/shape.ts`). It runs on every device at once, and
generated pictures can be asked for on a backdrop that suits it. The cut-out model stays as a choice for photos with
busy backgrounds, since it needs a large download and doesn't fit every graphics card. Rejected: the model as the
default; keying by color alone (it leaves specks, and its edges can't be smoothed or moved by parts of a pixel).

## 0075 The desktop app runs a workspace node itself, and nodes' data can be on another drive

The app carries the node's program with its packages bundled and runs it like the AI Node, so a workspace gets a node
without a download or a terminal. A node's folder on another drive is marked with a file, and only a readable marker
counts as connected: a mount point left empty looks like a new folder, and a node started there would get a new key and
lose its workspaces. Rejected: going on in the home folder while the drive is away (two nodes with one history); asking
the system which drives are mounted (different on every system, and a hung network drive still counts as mounted).

## 0076 A task board is connected to a channel, not to git

Boards keep the id of a connected channel, and any channel type can offer things to mention from its channels
(`mentions`). Git offers its imported commits. A mention is an ordinary link in a comment, so it works wherever links
do. Agents read where a board's work is done in the answers of the task skills, in words the connected type gives.
Rejected: task skills that know git's tables; a list of commits of its own on each task (links already do it).

## 0077 Files changed in the readable folder are taken back by what differs

Sheets (`.csv`), objects (`.json5`), diagrams (the page's `.json`) and pictures are read back like docs and designs.
The app compares the file with what it would write now and changes only what differs, so formulas, styles and what
the file doesn't show stay. Rows added to or taken out of a `.csv` in one place move the sheet's rows, and formulas
with them. A file whose data changed in the app too isn't taken, and the notice says so: without the version both
came from there is nothing to merge with. A picture then becomes one of its own, like a docs page. Things missing from a
file are deleted only after someone confirms it, as for deleted files. An objects file with a mistake is refused as a
whole, with the place of the mistake, because one taken by half couldn't be saved again after fixing it. An edited
picture replaces the pixels of a single plain layer; over several it becomes a new layer and the others are hidden.
Rejected: keeping the last written text of every file to merge with (a second copy of every channel); splitting an
edited picture over its layers (a flattened picture doesn't say which layer a pixel belongs to).

## 0078 Workspaces are listed from what was last seen, and open one after another

At the start the app shows each workspace's name, icon and channels as this member last saw them, and opens the
workspaces in turn, the shown one first. The remembered list is only for display: nothing reads permissions or data from
it, and channels open once the ledger is loaded. Rejected: showing channels from the ledger's checkpoint before the rest
is replayed (a channel the member lost access to since then could open, and every view would have to handle data that is
still changing); opening all workspaces together (they compete for one thread, so the one on screen comes late too).

## 0079 A member shares an AI Node by answering for it

The sharing member's app takes the others' requests over the mesh and passes them to its AI Node, so no address or key
leaves the device and it works behind any network. Requests are signed, because a relayed message's sender isn't
proven. Someone with Manage AI authorizes each sharer, because the sharer sees what is asked. Rejected: putting the AI
Node's address and token in the workspace's settings (every member and node would hold them, and most couldn't reach
it); trusting any member's share (anyone who joins could read prompts and steer agents).

## 0080 See-through windows use what each system offers, and stay sharp where it offers no blur

Themes with `glass` can show the desktop behind the window, a choice kept per device because a window is made
transparent or solid for good when it opens. Windows (11 22H2 and later) and macOS blur it through Electron. Electron has
no blur on Linux, so the desktop shows sharp there, except in X11 windows on KDE, which blurs them when they carry a
property. Under Wayland that needs XWayland, with its softer scaling and darker HDR, so only a setting written by hand
turns it on. Rejected: old packages for acrylic windows (unmaintained native code); attaching to the Wayland connection
(Electron has its own copy of the library); capturing the screen and blurring it in the app (it would capture the window
itself, needs a permission, and Wayland doesn't tell a window its place).

## 0081 Image effects run locally on a copy of the selected pixels

Enabled client plugins contribute imageEffects through ChannelContext so packaged views can use them without importing
the app registry. Each effect has a label and a synchronous apply(image, amount, values) that edits an ImageData in place
with an amount from 0.01 to 1. Expensive effects can provide previewSteps(image, amount, values), a generator that yields
between batches so Paint can cancel obsolete previews. Apply uses the finished preview. Paint supplies the bounding rectangle and masks the result before committing a normal
replacement stroke. Peers receive pixels and need no matching filter or plugin version.


## 0082 Wet brush strokes simulate liquid locally

The brush deposits pigment and liquid into a bounded grid. The active stroke continues to flow after release until
dry or until another tool fixes the visible paint in place. Consecutive brush passes into a wet wash share the
liquid and form one undo step. Only that final patch enters history and sync.
This avoids sending intermediate simulation frames to peers. Grid spacing grows with brush size and picture area
to limit memory use. Wetness is temporary and is not part of the saved layer.

## 0083 Paint previews use WebGL2 with a CPU fallback

Paint renders built-in filters into offscreen textures and reads the result in strips. The same preview pixels
are committed on Apply, so other members do not need the same GPU. A missing or lost context, unsupported shader
or oversized texture falls back to the CPU. Installed effects continue to supply their own processing.

For anisotropic Kuwahara the CPU fallback uses up to six workers on large selections. Each strip reads enough adjacent rows for the ellipse
and structure tensor. The editor publishes only the assembled result and keeps the last completed preview visible
during computation. The same filter runs incrementally on one thread when workers are unavailable. A newer request cancels the work.

## 0084 Paint resolves effect sources when rendering a draft

Each stack step keeps layer and palette ids alongside its numeric settings. The editor reads the selected
rectangle from the chosen layer when the step runs, so the draft follows source edits without saving duplicate
pixel data. A removed source makes its step unavailable. Applying the stack still sends a single pixel patch.

Multi-pass GPU filters retain the original input and alternate between two output textures. This bounds
texture use for iterative filters such as reaction-diffusion. Sequential error diffusion and sorting runs
of pixels stay on the CPU.

## 0085 Dashboards share configuration and read live data as the viewer

Channel plugins can publish named datasets. The host lists only visible channels,
resolves the provider on each read and uses the viewing member's plugin client.
A dashboard never queries another plugin's tables or republishes its rows. Local
snapshots are shared explicitly. Live HTTPS addresses are shared, but fetching
one requires the viewer to connect to that address. No request includes cookies
or follows redirects. Background views stop polling.

Widgets reference a source UUID, independent of the numeric row id that can change
when operations converge. A source has one live reading shared by its widgets.
Each widget keeps its own settings and grid dimensions, with a separate position
for moving one widget without rewriting the rest of the layout.

## 0086 Plugin versions are one whole number

Plugin packages used dotted versions while the app has its own release version, so a plugin
showed up to three numbers that meant different things. A plugin's version is now one whole
number raised by one per released change. The pack script and the built-in package build
refuse other forms. The app still compares older dotted versions, and the first whole number
of every plugin is one above its old major version, so `2` replaces every `1.x.y` already
registered in a workspace and older apps, which compare the parts, agree.

## 0087 Terminal approval is explicit about future runs

A shared script can change without its command changing. The desktop asks whether to run once
or remember the command for this channel and shell. Earlier terminal approvals came from a
prompt that never mentioned future runs, so they do not count as consent to remember the choice.
The main process checks reruns against the original terminal options before stopping the process.

## 0088 The node, the AI Node and the servers are released on their own

Every app release rebuilt and republished the node, the AI Node, the user server and the TURN
server, though most releases change none of them, so people running them saw updates with
nothing in them. Each now has its own tag and release workflow and is released only when it
changed. The node and the AI Node run the app's own code (the ledger, its policy, the built-in
plugins, which carry the app version), so their releases keep the app version of the commit they
are built from instead of numbers of their own: a node still says which app code it runs, and
its numbers skip the app versions it wasn't released with. The TURN server follows the app
version the same way. The user server already reports its own version to the app, so its
releases use that. App releases stay the GitHub "latest" release, which installed apps and the
homepage read. A node must still be released when the app changes what older code refuses (a
raised log version or a new policy rule), and `npm run release_parts` shows what changed.

## 0089 Submodule folders never stop work in their repository

A submodule at another commit than the one its repository records (after committing in it, or after a pull that
records a newer one) or with changes inside counted as an uncommitted change of the repository around it. Pulls,
merges, switches and reverts then asked to commit or stash first, though git's stash never holds submodules and the
submodule itself could have nothing to commit. Git itself lets those go ahead without recursing, and leaves the
submodule's folder as it is, so nothing in it can be lost. The app now runs them that way even when the user's
`submodule.recurse` asks otherwise, and only a staged submodule commit stops them, as git's merge refuses one. The
other way, updating each submodule to the recorded commit on every pull or switch, could move a submodule off commits
of its own that are on no branch, and checking that first would mean refusing in exactly the case this fixes. A
submodule stays where it is until someone commits its new commit in the repository or moves it in the submodule.

## 0090 Plugins use workspace credentials, asking the member for plugins not by MakeWork

The dashboard needed tokens for live feeds that every member doesn't have to type. Workspace credentials already keep
secrets sealed to their holders, so plugin views read them by name through `ChannelContext.credentials` rather than a
store of their own. A credential's secret can be sent anywhere by the code that reads it, so only MakeWork's own
plugins (built in, or signed by MakeWork) get it without asking; any other plugin asks the member once per credential
and device. Members who don't hold a credential see the last result a holder fetched, kept in the channel, rather than
results that stay on each device.

## 0090 Replies and forwards are embedded message links in the text

Replying to a message (and forwarding one) could have been a new `reply_to` column on chat messages, which every member
syncs: that needs a policy rule and a higher log version, so older apps would refuse such messages. Instead the
message's markdown holds embedded links to the quoted messages wherever they were put (`![Reply](link)`, `![Forwarded](link)`), drawn
by the chat plugin's `LinkProvider.embed` from the message as it is now. Nothing in the data changes, quotes follow
edits, one message can reply to several, the same works in private messages and anywhere markdown is shown, and older
apps show plain link chips.

## 0091 The AI Node can run its models in Docker, from the projects' own images

On servers with several graphics cards models used one card, or cards of one maker, and AMD cards on Linux had only
Vulkan, since llama.cpp makes no ROCm release to download. llama.cpp and stable-diffusion.cpp publish container images
for CUDA, ROCm and Vulkan, so the AI Node can start a model in the image for the cards, with them as devices, and stay
the layer that pairs, routes and manages. Building llama.cpp on the server for its exact cards would match them more
closely, but takes a compiler, the CUDA or ROCm toolkit and many minutes per update, on machines that are often only
meant to run models; the projects' images are tested builds, and switching or updating one is a pull. Running models as
programs stays the default, for desktops and for Windows and macOS. vLLM and other Python servers could come later as
images of their own beside these.

Whatever runs them, one model spreads over every card its build reaches, by what each has free, as that is what several
cards are for. A mix of makers takes Vulkan, the one build that reaches them all, over CUDA or ROCm on some of them.

## 0092 In Flatpak, terminals run on the computer itself, on a terminal of their own

The Flatpak's sandbox has only its runtime's bash and sh, and none of the computer's programs, so its consoles, code
terminals and Runs could use none of the computer's shells or tools. They now start on the host through flatpak-spawn,
which needs the `--talk-name=org.freedesktop.Flatpak` permission: it lets the app run anything on the computer, which
is what a console is for, and the app already has the home folder and every device. Started from node-pty's own
terminal, the host shell got no controlling terminal (that terminal already belongs to a session in the sandbox), so
it had no job control, Ctrl+C or `/dev/tty`; the host refuses to hand it over (`setsid --ctty`), and `script`, which
would make a terminal on the host side, isn't installed everywhere (Fedora Atomic). So the app opens a terminal of its
own for each and starts flatpak-spawn on it in a new session, and the host makes it the shell's controlling terminal.
Without the permission (taken away with `flatpak override`) terminals stay in the sandbox and the console says so.
Git still runs in the sandbox; language servers run on the host since 0128.

## 0093 Agents in MakeWork terminals are known by their terminal; sub agents are temporary Coders

Several agents in the console (Claude Code, Codex, Copilot, OpenCode) were told apart only by their client's name and
which Coder was free, so one could take another's Coder or think it was taken. Each MakeWork terminal now gets a random
`MAKEWORK_TERMINAL` variable, which the agents' configs (`.mcp.json`, `opencode.json`, `.codex/config.toml`) pass back in
a header; the connector ties the session to that terminal, and to its Coder when the terminal has one. Matching by
process ids was the other choice, but it differs per OS and doesn't work across the Flatpak boundary. Agents started
elsewhere don't send the header and are matched by name as before.

A sub agent (`agent_start`) is a real CLI in a small terminal beside its parent's, not a view of the agent's own
subagents, so it can be another CLI and model. It works as a temporary Coding agent bot, a helper of the calling bot
(`agents/helpers.ts`, shared with the agent leader) with that bot's permissions, hosted by the member running it. It is
removed when its terminal closes, so the bot list doesn't fill with them.

## 0094 Code channels load their file tree a folder at a time, and desktop searches the run folder

Opening a code channel read every file row (`list-files`), opened every folder and drew every row, and each change in
the channel, a keystroke's text update included, read all of them again. In a serverless workspace that query runs in
the page: a 22,000 file project took about 0.8 s to open before drawing anything, and about 0.5 s per keystroke. The
view now loads the top level first (`list-children`), a folder when it is opened, and the rest in a few large steps
while the page is idle (`plugins/builtin/code/tree.ts`); change events patch the loaded folders from just the rows
they name (`get-files`), and text updates are left out. Paging the full list was the other choice, but it still
draws and keeps every row, and doesn't stop the reloads on every change. Folders start closed, and opened ones are
remembered per channel.

Find in files read every file's content into the page. On desktop the channel's run folder already holds every file
as text, so the main process searches it (`code:search`), only the files the app wrote there, never build output or
installed packages; the open file is searched in its newest text in the page. The web app has no such folder: it
still searches the content store in the page, in slices that yield between them, and shows hits as they are found.
The run folder is no longer written before the first file opens: a file opens at once, and language servers start
once the folder is written, after the tree has loaded.

## 0095 Code is colored by VS Code's grammars and colors, which themes can change

The code editor colored code with Monaco's own grammars and six theme rules (comments, keywords, strings, numbers,
types, delimiters): classes, functions, parameters and properties all looked like plain text. It now colors code as
VS Code does. VS Code's TextMate grammars run through Shiki's engine (`plugins/builtin/code/syntaxHighlighter.ts`),
one grammar loaded per language as its first file opens, after the editor itself, so nothing loads before a code
view opens. The colors are VS Code's Dark+ and Light+, with each of their colors replaced by the theme's color for its
role (`syntax.ts`). Language servers on desktop also send semantic tokens, which tell classes, parameters,
properties and constants apart where grammars can't.

The roles are optional theme colors (`syntaxComment`, `syntaxFunction`, `syntaxType` and the rest, written as
`--mw-syntax-*`), like the severity colors. Their defaults are VS Code's for the theme's scheme, so every theme gets
those unless it sets its own; code blocks in messages and documents use them too. Deriving them from each theme's
accent and status colors was the other choice, but those colors aren't picked to tell eight kinds of names apart,
and people expect code to look as it does in their editor.

Shiki's `@shikijs/monaco` was the ready-made bridge, but it sets up only the languages loaded when it is called,
replaces Monaco's `setTheme` for every editor and keeps the theme it was given. Ours registers each grammar as it
loads and builds the theme again from the theme's colors on every change. Monaco's own grammars stay for languages
without one of VS Code's, and for the moment before one loads. Monaco draws a semantic token whose type has no theme
rule in plain text, so only the kinds with a color reach it, and keywords and strings keep the grammar's colors.
The engine (WebAssembly) and its first grammar are about 220 KB gzipped, loaded the first time a code file opens.

## 0096 Code channels run TypeScript in a worker of their own, and language features only while coding

Monaco's TypeScript worker sees only the files open as editor models and the libraries given to it. Every import of
a file not open, of an installed package or through a tsconfig `paths` entry reported "Cannot find module", and go
to definition stopped at the import. VS Code's TypeScript server reads the disk. The code view now runs TypeScript
(the version VS Code ships) in a worker of its own (`plugins/builtin/code/typescript/`), which asks the page for the
folder listings and file texts TypeScript asks for: on desktop from the run folder, installed packages included
(`code:load`), on the web from the channel's tree and content. TypeScript reads the tsconfig or jsconfig itself,
with project references and paths; files outside any config get VS Code's inferred project options. Reads come in
rounds: the worker answers from what it has, notes what was missing, loads it and asks again. A channel's project
reads at most 2,000 files and 20 MB, and says so past that. Errors, go to definition, references, the outline and
semantic tokens come from it the way VS Code's TypeScript extension turns them into editor features; Monaco's own
adapters keep completion, hover, signature help, formatting, rename and fixes, talking to the same worker. Files go
to definition leads to outside the channel (an installed package, TypeScript's libraries) open read only over the
editor.

Giving Monaco every file of the channel as extra libraries was the smaller change, but it reads everything up front
(what decision 0094 removed) and still misses installed packages. Running VS Code's TypeScript server like the other
language servers works only on desktop, while the code view also runs in the web app.

The desktop app watches the run folder as VS Code watches a workspace (`electron/folderWatch.js`, leaving out `.git`
and what is inside packages in `node_modules`), so changes made outside the view, by an install, a checkout or a
terminal, reach TypeScript and the language servers that asked for them (`workspace/didChangeWatchedFiles`).
Servers also get what VS Code's extensions send them: Python a project's virtual environment as its interpreter.

Language features run only while someone codes. A status item beside the language picker shows them (starting,
indexing, ready, paused, off) with a switch for the channel on this device and Restart. Off stops the language
server and the checks that run in the page (TypeScript, JSON, CSS); colors stay. After ten minutes without typing,
opening a file or moving the cursor in a channel's code view, or coming back to it (a setting, or never), that
channel's servers stop and its TypeScript project is let go, also while its view is kept hidden after leaving it;
once that holds for every channel, the TypeScript worker ends. The next of those starts them again. Keeping them
running as VS Code does was the other choice, but there a project is open because someone is coding in it, while a
workspace keeps code channels open beside chats and calls for hours, and a server like rust-analyzer or clangd keeps
hundreds of MB. Counting idle time for all channels together was simpler, but then the servers of every code channel
visited stayed up as long as someone coded in any one of them.

`npm run compare:code` (`testing.md`) opens the same projects in VS Code and the code view and reports where their
answers differ.

## 0097 A deleted task says how long its images stay

Nodes keep what the workspace's rows point at, and dropped a deleted task's images at their next hourly cleanup, so
restoring the task brought it back without them, while images in its comments were kept for good. Tasks have a
`content_until` time now (Tasks version 3). Deleting a task sets it 30 days ahead, and nodes hold the images of the
task and its comments until then. The delete prompt can delete the images too, which sets a time long past: nodes and
members' apps remove them as soon as they sync. Content anything else points at stays either way, and an archived
task keeps its images. The rule is one for every plugin (`p2p/contentHold.ts`): any table with `deleted` and
`content_until` columns gets it.

A separate folder on the nodes for these images was the other choice. The node's `content/` folder is already private
and shared by everything it keeps, so a second one would store the same bytes twice and need a cleanup of its own.
Nodes keeping deleted images for a fixed time of their own needs no column, but then nodes disagree on when (each
counts from when it heard of the deletion), and deleting them at once could not be asked for.

A time long past is used for "now" instead of the current time, because a device whose clock is behind would
otherwise still hold the images when the deletion reaches it, and nothing would make it look again.

Older nodes ignore the column and drop the images at their next cleanup, as before. A workspace whose Tasks plugin is
older has no column to say it in, so its prompt doesn't offer to delete images.

## 0098 Image models use a second graphics card only when one is too small

stable-diffusion.cpp can split a model over cards, but its cards take turns, so a split is no faster than one card that
holds the model, and a split model can't be run in pieces from memory. So a model that fits on the largest card runs
there alone. When only its text encoders don't fit beside it they go to the second card, which saves loading both again
for every picture, and only a model too large for one card is split. Always splitting was simpler, but slows models that
fit. `sd-server` takes the placement only when it starts, so it starts again when the next model needs another; a job
that is running is never stopped for it, and the next one then runs with the placement there is.

## 0099 Videos are carried on from their last frames inside the model

A longer video can start its next part from the last frame as a picture, which every video model can do, but a single
frame says nothing of motion or sound, so both break at the cut. MiniMax H3 can instead keep the last 22 frames with
their sound as the start of the new part, which stable-diffusion.cpp offers only through a script. Alone that isn't enough for models that run in
a few steps, which settle the scene before the kept frames show through, so the first of them is also given as the first
frame. The script reads
only those frames and gives only the new ones, since its limit on a decoded video is under four seconds at 768p, and ffmpeg
cuts and joins outside it. So carrying on needs ffmpeg on the AI Node's computer; making a video doesn't. Models that can't do
this don't offer it (`continues` in their description).

## 0100 Channels are named by craft or by what they collect, and media channels share their parts

A channel named after a craft or a medium is singular (Design, Code, Write, Image, Audio, Video); one named after the things it
collects is plural (Files, Tasks, Sheets, Diagrams). So Paint became Image, Sound became Audio, Docs became Write and Diagram
became Diagrams. Only the names shown changed: type ids, plugin ids, tables, skills and folders keep the old words (`paint`,
`sound`, `docs`, `diagram`), since workspaces' history refers to them.

Video generation belongs in a Video channel, where a result is a clip, not in Image, which keeps animating its layers (the
Animate tab). What several media channels need lives in shared folders without a channel of their own: `builtin/canvas/`,
`builtin/generate/` for prompts, LoRAs and generating videos, and `builtin/media/` for the timeline,
audio engine, audio and image effects, their settings and keyframes.
Rejected: one channel for all media (its tools would crowd each other out), and each channel having its own copy.

## 0101 Mediabunny reads and writes video files; ffmpeg does what the app's own codecs can't

Mediabunny (MPL-2.0, which the GPL allows) takes video files apart and puts them together around the app's own codecs, so
a frame is read by its exact time and an export has sound. ffmpeg stays for two things: AAC, which the app can't make on
every system and MP4 players expect, and a readable copy of formats the app can't decode. Without ffmpeg (the
hosted browser build) MP4 files carry Opus.
Rejected: our own MP4 and WebM writers (no sound, no reading), mp4box (MP4 only), and ffmpeg for everything (slow to reach
single frames, and its wasm build encodes pictures far slower than the app's codecs).

## 0102 Things made from another channel's file keep the version they used and follow new ones

A sound linked to a file in a Files channel stores the channel and file ids and the content of the version it used. An
open view shows the newest version and a member who may edit saves it, outside the undo history. A thing locked to a version stays
on it. When the file is gone the stored version stays, since the row still points at its content. New sounds are kept in
the first connected channel that takes files.
Live work is offered the same way: Audio's timelines, Image's pictures and Design's top frames. A file is made of it when
it is first used (`FileSource.make`, `media/renders`), and again by whoever has the work open once it has changed. Each
item says which files it uses, and one that is made from something in a channel can't be used there, so nothing ends up
made from itself.
In an Image picture the file is a placed picture: a layer with an object, like text, whose pixels are drawn from the
file's version. The picture's open editor brings it up to date, since that means drawing the layer again; rasterized
layers stay as they are.
Rejected: only pointing at the file (deleting it would break every timeline), and copying it in (changes would have to
be carried over by hand).

## 0103 Video draws its preview and its export the same way, and edits with small copies

One compositor draws a timeline's picture at a time, for the preview, the export, frames and rendered previews, so what
is seen is what is saved. Its sound goes through Audio's engine. Preview and export differ only in where frames come from:
the preview may use a clip's small copy, the export always reads the original.
A region's look (place, effects, mask, title, transition, keys) is one JSON column, so a new kind of look needs no new table
version. Keys are kept in the clip's own time, so cutting, trimming and moving a region leave them where they were.
Whether small copies are made is a setting of the channel, since members fetch what others uploaded: a member who only
watches or edits never fetches the originals.
A timeline used as a clip and a camera clip are clips too, so every tool works on them.
Rejected: ffmpeg for exports (a second renderer that would look different), and a separate setting per device (the
uploader decides whether a copy exists).

## 0104 Speech is written down on this device by Whisper, with our own decoding

Whisper runs through ONNX Runtime, which the app has for masks and cut-outs, so it needs no AI Node and no upload, and one
model covers a hundred languages. The spectrogram, Whisper's rules for times and reading its vocabulary are a few hundred
lines of our own (`core/speech.ts`), which also run in tests without a browser.
Rejected: transformers.js (a second copy of the runtime and its own downloads, for one model), whisper.cpp on the AI Node
(only for those who run one, and another program to install), and the system's or a browser's speech service (sends the
sound away).

## 0105 Web search runs on the AI Node, and Sear is a built-in plugin

Agents searched only in the desktop app, by reading DuckDuckGo's and Bing's result pages, which stops when those ask
for a CAPTCHA. The AI Node can now run SearXNG in a container (Docker or Podman), off until its owner turns it
on, and gives it to agents, to members it is shared with and to other programs over MCP. It fits there because the AI
Node already runs containers, has tokens and pairing, and is already shared through the mesh. The workspace node was
the other place, but it is hardened to run no other programs.

SearXNG's API has no login, so its port is open to the AI Node's computer only and everyone goes through the AI Node's
tokens and limits. It runs from its own unmodified image: it is AGPL, and search sites change so often that a copy of
ours would fall behind. A paid search API was the simpler choice, but it needs an account and a key, and sees every
search.

Tokens for other programs can only search. A coding agent keeps its token in a settings file, and a normal one could
manage the whole AI Node.

Members get search from a shared AI Node with no second switch: who may use nodes' AI, the daily limit and the
sharer's authorization already say who is trusted with it.

The rest of the app knows only that something can search. Plugins offer it (`SearchProvider`) and views use it
(`context.search`), so core never names Sear or SearXNG's address setting, and another search engine can be added the
same way. The desktop app makes a provider's requests, since a page can't reach a plain http server on the local network,
and only to servers the person typed into the plugin's settings: a search needs no more than that.

Sear, with its Search channel, is built in and on, like the other kinds of channels. A package to install from
Settings > Plugins would keep it out of the way of people who never want a search channel. But then every member would
have to install it before a Search channel opens for them, and the Plugins page would need a list for this one alone.
Nothing runs or is asked until someone sets it up. The channel saves nothing, so Sear declares no data and ships no
package. Its version is its own, written like the app's (`1.0.5`), so the Plugins page says which Sear an app has.

Sear's own channel searches with SearXNG alone. The desktop app can also read search sites' pages, for agents; there
it would send a private search somewhere the person didn't choose, without a word.

Results open as live pages inside the Search channel. Opening them in the web browser took people out of the app for
every result. A reader like Bookmarks' (an article's text, else a still copy) loses what a page does: videos, forms,
PDFs, and the box a site has people tick to prove they aren't a program. The browser channel shows live pages, but it
keeps them in the workspace for its members, and a search is private. So views got a tool of their own for private
browsing (`context.showPage`). The cost is that a page's scripts run, which is why it reaches only the public web.

SearXNG has no browser to use; it leaves pages to the person's own. In the desktop app that is the Chromium already in
it. A separate Firefox or Brave can't sit inside the app's window, only be streamed there, with choppier scrolling and
no sound. The web and phone apps can't show other sites at all, so for them a browser beside SearXNG on the AI Node
does it, streamed as pictures:

- It is Chromium from Debian. Brave would do too, but needs a package source of its own to trust, for an ad blocker
  that isn't needed there.
- Its image is made on the AI Node's computer, by running the installation in a container and keeping the result
  (`commit`). Docker's old build API is on its way out, and the new one needs a client program.
- Each person's window is a container of its own, not a private window of one shared browser: cookies, crashes and
  memory stay apart, and closing it leaves nothing behind. It costs about 200 MB each and half a second to start.
- Chromium's own sandbox stays on. Most guides for Chromium in a container turn it off, but pages are the least trusted
  thing on that computer. So a computer that lets containers make no user namespaces can't open pages.
- Pictures travel as whole answers through the AI Node's API, which nodes and members' apps already pass on. Video over
  WebRTC would be smoother and have sound, but would need another way through the mesh.
- Members need the owner's leave to open pages, unlike for searches: pages load over the owner's internet connection, as
  if the owner had opened them.

## 0106 A search plugin can have the app run SearXNG for this computer alone

Web search took an AI Node: someone who only wanted to search had to turn on AI features and run one, or know a SearXNG
server. The desktop app now runs the same container for a search plugin by itself, and Sear offers that where nothing
else can search.

- It is the AI Node's program with a command that does nothing but web search: no models, no pairing, and nothing other
  devices could reach. So one place knows how SearXNG is run and locked in. Turning on the app's own AI Node unseen was
  the smaller change, but it would bring along what people without AI features turned off.
- SearXNG without a container would need a Python and its packages for every system, and would run with all of the
  person's rights.
- The app doesn't install Podman or Docker: that takes an administrator, and on Windows and macOS it is a large
  program with terms of its own. It says what to get, with a link, and goes on once it runs. On Linux with Podman
  nothing else is needed, since the app can start its service as the person.
- It stops after 15 minutes without a search. It holds about 100 MB of memory, and starting it again takes about three
  seconds.
- Plugins get one tool for it (`SearchServer`), which runs SearXNG and nothing else: one for any container would hand a
  plugin the whole computer. Core names no plugin; the switch and its words are Sear's.
- In the Flatpak the app asks first, though it could start programs outside the sandbox without: in a terminal (0092)
  the person types what runs there, while this runs by itself. The answer is kept by the main process, out of the
  page's reach, and turning it off forgets it.

## 0107 Thinking gets a part of an answer's room, and an answer cut off is asked for again without it

Models such as Qwen3 think before they answer, and servers count that towards the answer's tokens and the model's
context. When either ran out, the answer arrived empty: an agent that had searched the web said "Unexpected end of JSON
input", and what it had found was lost.

- Thinking stays on for agents, limited to two thirds of a step's tokens. Turning it off for everything would be
  simpler, but agents use it to choose their next step, and people pick a model for how it thinks.
- More tokens for each step would only move the problem: on a graphics card with 8 GB, the context is what runs out.
- The limit is llama.cpp's own, and the context can run out before it is reached. So an answer that is cut is asked for
  again without thinking, on every server. Reading the same request again is quick, since servers keep what they read
  last.
- An agent's older results are cut to fit instead of summarized by the model. A summary is one more request, as slow as
  a step on a person's own computer, and it needs room of its own.
- How many tokens a text takes is estimated from its bytes and corrected by what the model counted for the last request.
  Counting exactly needs the model's own tokenizer, which most servers don't offer to run.
- llama.cpp is known by what its `/props` says, and an AI Node says there which models it runs itself. The person isn't
  asked what kind of server they have.

## 0108 The app draws with the graphics card while it runs AI

Models and the app share the graphics card's memory, and the app holds 200 to 350 MB of it. It gave that up by itself
while it ran an AI Node, so the processor drew every frame. On a 2560x1440 screen it then scrolled at 23 frames a second
instead of 55, and opening Settings showed 3 frames instead of 13 to 16.

- Giving up the card is only ever the person's choice (**None**). Without it the app is slow all the time, while a model
  gains only when it nearly fits on the card: on one with 8 GB, an 8B model with 2 of its 37 layers on the processor
  wrote 34 tokens a second instead of 52.
- The app doesn't decide by how well a model fits. The choice applies when the app starts, while models come and go, and
  a model that partly runs on the processor still answers.
- A model that answers on the same card doesn't slow the app down: it scrolled as smoothly as without one.
- A saved "Automatic" from before counts as **As much as it needs**.

## 0109 Audio models run in audio.cpp, from a fixed list

Channels make and change sound with AI as they do pictures and videos: on an AI Node, asked through `core/ai`.

- audio.cpp (Apache 2.0) is to sound what llama.cpp and stable-diffusion.cpp are to text and pictures: one program with builds
  for each system and graphics card, and GGUF models. The usual Python projects would each need their own environment of
  several gigabytes. It is young, so its answers are read in one file (`ainode/audiocpp.ts`).
- The models are a list in the app and not a search: each kind of model takes other options, and few are converted. Each one
  listed has a license that allows any use of what it makes, and a hash its download is checked against.
- One process per model, started again to change models, keeps memory simple: stopping it gives everything back.
- Sounds are jobs like videos, as a song can take longer than a request may stay open. Both use the same code.
- Audio is a kind of AI with a switch of its own, since someone may want pictures without it.

## 0110 Saved voices stay on the AI Node, with a license and a promise

Performances can be said in a character's voice, from the RVC files people share or from a clip.

- Both kinds are offered, as neither replaces the other: RVC voices exist for many characters and stay closer to them, but
  need training; Chatterbox needs only a clip, so a generated voice can be used again.
- Voices are kept on the AI Node and not in the channel. A channel would hand a copy of someone's voice to every member, for good.
- Nothing can tell whether a voice may be used, so whoever adds one is told what isn't allowed and says they have permission.
  The license is asked for, never guessed, and "not stated" shows as a warning wherever the voice is used.
- Agents can't use them: a person should decide what is said in a voice that may be someone's.
- There is no list of voices to browse in the app: most shared ones copy real actors, and offering them would be our choice.

## 0111 Credits are kept with the things themselves, in one shape

Work leaves the app with other people's sounds, photos and models in it, so the list of who to credit has to be right.

- Each clip, layer and picture keeps its own credits, and every channel type keeps the same fields. A separate list per
  channel would need someone to keep it up to date.
- Types list what they use and only name a link into another channel. The app follows it, so no plugin knows another,
  and a video gets the credits of the mix it plays.
- Only what is used is listed at first, since a library holds much that never ships.
- An imported file has no known author. It is listed as having no credit until someone says where it is from or that it is
  their own, as leaving it out would make the list look complete.
- Work made of other work keeps the credits of all of it, so a merged layer or a saved mix still names everyone.
- The license is shown as it was given. The app points out licenses without commercial use, but gives no legal advice.

## 0112 Undo in Audio and Video keeps what others changed since

Several people cut one timeline, and each one's undo is their own. Writing back whole rows took away what others did to the
same region in between.

- Undo and redo compare each column with what the step left there, and write only those nobody changed since.
- A step with nothing left to write does nothing, and the next undo takes the step before it.

Rejected: refusing to undo a step others touched (one volume change would block every step before it).

## 0113 Exports and effects take only what was meant

- An export works from a copy of the timeline taken when it starts, so editing can go on without mixing two versions in a file.
- With several regions selected, a change to an effect goes to the effect of the same type in each, and the rest of their
  effects stay. Copying the whole list is what Copy look and Paste look are for.

## 0114 Channel views load when first shown, their styles at start

The app read the code of every channel type at start, though most people open a few. Views come with `lazyView`
(`plugins/solid.tsx`), which took the main file from 5.2 to 3.1 MB.

- What other channels use of a type (exports, links, sources, credits, folder layout, agents' skills) is registered apart from
  its view and never imports it. A design shown in chat loads nothing of the design editor.
- Chat and voice stay in the main file, as they are used right away.
- Styles all load at start, in the order `styles.ts` gives. Arriving with their view they won over earlier ones, so looks
  depended on which channel was opened first. They are 350 KB together.
- Workspace packages (`.mwp`) stay one file with their view in it.
Rejected: loading every part of a plugin apart. Agents' skills use the same code as exports and are needed at start to say what
agents can do, so little would be saved.

## 0115 No macOS app after 1.2.0

Nobody working on MakeWork has a Mac to try it on, and releases waited on GitHub's Mac runners, which are often short.
Windows and Linux cover nearly everyone.

- Releases have no dmg and no AI Node for macOS. On a Mac, MakeWork runs in the browser.
- The web app keeps its Mac handling (Cmd in shortcuts, `core/keymap.ts`).
- The desktop app's and AI Node's own macOS code stays where it is small and harms nothing, but is neither built nor tried.
  New code needs no macOS case.

Rejected: publishing Mac builds nobody has started.

## 0116 A code channel's terminals start in the project it was imported from

A code channel holds a copy of its files, and its terminals ran in the run folder, a copy of that copy without `.git`. Someone
who imports a repository from `~/MakeWork/Repositories` wants its git, its installed packages and their agent's settings at
hand.

- Only folders directly in `~/MakeWork/Repositories` count. The app made that folder for repositories, so the page can name a
  project in it without being able to name any other path.
- Importing is the only way to set it. Version control channels get no terminal, and the workspace console stays in the
  workspace's folder.
- Runs stay in the run folder: they run the channel's files as they are now.
- The two copies stay apart (to edit the project itself, open its folder in place: decision 0134). Edits in the channel don't reach the project's folder, and changes made in its terminal don't
  reach the channel until they are imported.

Rejected: starting in whatever folder was imported (the page would hold paths from anywhere on the computer), and copying
`.git` into the run folder (two repositories that drift apart).

## 0117 Programs get tokens for one use, and use models through the AI Node

Any program that takes an OpenAI-compatible server could already use the AI Node's models, but only with a token made on
the command line, which could also delete models and change settings. Coding agents keep their token in a settings file.

- A token is for one use: searching the web (decision 0105) or the text models. A program that does both has two, so
  replacing or removing one leaves the other. A token for a use an AI Node doesn't know opens nothing.
- Programs go through the AI Node, not to llama.cpp's server, which has no token and comes and goes with its port.
- The page copies settings and doesn't write other programs' files: they hold the person's own choices, in formats that
  change with those programs.
- Pictures, video and sound stay out until a program needs them, as do the APIs of Codex and Claude Code
  (`/v1/responses`, `/v1/messages`).

AI Nodes up to 1.2.0 know only the search limit: one run on the same data folder takes a token for models as a whole one.

Rejected: a fixed port for llama.cpp with a key of its own (no limits per program, and nothing to start a stopped model),
and one token with a list of rights (a choice to get wrong for each program).

## 0118 A job's token limit is the workspace's to set, and counts while the job runs

Agents stopped at 50,000 tokens, a number in the code that an agent's settings could replace. Every step sends the whole
request again, so a model with a context of 8,000 got there in about seven steps, however well the job was going.
Changing an agent's settings restarts it, which ended the job the change was meant for.

- There is always a limit unless an agent is set to none: a model that goes on without getting anywhere costs money or
  keeps a computer busy. 50,000 is only where a workspace starts.
- The workspace sets it for all its agents, as it does the number of steps, and an agent's own setting wins.
- The limit is asked for at every step instead of kept with the job, so it can be raised from chat (`/limit`) while the
  agent works. Settings that are read this way are marked `live` in the bot's type and don't restart it.
- A leader's limit ends its helpers at their next step once they reach it together. Before, it was looked at only when
  all of them had finished, so they could go far past it.

Rejected: no limit for models on the person's own computer (they want one there too), a limit worked out from the model's
context and the number of steps (it would never be reached before the steps run out), and waiting at the limit for
someone to press Continue (a job would hang on a question nobody may see).

## 0119 Local pictures and saved exports in the readable folder

The member's sync list decides what to fetch. A bot has its own author id, and can save a picture or an export
on the member's computer before the member has opened the channel. An export can also belong to someone else's layer.

The Image and Design layouts give the mirror the content refs of these outputs. It places those it finds on disk.
Syncing the whole channel for one output would also download the other layers and their editing history.

## 0120 Network sharing belongs to the app that starts the AI Node

The desktop app and the standalone command use the same data folder. Each keeps its own network choice so running
one with sharing on cannot silently expose the other on its next start. Until sharing is chosen in the app, its AI Node
follows the setting kept with the data, so one shared before the app had the choice stays reachable. After that the app
passes an explicit listener choice at startup and restarts its own process when that choice changes. A separately started process stays under its
owner's control.

## 0121 CUDA for images on Linux comes out of the container image

stable-diffusion.cpp's Vulkan build slows down on NVIDIA cards after about 40 steps: some steps then take 4 to 8 times
longer. Tried on an RTX 3090 and an RTX 3070 Ti with driver 620.73, where its CUDA build made SDXL pictures in 14 s
instead of 45 to 56 s. It has no CUDA download for Linux besides the container image.

The AI Node unpacks what it needs from that image, so people don't have to install a container engine and NVIDIA's
toolkit for it. If the image's layout changes, installs fall back to Vulkan until `wantedFile` is adjusted.

Rejected: building it ourselves, which needs the CUDA toolkit in our releases; and running only this program in a
container, since Podman 4.9 (Ubuntu 24.04) ignores the request for NVIDIA cards.

## 0122 The connector's tools are a tree

Every session paid for the schema of every tool: 128 tools and about 17,000 tokens in a workspace with all kinds of
channels, most of them for design and pictures. The connector now lists the general, tasks and chat tools, and
`tools_list` gives the others by kind of channel or MCP server. `tool_look` and `tool_use` run them. They are two
tools so a client can still allow looking without asking and ask for changes. The instructions name categories, not
every channel. A tool called directly by its name still works, for clients that remember it.

Rejected: adding a kind's tools to the client's list after it was asked for (`tools/list_changed`), since not every
client fetches its tools again in the middle of a session.

## 0123 Several cards make pictures side by side

`sd-server` runs its jobs one after another, so a second card sat idle while pictures waited. The AI Node now starts
another `sd-server` on a card the model fits on whole, only while the first is busy. The owner can choose instead to
share one job over the cards (the text encoder on the other one) or to use one at a time, and which card comes first,
since the card with the most memory is often the one the desktop runs on.

Rejected: a server on every card from the start, which keeps a model loaded twice for people who make one picture at a
time; and giving each card a fixed role, which leaves a card idle whenever its role isn't asked for.

## 0124 Managers' apps add the built-in plugin of a new channel

The first channel of a built-in type needed Manage plugins, since it also adds the type's plugin to the workspace. Now
anyone with Manage channels can make it, and the app of an online member with Manage plugins adds the plugin. With none
online, the channel waits and says so.

Rejected: letting everyone with Manage channels add built-in plugins. Members on older apps would refuse those changes
and stop syncing, and the rule sees only a plugin's id, so it can't tell MakeWork's package from another with that id.

## 0125 Batches go to the bigger card

A picture alone takes little memory and a batch takes it per picture, so with several cards a batch gets the one with
the most memory, also when the owner has another used first. Single pictures use that other one while they fit.
Separate pictures asked for at once run on both.

Rejected: splitting one batch over the cards, which needs a model on each and gives the pictures one by one anyway.

## 0126 A Coder hears its messages in chat

An agent in a terminal can't be spoken to from a phone. A message with @ to a Coder is kept for its agent, given once
with the next tool's answer. From the member the Coder works for it is also typed into the agent's terminal, and an
agent that ended is continued. Others' messages only wait: typing is what the member themselves would do, and nobody
else gets to steer a program on their computer. They come marked as information, with every line quoted.

An Enter could approve a command the agent asks about. So the text goes in as a paste, not while the screen shows a
question or menu, and Enter is only pressed once the agent's input shows the text. The question then has to be
answered at the terminal: approving from chat was rejected, since a chat message is easy to send by mistake and doesn't
show what is approved.

Rejected: the agent reading the channel, which gives it the same messages again and misses the ones it doesn't look for.

## 0127 Trying things in the editors costs nothing

Resting on an effect, preset, transition or filter shows it on the member's own work, and leaving takes it back. This is a
preview in this app only: nothing is saved or sent before a click. The dice work the same way, with mixes made by hand
rather than random values, since most random values look or sound broken. Pictures of earlier states are kept in memory
with the undo history and go with it.

## 0128 In Flatpak, language servers run on the computer itself, and any can come from a file

Language servers ran in the Flatpak's sandbox, where Go, Shell and C# servers couldn't be installed (`go`, `npm` and
`dotnet` are on the host), servers people had installed weren't found, and clangd saw none of the computer's headers.
They now run on the host like terminals (0092), with the same permission. The app asks before it starts one for a
channel, as before. Python's server stays in the sandbox: it runs on the app's own Node, which the host doesn't have.

A server can also be installed from a file the person downloaded, for when a download fails. The file has to hold that
server for this system before anything in the app's folder changes. Java's server comes only this way, and Go's and
Shell's never do: their projects publish no ready-made file.

Rejected: shipping Go, Node.js and .NET in the Flatpak (hundreds of megabytes, and still not the person's own SDKs), and
running each server in a container (no access to the headers and packages it is meant to read).

## 0129 A browser extension is what its publisher signed

Chromium gives an extension loaded from a folder an id made from that folder, unless its manifest holds the publisher's
key, which the Chrome Web Store leaves out. The app takes the key from the downloaded CRX file and writes it into the
manifest. The key has to give the extension's id and to have signed the file, so the id check still says who made it.
Only CRX version 3 is read, the one the store sends.

## 0130 A role's model can be a workspace's, and is tied to where it was picked

Settings > AI listed only this device's own models for its roles. An empty field meant the workspace's model, which nothing
said, and with "The workspace's only" a pick there was ignored. Now every role lists the models of this device and of all
workspaces, one entry for each source, and the first entry says that the workspace chooses. A pick counts in every workspace
whose allowed sources offer it; elsewhere the workspace's own pick does. "In workspaces" decides only whose servers may be
used, so nothing goes to a person's own server that didn't before.

The source is kept beside the model's name, not in it, so picks made before this keep working. It is a preference: a model
that moved to another node still answers.

Rejected: roles for each workspace (seven fields times the number of workspaces, for a choice most people make once), and
asking another workspace's servers when only they have the picked model (its members share them for that workspace's work).

## 0131 Programs reach every model through the desktop app

OpenCode could use one AI Node's models, not those shared in workspaces, since only the app is a member there. The app now
offers all of them at one address on this computer, off until turned on, with a token that opens nothing else. Requests that
nodes and members pass on can carry tools for this, in the form programs send them; plugins' requests stay as they were. An
older node or member says nothing about tools, so its models are listed and marked instead of failing halfway.

A server this computer reaches itself gets the program's request unchanged and streams its answer. Answers over a workspace
come whole: streaming them needs messages in order over links that can change on the way, and an agent waits for the whole
call anyway.

Rejected: putting workspace servers' addresses in OpenCode's settings (nodes and members have none, and keys would leave the
app), and opening the address to the network (whoever reached it would act as this member).

## 0132 Quick fixes come from a list of sources, and missing code is written by rules

The code view showed errors but no help with them. Language servers were never asked for fixes, clangd and Pyright have
none for a missing function or an interface nobody implemented, and Monaco's TypeScript adapter wrote a fix for another
file into the open one. The light bulb, Ctrl+. and the Problems panel now ask a list of sources (`fixes.ts`): the file's
language server, TypeScript itself in place of that adapter (which decision 0096 still kept), and rules for C, C++ and
Python (`stubs/`), which write the declaration and an empty body from clangd's syntax tree or the text of the call. AI
suggestions can become one more source. The rules read just enough of the text to place code in the file's own style;
what a name means stays the server's answer. New C++ bodies return `{}` so the project still compiles.

A fix is made when it is picked. It is refused when a file isn't the text it was made for, and servers change files only
while a picked fix's command runs, only files of the channel, and never create or delete one. Files that aren't open
change through their live text, so people typing in them lose nothing, and go back with the channel's undo; the open file
has its own undo. The run folder gets the new text at once and the servers hear that it was saved: clangd reads a changed
header only then.

Rejected: letting Monaco apply the edits (it changes only files that are open, and code channels open one), clangd's own
stubs for pure virtual methods (their `static_assert` stops the build), and parsing C++ in the page (clangd has done it).

## 0133 clangd gets a C++ standard library when the computer has none

clangd brings only the compiler's own headers and reads the standard library of a compiler on the computer. Many computers
have none (Linux without g++, Windows without Visual Studio, the Flatpak without access to the host), and there every
`#include <iostream>` was an error. The app now downloads LLVM's C++ library (libc++, 1 MB, packed by conda-forge) with
clangd, or by itself when a C++ file is opened and clangd was there before; a button is left only for when that failed. Where C's headers are missing too, they come from the
Zig project's package, which has them for every system in one file (102 MB, of which 10 to 65 MB are kept). Both are checked
against their published checksums.

Before it starts, clangd itself is asked to check a file with one `#include` (`electron/cHeaders.js`, some 50 ms). A library
on the computer always goes first, since that is what the program is built with: one installed later takes over at the next
start. clangd gets the folders through `CPLUS_INCLUDE_PATH` and `C_INCLUDE_PATH`, which also reach projects with a
`compile_commands.json`, and nothing is written into the project. On Windows it then checks for MinGW, whose headers these
are. It takes clangd 16 or newer: older ones can't read the oldest libc++ conda-forge has.

A C++ file whose project says nothing about compiling is checked as the version its `CMakeLists.txt` names, else C++20
(`code/clangd.ts`), not clangd's C++17. A `compile_commands.json` or `compile_flags.txt` decides alone, and a `.clangd`
file's flags win.

Rejected: libstdc++ (GPL headers of 20 MB, tied to one GCC), shipping the headers in the app (every download would carry
them), a `.clangd` file in the run folder (it would sit among the channel's files), and clangd's `fallbackFlags` for the C++
version (C files get them too, where they are an error). Running a program still takes a compiler on the computer.

## 0134 The code view opens folders and files of this computer in place

Importing made a copy in the channel, and the run folder is a copy of that copy, so git never saw an edit made in the code
view. The desktop app now opens a folder or a file as other editors do and works on the real files. That takes the place of
the Import button; the browser version, which can't open folders, keeps importing.

- What is open is the person's own: remembered per channel on this device, never uploaded, not seen by other members, who
  can open their own copy of the project. Changes are shared through git. The channel's shared files stay as they are and show
  again once everything opened in place is closed. The plugin API and the workspace connector work on shared files only;
  a coding agent reaches an open folder through the channel's terminals.
- Files change on disk when the person saves (Ctrl+S), so a dev server doesn't reload while they type. Unsaved texts are
  kept in the app's data folder. Shared files still save themselves.
- Nothing is written over a file that changed since it was read, unless the person chooses to. Line ends, the byte order mark,
  permissions and links are kept, and a file that isn't UTF-8 opens read only, since saving would damage it.
- The page never names a path of the computer: only the system's picker or a dropped file opens something, and everything after
  that is a path inside the open folder. Links that leave the folder can be read, not written, and `.git` can't be reached.
- Search, language servers, TypeScript, runs and terminals already worked on one folder per channel. The open folder takes
  the run folder's place there, except for `sync`, which deletes and overwrites files and refuses to run while one is open.
  Approvals for commands and language servers name the open folder and are asked for each one.
- The view gets its files through `CodeSource` (`code/source.ts`), once for shared files and once for the disk.

Rejected: writing the channel's files back to the project they were imported from (every member's edits would change one
member's repository, and two sources of truth need merging), saving while typing, and uploading an opened folder.

## 0135 The code view's keys are VS Code's, except where the app has the key
## 0135 A node's status is written when it changes

The explorer took F2, the arrows and Enter, but Delete did nothing, and most of what an editor's file list does was only in
the right-click menu. The keys are now VS Code's defaults (`code/keys.ts`, rebound from the Shortcuts panel like any other).
A node wrote `status.json` every 10 s, which kept a hard drive with its data busy and audible all day. Now it is written
when something in it changed other than the transfers going on, or once an hour, and deleted when the node stops. Its
age no longer says whether the node runs, so `list`, the desktop app and the installer check that its process is there
and that the report is from after the computer started (`electron/nodeStatus.js`). The hourly report limits how long
another program that got the pid of a crashed node can pass for it.

- Keys that change files act on the row that has the keyboard, so the same key keeps its meaning in the text, a name field
  and the terminal. A clicked row has the keyboard and shows it.
- Ctrl+W stays the app's own tab, as in every channel. Ctrl+F4, VS Code's other key for it, closes the open file.
- Delete is one shared shortcut (`deleteKeymap`) for the lists of code, files and docs. It asks first in each of them, also where
  undo brings the thing back: a key is pressed by accident more easily than a menu entry is picked.
- Copies are made of what is saved. Shared files save themselves, so theirs are saved first; a file of this computer is copied as
  it is on disk, since a copy must not save someone's edits for them, and the view says when that leaves edits out.
- A copied path is the full one for a file of this computer, and the path inside the channel for a shared file, whose place
  on disk differs per member.
Rejected: keeping the file in the system's temporary folder, which a service or container can have to itself, so
`list` would not find it.

Left for later: selecting several rows, since the menu, dragging and every action would have to work on many files at once.
Rejected: using the system's clipboard for files. It would paste into other programs, but shared files have no path there.
## 0136 The stored checkpoint stays behind the newest commits

A workspace opens from its stored checkpoint, made at the newest commit when it closed. Members write at the same time,
so about 3% of commits sort before some that were already there (1,090 of 34,883 in a real workspace), and the first of
them after a start came before the only checkpoint. The whole history was replayed in one go, and the checkpoint was
deleted, so the next start replayed it again. In that workspace on a desktop this took 3.1 s and 8.3 s, on a phone
several times as long: chats were slow to open and slower to catch up.

- The stored checkpoint is the newest one at least 256 commits back. The start replays up to 511 commits more, which takes well
  under 0.1 s on a desktop. The same late commit now takes 0.1 s, and only 0.4% of commits land further back.
- After a replay that dropped it, a new one is stored soon, not only when the workspace closes.
- TURN credentials are kept on the device until they run out, asked for while the history loads, and waited for 1.2 s at most
  (it was up to 5 s after loading).

Rejected: storing several checkpoints, each a full copy of the tables.

## 0137 Lightweight mode loads only chat, voice and tasks

Phones read the code of every channel type at start and kept it in memory, though they are mostly used to talk. In
lightweight mode (`core/lightMode.ts`, on by default on phones) the app registers only chat, voice, tasks, the file viewers and
bots, whose looks and commands chat shows. The full list is a chunk of its own (`plugins/builtin/all.ts`), a third of the code
read at start.

- Channels of other types are left out of the channel list and search. A link to one says why it isn't shown and can turn the
  mode off.
- Pictures of theirs embedded in chat still show: stand-ins (`plugins/builtin/lightExports.ts`) fetch a type's drawing
  code when the first one comes into view.
- Their data syncs as before: tables belong to the workspace's data side (`p2p/plugins.ts`, declared plugins), not to
  the views, so every device still checks every change the same way.
- Making a workspace or importing a channel that needs the other plugins registers them for that run.
- Installed plugins with a channel type of their own aren't loaded either; themes and other plugins are.

Rejected: not syncing the other channels' data, since all of a workspace's changes are one signed history.

## 0138 Old history is compacted by itself

A full replay (an update that changes the tables, a lost checkpoint, a new member) takes as long as the workspace is old, and
only grows. Snapshots could be made by hand, but nobody did, and a change that arrived after one from before its cutoff was
refused for good.

- **How much is kept** is a workspace setting (`history.keep`), 10,000 changes by default and at least. Busy workspaces set
  more. Once there are twice as many since the last snapshot, a new one leaves the newest that many as they are, so a replay
  covers about 20,000 changes at most by default.
- **The snapshot is the log's base.** It holds the tables at its cutoff. A device that has the history before the cutoff
  checks the state against it. One that doesn't trusts the signer's permission, by its own tables if it has any. The
  snapshot with the latest cutoff wins, the same one on every device.
- **Late changes wait.** One from before the cutoff that the snapshot doesn't have is kept and listed in the history, but not
  applied, on every device. The next compaction, soon after, reads the archive back to before it, applies it in its place and
  replays from there. This is slow, but only happens when someone was offline across a compaction.
- **The archive is a chain of pieces**, one per snapshot, each with the state it starts from, so a compaction stores only
  what is new. A late change replaces the pieces from its place on.
- **Two snapshots made apart** may each lack something of the other. A device that starts from one gets what it lacks from
  the other's archive, as late changes.
- **Nothing is deleted without a copy.** A device deletes its old changes when the snapshot is a day old and a node holds
  every piece and state. Workspaces without a node keep everything on their members' devices, but still start faster. Nodes
  keep the whole history.
- **A member's device makes the snapshot**, one with "Manage history" that is caught up, connected to others and not in
  lightweight mode. Devices wait a random time first, so usually only one does.
- Older apps would refuse the setting and end with other tables, so the log version is 15: they don't sync with newer ones
  until they update.

In a workspace of 34,916 changes on a desktop, applying them all took 8.8 s. Reading the state and applying the newest 10,000
takes 1.5 s, with the same result. Making the snapshot takes 1.6 s, plus storing it.

A table or column that is renamed later has to be renamed in snapshot states too, not only in old commits (`replayCommit`).

States and plugins change apart from each other, so a state is read by these rules:

- An empty table that this device doesn't have is skipped: a plugin added after the cutoff puts one in the state. Rows of an
  unknown table still make the snapshot unusable here, and the device asks for the full history.
- A checkpoint lists the workspace's plugins (`plugins`), so their tables exist before its rows are read.
- What an account's keys are comes from the members' tables (`publicKeysOf`), never from the log: once old changes are
  deleted, most authors are no longer in it. Lint refuses searches through the whole log (`whole-log`).
- A member sends a state to one joiner at a time. The others wait up to a minute for their turn before they ask for the full
  history, which takes far longer.
- Many signatures are checked with `verifyCommits`, which gives way: in Chromium a long row of checks is one long turn.
- Making, reading and storing a state works in slices (`createSlices`), so the window doesn't freeze. What is stored is a
  copy, since the log drops the contents of its old changes meanwhile.

Rejected: having nodes make the snapshots, since every member checks that its signer may. Keeping fewer than 10,000, since
changes a few hours late would often need the archive. One archive rewritten whole each time, since it only grows.

## 0139 Installers leave out what is already in the interface's build

electron-builder copies every package under `dependencies` into the installers. The interface's packages were there, though
Vite had already built them into `dist`, so Monaco, onnxruntime-web and others shipped twice. Now `dependencies` holds only
what `electron/` loads at run time, the rest is under `devDependencies`, and the one rrweb file the shared browser reads is
named in `build.files`. The AppImage uses electron-builder's newer tools (`toolsets.appimage`), still called beta there, for
zstd compression and a runtime that doesn't need libfuse2. The AppImage went from 237 MB to 146 MB, and reading files from
it takes less than half as long as with gzip.

Rejected: zstd with 1 MB blocks, 14 MB smaller but twice as slow as gzip for reads all over a file. Patches between
versions: the one from 1.2.2 to 1.2.3 would be 3 MB, but each installer needs its own way to apply it, with the full
download to fall back on.

## 0140 A credential belongs to whoever added it, who chooses who gets it

One permission (Store credentials) let a member read, replace and delete every workspace secret, and everyone given it got them
all by themselves: one account taken over was enough to read and erase everything. Now a credential has an owner and access per
member (use, view or manage), role (use or view), bot and node (use), checked by every member (`p2p/credentialRules.ts`), also for the workspace's
owner, who may archive, restore and erase any credential but not read those not shared with them.

- **Access that comes later waits for a manager.** Otherwise anyone who may hand out roles, move a bot or authorize a node could give
  themselves a secret. Access given to someone directly brings the secret at once.
- **Deleting is archiving, replacing keeps the old secret.** Erasing takes an archived credential and its owner or the workspace's.
- **The adder keeps a copy in their account's vault** (`core/credentialBackup.ts`), out of reach of anyone in the workspace.
- **Taking access away can't take back what was read**, so the screen says who may still know a secret until it is replaced.
- **Older credentials keep their old rules until whoever added them opens the app**, which makes them the owner: judging old commits
  by new rules would split members' histories.

A bot's or node's secret is still opened on the computer that runs it, whose user could read it with a changed app; views are noted by the app
that shows them, so a changed one can leave them out.
Rejected: letting the workspace's owner read everything (one account then opens it all), a waiting time before erasing (a commit's time is
its author's to choose), and hiding secrets for good as before (nobody could take one back out).

## 0141 Social accounts: one bot posts, members approve, and by hand is free

A socials channel (`plugins/builtin/socials/`) is synced rows: accounts, posts with a target per account, replies, messages and
numbers. Members never talk to a platform. The channel's Socials-bot does, on the one device that runs it, so a post can't go
out twice from two computers and nobody else gets the sign-in. The bot's `services` permission and `ChannelContext.services` (`core/services.ts`,
`electron/services.js`) are the shared way to outside services, only for MakeWork's own plugins.

- **An approval is a row of its own**, a `final` one: added as oneself and changed by nobody, the workspace's owner included. It holds a
  hash of what goes out, so any later change needs a new one. The bot checks that whoever approved may use the account's credential ("Can use",
  which gives the right to post and not the secret).
- **What may be out is never sent again by itself.** A send that broke off after the last request is "unsure", for a person to look at. The
  bot's device also remembers used approvals, so setting a row back doesn't repeat a post.
- **By hand is an account like any other.** MakeWork opens the site with the text and the member presses Post. X starts this way, since its API costs
  money; Instagram takes pictures only from public addresses, so those stay by hand. A single video goes out by itself when the account is
  connected through its Facebook page, the one sign-in Instagram takes uploads from a computer with. A workspace brings its own app keys for YouTube, X and TikTok.
- **Tokens that replace each other** (X, TikTok) stay on the bot's device. Moving the bot to another one means connecting the account again.
- **Agents write drafts and ask.** A member approves. Private messages are left out, since everyone in the channel would read them.

Rejected: requests from each member's app (everyone would need the secrets), a server of MakeWork's own for sign-ins and scheduling (cost, and all
accounts in one place), and driving the sites through a hidden browser (against their terms, and it breaks).

## 0142 Numbers of social accounts: rows for dashboards, and only what platforms tell

The bot reads each account's own numbers every 3 hours (X once a day, since it charges for each post read) and, for YouTube and Instagram,
the platform's analytics twice a day. They are rows of the channel, so members see them without the sign-in and history outlives the
platform's own (Instagram keeps 90 days).

- **The Metrics page has tables, dashboards have the graphs.** `datasets.ts` gives five sets (accounts now, accounts by day, posts, audience,
  inbox) with ready-made graphs (`DatasetProvider.widgets`). A second kind of graph inside Socials would do the same twice.
- **Posts made elsewhere count too** (`seen` rows), so numbers are of the account and not of what went through MakeWork.
- **A day's numbers are the platform's when it has them,** else the difference to the day before. A number no platform told is empty, never 0.
- **Analytics can fail alone.** A missing right or an API that is off is shown on the Metrics page and the account goes on working.
- **Alerts are chat messages by the bot,** so mentions, phones and unread marks work as they do for members. They name accounts and posts, never
  what strangers wrote. Turning them on tells nothing about what was there before.
- **A thread is one text with dashed lines.** Once its first post is out, a failure is "unsure" and is never started over.
- **Release notes and inbox messages use "Send to..."** (`ShareTarget`): socials take text as a draft, task boards as a task.
  Video, Image and Design send finished files the same way (`ShareItem` "files"), made when sent. The draft keeps that version and
  where it is from (`MadeFrom`), and takes the newest when asked (`FileSource.remake`), never by itself: what was approved is what goes out. The sender doesn't know Socials, so any channel type can take files by accepting them.

## 0143 Cloned documentation is one archive per site, without scripts

Most documentation exists only as web pages. A docs channel can clone it, so everyone there reads it without a connection.

- **One site is one row** (`docs_sites`) and one zip in the channel's content: `site.json` with the page tree, each page as
  HTML and as markdown, and the pictures, fonts and stylesheets once each. A site of 500 pages adds one change to the
  history, syncs as one file, and an update replaces the file.
- **It is read-only.** An update would overwrite edits. A page can be copied into the channel as a normal page.
- **Saved pages run no scripts.** The frame has no `allow-scripts`, its policy allows no scripts and no network, and the
  HTML is made safe when it is cloned and again when it is opened, since any member could have stored the archive. The frame
  keeps the app's origin, so the app can follow clicks on links and remember where a page was scrolled. That is safe only
  while scripts stay off: never add `allow-scripts` to it. Tabs, demos and a site's own search don't work in the copy; the
  Live view shows the real page.
- **Every page also gets markdown.** Search, agents and copying use it, and it is what shows where there is no HTML.
- **Cloning is polite.** At most four pages at a time, slower when a site asks for it, and `robots.txt` holds for every page
  but the one the person gave.
- **The desktop app clones**, since browsers can't read other sites. All apps read the copies.
- The log version stays: a new table of a declared plugin needs none (decision 0049). Workspaces whose copy of the plugin
  is older get the table with its update.

Rejected: a page row per cloned page, since hundreds of pages would fill the history and mix with the channel's own. Only
the live page, since it needs a connection. Keeping scripts in a frame of another origin, since they would run a stranger's
code in the app, and most need their server anyway.

## 0144 Documentation for the code view's AI: picked by hand, read where it is, kept on the device

Small local models know few frameworks, and have little room to be told about one. The code view's Docs panel links Write channels, and
a member ticks the pages and sections that suggestions and coding agents get.

- **Read where it is, never copied.** A tick names a channel, an item and a heading. The text is read when it is needed, so edits count
  at once, and what is deleted is no longer sent.
- **A contract of its own** (`ReferenceSource`), as `FileSource` hands over stored files, not live pages, and `MentionSource` only the
  newest items. Only Write offers it and only the code view uses it so far. Neither knows the other.
- **Sections go by their headings,** not by their place, so editing one part of a page leaves the other ticks valid. Renaming a heading
  loses its tick: the panel marks it instead of guessing which section was meant.
- **The choice stays on the device,** per code channel, like open files. What helps depends on the member's own model, and a table would
  put each tick into everyone's history. So agents see only what is ticked on the computer they run on.
- **The member sets the limit,** in tokens, without a maximum: only they know their model. Until they do, suggestions use the room the
  model's server reports. A passage that doesn't fit is left out whole and marked, as half an explanation misleads.
- **It goes by the AI switch.** With language models off, the button, the panel and the agents' tool are gone, though coding agents
  bring their own model: nothing is handed to an AI that the member can't see and change.
- **Agents fetch, suggestions are given.** A suggestion is one short request, so the passages go in front of the code, where llama.cpp
  can keep what it read. An agent works in a long session: it gets a tool with the list (`code_docs`) and reads what its task needs.
  Unticking can't take back what a session has already read.

Rejected: sending whole pages or channels (the room is gone before the code comes), the model choosing passages by itself (a small one
chooses badly and each choice costs a request; it can come later on top of this), and copying passages into the code channel (they go stale).

## 0145 Characters taken apart with See-through: a Python of its own, installed on request

Rigs need a drawing in layers, with what each part hides painted in. No model for stable-diffusion.cpp does that.

- **Off until installed.** It is a 16 GB download that few members need.
- **uv and a private Python** in the AI Node's folder, not a container: it works without Docker and NVIDIA's container toolkit, as
  the other programs do, and removing it is deleting two folders. The price is that its code runs with the user's rights, so its
  commit, packages and models are fixed, and the models are safetensors, which run no code.
- **A process per picture,** not a server: loading takes seconds of a job of minutes, and the card is free again after it.

Rejected: ComfyUI's version (all of ComfyUI for one job), and passing its PSD file on (the app has no reader for it).

## 0146 Ticked docs stay in the model: read ahead, held while someone works, and what changes comes last

With 4,000 tokens of docs ticked, the first suggestion took 9 seconds on a graphics card at home, and each later one 3 to 5. A model reads its
whole request before it answers. llama.cpp keeps what it read, but only up to the first difference from the request before, and only while the
model is loaded.

- **What changes comes last.** The file used to go along up to the caret and on after it, so each key had everything after the caret read again,
  and in a long file all of it, as its window moved with every key. Now the docs come first, then the parts of the file by how often they
  change, and the part with the caret at the end. The window moves on in steps.
- **Docs have a message of their own.** Models with a sliding window or a recurrent state can't go back to just any place in what they read, but
  llama.cpp keeps where a message begins. They don't go into the system's message: pages of the web can be among them, and a model
  should not take those for instructions.
- **Read ahead.** The docs are known long before a suggestion needs them, so they are read when they are ticked. That costs nothing but time on a
  card at home, and money elsewhere, so it happens only where nobody pays for each request. The open file goes along only once a
  suggestion was asked for in it, as nobody expects a file they only look at to be sent.
- **Held while someone works.** The app asks again before the model would be unloaded, and stops 10 minutes after the last key or click. A
  longer idle time on the AI Node would do the same, but keep the card busy for everyone and all day. Pictures and videos get what the
  card has left meanwhile, as they do for a while after any suggestion.
- **Held docs count once** towards a member's daily limit on a node: it is there for the work a node does. That goes for what the member's
  own request before had. Otherwise a stopped request, which counts nothing, would make the same one free, and a member could find
  out what others asked.
- **It is shown,** since a wait that can be seen coming is a shorter one. "Ready" tells that it is over.

Rejected: the docs' state saved on disk (`--cache-disk`: experimental, hundreds of megabytes for each choice, and readable there), and llama.cpp's
reuse of what comes after a change (`n_cache_reuse`: unticking a passage was fast, but its source ends the server when a model with a
recurrent state is asked for it, and the app can't tell which kind runs).

## 0147 Read channel and category ZIP entries by their recorded sizes
## 0147 Docs the AI finds by itself: words choose for each line, the model only refuses, and the web is off until turned on

Category exports store each channel ZIP unchanged. Files in a channel can also be ZIPs. The streaming exporter
writes sizes after each entry, so a reader scanning for the next ZIP header can mistake a header inside the
payload for the next entry. This can corrupt a channel before import.
Picking docs by hand takes time, and one has to know what is there. The Docs panel's auto mode looks for them in the linked Write channels,
and on the web for those who let it. Decision 0144 left that for later, as small models choose badly.

Read the central directory and slice the input Blob at the recorded offsets. Stored entries stay as slices,
and deflated entries stream through the platform decompressor. This also works for existing exports and avoids
unpacking a whole category and all its attachments in memory.
- **A switch, manual by default.** Nothing changes, and nothing is searched, for those who don't turn it on.
- **The line decides, not the file.** The first version looked a file up by its imports and sent the same 3,000 tokens with every line. For a file
  that includes FLTK those were lists of its colors, and Qwen3-8B wrote `// create a button` no better than without any docs: 25 of 36 places
  right both times. With what fits the line it was 34.
- **Where nothing fits, nothing goes along.** A passage must be named after what the line is about. Words that only come up in a text are
  in too many of them: 199 of FLTK's 882 pages have "line" somewhere, 7 in their title.
- **Little of it, right before the caret.** A model goes most by what is near, and when the topic changes it reads only that part of the request
  again. One passage, about 200 tokens, did as well as three with 700, in half the time (0.6 against 1.1 seconds). So a new topic gets one.
- **What comes up often gets more room, and fades.** Who writes a third button likely wants more of buttons than how to make one. Most of it is
  held by the model already then. On single lines the longer docs came out even (60, 60 and 59 of 68 right for 400, 600 and 800 tokens), so
  they stay short too. The counts stay on this device, for each code channel: they say what someone works on.
- **The member steers it from the code.** A `docs:` comment says what to look for, at the place where it is needed, and others who open the file
  profit too. Ordinary comments count only right above the line, and never go to the web.
- **Words rank, the model refuses.** Finding is done by counting words, which takes milliseconds and is always the same, so each line can have a
  look of its own. The model answers yes or no for each passage of a topic, once, while nobody waits: eight of them take it 2.5 seconds.
  Asked for a list of those that help, Qwen3-8B left out 5 of 10 good passages from real pages; asked about each one it kept 9 and let one of 30
  wrong ones pass. Of 47 topics in two libraries it never refused the best passage. It can't do more than refuse, so a page that gives it
  orders gains nothing.
- **The web has a switch of its own, off by default.** What someone works on shows in what is looked up, even if only names are sent, and what
  search sites find is often about something else. Off holds for all of it: no search, no page read, kept pages stay unused, and `code_docs`
  gives agents only what the linked channels have.
- **Only public names go to the web.** A manifest must list a library as one from the public registry, and code, paths and own modules are
  never sent.
- **The web is kept, channels aren't.** Pages of the web are the same for everyone and slow to get. Write pages are on the device already, a copy
  would go stale, and a bot could read there what it may not see in the channel.
- **Not before a suggestion was asked for in the file,** as for sending the file itself (decision 0146), and never in the way of typing.
- **Agents search with words of their own** in the same places, as far as their bot may read them. They judge what they get, so no second model does.

It doesn't help everywhere. Of 18 lines that use Python's standard library, which the model knows by heart, 16 were right without docs and 13
with them: a passage about nearly the right function leads a small model to that one. The app can't tell which libraries a model knows, so
the docs say to link the others.

Rejected: embeddings (another model to load beside the one that writes code, for pages that good words find), asking the model before each
suggestion (seconds for each line), the model writing the searches (a request more, and nobody sees what is sent before it is), sending docs only
where they have most of the line's words (6 of 13 that helped have less than half), and downloading whole documentation sites (Write saves
those already).

## 0148 clangd decides when a "." becomes "->", and C++ help starts with the signature

After a pointer, `.` gave an empty list and an error. Told that the editor can take it (`editsNearCursor`, a capability of clangd's own), clangd
answers with members whose edits put `->` in the place of the `.`. When all of them do, the `.` was typed after a pointer and is replaced at once
(`code/cppArrow.ts`), as an undo step of its own. A smart pointer has members of its own too, so there the `.` stays and picking a member of what
it points to writes the `->`. Only typed keys do this, never pasted text, undo or what others type. The list and the replacement share one request.

clangd's hover has the signature last, and for `new Window(...)` it tells about the class. The code view turns it around: signature, parameters,
result, documentation, with what `@param` and `@return` say beside what they are about (`code/cppHover.ts`). The constructor comes from the signatures
clangd gives for the end of the call, without copying and those that need more arguments. What isn't recognized stays as clangd wrote it, since
its versions word things differently. Signatures also show while typing a call, for every language server that has them.

Rejected: telling pointers from the text (clangd has parsed it, with its headers), replacing the `.` only when a member is picked (typing the
name out would still be an error), and a setting (after a pointer, a `.` never compiles).

## 0149 Programs in terminals leave the app a processor core, and stay in the processes they have

MakeWork stuttered while a development build ran in its terminal. Terminal programs were already processes of their own (in the Flatpak outside
the app altogether), so moving them would have changed nothing. Measured instead:

- The page looked for picture paths on the terminal's screen up to three times a second while output came, and read a line that wraps over many
  rows once for each of them: up to 60% of a core, with stalls of up to 250 ms. Rows that read as one line are now read together, and at most
  eight rows up and down (`pathsOnScreen` in `code/terminalPaths.ts`).
- The main process cut its copy of the last 256 KB with every piece of output. It keeps a list of pieces now, and sends what comes within 8 ms
  to the page together.
- Programs that fill every core make each frame wait for one. Terminals start on all cores but one (`electron/spareCore.js`, through `taskset`),
  which cut the page's waiting to about a third. The app's own build took 3% longer, its tests no longer. A setting of the Code plugin turns it off.

Rejected: a lower priority on Linux (`nice` only counts within a control group, and the Flatpak's terminal programs are in another one than its
windows, so it barely helped), changing the weights of those groups (the desktop's to manage), and a process for terminals of its own (the main
process spends little on them now). Windows has no `taskset`, but there a lower priority counts for the whole system, so programs get that.

## 0150 Other programs open their files in the code editor with a command line, in a window with a workspace of its own

Game engines and other tools hand their files to an external editor: a program and its arguments. `makework --code` takes the arguments VS Code
does (a folder, files, `--goto file:line:column`), so anything with such a setting can use it, and `--zero-based` for Godot's C# setting, which
counts from 0. A second start hands its arguments to the running app and ends, so a file opens in under a second.

The files open in a window with Code and Write beside each other, one window per folder, without the main window. Any folder or file does, with or
without `--code`: Godot passes only `{file}` until someone changes it, and whoever opens a file wants to see that file. A channel that the main
window or a pop-out shows moves to the editor, because open twice it would have two unsaved texts. Channels need a workspace, so
a folder that isn't connected gets one that only this device has: no invite, no network, listed nowhere else. It is kept when the window closes,
since pages may be in it. The window goes back to the workspace it was last connected to, or else to a channel that has the folder open. It never
makes channels in a shared workspace by itself: that is what *Connect to a workspace* is for, which can bring the pages along.

For GDScript, Godot is the language server. The app connects to its port on this computer (6005, a setting), starts nothing, and leaves again
before naming a file when Godot has another project open.

Rejected: an HTTP API for opening files (every web page and program could reach it, and programs with an editor setting run a command anyway), an
extension for each engine (a command works with all of them), a throwaway workspace deleted on closing (it would take the pages with it),
Godot's messages to C# editors, which start and stop the game (its own protocol, for one language of one engine), and hiding and showing an open
window to get it in front on KDE's Wayland (it comes back in the middle of the screen in use, wherever it was; a window rule brings it forward in place).

## 0151 A library is linked with one path, and the app finds what each language's tools need of it

Libraries built somewhere else took work in every project: clangd found their headers only through a `compile_commands.json` or `.clangd`, CMake
through a hint, and Python, C# and Java each have a way of their own. One path isn't enough for any of them. OpenCV as it lies after a build has its
headers in 19 folders, one of them written by the build, CMake finds it in its build folder but not in the folder around that, and its Python
package is in another folder again. The person now gives one path in a list beside the language's server, and `electron/libraryFinders.js` finds the
rest. It is looked for again at every start, so a library built anew is right without linking it again.

The list belongs to the computer, not to a channel or the workspace: the paths are only right here. Each language's tools are told in a way that also
reaches projects with settings of their own, and nothing is written into a project (`electron/codeLibraries.js`). New terminals and Runs of code
channels get the same, so what the editor finds the build finds. Workspace consoles don't.

- C and C++: the folders the library's own CMake and pkg-config files name, else its `include` folders, else the folder itself. They go into
  `CPLUS_INCLUDE_PATH` and `C_INCLUDE_PATH`, as the standard library's do (0133), `CMAKE_PREFIX_PATH` and `PKG_CONFIG_PATH`. Rust's and Go's servers
  get the same, since packages of theirs build C code.
- Python: an environment's `site-packages`, else the nearest folder with a package or a module compiled for Python. They go into `PYTHONPATH` and
  Pyright's `extraPaths`, which works without a Python on the computer.
- C#: the folders with `.dll` files, the last built first, and those with `.nupkg` files. They go into a file that MSBuild reads before its own
  (`CustomBeforeMicrosoftCommonTargets`) and into `RestoreAdditionalProjectSources`.
- Java: the folders with `.jar` files. They go into `CLASSPATH` and the server's `java.project.referencedLibraries`.

What that means in use:

- CMake takes folders in `CPLUS_INCLUDE_PATH` for the compiler's own and leaves them out of the build files it writes. A build folder made in the app's
  terminal has to be configured again to build outside it.
- `LIBRARY_PATH` isn't set, since CMake would leave those folders out of the program's search path too, and it wouldn't start. A plain `c++ main.cpp`
  therefore finds headers but links nothing by itself.
- A pkg-config file in a build folder can name the place the library would be installed to. It counts only when the library's headers are there.
- A C# project names a library without its path (`<Reference Include="Foo" />`) and the app supplies the place: which ones it uses is the project's to
  say. Such a project builds in the app's terminals; elsewhere it needs a `HintPath`. Loose `.cs` files have no project and get every linked library.
  MSBuild's own variable for this, `ReferencePath`, does nothing in projects of the current style. A project's SDK (`Godot.NET.Sdk`) isn't looked for
  in linked packages.
- `PYTHONPATH` goes before what is installed, also before a project's own `.venv`. A linked environment puts all its packages first in every Python
  channel, and compiled ones need the Python version they were made for.
- Java's server keeps its project between starts and goes through the libraries again only when the setting changes. It is sent right after the start
  and never equals the server's own default, so a library that was removed goes too. Maven and Gradle projects name their libraries themselves.
- Code in a linked library can run when something is built or started (CMake's files, Python's modules), so a typed path is confirmed in a dialog of
  the main process, which script in the page can't answer.
- The C++ standard library is in the same list. The app's copy stays away once removed; before, it came back with the next C++ file.

Rejected: a list per channel (the same library again for every project; two versions side by side are rare), writing a `.clangd`, `pyrightconfig.json`
or `Directory.Build.props` (it would sit among the project's files, and the paths are this computer's), asking CMake for the folders (it runs the
library's scripts just to list it, and not every library has any), adding `-l` flags to Run (which of a library's files a program needs is the
program's to say), and lists for Rust crates, Go modules and JavaScript packages (`Cargo.toml`, `go.mod` and `npm install` take a path in one line,
which the editor follows).

## 0152 The workspace connector stays up without a Coder

Agents started before a Coding agent bot ran found no server at all, and had to be reconnected by hand once it did. The
server now runs while the workspace is open, for workspaces with a Coding agent bot or whose console was opened. Without
a Coder it offers only `coder_request`, which reads and changes nothing in the workspace. The alternative, letting agents
work as the member until a Coder runs, would skip the permissions a Coder has.

## 0153 PDFs are drawn by pdf.js inside the app

Files that end in .pdf open in a viewer of our own (`viewers/PdfViewer.tsx`) on Mozilla's pdf.js, which is bundled and
fetched when the first PDF opens. It looks the same on desktop, in the browser and on Android, and a file from another
member runs no scripts.

- Only the pages near the view are drawn, so long documents stay light.
- Its character maps, fonts and decoders are bundled too: nothing is asked from a server.

Rejected: Chromium's own PDF viewer, an extension page Electron shows only in frames of its own and Android's web view
doesn't have.

## 0154 How far a chat was read is kept per device

`core/readPlaces.ts` keeps the newest message seen in each chat opened on this device. From it come the "New messages"
line and the unread marks of what arrived while the app was closed.

- A chat never opened here gets no marks, so joining a workspace doesn't light up every channel.
- Writing in a chat, from any device, counts as having read it up to there.
- Mentions count as before; missed messages make no sound.

Rejected: keeping it in the workspace, which would sign and store a change for every chat a member opens and tell the
others what they read.

## 0155 A workspace's terminals may start without asking

An approval dialog stops agents that work while nobody is at the computer: each sub agent has a command of its own, so
remembering one doesn't help the next. The workspace console therefore has a dropdown: ask, allow until the app closes,
or always allow.

- It is per workspace and per device, since it is this computer that runs the commands.
- The main process keeps it, and allowing more asks in its own dialog, so neither script in the page nor an agent's tools can turn it on.
- It covers terminals, their commands, sub agents and folders agents link to a version control channel. Its dialog says that a
  link can share a repository's history. Programs of other kinds still ask.

Rejected: one switch for the whole app, which would trust workspaces joined later.

## 0152 C#'s server uses the computer's .NET SDK

csharp-ls is a .NET program and reads projects with the SDK's own build tools, so it does nothing without one. The app looks for `dotnet` as a
terminal does, also where Microsoft's install scripts put it, and gives the server the newest SDK it lists. Checking and building then use the
same .NET, and projects with an SDK of their own (`Godot.NET.Sdk`) find the packages they were restored with. Without an SDK the server is tried
all the same, and when it stops the message says what to install.

Rejected: shipping the SDK or downloading it with the server (230 to 290 MB to download and about 550 MB on disk, more than the app itself, and
beside the one that C# projects are built with anyway), and a setting for which .NET to use (`PATH` already says it, for terminals too).
