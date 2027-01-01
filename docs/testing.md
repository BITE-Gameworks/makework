# Testing

## Unit tests (`app/tests/`)

`npm test` runs vitest in a plain node process (`vite.config.ts`): no DOM, no `localStorage`, no `indexedDB`. Tests
mirror `src/` (`tests/core/sidebar.test.ts` tests `src/core/sidebar.ts`); new tests go there, never next to the code.
`tsconfig.json` includes `tests`, so `npm run typecheck` covers them. Tests are never part of a build.

The workers run in process too: `tests/core/userServer.test.ts` and `tests/p2p/turnWorker.test.ts` drive
`user-server/worker.js` and `turn-worker/worker.js` on an in-memory copy of the user server's database (`tests/d1.ts`,
every migration on `node:sqlite`), with mail and GitHub caught by a stubbed `fetch`.

### Serverless code in node

- Seed rows directly: `const backend = new MockBackend({ userId }); backend.load(files);` then
  `backend.data("files").insert("files_entries", { ... })`. Missing columns become `null` and an unknown column throws.
  Call `insert` as a method: an extracted `const insert = store.insert` is unbound. Read the table's columns in
  `system/<plugin>.ts` first.
- A module that takes a `WorkspaceSync` can get a room-less fake when the test never syncs:
  `{ room: null, onPeers: () => () => {} } as unknown as WorkspaceSync`.
- `core/content.ts` stores don't exist in node: mock `deleteContent` and `hasContent` with `vi.hoisted` and `vi.mock`,
  and close instances in `afterEach` so their timers never reach IndexedDB.
- The fake network (`tests/p2p/fakeNetwork.ts`) delivers at once, but `Mesh` sends through a per-peer outbox: await
  `vi.advanceTimersByTimeAsync(...)` after a change before reading routes.
- Busy links on the fake network: `fill`/`drain` hold every send to a peer until the buffer drains; `throttle(from, to,
  everyMs)` sends one message every `everyMs`, in the order `send` was called (a congested data channel: what waits in
  Mesh's outbox comes after what is in flight). Requests honor `timeoutMs` and reject with `kind: "timeout"`, like
  Trystero.
- Hosting tests share `tests/node/hosting.ts`. Run the groups together with
  `npx vitest run --maxWorkers=3 tests/node/host` so their real timers can overlap.
- Node health and partial outage: `tests/node/hostHealth.test.ts` ("node health and partial outage") covers uploads while
  members join, an uploader that drops and comes back, a node that answers late, and the node's event-loop delay while
  a folder is posted (it logs `[health]`). `tests/vendor/trysteroCore.test.ts` ("a node's link under load") does an
  upload, a relayed burst and joins over real WebRTC and logs `[load]`: no peer may leave or be kicked.
- A node under a long upload: `tests/vendor/weriftLoad.test.ts` uploads to a node over real werift for 45 s, past ICE
  consent's 30 s, with two idle members pinging it, and shapes one link per case (none, the uploader's uplink, the
  node's downlink or uplink, by wrapping the sockets' `send`). It logs `[werift-load]` and fails when anyone leaves.
  About a minute per case, so it runs only when asked: `MW_LOAD=all` (or case names, `MW_LOAD=cpu,node-downlink`).
- Tests load werift through `app/vite.werift.ts`, like the node build (`server.deps.inline` in `vite.config.ts`), so
  they run what nodes run. Real Trystero peers over werift for a test: `tests/vendor/realPeers.ts`.
- Trystero keeps the first action of a name; a second `makeAction` with the same name gets the first one back. One
  owner per channel.
- `fakeNetwork.ts` replaces Trystero, so races inside Trystero never show there. `tests/vendor/trysteroCore.test.ts`
  runs the real (patched) core over werift instead.
- A stub of a third-party system (mediasoup, RTCPeerConnection, Trystero) must reject what the real one rejects, or a
  test passes against a lie. Encode the contract in the stub's types (`tests/node/sfu.test.ts`).

## The app, used by a person (`npm run test:e2e`)

