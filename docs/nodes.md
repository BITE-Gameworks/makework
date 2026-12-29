# MakeWork node

A node is a computer that stays on and hosts serverless workspaces: an admin adds it to a workspace, and it joins the
workspace's room as part of it (no invite), keeps its signed history and its share of the files, which it serves to
members (the closest node that keeps a file first). Members connect to the nodes rather than to each other, so a
workspace with nodes grows with the number of nodes, not of members (see `architecture.md`).
It can also show an invite page per workspace. Code in `app/src/node/`, shared protocol in `app/src/p2p/nodes.ts`, adding a
node in `app/src/p2p/pair.ts`.

AI Nodes are another program. Workspace settings > Nodes lists them too, with an AI badge (`ai.md`).

## Install

Get the node for the machine from https://makework.dev/download: `makework-node-linux-x64.tar.gz` (x86_64) or
`makework-node-linux-arm64.tar.gz` (aarch64, like a Raspberry Pi 4 or 5). It runs on Linux with systemd and glibc 2.28
or newer (Debian 10, Ubuntu 20.04, RHEL 8 and newer) and has everything inside, Node.js too: nothing is downloaded
while installing.

```sh
tar -xzf makework-node-linux-x64.tar.gz
sudo makework-node/install.sh --url https://mw.example.com
```

`install.sh` installs it as the systemd service `makework-node`: it runs in the background, starts with the computer,
and is restarted if it stops. The script prints the node's code and the ports to open. Opened from a file manager on a
desktop (no terminal, `DISPLAY` or `WAYLAND_DISPLAY` set, no `--yes`), it runs again in a terminal window (the first
of `xdg-terminal-exec`, `x-terminal-emulator` and common terminals found), asks for the sudo password there, and keeps
the window open until Enter so the code or an error stays readable. What it sets up:

- `/opt/makework-node` the program, replaced by each install
- `/var/lib/makework-node` the data folder (see Data folder), owned by the system user `makework` it creates, which
  runs the node
- `/etc/makework-node/options` the start options (`MAKEWORK_NODE_OPTIONS="--url ... --rtc-ports 40000-40100"`, see
  Commands), used at every start. Options given to `install.sh` replace them; without any they stay. A first install
  without `--rtc-ports` gets `40000-40100`, so the ports to open are a few. After editing it, `sudo systemctl restart
  makework-node`.
- `/usr/local/bin/makework-node`, which runs the commands below as `makework` on that data: `makework-node list`,
  `makework-node code`
- `/etc/systemd/system/makework-node.service`, a hardened unit (`ProtectSystem=strict`, writes only to its data). A
  unit of your own by that name is kept as `makework-node.service.bak`.

A node run by hand before keeps its code and workspaces: when the data folder is new and the user running `sudo` (or a
`makework` user) has a `~/.makework-node`, the installer moves it over (asking first unless `--yes`) and leaves the old
folder as `~/.makework-node.moved`. It refuses while that node is still running.

To update, run `install.sh` from a newer download: the options and the data stay. `sudo ./install.sh --uninstall`
removes the service and the program and keeps the data; `--uninstall --purge` deletes the data and the user too. The
log is `journalctl -u makework-node`. `./makework-node start` in the unpacked folder runs the node in the terminal
instead, with its data in `~/.makework-node`.

