# Working on MakeWork

Instructions for anyone changing this repository, people and coding agents alike. What the app is and how it works is in
`docs/` (start with `docs/README.md`); read the part for the area you touch before changing it.

## Working alongside others

Other people and agents may be working in the same checkout at the same time. Either:

- **ignore their work**: don't revert, reformat, "fix" or commit changes you didn't make, and don't chase failures
  outside what you were asked to do; or
- **coordinate through `NOTES.md`** at the repository root when your work touches theirs (the same files, a shared
  interface, a migration, a release). Add a timestamped entry and read the entries above it:

  ```
  ## 2026-11-13 14:05 (your name or agent)
  Changing `UserServerError` to carry `needs` instead of `needsCode`; callers in core/account.ts updated.
  ```

  Remove your entries once they no longer matter. `NOTES.md` is for coordination, not a work log: history belongs in
  commit messages.

## Before and after a change

- Run in `app/`: `npm run typecheck`, `npm run lint` (its messages say what to use; a real exception gets a
  `lint-allow: <why>` comment, never a higher count in `lint-known.json`), and the tests covering what you changed
  (`npx vitest run tests/<area>`, only the affected files or folders). Don't run the full suite (`npm test`) except
  right before pushing. For builds, CSP and
  packaging changes also `npm run build:web`. Commands and setup: `docs/development.md`.
- Before pushing, make sure the commit you push has a performance report: run `npm run test:perf` in `app/` on the
  committed work (keep its window in front) unless `app/perf/` already has a report for that commit, then commit the
  report files in a follow-up commit (a report names the commit it measured, so it can't be in that commit) and push
  both. A report written with uncommitted changes is `dev.json` and doesn't count. Details: `docs/testing.md`,
  "Performance reports".
- Skip the full suite and the performance report when they would tell nothing new; the tests covering the change are
  enough. That is when they ran a short while ago and only something small changed since (a tooltip, a text, a style, a
  small field), or when someone else will merge the push with their work before a release: whoever merges runs them once,
  on the merged code. Say in your answer what was skipped. Changes to syncing, permissions, stored data beyond an added
  column, or packaging still get the full suite.
- Before pushing, check that every new feature is reachable by bots and coding agents through the plugin API and the
  workspace connector (MCP): a new plugin or channel type with data needs `read:`/`write:` entries in the agent's
  permissions (`plugins/builtin/agents/agent.ts`; `tests/plugins/builtin/agentPermissions.test.ts` checks built-ins),
  and new functions need API entries that `api_describe` shows. Add a named connector tool when it is common work.
- Keep checks light for visual work: make sure it builds and renders, then leave the look to a person.
- Don't commit until told to: changes are reviewed first. When doing tasks, leave the work uncommitted and say so on the
  task instead of naming a commit.
- Commit messages say what changed and why. Don't add generated files (performance reports in `app/perf/` excepted), local settings or build output.
- When a decision with real alternatives is made, add a section to `docs/decisions.md`. When behavior described in
  `docs/` changes, change the doc in the same commit.

## Before releasing a version

Before a new version is deployed (the version bump on `main`, `update_live_version`), run `npm run release_check -- <version>`
in `app/`. It checks the changelog, docs pages and performance report, and lists the commits since the last version. Go
through those: every new or changed feature belongs in

1. the changelog (`homepage/public/changelog/<version>.md` in the hosting repository);
2. the docs: `docs/` here, and the docs site (`homepage/public/docs/latest/`, never a numbered folder: see
   `homepage/CLAUDE.md`);
3. the Explore MakeWork workspace where it can be shown (`app/scripts/make-explore-preset.mjs`, run with `node`, after
   `npm run pack-plugins`).

Run `npm run test:e2e -- --from=<the last version's tag>` too: it opens a workspace made with that version in the new build
(`docs/testing.md`).

Fill the gaps before the release goes out, unless told otherwise. Then run `npm run release_parts`: the node, AI Node and
servers that changed need a release of their own (`docs/development.md`, "Versions and releases"). Always release the
node when the log version or `p2p/policy.ts` changed, since older nodes refuse what they don't know.

## Reuse before you build

Every similar thing behaves the same and its code exists once. **Before changing anything on screen, read
`docs/ui.md`**: the shared pieces for layouts, buttons, fields, dialogs, shortcuts, lists, exports, media and motion, and
how views use them. Extend a piece that is close instead of writing a variant, and list new ones there in the same commit.
When a correction applies to one place, check every place with the same pattern.

## Desktop first

The desktop app is where the work happens. The browser and mobile versions are for chatting, calling, viewing things
and jotting down tasks on the go. Don't hold a feature back or build a second version of it to make it work there:
where something needs the desktop app, show a short notice that says so (`ui/Notice`) and keep viewing working if it is cheap.

## Code style

- Prefer code that explains itself: clear names, small functions, named constants.
- Comment only what the code can't say: the reason for a non-obvious choice, a unit, an API quirk, an ordering
  requirement. Keep comments short, plain, sentence case, present tense.
- No comments that describe the bug that led to a fix or continue a conversation ("now fixed", "as requested",
  "changed this to"). A comment must make sense to someone who never saw the bug; a gotcha anyone could hit again is
  written as a general rule.
- No commented-out code, change logs, dates or commit hashes in comments. That is what version control is for.
- Match the existing style of the file.

## Rules

- The client talks to a workspace's data only through `ApiClient` -> `Transport`. No UI code builds raw requests.
- Serverless data changes only through the ledger; never write tables around it. Every change must pass `p2p/policy.ts`
  on every member, so a new kind of change needs a rule there (or it is open to all members).
- A change older apps would refuse raises the log version (`p2p/log.ts`).
- Say "plugin", never "extension" (so nobody thinks of browser extensions). "extension" in file names is unrelated.
- Say "workspace" for the collaboration space in code and text (`workspaceId`, `WorkspaceBar`). `ChannelContext.server`
  stays as a deprecated alias for installed plugins. "Server" is for real services: the user server, TURN, web servers.
- Plugins take the acting user from `r.userId`, never a constant.
- New features a plugin could provide are built as built-in plugins through the registry. A plugin's options belong to
  it (`ClientPlugin.settings`, `workspaceSettings`); shell and core never read a plugin's settings, and plugins don't
  read each other's. Shared needs go in shared code with no settings of its own. AI is the exception (decision 0059):
  plugins use models only through `core/ai`, never a server of their own. Declared plugins' packages can't import it:
  their bots use `BotContext.aiJson`, and a model setting's `suggest` gets `models`.
- No spaghetti between features: a plugin or feature never reads another's tables or checks for it by name (lint catches
  imports). When two need to work together (a browser channel sending a page to bookmarks), they meet through a generic
  contract any plugin can provide or use (`ShareTarget`, `LinkProvider`, `ExportProvider`). If none fits, say so and
  propose one before writing the feature.