Unit tests call the code; both critical bugs of 1.3.0 passed all of them. `app/scripts/e2e/` runs the built app in a
throwaway profile without a network, and works in it with real mouse and key events: `run.mjs` makes a workspace with a
channel of each kind in `parts.mjs`, quits, opens the app again and checks that everything is there and can still be
changed. It fails on any error or warning in the console and when the window freezes (`--freeze=<ms>`).

- `npm run test:e2e -- --from=v1.3.0` makes the workspace with that release and opens it with this build. Run it before
  every release: people's data always comes from an older version. CI does it with the newest tag.
- It opens a window; `xvfb-run -a` gives it a virtual screen. `--only=board,table` runs those parts, `--no-build` uses
  the `dist/` there is, `--shots=<folder>` keeps a picture of each step.
- `app.mjs` only points at what is on the screen and not covered. Never add `element.click()` or calls into the app's
  code: a test that a person couldn't do passes on an app nobody can use.
- A new kind of channel gets a part. So does a bug that a person could have found by using the app.

## Mesh test (`mesh-test/`)

Many app instances and nodes in containers, driven over the Chrome DevTools Protocol, on simulated networks. It checks
joins, sync, files, calls and load at sizes unit tests can't. Scenarios, setup and reports: `mesh-test/README.md`.
Headless instances must run with `--mute-audio` (Chromium's fake microphone beeps on the speakers).

## Performance reports (`npm run test:perf`)

`app/scripts/perf/measure.mjs` builds the app, runs it in a throwaway profile (offline, the Explore workspace) and
measures start time, opening channels, RAM by process, VRAM, idle CPU shown and in the tray, and the JavaScript heap
over rounds through every channel. RAM and CPU come from `/proc` (Linux), VRAM from `nvidia-smi` when there is one;
elsewhere those stay empty. It takes about four minutes and opens a window: keep it in front, since a window the
system doesn't draw gets no frames (the report then says `drawn: false` and leaves the shown-window numbers out).
`npm test` doesn't run it; `tests/scripts/perfReport.test.ts` covers the report files.

Reports go to `app/perf/`, one per commit (`<commit>.json`, measured again it is replaced). A commit with a version tag
is labelled with that version; any other is labelled by its commit, its `version` being the newest release and the
commit (`1.1.3+07b6053`; Dev's `package.json` keeps an older number). A run with uncommitted changes writes `dev.json`.
Numbers depend on the computer and screen (`machine` in each report), so compare runs from one machine.

Every run also rewrites, from all reports there:

- `history.json`: a row per report, oldest commit first and `dev` last: `label`, `tag`, `commit`, `version`, `date`,
  `drawn`, every metric, and `<metric>Change`, the percent change from the row before.
- `latest.json`: the newest report as rows of `metric`, `label`, `value`, `previous`, `previousLabel` and `change`.

The metrics, lower being better for all: `startupMs`, `channelSwitchMs`, `ramStartMB`, `ramWorkspaceMB`,
`ramHiddenMB`, `mainMB`, `rendererMB`, `gpuProcessMB`, `vramMB`, `cpuVisiblePct`, `cpuHiddenPct`, `heapMB`,
`heapGrowthKBPerRound` (noisy over five rounds; a steady rise over many runs is what matters) and `detachedViews`
(channel views left in memory, should be 0).

### In a dashboard channel

Commit and push the reports, then add a "Live JSON" source to a dashboard channel with the file's raw address, such as
`https://raw.githubusercontent.com/BITE-Gameworks/makework/Dev/app/perf/history.json` (or `latest.json`). Useful
widgets on the history source: a Line view grouped by `label` with the measure "Values" and value `ramWorkspaceMB`
(or the RAM metrics as series); a Table of `label`, `version` and the `...Change` columns. On `latest.json`: a Table of
`label`, `value`, `previous` and `change`, or Number views filtered to one `metric`.

## The code view next to VS Code (`npm run compare:code`)

`app/scripts/code-compare/` opens small projects (`projects/<language>/`: TypeScript, JavaScript, Python, Rust, Go,
C, C++, Java, C#, shell, and JSON, CSS and HTML) in VS Code and in the code view of the development desktop app, and
asks both the same questions at the same places (`probes.json`): errors, the quick fixes of errors about missing code,
go to definition, hover, completion, the outline and semantic tokens. VS Code runs in throwaway profiles with a probe
extension of its own: once with the extensions people install for each language, once with the language servers MakeWork
runs. The languages the page handles itself (TypeScript, JavaScript, JSON, CSS, HTML) are also asked in the web app,
served by Vite in a plain window, which reads the channel's own files and has no installed packages. The report says,
per language, what each answers alike and what differs. Languages whose toolchain isn't installed are skipped and listed.

With `--measure` (Linux) it also records what each editor uses: processes, memory (PSS) and CPU while typing a key a
second with completion asked for after each, while waiting afterwards, and for MakeWork with the channel's language
features switched off, which is what stopping them when idle does. Each project then gets an app of its own, as it
gets a VS Code of its own, and each editor is measured once its processes have gone quiet after its questions (two
minutes at most). MakeWork is measured from its Electron app down, leaving out the Vite server, but its page still
loads the development build.

It takes a few minutes per language and opens windows of both apps. Leave `app/src` alone while it runs: the
development app reloads with each change, in the middle of its questions. Everything it downloads or writes (VS Code's
extensions, the servers, copies of the projects, the reports) goes to `~/.cache/makework-code-compare`, outside the
repository. Options: `--only=typescript,rust` (folder names in `projects/`), `--editors=vscode,makework,web`,
`--profiles=default,servers`, `--timeout=<seconds>`, `--vscode=<program>`, `--measure[=<seconds per phase>]`. A
project's `installed/` folder stands in for installed packages (copied to `node_modules` or a virtual environment),
so nothing is downloaded for them.

## Agent playtests

`app/scripts/playtest/README.md`: drives the dev app over CDP so a person can watch a script play the workspace owner
while the bots work.

## Trying things by hand

- Run a second app beside the first: `MAKEWORK_DEV_PORT=1430 npm run dev:desktop -- --user-data-dir=/tmp/mw-second`.
  Each profile is its own "computer"; two copies can't share one profile (IndexedDB refuses the second).
- Readable folders go to `~/MakeWork-dev` in dev, whatever the profile: set `HOME` to a scratch folder for throwaway runs.
- A copy of real user data: extract it into a scratch `--user-data-dir`, set `HOME` to a scratch folder and block the
  network (`--host-resolver-rules="MAP * ~NOTFOUND , EXCLUDE localhost"`), or the copy joins the real workspaces' rooms.
- An offscreen Electron window never has focus; enable CDP `Emulation.setFocusEmulationEnabled` for anything that
  depends on focus.
- The dev meter (Ctrl+Alt+P) counts endless animations and frame work; `document.getAnimations()` over CDP names them.

### Web search on Windows

Containers run in a virtual machine there, so what is tried on Linux says little about them. Before releasing a change
to `ainode/engine.ts`, `ainode/docker.ts`, `ainode/sear.ts` or `electron/searchHost.js`, a person goes through this on a
Windows PC, with Docker Desktop and, if they can, again with Podman Desktop:

1. While neither runs, add a Search channel, type a search and press **Run Sear on this computer**. It says that one is
   needed, and both buttons open a download page.
2. Start Docker Desktop. Within seconds and without another click, SearXNG downloads and what was typed is searched for.
3. `docker ps` shows one container named `makework-ai-...-search`, with its port on `127.0.0.1` only.
4. Quit MakeWork from its tray icon: the container is gone within 10 seconds. The same after ending it in the Task
   Manager.
5. Start MakeWork and search again: it answers without a download.
6. In Settings > Plugins > Sear, **Update** works, the switch removes the container, and **Delete the download** the
   image (`docker images`).
7. With Sear's switch off, turn on **Run AI on this computer** (Settings > AI) and Web search on that AI Node's page:
   the Search channel searches through it.

On Linux the same is worth a try with Docker in place of Podman, also in the Flatpak.
