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

- Run in `app/`: `npm run typecheck`, `npm run lint`, and the tests covering what you changed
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

Before a new version is deployed (the version bump on `main`, `update_live_version`), go through what changed since the
last version tag (`git log <tag>..`) and check that every new or changed feature is:

1. in the changelog (`homepage/changelog/` in the hosting repository);
2. in the docs: `docs/` here, and the docs site in the hosting repository's `homepage/` (always its
   `public/docs/latest/`, never a numbered folder: see `homepage/CLAUDE.md`);
3. shown in the Explore MakeWork workspace where it can be: an example in its channels (`app/src/presets/explore/`,
   rebuilt with `node scripts/make-explore-preset.mjs`).

Report what is missing and fill the gaps before the release goes out, unless told otherwise. Then run
`npm run release_parts` in `app/`: the node, AI Node and servers changed since their last release need a release of
their own (`docs/development.md`, "Versions and releases"). Always release the node when the log version or
`p2p/policy.ts` changed, since older nodes refuse what they don't know.

## Reuse before you build

Views should look and behave like the rest of the app. Before adding a widget, panel layout, notice, shortcut list,
export flow or other UI pattern, check this list and the views that already do something similar (paint, design and
code are the reference views). Use what is there; if it is close but not quite right, extend it. When something you
need lives inside one plugin, move it into shared code (`ui/`, `plugins/`) and use it from both, rather than copying it
or writing a variant. Add new shared pieces to this list in the same commit.

- **Layout of a channel with documents:** the code view's explorer and tabs (`code.css`, `code/TabClose`), a stage,
  and design's side panels (`design.css`: `design-side`, `design-side-column`, `settings-tabs` tabs, `ui/PanelSection`
  (`Section` in `design/fields`, folds from its title)). Panel widths: `canvas/panels.ts` with `ui/ResizeHandle`. Narrow screens: `ui/narrowPanes`.
- **Buttons:** `mw-button` (text, `primary` for the main action), `icon-button` (`on` when pressed),
  `mw-link-button` (reads as a link), `mw-tree-toggle` (a tree row's arrow), `mw-chip-remove` (a chip's x),
  `mw-add-button` (dashed add slot), `ui/Disclosure` (fold a section), `mw-list-row` (a row in a list, selected with
  `active`/`selected`/`aria-current`), `mw-choice` (a boxed option, outlined when picked). A view's own class only places and sizes them.
  A sidebar toggle is `PaneButton` from `ui/narrowPanes`, resized with `ui/ResizeHandle`.
- **Checked by `npm run lint`** (each problem names what to use; a real exception gets a `lint-allow: <why>` note on
  its line): theme colors (no hex, rgb or hsl), corners (`--mw-radius`), font weights (400/500/600/700), fonts,
  text sizes, transition timing (`--mw-duration`), search boxes (`ui/SearchField`), checkboxes (`ui/Checkbox`), fold
  icons (no +/- text).
- **Text sizes:** only the scale in `theme/base.css`: `var(--mw-text-small)` (hints, labels, meta, never below
  12px), `-base`, `-large`, `-title`. Never shrink a whole panel; shrink only its small print. Lint enforces it.