`--data-dir /mnt/disk/makework-node` keeps the data in that folder, on another drive say (not in a home, which the
service can't reach), and moves what the node has there. It is remembered for updates. The service waits for that
drive (`RequiresMountsFor`) and stops with it, and an update without the drive is refused, so the node never starts
over as a new one.

### From the desktop app

**Run a node on this computer** (Workspace settings > Nodes > Add a node) needs no download: the app runs the same
program on its own Node.js (Electron as Node, `electron/nodeHost.js`), from `dist-node-app/` beside its archive, and
adds it to the workspace with the code it prints. It runs while the app runs, hidden in the tray too, and again at the
app's next start. Its data is the same `~/.makework-node` a node run by hand uses; when one runs there already, the app
starts none. Calls use ports 40000 to 40100, and their worker comes with the app (`call-worker/` in its resources);
without a worker that runs, calls stay between members.

**Keep it on** there, and for the AI Node in Settings > AI, picks the drive the node's data is on: the home folder, a
connected drive (with its free space), or a picked folder. Changing it stops the node, moves the data and starts it
again; a node's data that is at the new place already is used as it is, and the old one stays. The app remembers the
choice in `node-folders.json` in its own data, and marks the folder with `.makework-node-folder`
(`electron/nodeFolders.js`). While the marker can't be read, the drive counts as not connected: the settings say so,
nothing is written to the empty mount point, and the node starts when the drive is back. A workspace node whose drive
goes away stops. An AI Node keeps running, stops its models and downloads and answers that its drive isn't connected
(503), so other sources take over.

**Other systems** (Windows): `makework-node.tar.gz` needs Node.js 22 or newer and npm, and fetches its packages
and the call worker when installed:

```sh
tar -xzf makework-node.tar.gz
cd makework-node
npm install --omit=dev        # maxmind (GeoIP reader) and mediasoup (calls)
node makework-node.mjs start --url https://mw.example.com --port 8080
```

To update it, unpack a newer download over that folder, run the install again and restart the node.

## Building it

With the source: `npm run build:node` in `app/` writes `dist-node/makework-node.mjs` and `dist-node/package.json`, the
files of `makework-node.tar.gz`. During development, `npm run node -- <command>` builds and runs it.
`dist-node/vendor/node-domexception` is the app's stand-in for a
deprecated package under mediasoup (`app/vendor/node-domexception/README.md`), so the install prints no deprecation
warning. WebRTC (werift, in JavaScript) is bundled, with its ICE consent waits made longer (`app/vite.werift.ts`, ADR
0040): a busy link otherwise had the node drop every member about 30 s into a long upload.

`npm run pack:node -- --arch x64 --worker <file>` then makes `dist-node-pack/makework-node-linux-x64.tar.gz`
(`app/scripts/pack-node.mjs`, decision 0043):

- the build, with `maxmind` and `mediasoup` installed at the versions in `app/package-lock.json` (no install scripts)
- mediasoup's call worker, built by `app/scripts/mediasoup-worker.sh <arch> <file>` from that mediasoup in a
  manylinux_2_28 container (podman or docker), so it needs only glibc 2.28. The script checks that and that the worker
  runs. It builds for the machine's own processor. Without `--worker` the pack takes mediasoup's own prebuilt
  (glibc 2.38), for a try on this machine.
- Node.js (the newest release of `runtimeMajor` in `pack-node.mjs`, checked against nodejs.org's SHA-256 sums), only
  `bin/node` and its license, in `runtime/`
- `app/resources/node/`: the `makework-node` launcher, `install.sh` and the download's README

`.github/workflows/release.yml` does this for x64 and arm64, then runs the archive in AlmaLinux 8, Debian 12 and
Ubuntu 22.04 containers.

## Commands

| Command | |
|---|---|
| `start [--port 8080] [--url URL] [--address IP] [--geoip country\|off] [--senders 32] [--receivers 8] [--cache-gb 2] [--heal-after 15] [--rtc-port 40000] [--rtc-ports 20000-49999]` | Runs the node and prints its code. Options are saved in `node.json`. |
| `code [--new]` | Prints the node's code; `--new` makes another and the old one stops working. |
| `unhost <workspace>` | Stops hosting it and deletes the node's copy of its history. |
| `list` | Hosted workspaces, who added the node, and what the running node last reported. |
| `ai list` | The model sources the node offers. |
| `ai add <name> --kind openai\|anthropic [--url URL] [--key KEY \| --key-env VAR]` | Offers a source's models to members with "Use nodes' AI" in every hosted workspace: an OpenAI-compatible server (llama.cpp, Ollama, OpenAI...) or Claude. The key stays in `node.json`. A running node picks the change up within seconds. |
| `ai remove <name>` | Stops offering a source. |

**Adding the node to a workspace.** In the app, someone with "Manage nodes" (by default the owner and administrators)
opens Workspace settings > Nodes > Add a node and pastes the node's code (`mwn1.<node id>.<pair secret>`), optionally
with an invite page path. The app finds the node in a room only that code opens (signaling through the Nostr relays,
then WebRTC, like a workspace: no open port needed), checks the node's key against the code, adds the node's row
already authorized, and sends it the workspace's id and room secret, sealed to the node's key. The node saves it in
`node.json` and starts hosting it. It needs no invite: every member counts a node a member added as part of the
workspace, and it gets the next room secret after a kick or ban like a member. It adds its address to that row once it
has caught up with the workspace's data; if it added a row of its own meanwhile, it keeps the member's. Removing it in Workspace settings > Nodes
shuts it out; `unhost` deletes its copy. Anyone with the code can make the node host their workspace, so keep it to
yourself (`code --new` replaces it). `host <invite>` and `link` from before 2026-10-16 are gone.

**Invite pages.** A node shows a page per workspace at `<url>/<path>`, the path set on the node in Workspace settings >
Nodes. It shows the newest open invite created with "Show on the nodes' invite pages" (that invite's token is kept
readable in the workspace, as it is public anyway), or says no invite is open. Nodes never make invites.

`--senders` is the most members that get files from it at once, per hosted workspace; the number adapts below it (4 at
first, more while every chunk is confirmed quickly, half when one is slow). Others hear "busy" and try another node or
member, then again later. Each holds one 4 MiB chunk in memory and they share the upload.

`--receivers` is the most members whose new uploads it takes at once, for all hosted workspaces together. Each
uploader's files come one after the other, different uploaders' files at the same time; with more uploaders than
that, they take turns file by file. `list` shows how many are being taken and how many wait.

**Files across nodes.** Each file is kept by `copies` nodes (Workspace settings > Nodes, default 1), picked the same way
by every node and member from the workspace's data (rendezvous hashing, `app/src/p2p/placement.ts`). Nodes tell each other
which files they have; a node asked for a file it doesn't keep fetches it from one that does (into its cache) and
serves it. `--cache-gb` is room for those: the oldest cached files go past it. A node not reached for `--heal-after`
minutes counts as gone and the others copy its files, so each file has its copies again; when it comes back, the extra
copies become cache.

**Big files in pieces.** Files of 20 GB and more ("Split big files into pieces" in Workspace settings > Nodes, `stripe_mb`;
20 GB is the default and the least, a workspace can choose more) are kept in 4 MiB pieces, each placed like a file, so they
spread over all nodes (RAID 10). With "parity per N pieces" each piece is kept once plus one parity piece per N (RAID
4/5): less disk, and a piece whose node is gone is rebuilt from the rest of its group. No node holds such a file whole:
nodes take their pieces from each other or as byte ranges from the uploader, check each against the file's piece list
(made by the uploader's app), and serve members piece by piece. `MAKEWORK_TEST_MIN_STRIPE_MB` lowers the 20 GB for
tests only.

**Announcing and pacing.** This build announces itself on the Nostr relays every 4 s (Trystero's default is a
minute): members wait in a workspace's room until they hear a node, so joining takes seconds. It sets up at most 8
connections per room at once; members joining in a burst wait for their next announce (a few seconds each).

**More than 3 nodes.** The nodes of a workspace form groups of up to 3, neighbours by place, and each member connects only
to its nearest group; the nodes connect to each other and pass messages between groups. Members joining for the
first time find the first group's nodes.

**Calls through a node.** A call of `sfu_min_members` members (Workspace settings > Nodes, default 5) stops being sent
member-to-member: one node of the call's group forwards it (a mediasoup router, ADR 0005), so a call with many people
costs each member one connection instead of a dozen. The node is the call's arbiter — it decides whether it serves,
who may join, and what they may send — so every member agrees on the mode; a call that loses its node falls back to
the mesh. A node that only answers pings late (busy relaying for many members joining at once) keeps its call members
while their media through it works; they leave it once it left, a transport failed, or it is silent and their media
stopped too. A join the node doesn't answer within 8 s is followed by a leave, so a late yes doesn't keep a place
taken. The node sees the media of the calls it serves (it forwards it), unlike a mesh call, where members send to
each other. Every member's media comes in on one port, `--rtc-port` (UDP and TCP; default the first port of
`--rtc-ports`, else 40000), announced as the node's public address (`--address`): open it in the firewall, and on a
node at home forward it on the router (UDP and TCP, to the node's machine). Behind a router the node also offers its
LAN address, so members on its own network reach it directly (a router rarely lets them in through its public
address). The log says `Call media on port N` at start; `[sfu] call C: user U send ICE connected` when a member's media
arrives, and `got no media in 20 s` when a member started using a transport (its first send or receive) and nothing
arrived (the port isn't reached). Each call's line (looked at every 5 s, logged when it changed) says what goes through the node:
`[sfu] call C: 3 members here; user 11 sends screen (to 1), mic (to 1); user 22 receives 2; user 33 recv not
connected` (the counts are members receiving through this node: user 33 still gets the call over the mesh; above 12 members the line gives totals and names only the
members not connected), and `[sfu] call C: closed` when it ends. A member whose media never connects
stays on the mesh call meanwhile, so nobody loses the call, and asks that node again after 1 minute, then 2, 4, up
to 15. `sfu_calls`, `sfu_min_members`,
`sfu_capacity` and `sfu_forced` (always, however small the call) are in Workspace settings > Nodes. `sfu_capacity` is
the number of a call's members one node takes before members go elsewhere: the next members go to the next node, a
member who reaches no node with room is taken past it, and the nodes serving the call
link to each other (ADR 0007), so it stays one call. Media between those nodes goes over UDP in the `--rtc-ports`
range (default 10000-59999; only these links use it), encrypted (SRTP), to the address each announces, so a node needs
`--address` (or a STUN answer) for that. Two nodes behind the same router (the same public address) link over their
LAN addresses instead, so that range must be open on each machine's firewall for the other one. A node at home starts with `--rtc-ports 40000-40100` and forwards UDP and TCP
40000 (members) and UDP 40001-40100 (links), plus TCP 8080 (`--port`) for its invite pages unless a web server in front
of it serves `--url`; syncing and files need no open port. Workspace settings > Nodes > "How to set up a node?" lists the
same. Without a public address the node serves no call at all (members couldn't reach it). One mediasoup worker
process serves the calls of every workspace the node hosts, and a new one starts if it dies. `--rtc-ports` takes a range
of whole ports (1 to 65535, one port allowed);
a range saved by an older version that isn't one stops the node at start with a note.

`--data DIR` (or `MAKEWORK_NODE_DATA`) picks the data folder, default `~/.makework-node` (`/var/lib/makework-node`
when installed with `install.sh`, or its `--data-dir`). `<workspace>` is a workspace id
or the start of one. Adding the node and `unhost` edit `node.json`; a running node picks the change up.

## Data folder

- `node.json` settings, the pair secret (half of the node's code), hosted workspaces (with their room secrets) and AI
  sources with their keys: keep the folder private
- `ai-usage.json` tokens each member used of the node's AI today, per workspace, against its daily limit
- `key.json` the node's key (its identity in every workspace; mode 600)
- `servers/<id>/commits.jsonl` each workspace's signed history
- `content/<hash>`, `parts/<hash>.part` files and unfinished downloads, shared between workspaces: the files this node
  keeps and its cache. `pieces/<hash>/<n>` (and `p<g>` parity) the pieces of big files it keeps. Once an hour,
  content and pieces no hosted workspace needs any more are deleted, and the oldest cached files past `--cache-gb`.
  Images inside tasks and their comments are here too, though no channel lists them: for as long as the task is open
  or archived, and for 30 days after it is deleted, so it can be restored with them. Deleting a task together with its
  images removes them here within a minute, unless something else uses them (decision 0097)
- `geoip/dbip-country-lite.mmdb` DB-IP's free country database (CC BY 4.0), downloaded monthly (4 MB, 8 MB on disk
  and in memory, read only once a member shares their location); members are shown at a point for their country
  (`app/src/node/countryPlaces.ts`, made by `app/scripts/country-places.mjs`). `--geoip off` skips it.
- `status.json` for `list`, there while the node runs and looked at every 10 s but only written when something in it
  changed (or an hour passed), so a hard drive can rest (decision 0135): per workspace the files kept here, still to fetch, cached, with fewer
  copies than asked, the pieces held, and files kept in pieces that are here whole (should be 0); the catch-up queue

## Behind HTTPS

The web server is plain HTTP; put a reverse proxy in front, for example Caddy:

```
mw.example.com {
  reverse_proxy localhost:8080
}
```

## Network

WebRTC connections need UDP. A node behind NAT works like any member, but a public address (or forwarded UDP) makes
it reachable for everyone. Nodes don't use the TURN server. The public address is found once at start through STUN
(Cloudflare, Google) unless `--address` is given; it and the city it is in are shown to the workspace's admins.

The log says when the node is in trouble, and only then: `[health] event loop late: p99 … ms, max … ms in the last
10 s` when the node is too busy to answer in time (every member waits then), and `[net] [<workspace>] member <user>
(<peer>): connection failed` (or `disconnected`) when WebRTC gives up on a connection. A failed one is a peer that
didn't answer the node's consent checks for 30 s; it joins again on the next announce.
