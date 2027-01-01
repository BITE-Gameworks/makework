# Building views

What to use when you build or change anything on screen. Views should look and behave like the rest of the app, and
the code of every similar thing exists once. Look here, and at the views that already do something similar (paint,
design and code are the reference views), before adding a widget, panel, notice, shortcut or export. If a piece is close
but not quite right, extend it. If it lives inside one plugin, move it to shared code (`ui/`, `canvas/`,
`plugins/builtin/media/`) and use it from both. Add new shared pieces here in the same commit. Paths are in `app/src/`;
`media/` and `generate/` are in `plugins/builtin/`.

`npm run lint` checks what a pattern can see (theme colors, corners, fonts, text sizes, timing, native controls, hover on
touch screens, endless animations and more) and says what to use. This page has the rest.

## Layout and headers

- **A channel with documents:** the code view's explorer and tabs (`code.css`, `code/TabClose`), a stage, and design's
  side panels (`design.css`: `design-side`, `design-side-column`, `settings-tabs`, `ui/PanelSection`; `Section` in `design/fields`
  folds from its title).
- **Side panes:** `ui/narrowPanes` (`createPanes` with the view's name). `PaneButton` in the header shows and hides them, so
  they have no close button; right panes collapse on wide screens too, remembered per device. Resize with
  `ui/ResizeHandle`, widths in `canvas/panels.ts`. Panels opened for one thing (the shell's side panel, a git commit)
  close with an X in their head.
- **A view's header runs:** the left `PaneButton`, the title or search, the view's tools, undo and redo
  (`<div class="view-tools view-history mw-box">`), then the right `PaneButton` in its own `view-tools view-panes mw-box`. With
  tabs or a toolbar of their own, views keep undo and redo at that bar's right end, never in a side pane.
- **One bar, one height:** buttons, fields, selects, chips and checkboxes in a bar sit in `view-tools` groups
  (`plugins/builtin/views.css`), which size them. Views don't.
- A rounded box never touches the edge of its bar or panel: it merges with the edge (square corners, full height, like a
  tab) or keeps the theme's margin around it.
- **Space:** `var(--mw-margin)` at a view's edges, `calc(var(--mw-margin) / 2)` inside boxes, never pixels.
- **Text** never squeezes into a tall, narrow column: give it a `min-width` or let it wrap below its neighbours. Long
  secondary text goes in a tooltip or a disclosure. The value a box is about shows without scrolling. Never shrink
  a whole panel's text, only its small print.
- **Narrow screens** (below 760 px wide or 500 px tall, `narrow` in `core/ui.ts`) show one pane. Headers wrap at every
  width: check 800 to 1000 px too.
- Elements with a themed shape get `class="mw-box"`. Scrolling areas get `mw-scroll-fade`, except text being edited.
- **A window inside a view** (a web page with its bar): `mw-frame` around a `view-header` and an element with
  `mw-frame-inside`. Not when `narrow()`.
- **Pages over the workspace** (settings, profile): the `overlay` state in `core/ui.ts`, shown by `shell/Overlays.tsx` in
  `ui/OverlayPage` with `ui/OverlayButton`.
- **A window without the workspace and channel bars** (a view window, the code editor's): `shell/BareWindow`, which takes the bar at
  its top and has the side panel, overlays, notices and window controls.
- **A side panel about one thing:** `ui/InfoPanel`, with what matters to the user, never raw ids.
- A button that opens something closes it on a second click and shows as active while open. Side panels:
  `toggleSidePanel`, in plugins `context.toggleSidePanel`.

## Buttons, fields and choices

- **Buttons:** `mw-button` (`primary` for the main action), `icon-button` (`on` when pressed), `mw-link-button`,
  `mw-tree-toggle` (a tree row's arrow), `mw-chip-remove` (a chip's x), `mw-add-button` (dashed add slot), `mw-list-row`
  (`active`, `selected` or `aria-current`), `mw-choice` (a boxed option). A view's own class only places and sizes them.
- **Icons:** `<Icon name="..."/>`. New names go into `icons.tsx` and the Sharp and Phosphor packs. Sending to another
  channel is the `share-to` icon without a label.
- **Fields:** `design/fields` (`NumberField`, `Section`), `ui/ColorPicker`, `ui/ColorSwatches`, sliders filled with
  `rangeFill` (`ui/range`), paint's `SliderField` for a slider with its number. Growing text: `autoGrow` or `fitHeight`
  (`ui/autoGrow.ts`). 6-digit codes: `ui/CodeInput`. New passwords: `shell/PasswordRule`.
- **Dropdowns:** `ui/Select` (`SelectList` for its list alone), `ui/Combobox` for suggestions. Search: `ui/SearchField`, or
  `ui/SearchBox` when it takes operators like `by:`.
- **Yes or no:** `ui/Checkbox`. `ui/Switch` only for something that starts and stops as a whole: a node, a plugin.
- **Switching views** (table, calendar): `ui/ModeSwitch` at the start of the bar. Switching how items are laid out (grid,
  list): `ModeSwitch` with `icons`. An option's `title` says what it does where its label doesn't.
- **Picking a member:** `ui/MemberSearch` with `matchMembers`, never a dropdown of everyone. **An AI model:** `ui/ModelPicker`;
  one that isn't responding: `ui/modelAway`, never a row in the list.
- **A plugin's options:** `ClientPlugin.settings` (`plugins/PluginSettingsForm`), never a settings page of its own. What a
  package draws there itself is a `custom` setting with `mount`.
- **An editor's tools:** `ui/ToolPalette`, never a hand-made tool row.

## Messages, dialogs and waiting

- **Over a view:** `ui/Notice` (stays until closed; `tone="info"` for non-errors), not `view-error` text or banners that hide
  by themselves. **What the user just did:** `showToast` (`core/notices.ts`). `showNotice` is for what needs an answer.
- **Dialogs and menus:** `ui/Dialog`, `ui/ConfirmPrompt` for destructive confirms (`ConfirmItem` in menus), `RenameItem`,
  `ctx.openContextMenu`, `ui/Popover`, `ui/Tooltip`. Choices from a list are one submenu entry (`{ label, icon, items }`).
  A layer that closes on Escape checks `!e.defaultPrevented && !dialogOpen()`.
- **Deleting something with content of its own:** a `content_until` column (`p2p/contentHold.ts`) and a `ui/Checkbox` in the
  `ConfirmPrompt` to delete the content too (tasks' `DeletePrompt`).
- **Folding:** `ui/Collapse`, `ui/Disclosure`. **Loading:** `ui/Skeleton` in the view's shape, `.mw-spinner` for
  something on its way, `shell/LoadingView` at startup.
- **A failure that shouldn't happen:** `reportCrash` (`core/crashReports.ts`). Nothing is sent without the person pressing Send.
- **Why containers can't run here:** `ui/ContainerProblem`.

## Shortcuts, undo and keyboard

- **Shortcuts:** a keymap (`createKeymap` in `core/keymap.ts`) with `plugins/ShortcutsButton` in the bottom right of the
  view (`inBar` at the end of a bottom bar), so people can rebind them. Never a hand-written list. Ready ones:
  `historyKeymap`, `renameKeymap`, `deleteKeymap` (asks with `ui/ConfirmPrompt` at the row). App-wide ones: `shell/shortcuts.ts`.
- **Undo:** `ctx.history` entries and `ui/HistoryControls`; an editor gives each step a picture with
  `ctx.history.pictured`.
- **Keyboard focus:** `focusWhenShown` (`ui/focus.ts`). Tree rows: `ui/treeKeys.ts` (`jumps`, `rowAfterDelete`, `focusTree`,
  `keepRowFocused` for `<Index>` rows). Other rows with a single tab stop: `moveFocus` (`ui/rovingFocus.ts`).
- **Copying:** `copyText`, or `copyToClipboard` and `createCopied` (`ui/clipboard.ts`).
- **Searching the app:** `shell/QuickSwitcher`, matching in `shell/switcherSearch.ts`.

## Lists, people and messages

- **Long lists:** `createProgressive` (`ui/progressive.ts`); messages through `messaging/messageWindow.ts`. Never one `<For>`
  over a list that can grow to thousands. A view's first data comes after its slide in (`afterSlides`).
- **Messages:** `messaging/MessageCard` and `messaging/MessageComposer`, with preview cards from `messaging/linkPreview.ts`.
  Quotes: `messaging/MessageQuote`, `messaging/replying.ts`. A chat beside a view: `ctx.conversation`, never an import of chat.
- **Stacked, reorderable steps** (effects, filters): `ui/StackList`.
- **Faces and names:** `ui/Avatar`, `ui/botPresets` for coding agents, `plugins/PluginIcon`, `voice/SpeakerName`,
  `channelLabel` for a channel in a list. Who runs a bot: `core/botHosting`, `core/botHosts`. Online dots are
  `var(--mw-success)`, never the accent. Others' pointers: `context.cursors` with `ui/RemoteCursors`.

## Canvas, files and exports

- **Canvas:** `canvas/ZoomBar`, `canvas/touch.ts`, `canvas/SelectionHandles`, `wrapText` for SVG text, `canvas/blends`.
- **Exports:** a download button in the bar for the common case, details in a side panel section (`canvas/ExportSettings`,
  `canvas/export.ts`), and an `ExportProvider` for other channels. Another channel's export as a picture:
  `core/exportImage.ts`. `ui/flourish` when one is done.
- **Saving a file:** `saveContent` or `saveBlob` (`ui/download.ts`).
- **Showing a file:** `viewers/` with a `FileContext`, `mediaType` (`viewers/fileTypes`) for which one. Markdown:
  `markdown/Markdown`, with `files` and `markdown/paths` when its links point at other files. Video: `ui/VideoPlayer`; sound:
  `<audio controls>`.
- **Copying a web page to keep it:** `plugins/pageCopy` (making its HTML safe, its readable article, CSS without the web). A
  page's bar: `ui/PageBar` (Back, Forward, Reload, the address). Addresses for people: `core/addresses`.
- **Stored content inside something:** `shownContent` with `waitingText` (`core/content.ts`), which ask the workspace for it.
  `contentUrl` alone only looks on this device.
- **A linked thing inside text:** `LinkProvider.embed`, drawn by `ui/LinkEmbed` for `![label](link)`.
- **Dragging:** files with `createFileDrop` and `DropHint` (`ui/FileDrop.tsx`), a finger with `holdToDrag` (`ui/touchDrag.ts`).
- **Files from other channels:** a `FileSource` offers them (`ClientPlugin.sources`), `ChannelContext.sources` reads them,
  `media/sources` with `SourceTree` lists, links and follows new versions.
- **Pages of other channels for a language model:** a `ReferenceSource` offers them (`ClientPlugin.references`),
  `ChannelContext.references` reads them. `markdown/sections.ts` cuts a page at its headings. The code view's `DocsPanel`
  shows them as a tree with ticks.
- **Folders on disk:** `plugins/diskKit.ts` (`outputHash` for pictures and exports kept without channel sync, decision 0119).
- **Credits:** `Credit` in `core/credits`, `CreditSource` (`ClientPlugin.credits`), `core/creditList`, on screen `ui/Credits`
  and `media/TimelineCredits`, `core/photoCredit` for found photos. Work made of other work keeps the credits of all of it.

## Sound, video, pictures and AI

- **Timelines:** `media/`: `createTimeline`, `createPlayback`, `createClipAudio`, `createRows`, drawn by `TimelineBar`,
  `TimelineTracks`, `TrackHead`, `RegionBox`, `Waveform`; `regions.ts` for edits, `audioEngine` for mixing, `pickedSound`,
  `MixPanels`, `timelineKeys`, `timelineLinks`, `library`, `Slider`, `media.css`. A channel brings its rows and what its
  regions show.
- **Effects:** `{ type, on, values }` everywhere (`media/effectSettings`), described by `EffectParameter`s, edited in
  `EffectStack`; `changedAlike` changes several at once. Values over time are keys (`media/keyframes`, `KeyMarks`).
- **Image effects:** `media/image/`, several with `effectStack`. An effect says what it does on the graphics card
  (`gpuWork`, `gpu.ts`) and also works on the CPU (`apply`). A shader never writes to `result` by index: WebGL refuses it.
- **Video files:** `media/video/` (`openVideo`, `exportVideo`). Formats the app can't decode go through
  `ChannelContext.convert`.
- **Generating:** `generate/` (`PromptTools`, `PromptForge`, `LoraList`, `FileButton`, `sampling`, `createElapsed`,
  `GenerateVideo`, `GenerateAudio`, `VoicePicker`). Work of minutes on an AI Node: `core/mediaJob`.
- **Models on this device:** `core/ai/deviceFiles`; speech to text `ctx.ai.speech`, subtitles `media/video/captions`.
- **Trying things out:** `ui/tryOut` (`onTry` of `ui/Select`), `media/SurpriseMe` with `media/surprise`, `ui/StarterTiles` for an
  empty channel, `createSnapSound` (`canvas/snap`).
- **The web:** a page in a view is `ChannelContext.showPage` (what it may do is decided in `electron/sharedBrowser.js`).
  Searching is `core/webSearch.ts`, in plugins `ChannelContext.search`; a new way to search is a `SearchProvider`, a search
  server on this computer a `SearchServer` (`core/searchHere.ts`). A plugin never starts containers or programs of its own.
  Photos: `ui/PhotoSearch` with `ui/photoFit`; GIFs and other pictures: `ui/PictureSearch`.

## Motion

- Animate everything that appears, disappears or changes; no jumps. `var(--mw-duration)` and `var(--mw-ease)`, `Collapse` for
  height, `createPresence` for exits, `mw-fade-in` for new content, FLIP when an element changes place,
  `animateLayoutJumps` (`ui/layoutJumps.ts`) when a wrapping box moves its items.
- Only `transform` and `opacity` for anything that runs often. Indicators that change many times a second have no transition.
- Nothing keeps drawing without end: no endless CSS animation inside an SVG, and canvas loops run on a timer (never
  a requestAnimationFrame every frame), redraw only what changed and stop while unseen. Decorations stop or slow
  under `:root[data-power="saving"]` or `powerSaving()`.

## Solid and packages

- Lists fed by refetches keep object identity (`reconcile(..., { key: "id" })`). Those objects change in place, so copy any
  value an undo step or later callback needs. Defaults put into a store are built fresh each time.
- `<Show when>{(x) => ...}` runs its callback once: a ternary inside never switches; use `<Switch>` and `<Match>`. A
  computation that throws during an update drops every effect queued after it: render views keyed by derived state
  under `<Show when={data}>`.
- Moving an element in the DOM resets the scroll positions inside it: keep views in place (`keptInPlace()`).
- A built-in channel view is registered with `lazyView(() => import("./XView"))` in the plugin's `index.ts`; what other
  channels use of it (exports, links, sources, skills) must not import the view. A new stylesheet goes at the end of
  `src/styles.ts` (decision 0114).
- A declared plugin's action as one commit: `Changes` (`plugins/batch.ts`). `plugins/packageKit.ts` has its package's
  followed history and `addStyle` (see `paint/package.ts`). Content in a package's view goes through `ChannelContext.files`, never
  `core/content`.