- **Messages over a view:** `ui/Notice` (stays until closed; `tone="info"` for non-errors). Not plain `view-error`
  text, not auto-hiding banners. Toasts: `showToast` (via `core/clipboard`'s `copyText` for copying).
- **Shortcuts:** a keymap from `core/keymap` (`createKeymap`, matched with `keymap.find`) and `plugins/ShortcutsButton`
  in the view's bar. Never a hand-written shortcut list in a panel.
- **An editor's tools:** `ui/ToolPalette`: groups of tools with a label, icon, key and hint, which members put in the bar, beside the
  editor or popped out, with or without names. Never a hand-made tool row.
- **Undo:** `ctx.history` entries and `ui/HistoryControls`. An editor gives each step a picture with `ctx.history.pictured`.
- **Trying things out:** `ui/tryOut` (show a choice on the work while the pointer rests on it; `onTry` of `ui/Select`), `media/SurpriseMe`
  with mixes in `media/surprise`, `ui/StarterTiles` for an empty channel, `canvas/snap` `createSnapSound`, and `ui/flourish` when an export is done.
- **A chat beside a channel's own view** (voice): `ctx.conversation`, mounted in a right pane. Never import chat.
- **Showing a linked thing inside text:** `LinkProvider.embed`, drawn by `ui/LinkEmbed` for `![label](link)`. Quoted
  messages: `messaging/MessageQuote`; Reply puts one at the message box's caret (`messaging/replying.ts`).
- **Stacked, reorderable steps** (effects, filters): `ui/StackList`, like paint's layers.
- **Fields:** `design/fields` (`NumberField`, `Section`), `ui/Select`, `ui/Checkbox`, `ui/Switch`, `ui/ColorPicker`,
  sliders filled with `ui/range` (`rangeFill`). Paint's `SliderField` for a slider with its number.
- **Switching a channel's views** (table/calendar, tasks/issues): `ui/ModeSwitch` at the start of the view's bar.
  Switching how a view lays out its items (grid, list, cards): `ModeSwitch` with `icons`, never a dropdown or loose
  buttons.
- **Search and filter fields:** `ui/SearchField` (search icon first, as tall as a tool group), or `ui/SearchBox` when it
  takes operators like `by:`. Never a hand-styled input.
  **Sending to another channel:** the `share-to` icon, no label.
- **Dialogs, menus, popovers:** `ui/Dialog`, `ui/ConfirmPrompt`, `ctx.openContextMenu`, `ui/Popover`, `ui/Tooltip`.
- **Folding and loading:** `ui/Collapse`, `ui/Disclosure`, `ui/Skeleton`.
- **Exports:** a download button in the view's bar for the common case (paint), detailed options in a section of the
  side panel (design's `Export` section, `canvas/ExportSettings`), `ui/saveBlob` to save, `ExportProvider` to offer
  exports to other channels.
- **A window of its own inside a view** (a web page with its bar): `mw-frame` (`plugins/builtin/views.css`) around a
  `view-header` and an element with `mw-frame-inside`, which gets the theme's corners. Not when `narrow()`.
- **Showing a file:** the viewers in `viewers/` (`ImageViewer`, `MarkdownViewer`, `MediaViewer`), given a `FileContext`;
  `viewers/fileTypes` (`mediaType`) for which one a file needs. `markdown/Markdown` to render markdown text, with
  `files` (and `markdown/paths`) for documents whose relative links and images point at other files.
- **Zoom on a canvas:** `canvas/ZoomBar`. **Media:** `ui/VideoPlayer`; audio uses `<audio controls>` so it can be
  sought.
- **Generating pictures, videos and sounds:** `builtin/generate/` (`PromptTools`, `PromptForge`, `LoraList`, `FileButton`,
  `sampling`, `createElapsed`, `GenerateVideo`, `GenerateAudio`, `VoicePicker`), used by any channel that offers it. Work on an AI Node that
  takes minutes goes through `core/mediaJob`.
- **Timelines, sound and effect chains:** `builtin/media/`: `createTimeline` (zoom, snapping, selection, dragging, splitting,
  closing gaps), `createPlayback`, `createClipAudio`, drawn by `TimelineBar`, `TimelineTracks`, `TrackHead`, `RegionBox` and
  `Waveform`; `Slider` in panels; `regions.ts` for the edits themselves, `audioEngine` for mixing and
  rendering, `pickedSound` for what is selected as one sound, `MixPanels` for the sound settings of regions, tracks and the master, `timelineKeys` for shortcuts and undo,
  `timelineLinks` for links to a time, `library` for the list of clips, `createRows` for a channel's rows, `media.css` for looks. A channel brings its rows (an `edit` that saves one action)
  and what its regions show.
- **Effect settings and keys:** an effect in use is `{ type, on, values }` in every channel (`media/effectSettings`), its
  settings are described by `EffectParameter`s, and `EffectStack` lists and edits them (sliders, presets, defaults). `changedAlike` puts
  a change to one thing's effects on others selected with it. Values that change over time are keys (`media/keyframes`), shown on a lane by `KeyMarks`.
- **Files from other channels:** a channel type offers its files with a `FileSource` (`ClientPlugin.sources`), views read
  them through `ChannelContext.sources`, and `media/sources` (`createSources`, `followSources`) with `SourceTree` does the
  connecting, listing, linking and following of new versions. No plugin names another one here.
- **Credits** (author, license, source, AI model): one shape in every channel, `Credit` from `core/credits` (reading, merging,
  license names, the text of a credits file). A type lists its own with a `CreditSource` (`ClientPlugin.credits`), and
  `core/creditList` follows the links between channels. On screen: `ui/Credits` (`CreditList`, `CreditSummary`,
  `CreditsDialog`) and `media/TimelineCredits` beside an export. `core/photoCredit` for found photos. Work made of
  other work (a mix, merged layers, an upscaled copy) keeps the credits of all of it.
- **Video files:** `builtin/media/video/`: `openVideo` (exact frames and sound) and `exportVideo` (a canvas and sound to
  MP4 or WebM), both on Mediabunny. `canvas/blends` has the blend modes. AAC and formats the app can't decode go through ffmpeg: `ChannelContext.convert`.
- **Models on this device:** `core/ai/deviceFiles` downloads and keeps their files; `ctx.ai.speech` writes down speech,
  `speechCaptions` (`media/video/captions`) makes subtitles of it.
- **Image effects:** `builtin/media/image/`: `effects`, color adjustments, keying, palettes, and `effectStack` to run several.
  An effect says what it does on the graphics card (`gpuWork`), so effects in a row run without the picture coming back
  between them (`gpu.ts`); it also works on the CPU (`apply`). A shader never writes to `result` by index: WebGL refuses it.
- **Channel names:** a craft or medium is singular (Image, Write), a collection is plural (Files, Diagrams); decision 0100.
  Ids keep their old words (`paint`, `sound`, `docs`, `diagram`).
- **Package styles:** `addStyle` from `plugins/packageKit`, with the shared CSS the view uses joined in (see
  `paint/package.ts`).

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
- No emojis, em dashes or en dashes in comments.
- Match the existing style of the file.
- Tests live in `app/tests/`, mirroring `src/`, never next to the code.

## Rules

- The client talks to a workspace's data only through `ApiClient` -> `Transport`. No UI code builds raw requests.
- Serverless data changes only through the ledger; never write tables around it. Every change must pass `p2p/policy.ts`
  on every member, so a new kind of change needs a rule there (or it is open to all members). Policy rules read the
  commit's time, never the clock (decision 0008).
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
- No spaghetti between features: one plugin or feature never imports another's code, reads its tables or checks for
  it by name. When two need to work together (a browser channel sending a page to bookmarks), they meet through a
  generic contract any plugin can provide or use (`ShareTarget`, `LinkProvider`, `ExportProvider`). If none fits, say
  so and propose one before writing the feature.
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
- Big workspaces have tens of thousands of commits and files: anything that runs per file must not scan all rows each
  time (build a Set or Map once per pass; `groupRows` in `system/data.ts`), and per-item reactive state is keyed per item
  (a store, not one signal holding a Set).
- Lists fed by refetches keep object identity (`reconcile(..., { key: "id" })`). Those objects change in place, so copy
  any value an undo step or later callback needs. Defaults put into a store are built fresh each time.
- A built-in channel view is registered with `lazyView(() => import("./XView"))` in the plugin's `index.ts`; what other channels
  use of it (exports, links, sources, skills) must not import the view. A new stylesheet is added at the end of `src/styles.ts`
  (decision 0114).
- Solid's `<Show when>{(x) => ...}` runs its callback once: a ternary inside never switches; use `<Switch>`/`<Match>`.
  A computation that throws during an update drops every effect queued after it: render views keyed by derived state
  under `<Show when={data}>`.
- Moving an element in the DOM resets the scroll positions inside it: keep views in place (`keptInPlace()`).
- Desktop and platform specifics: `docs/desktop.md`. Read it before touching `electron/` or disk paths.
- A new file in `app/electron/` must also be added to `build.files` in `app/package.json`, or installed apps fail to
  start. Run `npm test` in full before pushing: `tests/electron/packageFiles.test.ts` checks this.

## UI conventions

- Style only with theme variables (`var(--mw-accent)` etc.), never hard-coded colors, bar sizes, fonts or radii.
- Space views with the theme's margin: `var(--mw-margin)` at a view's edges, `calc(var(--mw-margin) / 2)` inside boxes.
  Never literal pixel gutters.
- Animate every appearing, disappearing or changing element; no jumps. Use `var(--mw-duration)` and `var(--mw-ease)`
  (0 with reduced motion), `Collapse` for height, `createPresence` for exits, `mw-fade-in` for new content.
- Animate only `transform` and `opacity` for anything that runs often. Layout properties are for one-off changes. Use
  FLIP when an element changes place. Indicators that change many times a second change without a transition.
- No endless animation should keep running: one keeps the window drawing every frame. Anything that waits without end
  turns smoothly only at first, then in steps (`.mw-spinner`). Never an endless CSS animation inside an SVG. Canvas loops
  run on a timer (never a requestAnimationFrame every frame), redraw only what changed, and stop while unseen.
- Power saving: decorations that keep redrawing stop or slow under `:root[data-power="saving"]` or `powerSaving()`.
- Narrow layouts (below 760 px wide or 500 px tall, `narrow` in `core/ui.ts`) show one pane. View headers wrap at every
  width: check 800 to 1000 px too.
- Elements with a themed shape get `class="mw-box"`. Icons via `<Icon name="..."/>`; new names go into `icons.tsx` and
  the Sharp and Phosphor packs.
- Online dots are `var(--mw-success)`, never the accent.
- Hover effects go inside `@media (hover: hover)`: touch screens put `:hover` on whatever a finger touches, even while
  scrolling, and keep it there.

## Consistency

Every similar thing behaves the same and its code exists once. Before adding UI, reuse:

- Long lists: `ui/progressive.ts` `createProgressive`; message lists through `messaging/messageWindow.ts`. Never one
  `<For>` over a list that can grow to thousands. A view's first data comes after its slide in (`afterSlides`).
- Messages and the message box: `messaging/MessageCard` and `messaging/MessageComposer`, for chat and private messages.
  Linked pages get preview cards there (`messaging/linkPreview.ts`, desktop app only).
- A declared plugin's action as one commit: `Changes` (`plugins/batch.ts`). Its package's followed history and inline
  styles: `plugins/packageKit.ts`. Content in a package's view goes through `ChannelContext.files`, never `core/content`.
- Readable folder layouts: `plugins/diskKit.ts` (`outputHash` for pictures and saved exports available locally even
  without channel sync, decision 0119).
- A view's side panes: `ui/narrowPanes` (`createPanes` with the view's name, `PaneButton`). Right panes collapse on
  wide screens from their button, remembered per device.
- Another channel's export as a picture: `core/exportImage.ts` (its provider's PNG, or its preview drawn by
  `ui/rasterize.ts`).