- A new channel type with data is a declared plugin that ships a package (`plugins/builtin/objects/`, decision 0048),
  so members on older apps install it from the workspace instead of losing sync. Its logic uses plain reads and writes,
  its menus get plain actions only, and its package must not import app state (`vite.packages.ts` checks).
- Skills for a kind of channel belong to its plugin (`plugins/builtin/<type>/agentSkills.ts`); agents never name a
  plugin's tables.
- Encrypted chat (decision 0021): new chat writes need their channel key, so they go through the workspace's API
  (`KeyedTransport`, `p2p/chatKeyring.ts`).
- Never put file content into workspace data: store it with `prepareUpload` (or `core/stream.ts`) and save the `mwc:`
  ref. Render it with `contentUrl(url)` (null while it is a ghost; show `thumb` then).
- API values are scalars only; lists (tags, reactions, attachments) need child tables.
- Local plugin tables (`voice`, `localPlugins` in `p2p/plugins.ts`) exist only on the device that runs the plugin, never
  in the ledger: node code must decide from the ledger.
- Synced row ids are time-ordered random numbers below 2^53, not 1, 2, 3, and a new row's id can change once if two
  devices drew the same one: never keep a new row's id elsewhere before its commit settled.
- Emoji: encode with `encodeEmoji` before sending user text, render with `splitEmoji` or `Markdown`.
- Synced values in markup strings for `innerHTML` must be escaped (`attributeText` in `design/model.ts`, `esc` in
  `diagram/render.ts`): the page can reach terminals and tokens. The plugin sandbox iframe keeps its CSP at no network.
- Trystero's core is a patched copy (`app/vendor/trystero-core`): read its README before upgrading `trystero`.
- Never block the main thread: while it works, the whole window is frozen. Before writing a loop, work out what it costs
  with the largest real data (50,000 commits, 20,000 files), including what each call inside it goes through. A full pass
  inside a full pass is never fine. Work that can take longer than 50 ms runs in slices (`createSlices` in
  `core/breathe.ts`) or in a worker, and `await` alone doesn't give way.
- Big workspaces have tens of thousands of commits and files: anything that runs per file must not scan all rows each
  time (build a Set or Map once per pass; `groupRows` in `system/data.ts`), and per-item reactive state is keyed per item
  (a store, not one signal holding a Set). `ledger.log()`, `ledger.vector()` and `ledger.select()` go through everything:
  never call them once per commit or row. Work that runs by itself on a whole history gets a test with tens of thousands
  of commits (`tests/p2p/compaction.test.ts`).
- Trimming characters off text: `trimEnd`, `trimStart`, `trimChars` (`core/text.ts`). Sorting where members must agree on
  the order: `compareText`, never a bare `.sort()` or `localeCompare`.
- Comparing against a value from outside (a sender, a hash): keep `!x || x.a !== b`; `x?.a !== b` passes when both
  sides are undefined.
- Channel names: a craft or medium is singular (Image, Write), a collection is plural (Files, Diagrams); decision 0100.
  Ids keep their old words (`paint`, `sound`, `docs`, `diagram`).
- Desktop and platform specifics: `docs/desktop.md`. Read it before touching `electron/` or disk paths.
- A new file in `app/electron/` must also be in `build.files` in `app/package.json`, or installed apps fail to start
  (`tests/electron/packageFiles.test.ts`).