- Searching across the app: `shell/QuickSwitcher`. New app-wide shortcuts go in `shell/shortcuts.ts`.
- A view's shortcuts: a keymap (`core/keymap.ts` `createKeymap`) with the view's `plugins/ShortcutsButton`, so people
  can rebind them, also to pen and drawing pad buttons. The button sits in the bottom right of the view (across
  from a canvas's zoom bar, or at the end of a bottom bar: `inBar`). Undo and redo: `historyKeymap`; renaming the selection: `renameKeymap`; deleting it: `deleteKeymap`, which asks with
  `ui/ConfirmPrompt` at the row first. Never compare `e.key` for one.
- A caught failure that shouldn't happen: `reportCrash` (`core/crashReports.ts`); nothing is sent without the person
  pressing Send.
- Feedback on what the user just did: `showToast` (`core/notices.ts`). `showNotice` is for things that need an answer.
- Copying text: `copyText` (`core/clipboard.ts`), `copyToClipboard` and `createCopied` (`ui/clipboard.ts`). Never
  `navigator.clipboard.writeText` elsewhere.
- Undo and redo in a view's header: `<div class="view-tools view-history mw-box">`, which sits at the header's right
  end. Views with tabs or their own toolbar keep them at that bar's right end too, never in a side pane.
- A view's header runs: a left pane's `PaneButton` first, the title or search, the view's tools, undo and redo, then
  the right pane's `PaneButton` last in its own `<div class="view-tools view-panes mw-box">`.
- View panes (`createPanes`) have no close button of their own: their header button shows and hides them. Panels
  opened for one thing (the shell's side panel, a git commit) close with an X in their head.
- Controls in a view's header go in `view-tools` groups, which give every kind (icon and text buttons, `ui/Select`,
  fields) the same height (`plugins/builtin/views.css`); views don't size them themselves.
- Everything in one bar (a view's header, a toolbar, a row of controls) is the same height: buttons, fields, selects,
  chips and checkboxes alike. Put them in `view-tools` groups or give them the same height, never their natural one.
- A rounded box never touches the edge of the bar or panel it sits in: either it merges with that edge (square
  corners, filling the bar's height, like a tab) or it has the theme's margin around it.
- Text never squeezes into a tall, narrow column that breaks every word or two. Give text a sensible `min-width` (or
  let it wrap below its neighbours), put long secondary text in a tooltip or a disclosure, and keep the value a box
  is about visible without scrolling.
- Scrolling areas get `mw-scroll-fade`, except text being edited.
- Pages over the workspace (Settings, Workspace settings, profile): the `overlay` state in `core/ui.ts`, shown by
  `shell/Overlays.tsx` in `ui/OverlayPage`; buttons are `ui/OverlayButton`.
- Any button that opens something closes it on a second click and shows as active while open. Side panels:
  `toggleSidePanel` or, in plugins, `context.toggleSidePanel`.
- Other members' pointers: `context.cursors` and `ui/RemoteCursors`. A caller's name: `voice/SpeakerName`.
- Resizable panels: `ui/ResizeHandle`. Disclosures: `ui/Disclosure` with `Collapse`.
- Items that jump when their box wraps or changes shape: `animateLayoutJumps` (`ui/layoutJumps.ts`).
- Textareas that grow with their text: `autoGrow` or `fitHeight` (`ui/autoGrow.ts`).
- A plugin's options: `ClientPlugin.settings` (shown by `plugins/PluginSettingsForm`), never a settings page of its own.
  What a package draws there itself is a `custom` setting with `mount`.
- Yes or no choices: `ui/Checkbox` (every native checkbox is themed in `theme/base.css`). `ui/Switch` is only for
  something that starts and stops or is turned on as a whole: a node or AI Node run by this app, a plugin.
- Picking an AI model in the user's settings: `ui/ModelPicker`. A picked model that isn't responding: `ui/modelAway`
  (one red line with its host), never a row in the list.
- Dropdowns: `ui/Select` (its list alone, for choices opened elsewhere: `SelectList`); text fields with suggestions:
  `ui/Combobox`. Never a native `<select>` or `<datalist>`.
- Right-click choices from a list: one submenu entry (`{ label, icon, items }`, `ui/contextMenu.ts`).
- Picking a member: `ui/MemberSearch` with `matchMembers`. Never a dropdown of every member.
- Canvas exports: `canvas/export.ts` and `canvas/ExportSettings.tsx`; zoom: `canvas/ZoomBar`; touch: `canvas/touch.ts`;
  selection frames: `canvas/SelectionHandles`; SVG text: `canvas/text.ts` `wrapText`.
- Colors: `ui/ColorSwatches`. A channel named in a list: `channelLabel` (`core/workspaces.ts`).
- Files dragged in: `createFileDrop` and `DropHint` (`ui/FileDrop.tsx`).
- Stored content shown inside something (an image in a text): `shownContent` with `waitingText` (`core/content.ts`), which
  ask the workspace for it. `contentUrl` alone only looks on this device.
- Deleting something that has content of its own: a `content_until` column (`p2p/contentHold.ts`), and the choice to
  delete the content too as a `ui/Checkbox` inside `ui/ConfirmPrompt` (tasks' `DeletePrompt`).
- Saving a file: `saveContent` or `saveBlob` (`ui/download.ts`). Never a link with `download` to content: on desktop it
  is another origin, so the click navigates the page and leaves calls.
- Dragging with a finger: `holdToDrag` (`ui/touchDrag.ts`): a hold picks the item up; HTML drag-and-drop stays for
  the mouse.
- Side panels describing one thing: `ui/InfoPanel`. Show what matters to the user, never raw ids.
- Something on its way: `.mw-spinner`. Loading inside a view: `ui/Skeleton` in the view's shape; startup: `shell/LoadingView`.
- A field that takes the keyboard when shown: `ref={focusWhenShown}` (`ui/focus.ts`), never `autofocus`.
- A web page shown inside a view: `ChannelContext.showPage` (`plugins/livePages.ts`), private browsing in the desktop app
  and through an AI Node elsewhere. Never a `<webview>` or frame of its own. What a page may do is decided in
  `electron/sharedBrowser.js`.
- Searching the web or reading a public page: `core/webSearch.ts` in the app, `ChannelContext.search` in a plugin's view.
  A new way to search is a plugin's `SearchProvider`. Never a search site's address in a feature.
- A search server on this computer for a plugin: `SearchServer` (`core/searchHere.ts`, `electron/searchHost.js`). A
  plugin never starts containers or programs of its own.
- Why containers can't run on this computer, with what to install or allow: `ui/ContainerProblem`.
- Photos from the web (Unsplash) in a view: `ui/PhotoSearch` with `ui/photoFit`; GIFs and other found pictures: `ui/PictureSearch`.
- 6-digit codes (email, authenticator): `ui/CodeInput`, which submits its form once the code is whole.
- New-password fields: `shell/PasswordRule` and "The passwords don't match." under the confirm field.
- A plugin's icon: `plugins/PluginIcon`. A bot's face: `ui/Avatar`; coding agent programs' faces: `ui/botPresets`.
  Who and which device runs a bot: `core/botHosting` (`moveBot`), `core/botHosts` (`mayRunHere`).
- Short forms over the app: `ui/Dialog`. A layer that closes on Escape checks `!e.defaultPrevented && !dialogOpen()`.
- Destructive confirms: `ui/ConfirmPrompt` (`ConfirmItem` in menus); inline rename in menus: `RenameItem`.
- Trimming characters off text: `trimEnd`, `trimStart`, `trimChars` (`core/text.ts`), never a pattern like `/x+$/`.
  Sorting text: `compareText`, never a bare `.sort()` or `localeCompare` where members must agree on the order.
- Tree rows: `ui/treeKeys.ts` (`jumps` for long lists where letters aren't shortcuts, `rowAfterDelete` and `focusTree` for
  what gets the keyboard next, `keepRowFocused` for rows drawn with `<Index>`); other single-tab-stop rows: `moveFocus` (`ui/rovingFocus.ts`).
- Comparing against a value from outside (a sender, a hash): keep `!x || x.a !== b`; `x?.a !== b` passes when both
  sides are undefined.

When a correction applies to one place, check every place with the same pattern, and add the shared piece to this list.
