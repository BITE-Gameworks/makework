# Writing MakeWork plugins

There are two kinds of frontend plugin.

| Kind | Where it comes from | Runs | Access |
|------|---------------------|------|--------|
| **Client plugin** | A `.mwp` package the user installs (Settings > Plugins) | In the app | Full, like any program you install |
| **Workspace UI** | A workspace plugin's `client-ui` function | In a sandboxed iframe | Only its own plugin on its own workspace |

A workspace plugin doesn't need either: any plugin without a UI is shown with a generic view built
from `describe` (its tables, an add-row form, and a form for each function).

For a channel, the app uses the first that exists: a client plugin view for the channel's type, the
workspace's `client-ui`, the generic view.

## Client plugins

An `.mwp` is a zip package containing `manifest.json`, the client module (by default `client.js`), and optional
`icon.svg` and `assets/` files. It is kept on this device in IndexedDB. The authoring example is in
`examples/plugins/notes-view/`; from `app/`, run `npm run pack-plugins` to generate its `.mwp` package.

`manifest.json` is the source of truth for plugin identity and data. The `client.js` module's default export supplies
the views and other client code; its `manifest` must have the same id and version, and package metadata fills its
manifest fields. The package's optional `minApp` prevents installation in older MakeWork versions.

```js
// client.js
export default {
  manifest: {
    id: "example.notes-view",        // a-z, 0-9, '.', '-'; must match manifest.json
    name: "Notes view",
    version: "1",
    contributes: {
      channelTypes: [{ id: "example", label: "Notes", icon: "file" }],
    },
  },
  channelViews: {
    example(element, context) {
      element.textContent = `Hello ${context.user.displayName}`;
      return () => { /* cleanup on unmount */ };
    },
  },
};
```

- **Package manifest:** `manifest.json` has `id`, `name`, `version`, optional `description`, `author`, `minApp`,
  `icon` (an SVG path in the package, drawn in the theme's text color: only its shape counts), `client` (the module path, default `client.js`), and optional `data`. Data tables are declarative; the app replays
  them without executing plugin code:

  ```json
  {
    "id": "example.notes-view",
    "name": "Notes view",
    "version": "1",
    "data": {
      "type": "example",
      "tables": {
        "example_notes_view_notes": {
          "columns": { "note": "text", "author_id": "user" },
          "channel": true,
          "authored": "author_id"
        }
      }
    }
  }
  ```

  Table names start with the plugin id normalized to lowercase letters, digits and underscores (`.` and `-` become
  `_`), followed by `_`. A table's columns use `text`, `integer`, `real`, `bool`, `json` or `user`; `json` values are
  JSON-serialized strings because the API accepts scalar values. Set `channel: true`
  for rows belonging to a channel; MakeWork adds `channel_id` if it is not listed. `authored` names a column set to
  the inserting member and fixed after insertion. `owned: true` makes rows changeable only by their creator or a
  member with Manage messages. `final: true` makes rows that nobody can change, not even the workspace owner, only add
  (as themselves, with `authored`) and delete. Tables without `channel: true` are workspace-wide and only the workspace owner may
  change them. `data.type` selects the channel type and API plugin name for these tables; by default it is the first
  contributed channel type.

  Files and images a row points at (`mwc:` references) are let go once its `deleted` column is true. Add a
  `content_until` column of type `time` to keep them on nodes until then, so the row can be restored whole; a time
  already passed removes them from nodes and members' devices at once.

  Besides `read`, `insert`, `update` and `delete`, declared tables take `batch`: a JSON list of changes made as one
  commit (all or none), where `{ "$id": n }` in a value is the id the n-th change inserted. Apps from before it don't
  have it and answer `no_handler`; make the changes one at a time there.

  When a plugin is added to a workspace, its resolved data manifest and package reference become part of that
  workspace's signed history. The registration is permanent (even after its last channel is deleted), so every
  member can replay the plugin's older table changes. Removing the installed client plugin only affects this device.

- **Installing and trust:** Settings > Plugins accepts `.mwp` files only, or a package can be dropped on the page.
  Installed plugins have an **Update from file** action; the replacement must have the same plugin id and a newer
  numeric version. Channels open in that window, hidden ones too, change to the new version's view at once and start
  afresh. A built-in's newer copy, which comes from a workspace by itself, waits until a channel is opened anew.
  Installing or updating runs the module inside MakeWork with full access to the signed-in user's data. Only install
  packages from authors you trust. A workspace can offer its stored package to members who do not have it; MakeWork asks
  before installing and identifies the author.
- **Workspace settings:** Settings > Plugins lists the workspace's registered data plugins and indicates whether
  each client plugin is installed on this device. Members with Manage workspace can add an installed plugin's data
  schema. Updating the plugin in the workspace (a newer version) may add tables and columns, but never remove or
  change them; rows from before it read null in the new columns. A plugin this device has in a newer version gets
  an **Update to version N** action next to **Update from file**. Disabling or removing a plugin there keeps its channels and
  data; **Enable** or **Restore** brings it back.
- **Versions:** a plugin's `version` is one whole number (`"1"`, `"2"`, ...), raised by one for each released change;
  a higher number replaces a lower one. The pack script and the app's package build refuse anything else. Older
  packages with dotted versions (`1.2.0`) still install and compare, and `2` counts as newer than any `1.x.y`.
  Built-in plugins without a package use the app's version; one that ships a package keeps its own in
  `manifest.json` and raises it when the package changes. Sear has no package but a version of its own, written like
  the app's (`1.0.5` in its `manifest.json`): raise the last number with each released change to it.
- **Built-in plugins with a package:** a built-in channel type can keep its data like an installed plugin and
  ship its own `.mwp` (`registerBuiltIn(plugin, { workspacePackage })`, decision 0048). Its folder has a
  `manifest.json` (identity and tables, the source of truth) and a `package.ts` (the package's entry);
  `import("virtual:mwp/<folder>")` builds the package with the app (`app/vite.packages.ts`). The first channel of
  the type adds the plugin to the workspace, so apps without it built in install it from there. Someone without
  Manage plugins can make that channel too: the app of a member who has it then adds the plugin, at once or when it
  next opens the workspace (`addPluginsOfChannels`, decision 0124). When the built-in
  is newer than the workspace's copy, the app updates the workspace by itself when a member with Manage plugins
  opens it (`keepBuiltInsCurrent` in `plugins/workspace.ts`), and its channels offer the update to such members
  too; raise the version in `manifest.json` whenever its tables or package change. When the workspace's copy is
  newer than the built-in and signed with MakeWork's key (`plugins/packageSignature.ts`), every member's app takes
  it in the built-in's place without asking (`updateBuiltIn` in `plugins/registry.ts`); unsigned packages never
  replace a built-in by themselves. Release builds sign the packages with the `MAKEWORK_PACKAGE_KEY` secret and
  publish `package-signatures.json`, which the hosted web app's build attaches to its identical packages. Docs,
  design, diagram, sheets and tasks keep their built-in tables this way (decision 0058).
- **Channel types:** `id` is the name of the workspace plugin behind the channel. `icon` is an icon name
  (`app/src/theme/icons.tsx`) or a `data:image/svg+xml` URL. A later plugin replaces an earlier one's type.
  `keepAlive` controls that: omitted keeps the view as it was until the window's kept-view bound lets it go, a
  number (seconds) keeps it that long after the user was last in the channel (the browser uses 600), and `false`
  mounts it fresh on every visit. `keepAliveAway` (seconds) is a shorter time that applies while the app's window is
  hidden too (in the tray, minimized), for views that hold a lot (the browser uses 60). `ownWindow: false` keeps the
  type's tabs in the main window: the view can't be popped out into a view window (voice uses this, since calls and
  their media stay in the main window).
- **Channel views** get an empty element and a context:

  | Field | |
  |-------|--|
  | `workspace` | `{ id, name }` |
  | `server` | `{ id, name }` (deprecated alias for `workspace`) |
  | `channel` | `{ id, name, type, category }` |
  | `user` | `{ username, displayName }` |
  | `users` | Profiles on the workspace: `me()` (your id), `get(id)`, `list()`, each `{ id, username, displayName, color }`, and `assignable()`: who work can be given to (people, and bots set to be assignable). |
  | `api` | Client pinned to the channel's plugin: `call(action, args)`, `read(table, where)`, `insert(table, values)`, `update(table, values, where)`, `delete(table, where)`, `describe()`, `onEvent(handler)` (returns an unsubscribe function). Errors carry `code` from API.md. |
  | `asset(path)` | Reads a file from this plugin package (for example `"assets/logo.svg"`) as a data URL, or returns null if it is unavailable. |
  | `openSidePanel(title, mount)` | Opens the side panel; `mount(element)` works like a view and may return a cleanup. |
  | `closeSidePanel()` | |
  | `openFile(file)` | Opens a file in the best viewer. |
  | `files` | Files kept in the channel's content (missing in sandboxed views): `upload(file, post)` stores a file and hands `post` its `{ url, name, mime, size, thumb }` to write into the plugin's rows; `src(url)` is a URL to show it (fetched when missing); `open(file)` opens it in the viewer. Members fetch what the channel's rows point at. |
  | `target()` | The object a followed link points at, `{ kind, id }`, or null. A new object each time a link is followed, so watch it and scroll to or open that object. |
  | `linkTo(target?)` | A `makework://` link to this channel, or to `{ kind, id }` in it. |
  | `openLink(url)` | Follows a `makework://` link. |
  | `openContextMenu(event, entries)` | A right-click menu: entries `{ label, icon?, action, disabled?, danger? }` or `"separator"`. |
| `openUserMenu(event, userId)` | The app's right-click menu for a member (profile, copy name, ...). |
| `markdown`, `editor`, `reactions`, `web` | Parts the app draws into an element of your view, so they look and behave as everywhere else: `markdown(element, { breaks?, files? })` shows markdown (`set(source)`; `files` has `image(path)` and `open(path)` for a document's relative pictures and links), `editor(element, options)` is the rich text editor writing markdown (`value`, `placeholder`, `minRows`, `onSubmit`, `onBlur`, `onKeyDown`, `onPasteFiles`, `actions`; returns `focus`, `clear`, `markdown`, `setMarkdown`, `insertText`), `reactions(element, { placement?, onToggle })` is a reactions bar with its emoji picker (`set(reactions)`), and `web(element, options)` is the overview's web. Each returns `dispose()`. |
| `toggleSidePanel(key, title, mount)` | For buttons that open a side panel: opens it, or closes it when the panel named `key` is already open. `openSidePanel(title, mount, key?)` only opens; `isSidePanelOpen(key)` is reactive, for showing the button as active. A channel's panels close when the user leaves it. |
| `active()` | Whether the view is shown (reactive). False while a channel type with `keepAlive` keeps it open, hidden, after the user left; presence and cursor are held back meanwhile. |
| `presence` | Live state shared with the other members who have the channel open, never stored: `set(object or null)` sends yours (rate-limited), `others()` gives `{ userId, state }[]` (reactive). The key `cursor` is reserved. |
| `cursors` | Virtual cursors, in your view's own coordinates (board or page units): `move({ x, y } or null)` on every pointer move, `others()` gives `{ userId, x, y }[]` (reactive), `draw(element, toScreen)` draws them in each member's color with their name and returns `{ redraw, remove }` (call `redraw()` after panning or zooming). Anything that joins the channel moves a cursor the same way (`cursor: { x, y }` in its presence), so later bots will show up in your view without changes. |
| `events` | Short messages to the other members who have the channel open, sent at once and never stored: `send(json)`, `listen((userId, json) => ...)` returns a function that stops listening. Each member's messages arrive in order. The shared browser sends its clicks and keys this way. |
| `can(permission)` | Whether the signed-in user has a workspace permission (`send_messages`, `edit_content`, `manage_messages`, `manage_channels`, ...; reactive). Changes without it are refused, so hide or disable those controls. |
| `playSound(name)` | Plays one of the theme's sounds: `mention`, `join`, `leave`, `peer-join`, `peer-leave`, `mute`, `unmute`, `deafen`, `undeafen`, `stream-start`, `stream-stop`, `disconnect`, `task-done`, `upload-done`, `error`, and quiet ones for editors, which members can turn off: `snap` (things line up), `finish` (an export is done). |
  | `history` | Undo/redo for this channel, kept for the session: after doing something, `push({ label, icon?, undo, redo })` where `undo` and `redo` return promises. Also `undo()`, `redo()`, `goTo(n)`, `entries()`, `position()`, `canUndo()`, `canRedo()`. `pictured?.(look)` (newer apps) gives each step a small picture: `look` returns a canvas of the work, or null, and the function it gives back stops it. Built-in views show it with undo/redo buttons, a step list and Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y. |

- **Links:** anything can link to anything with `makework://<workspace>/<channel>[/<kind>/<id>]`, written in markdown as
  `[title](makework://...)`; text shows them as chips with the object's current name. The editor's `#` picker and
  link chips ask the plugin of the channel's type through `links`:

  ```js
  links: {
    example: {   // channel type
      async resolve({ kind, id }, context) { return { title: "Buy milk", icon: "file" }; },   // or null if gone
      async search(query, context) { return [{ kind: "note", id: 1, title: "Buy milk" }]; },  // query is lowercase
      // Optional: draws the object where markdown embeds its link (`![label](makework://...)`), kept up to date, and
      // returns cleanup. Without it, an embedded link shows as a chip. Chat draws messages this way (replies, forwards).
      embed({ kind, id }, context, label) { return (element) => { element.textContent = "Buy milk"; }; },
    },
  },
  ```

  Chat replies and forwards are such embeds anywhere in a message's text, each drawn where it stands:
  `![Reply](<message link>)` or `![Forwarded](<message link>)` (`messaging/quotes.ts`). They show the quoted message as it is now, so they follow its
  edits; private messages use `makework://dm/message/<id>`, drawn from the conversation on the device.

- **Conversations in any channel:** one plugin can offer a conversation that other channel types show beside their
  own view (a voice channel's chat): `conversation: { type: "chat", view }`. The host gives other views
  `context.conversation(host?)`, a mount drawing that view with the channel's context and the API of `type`, kept
  under the channel's own id. A `SidePanelHost` takes the side panels it opens (search, threads) into the hosting view. Links into such a channel are also resolved and embedded by the conversation type's `links`.

- `context.sources` (missing in older apps) reads files kept in other channels: `channels()`, `list(channelId)`,
  `add(channelId, file)`, `watch(channelId, refresh)` and `open(channelId, itemId)`. Save the `url` of the version you
  use beside the channel and file ids, so your rows still work after the file is changed or deleted. A channel type offers its
  own files with `sources: { mytype: { linkKind, list, add } }`. Live work is offered the same way: the type's `make` renders an
  item without a `url` to a file, `sources.ready(channelId, itemId)` gives the item with its file, made when needed, and
  an item's `uses` names the files it is made from, so nothing is made from itself.
- `context.references` (missing in older apps) reads pages in other channels as markdown, to hand to a language model:
  `channels()`, `list(channelId, inside?)`, `read(channelId, id)`, `watch(channelId, refresh)`, `open(channelId, id)` and
  `search(channelId, words)` (missing in older apps), the items that fit any of the words, best first. Keep the
  ids and read again when needed, so changes count. A channel type offers its pages with
  `references: { mytype: { list(from, inside?), read(from, id), link(id), search?(from, words) } }`. Without `search`, titles are
  searched. `from` reads as whoever asks, a member or a bot, so
  use only that. Give an item that holds many others `more: true` and list those when asked (`inside`), and give a text saved from
  the web its address (`web`). Write offers its pages and saved sites, and the code view hands them to its AI.
- **Credits:** a channel type says what its work is made with through `credits: { mytype: { list(context, { items, all }) } }`,
  and gets "Export credits" in the menus of its channels and their categories. Each credit is
  `{ title, author, license, source, made, link }`: `made` names the AI model and voice, and `link: { channelId, itemId }`
  a file of another channel, whose own credits the app adds. `items` are ids as in the type's `sources` (null: the whole
  channel); `all` also asks for what is kept but not used. Give one with only a title for a file nobody has credited, so it
  shows as still to be sorted out, and none for work made in the channel itself. A view gets the credits of one of its
  items, links followed, with `context.credits(itemId)` (missing in older apps).
- `context.convert` (missing in older apps) runs ffmpeg: `aac(sound)` makes an .m4a, and `video(url, onProgress)` gives the
  URL of a copy that the app can decode.
- **Connected channels:** a channel can be connected to another one and mention what is newest there, without either
  plugin knowing the other. A task board is connected to the version control channel its work happens in this way. The
  type that is connected to offers `mentions`:

  ```js
  mentions: {
    example: {   // channel type
      noun: "note",
      // The newest `limit` that match `query`, as links (`links` resolves them). `read` reads the plugin's own tables.
      async recent(query, limit, { channelId, read }) { return [{ kind: "note", id: 1, title: "Buy milk" }]; },
      // Optional: what they can be narrowed to; `recent` then gets the chosen one as `part` beside `read`.
      parts: { noun: "folder", plural: "folders", async list({ channelId, read }) { return ["Home", "Work"]; } },
      work: (channel) => `Write the notes in ${channel}.`,   // optional: tells agents how to work there
    },
  },
  ```

  A view finds such channels with `context.connectable.list()` and what is in one with
  `context.connectable.recent(channelId, query, limit, part)` (`parts(channelId)` lists what to narrow it to, missing in
  app 1.1.1 and older), and keeps the connection in a table of its own. Older apps
  have no `connectable`, so packages check for it.

  `context` has `workspace` (`server` remains a deprecated alias), `channel`, `user`, `users` and `api` like a view's. When a link opens the channel, the view
  gets the object in `context.target()`.

- **Live exports:** a plugin can make selected content available in other channels with `exports`, keyed by channel
  type. Export links use `makework://<workspace>/<channel>/export/<id>`; in Markdown, image syntax mounts the live
  preview while a plain link remains a link chip. Export rendering receives the reader's channel context and API
  permissions. Providers update their mounted element when source data changes and return cleanup when unmounted:

  ```js
  exports: {
    example: {
      async list(context) {
        return [{ id: "summary", name: "Summary", kinds: ["image", "svg"] }];
      },
      render(id, kind, context, element) {
        const update = async () => {
          const rows = await context.api.read("example_rows");
          element.textContent = `${rows.length} rows`;
        };
        void update();
        const off = context.api.onEvent(() => void update());
        return off;
      },
      async file(id, format, context) {
        return { name: "summary.svg", blob: new Blob(["<svg/>"], { type: "image/svg+xml" }) };
      },
    },
  },
  ```

  `list` returns `{ id, name, kinds }` entries (`image`, `svg`, `table` or `text`). `render` mounts the requested
  representation into an element; embeds are only mounted while visible. The link picker includes matching exports;
  typed `$` it lists only exports (and the channels that have them, to narrow to one) and embeds the chosen one. In the
  picker Tab completes the word being typed (`#des` Tab `/lay` Tab reads `#design/layer`) and Enter links. The
  render context's `files` shows files of the source channel.
  `file` is optional and lets disk layouts or download actions materialize a selected format.
  A click on an embedded picture opens it in the image viewer, and the link under it opens what `link` gives for the
  export's id (`{ kind, id }`, optional) in its channel, or just the channel.

- **Overview:** the workspace's Overview shows every channel as a card, joined to the channels it links to. A plugin says
  what its channels hold with `overview`, keyed by channel type:

  ```js
  overview: {
    async example(context) {
      const notes = await context.rows("example_notes");   // this channel's rows
      const comments = await context.rows("example_comments", { column: "note_id", ids: notes.map((n) => n.id) });
      return {
        content: [{ title: "Notes", items: notes.map((n) => ({ title: n.title, icon: "file", target: { kind: "note", id: n.id } })) }],
        stats: [{ value: notes.length, label: "notes" }, { value: comments.length, label: "comments" }],
        members: [{ userId: 7, count: 12 }],   // or { name, count } for people who aren't members
        contribution: "note",                  // what `count` counts, in the singular
        // Searched for links to other channels; `in` names what holds the link.
        texts: notes.map((n) => ({ text: n.body, in: () => ({ title: n.title, icon: "file", target: { kind: "note", id: n.id } }) })),
      };
    },
  },
  ```

  `context` is the one `links` get, with `rows(table, by?)`: tables are read once for all channels of the type, so use it
  instead of `api.read`. Put the most interesting groups, items and stats first (a card shows three), and only read: a call
  that writes would change the workspace for everyone who looks. An item without `target` opens the channel, and a stat
  whose value is a `Date` shows as the time since. A type without `overview` shows only its exports.

- **File viewers:** declare them under `contributes.viewers` and implement them under `viewers` with the same id.
  The best match by `mimeTypes` (`"image/*"` wildcards work) or `extensions` opens the file; later plugins win, and
  the user can switch with "Open with". The built-in CSV viewer shows a table (up to 500 rows and 50 columns)
  and can switch to raw text. In Files, "Open in Sheets" imports a copy into a new sheet in a writable Sheets
  channel. Editing that sheet leaves the CSV unchanged. A viewer gets an element and the file:

  ```js
  contributes: { viewers: [{ id: "csv", label: "Table", mimeTypes: ["text/csv"], extensions: ["csv"] }] },
  viewers: {
    async csv(element, file) {          // file: { name, mimeType, size, read() -> Promise<Blob>, src?() -> string | null }
      const text = await (await file.read()).text();
      element.textContent = `${text.split("\n").length} rows`;
    },
  },
  ```

  `src()`, when the file has one, is an address the content loads from directly (stream media from it rather than
  reading the whole file). Channel views open files with `context.openFile(file)`. Give the file `previous()` and
  `next()` (`around` in `core/files.ts`) when it is one of several pictures: the viewer then steps through them, also with
  the arrow keys.
- **Styling:** use the theme variables so the view follows the user's theme: `--mw-accent`,
  `--mw-accent-text`, `--mw-text`, `--mw-text-muted`, `--mw-text-disabled`, `--mw-border`, `--mw-link`,
  `--mw-warning`, `--mw-success`, `--mw-light`, `--mw-dark`, `--mw-darker`, `--mw-font-ui`, `--mw-font-code`,
  `--mw-font-size`, `--mw-corner`, `--mw-border-width`, `--mw-gap`, `--mw-duration`.
- Built-in and installed plugins are listed separately in Settings > Plugins. Either kind can be disabled; installed
  plugins can also be removed from this device.
- **Settings:** a plugin lists its settings in `settings` (types `heading`, `text`, `secret`, `toggle`, `number`,
  `select`, `suggest`: a text field whose suggestions the plugin fetches, e.g. a server's models, and `custom`: a
  `render()` of the plugin's own, e.g. a list of downloads. A package has its own copy of Solid, so its `custom` settings
  have `mount(element, context)` instead: `context.setting(key)` and `context.set(key, value)` read and keep any value of
  the plugin's, and the function it returns cleans up). Settings > Plugins shows them under a "Settings" arrow
  at the bottom of the plugin's card. Values are kept on this device; views read them
  with `context.setting(key)` (reactive, the declared `default` when unset) and secrets with `context.secret(key)`
  (system keychain on desktop). `when` hides a setting that doesn't apply, `desktop: true` shows it only in the app.
  What a whole workspace shares goes in `workspaceSettings`, a component drawn in Workspace settings > Plugins, which
  syncs its own values.
- Workspace credentials (Workspace settings > Credentials) are read by name with `context.credentials.secret(name)`, for
  members who hold them. A plugin not by MakeWork (neither built in nor signed by MakeWork) asks the member first, once
  per credential on that device (`core/pluginCredentials.ts`); Settings > Plugins lists what was allowed, with Revoke.
- `context.pictures` finds GIFs (KLIPY) and photos (Unsplash) through the user server, when it has their keys
  (`on(source)` is reactive): `search(source, query, page)` and `fetch(source, picture)`, which gives a `File` and tells
  the source it was used. `ui/PictureSearch` draws the search and its results (the message box's GIF button);
  `ui/PhotoSearch` adds Unsplash's credit and a fit choice (`ui/photoFit`), used by paint's Find a photo section and
  design's Photos panel.

  ```js
  settings: [
    { type: "toggle", key: "sounds", label: "Play sounds", default: true },
    { type: "text", key: "server", label: "Server address", placeholder: "http://localhost:8080", when: (v) => v("sounds") === true },
  ],
  ```

- **Web search:** a view searches with `context.search` (older apps have none, so packages check for it):
  `find({ query, category?, time?, language?, page? }, signal?)` gives `results`, `answers`, `suggestions` and `from`
  (what answered), `read(url)` a public page's text, and `ready()` says whether anything here can search. A plugin adds
  a way to search, for views and agents alike, with `search`; the app asks every plugin that is `ready` before its own
  ways (`docs/ai.md`, Web search) and goes on to the next when one throws:

  ```js
  settings: [{ type: "text", key: "address", label: "Your search server" }],
  search: {
    ready: (context) => !!context.setting("address"),
    async search(query, context, signal) {
      const found = await (await context.fetch(`${context.setting("address")}/search?q=${encodeURIComponent(query.query)}`, { signal })).json();
      return { results: found.map((f) => ({ title: f.name, url: f.link, snippet: f.text })), answers: [], suggestions: [] };
    },
  },
  ```

  `context.fetch` only reaches servers the person typed into one of the plugin's `text` settings, and the plugin's own
  search server (below). On desktop it goes through the app, so the server needs no CORS headers; in a browser it does.
  A reply may say `from`: what answered, when it isn't just the plugin.

- **A search server on this computer:** the desktop app can run SearXNG for a plugin with `search`, in a container only
  this computer reaches (`docs/ai.md`, On one computer). The plugin offers it with `SearchServer`: `context.search.server`
  in its views, `context.searchServer` in a `custom` setting's `mount`. `watch(onState)` tells its state now and at every
  change, `setOn(on)` turns it on or off, and `start`, `again`, `update` and `remove` (the download) do the rest. While it
  is on, searches get `context.server()`, which starts it when needed and gives its address:

  ```js
  search: {
    ready: (context) => !!context.server,
    async search({ query }, context, signal) {
      const address = `${await context.server()}/search?format=json&q=${encodeURIComponent(query)}`;
      const found = await (await context.fetch(address, { signal })).json();
      return { results: found.results.map((f) => ({ title: f.title, url: f.url, snippet: f.content })), answers: [], suggestions: [] };
    },
  },
  ```

  The web and phone apps and older ones have no `SearchServer`, so check for it. It runs SearXNG and nothing else: a
  plugin can't start other containers or programs.

- **A live web page:** `context.showPage(element, url, onChange)` fills `element` with a page that works as in a browser
  (older apps have none, so packages check for it). It gives `back`, `forward`, `reload`, `focus` and `close`, once
  there is something to see: a loading shape can lie under `element` until then. `onChange` gets the page's `url`,
  `title`, `loading`, `canGoBack`, `canGoForward` and, when there is no page to see, `error` with the reason for the
  person. It gives `null` where nothing can show one: in the web and phone apps without an AI Node that opens web pages
  (`docs/ai.md`, Web pages):

  ```js
  const page = await context.showPage?.(element, url, (state) => { address.textContent = state.error || state.url; });
  if (!page) element.textContent = (await context.search.read(url)).text;
  ```

  It is private browsing, for that view alone: cookies and logins stay in memory and are wiped when the view closes.
  Pages get no camera, microphone, location or notifications, reach only public addresses, and open new windows in
  place. While the view is hidden its page rests. The app's own keys (Ctrl+K, Alt+Left) reach `element` as if pressed
  there. For a page members look at together there is the browser channel.

- **Reading web pages:** `context.webPages` reads public pages and their parts, in the desktop app only, so check for it.
  `html(url)` gives the page as it was sent, with the address it ended at and its content type; with `{ rendered: true }`
  as it is after its scripts ran, one page at a time. `image(url)` and `font(url)` give Blobs (older apps have no `font`).
  Addresses on this computer or its network are refused.

### Ping-pong example

`examples/plugins/pingpong/` is a small runnable game showing how an installed plugin combines a declared table
with live channel state. From `app/`, run `npm run pack-plugins`, install `examples/plugins/pingpong.mwp` from
Settings > Plugins, then add Ping-pong to a workspace and create a Ping-pong channel. Install the package in each
client that should render the game; add it to the workspace when prompted so the declared table is available to
everyone.

The example keeps scores, the running state, and last paddle holders in its declared `example_pingpong_games` table.
Paddle claims use presence, so they disappear when a player leaves; positions remain after release until Stop resets
them. Grab an actual paddle to drag it; the cursor keeps its original offset from the point grabbed. Claims are sorted
by grab time and then user id, matching the design editor's deterministic holder rule.
The member who starts the game simulates
the ball and sends snapshots with `events`; if that member leaves, the lowest user id among members with the channel
open takes over. No game frame is written to the signed data log. Try it with two clients in the same channel to see
the paddles, live ball, scores, and handoff in action.

## Workspace UI (`client-ui`)

A workspace plugin registers a function named `client-ui` that returns `{ "html": "<...>" }`. The app
puts the HTML in an iframe with `sandbox="allow-scripts"` (opaque origin: no access to the app, its
storage, cookies or other workspaces) and a CSP that blocks all network access. Inline scripts and styles,
`data:` and `blob:` images work. The theme variables above are set on the frame's `<html>` and kept up to date.

The page talks to its plugin through `window.makework`, injected before your HTML:

```js
await makework.ready;                     // resolves with the context { workspace, server, channel, user }
const { rows } = await makework.request({ action: "read", table: "poll_options" });   // your plugin's table
await makework.request({ action: "vote", args: { option_id: 1 } });                  // and its functions
makework.onEvent((event) => refresh());   // change events of this plugin
```

`request` takes the API.md request fields except `plugin`, which is always the channel's own plugin.
It resolves with `data` or rejects with an `Error` that has `code`.

No mock plugin uses `client-ui` at the moment; `app/src/plugins/SandboxFrame.tsx` is the host side.

## Bot plugins

A client plugin may contribute bot types with `bots`. A bot is a workspace member with a generated user id and a
workspace record in `bots_bots`. It runs on its host member's devices (the creator, or whoever chose "Run on my
devices" in Workspace settings > Bots); when that account is open on several devices, they agree over the mesh and
the first to start the bot keeps it. Nothing about running is stored. The host signs what the bot writes, and the
policy checks it against the bot's own roles (a bot can't post where it lacks Send messages).

`start` runs again whenever the bot restarts (an app start, a settings change, another device taking over), so don't
post on start: look at the channel first (the Announcer example waits out its interval since its last post).
A restart ends what the bot is working on. A setting marked `live: true` doesn't cause one: `context.bot.config` has its
new value from then on, so read it each time instead of keeping it from `start`.
`context.log` lines stay on the running device and show in the Bots tab there.

```js
export default {
  manifest: { id: "example.reply", name: "Reply bot", version: "1" },
  bots: {
    reply: {
      label: "Reply",
      settings: { channel: { label: "Channel id", type: "number" } },
      async start(context) {
        await context.log("started");
      },
    },
  },
};
```

Bot types can declare `permissions` (`read:<plugin>`, `memory`, `presence`), `commands` and settings of type
`channel` / `channels` (empty list = any channel). An admin approves the permissions when adding the bot (stored as
`_permissions` in its settings, changeable in the Bots tab); `context.read`, `context.onEvent`, `context.memory` and
`context.online` throw without them. Commands run after `@bot /name args`; a bare mention answers with the commands
as buttons (a click posts the command as the clicking member). Memory is a key/value store per bot (64 KB, synced,
shown and clearable in the Bots tab). The built-in Taskbot, Helpbot, Gitbot, Media-bot, Image-bot and Automoderator
live in `app/src/plugins/builtin/bots/`.

`BotContext` exposes the bot record and JSON settings, the device's AI (`aiJson`, `aiImage`, `aiUpscale`,
`aiImageModels`, `aiVideo`, `aiVideoModels`), `post` with attached `files`, the signed plugin API, channel/message lookup, `send`,
`openChannel`, `openLink`, and `log` (kept on the running device). A bot handle is its type plus a per-type number, such as
`@replybot#1`; the bot's chosen (or generated) nickname is displayed after it, with a MakeWork badge. `fuzz` is
optional and is used by Tester-style bots to run a plugin's own deterministic checks. Bots should stop timers and
subscriptions from the cleanup function returned by `start`. The `examples/plugins/bots/` package contributes the
`Reply`, `Announcer`, and `Tester` types; it is not installed by default. From the repository root, run
`node app/scripts/pack-plugin.mjs examples/plugins/bots examples/plugins/bots.mwp`, then install that package in
Settings > Plugins before creating bots of those types.

## Editing on desktop

Docs offers Preview, Edit and Split. The Markdown toolbar formats the selected text. Heading and List
work from the start of the line. An empty page has an Edit page button for people who can write.

Design remembers collapsed inspector sections on this device. Linked colors follow the page palette.
The website example links its text, backgrounds and accents in newly created Explore workspaces.

Paint shows the active layer, image dimensions and the zoom relative to physical screen pixels.
Use 1:1 for pixel inspection. Undo and redo follow the affected picture across open tabs. A wet stroke
continues to move until it settles or another tool takes over. Undo finishes it and waits for the patch
to be recorded. Multiple brush passes that share a running simulation form a single history entry.

## Paint effects

A client plugin can export an `imageEffects` array alongside its manifest. Each entry needs a label and a synchronous
`apply(image, amount, values)` function. The optional `category` groups filters in Paint's Effects tab. Reuse an existing
category or supply your own. Uncategorised filters appear under Other.

The Effects panel searches by name and remembers four recent choices on this device. Search results
and recent choices use a small sample with the default parameters for effects without external inputs.

Paint starts each preview with fresh ImageData for the selected rectangle on the active layer. Visible effects
run from top to bottom on the same buffer. Edit its RGBA bytes in place. Each instance has independent controls.
Paint saves drafts per layer on this device, matching effects by category and label. Apply writes the visible
result to the layer in one undo step and clears the draft, including hidden entries.

Without parameters, the Amount slider supplies a number between 0.01 and 1. Declare a `parameters` array to replace
that slider with individual controls. The third argument contains their current values by key. Each control needs
a unique key, label and default.

| Type | Fields | Value |
| --- | --- | --- |
| `number` | `min`, `max`, optional `step`, `suffix`, `scale` (what the shown number is multiplied by) and `curved` (more of the slider for small numbers) | Number in the specified range |
| `color` | No additional fields | Hex string such as `#4080ff` |
| `choice` | `options`, an array of strings | One of those strings |
| `layer` | Default 0 | Layer id, or 0 for the current stack input |
| `palette` | Default 0 | Palette id, or 0 for extraction from the image |

Layer and palette controls store ids in the draft. Paint passes an optional fourth argument to `apply` and
`previewSteps`. For a nonzero choice, `inputs.layers[key]` contains a copy of the corresponding rectangle from
the selected layer and `inputs.palettes[key]` contains a list of hex colors. Zero leaves the entry absent so
the filter can use the current image. A missing source blocks preview until the user replaces it or hides the step.

A filter can supply `presets`, an array of objects with a `label` and a `values` object keyed by parameter.
Choosing one starts from the defaults, applies the listed values and leaves all controls editable.

Paint handles the selection mask, preview, undo and synchronization. For expensive filters, the optional generator
`previewSteps(image, amount, values)` should produce the same output, yielding progress from 0 to 1 periodically
so a newer preview can cancel it. Release resources in a finally block. Apply uses the finished preview.

See [Paint Patterns](../examples/plugins/paint-patterns/client.js). From the repository root run
`node app/scripts/pack-plugin.mjs examples/plugins/paint-patterns examples/plugins/paint-patterns.mwp`.
Install the package in Settings > Plugins. In Paint > Effects, Patterns contains Grid and Checkerboard.
Both patterns have cell size and offset controls. Grid draws colored lines at the chosen thickness and preserves the
pixels between them. Checkerboard fills the area with two chosen colors. Style contains Posterize, with controls
for the number of levels per color channel and the blend with the original.

### New tab previews

Go to, assignments and mentions appear in a grid. Each channel with matching
items gets its own card. Folding its list preserves the card's footprint. Narrow
screens show a swipeable row with a tab for each card.

Not every channel gets a card. Pinned channels come first, then the open workspace's. Hidden channels are left out,
and so are channels whose content didn't change in the past week (`core/channelActivity.ts`, from the signed log;
workspaces without a log on the device show all). Other workspaces only show when they were ready as the tab opened,
so cards don't appear while someone reads. Pin and hide from a card's menu or the channel's right-click menu (kept
on the device, `core/sidebar.ts`); Show all in Go to lists the rest.

`ClientPlugin.preview` is keyed by channel type. Each provider supplies a label,
icon and an `items` function receiving an `OverviewContext` and returning a
promise of `PreviewItem[]` in display order. Use `context.rows` for grouped reads.
Include a link target to open an individual item, or provide a `mount` function to
render its own content. Tasks lists open assignments, and Chat shows up to three
recent mentions, including group mentions allowed by notification settings.

For a custom card, provide `ClientPlugin.homeCard` keyed by channel type. The
host creates one card per visible channel and passes its scoped API, dataset
access, an `active()` accessor and an `open()` shortcut. Set `wide` for a full row.
Each dashboard contributes a wide Metrics card. Expand a feed name to manage its connection for all its widgets. Live feeds require a separate
connection in this view and stop polling while the card is out of view.

### Sheets

A cell is typed in directly or in the formula bar; Enter, Tab or picking another cell saves it. Copying puts what the
cells show on the clipboard for other programs, and keeps formulas and styles for sheets here (`sheets/cellClip.ts`).
References in pasted formulas move along unless they are fixed with `$`; cut cells keep referring to the same cells, and
the other formulas of the sheet follow them. A
selection that holds the copied cells several times is filled with them. A leading `'` keeps text as it is written.

Dropdowns, checkboxes and conditional formatting move with their cells when rows or columns are inserted or deleted,
which can be undone. Undoing leaves alone what others changed meanwhile. An empty cell counts as 0 in a calculation, and
dates can be added to and subtracted. A selection with several numbers shows their sum and average next to the sheet's
size.

### Sound

A sound channel has a library of sounds and any number of timelines, laid out like Paint: the library on the
left, open timelines as tabs, and panels on the right. Import audio, drop files on the library, record from the
microphone, or search Freesound in the Find panel through a configured user server. A Freesound result is stored as
its high-quality MP3 preview with its creator, license and source URL. **Only for commercial use** leaves out non-commercial
licenses, and an author can be hidden from every search (both kept on the device, `sound/foundSounds.ts`).

Pause keeps the playhead position, including inside a loop. Stop returns to the start of the range
when looping and to zero otherwise. The ruler switches between time and beats independently of snapping.
The height slider and waveform magnification change the display only. The track meters show individual
levels and the output clip indicator stays on until cleared. Export can normalize each rendered file
independently to 99% peak.

A timeline holds tracks of regions. Drag a sound from the library onto a track, or below the last track for a new
one. Drag a region to move it (Alt copies, and it can move between tracks), its edges to trim, and the dots at its
top corners to fade. Drag on the ruler to select a range, which loops with L, exports on its own, or is deleted
from every track with Shift+Delete. S splits at the cursor. Snapping follows the tempo's bars and beats, the cursor
and other regions' edges, with a moved region's start or end; Shift ignores it. Ctrl+C, X and V copy, cut and paste
regions, also into another timeline of the channel: they land at the cursor from the picked track down, and the cursor
moves to their end. A region's right-click menu has these too. Several regions moved together keep their distances.

Regions have volume, fades, speed (pitch follows) and an effect chain; tracks have volume, pan, mute, solo, stereo or
mono (channels mixed down) and an effect chain; the Mix panel has the master volume and chain. Effects cover level
(amplify, normalize, compressor, limiter, gate, tremolo), filters (low, high and band pass, notch, 3-band EQ,
telephone, filter sweep), space (echo, ping-pong, reverb, chorus, flanger, phaser, stereo width), character
(distortion, bitcrusher, ring modulator, robot) and edits (reverse, invert, mono, swap channels, stutter, DC offset).
Normalize, gate, bitcrusher, ring modulator, robot and the edits change a region's own samples, so they are offered
for regions only. Playback and export build the same Web Audio graph, so they sound the same: playback lets echoes
and reverb ring out at the end, loops run on without gaps, and sliders are heard and shown while they are dragged.
Each action (a split, a cut, a drop onto a new track) is one undo step; deleted timelines, tracks, regions and sounds
come back with undo.

While audio AI is on, the Generate panel makes music, sound effects and speech, and changes what is selected: in a new style, with a part
made anew, carried on, with another instrument, or split into stems ([ai.md](ai.md), Audio models).

The download button over the timeline saves the mix as WAV. The Export section of the Mix panel renders the whole
timeline or the selected range as WAV (16 or 24-bit, or 32-bit float, at 44.1 or 48 kHz), in stereo or mono, as one
mix, one WAV per track (stems) or a single track, a new sound in the library, or a `.timeline.json` with tracks,
regions, effects and credits (creator, license and source) for tools and game engines. It lists the credits of the
sounds used and warns about sounds whose license rules out commercial use.

### Video

A video channel has a library of clips and any number of timelines, laid out like Audio. It is a desktop tool: a
browser that can't read videos frame by frame shows a notice. A clip is a video, a picture, a sound, another timeline, or several cameras that filmed the
same scene (lined up by their sound). Clips come from files, from connected channels, or from the Generate panel, where a
result carried on from an earlier one is placed after it.

Dragging, trimming, snapping, splitting, fades, track mixing and sound effects are the ones Audio has. Video adds slipping
a clip's content, rolling a cut, closing gaps, holding a frame, detaching sound, and cutting between cameras with 1 to 9.
Each clip has a place, size, angle, crop, opacity, blend mode, speed (which may change over time), transition, mask and
effects; nearly every value can have keys. An adjustment clip applies its look to everything below it. A mask can follow what
it covers, a title can follow the mask, and Steady cancels a shaky camera. The Look panel has color grading, color
tables (.cube) and scopes; Color to alpha keys out a green screen.

Subtitles are titles marked as such: write them, split a text into them, have them written from what is said (Add >
Subtitles from speech, for the selected range or the whole timeline, `ai.md`, Speech to text), or import and export SRT
and VTT.

A Video channel's timelines are offered to other channels as MP4 files, which other Video channels can place as clips.
One is made when it is first used, and again once its timeline has rested for a minute after a change while its channel
is open.

Large videos get a small copy to edit with (Sync previews, per channel), and members fetch only that until they export.
Render preview keeps a finished picture of a heavy part for smooth playback. Export writes MP4 or WebM, the
whole timeline or the selected range, straight to disk; also a frame, the sound as WAV and the subtitles.

### Trying things out

- An empty channel offers starters (`ui/StarterTiles`): a beat, a short clip, a drawing to color in, a poster. They are drawn or synthesized
  in each plugin's `starter.ts`, so nothing is downloaded.
- Pointing at an effect, preset or transition for a moment shows it on the work (`ui/tryOut`), and leaving takes it back.
- **Surprise me** (`media/SurpriseMe`) tries a mix of effects from `media/surprise.ts`: roll again, or keep it.
- The history shows a picture of each step to go back to.
- A quiet sound and a dashed line mark things that line up, and a finished export is celebrated (`ui/flourish`).
  **Settings > Audio > Sounds while editing** turns the sounds off. Decision 0127.

### Tools of the editors

Image, Design, Audio and Video show their tools with `ui/ToolPalette`. The buttons at its end show the tools' names and
move them: into the bar, beside the editor, or popped out as a panel to drag around. Each kind of editor remembers this
on the device. They start beside the
editor with names. Narrow screens always have them in the bar. Pointing at a tool says what it does. Audio and Video
have tools that try something with one click (fades, faster, backwards, echo, slow zoom); clicking most of them again
takes it back.

### Saved sites (Write)

**Clone documentation** in a docs channel's header copies a documentation site for everyone in the channel to read without
a connection (decision 0143). It takes a link and copies that page, its section (the usual choice) or the whole site: 500
pages unless set otherwise, 2,000 at most, and 100 MB. It goes on while other channels are open, and says at the end what
was left out. It needs the desktop app; reading works everywhere.

Sites are listed below the channel's pages, in the order of the site's own menu. A page shows as **Saved** (as it looked,
without scripts), **Text** (markdown) or **Live** (`context.showPage`), and the search field looks through the titles and
text of the open site. Its menu has Update, which replaces the copy, Copy link, Open original and Delete, which undo brings
back. A page's Copy makes it a normal page of the channel. In the workspace's folder a site is `_sites/<title>.zip`.

The cloner is in `plugins/builtin/docs/clone/`: `crawl` and `scope` find the pages, `outline` puts them in order, `copyPage`
and `toMarkdown` write them, `archive` packs them, and `frame` makes the document that shows one. Agents have
`docs_site_clone` (which also needs web access), `docs_site_search` and `docs_site_read`.

### Dashboard

A **Spider** widget draws groups as shapes on axes around a center. Its axes are the groups, or with **An axis for each
value field** the numeric fields, each on its own scale, to compare things by their stats (up to six at once).

Start in Sources. Choose Tasks, Git, Sheets or Objects, paste or import a JSON
or CSV snapshot, or enter an HTTPS JSON endpoint. For nested JSON, set the
path to a collection such as `results.items`. CSV uses the first row as headings.
Snapshots are shared with dashboard readers. An external feed must permit browser
requests. Its URL is shared, so leave credentials out. Connect in Sources to start
refreshing it locally; a feed without authentication connects again on its own
on that device until Disconnect. For authentication, choose Bearer or X-API-Key,
then pick a workspace credential (Workspace settings > Bots): members who hold it
connect on their own. Without one, the token is asked for when connecting and
stays in memory in that view, outside shared settings. A change of address or
authentication method requires a new connection. The endpoint must allow the
selected request header. Hiding the view pauses requests. The last result a
member fetched (up to 200 KB, at most every 10 minutes) is kept in the channel,
so members who can't fetch the feed see it too. Undo and redo cover moving,
resizing, adding, editing and removing widgets and sources.

Sheets contributes grid rows with the first row as headings, calculated values, sheet name and row
number. Filter by Sheet to work with one grid. Objects contributes one row per object with its type,
key and field values. Linked objects and files appear by name.

In Metrics, add a widget and choose a source. Suggested widgets use the available fields.
Grouped counts can show empty categories, including empty board columns, object types and
sheets. Turn off Show empty categories to hide them. To track repository activity,
choose a line, group commits by date and select Count. For failed tests, supply a
CI feed with date and failure count fields, group by date and sum the failures.
Git provides commit history, not test outcomes. Values plots individual rows.
Scatter uses two numeric fields. A table or JSON view shows the data directly.
An individual widget filter matches one field exactly. The editor previews
changes before saving.

Line, bar, scatter and stacked area charts accept up to six numeric series.
Alternatively split one measure by a field such as game version. Stacked areas
show totals or percentages of each observation. Median and Percentile use
linear interpolation between sorted numeric samples. Select decimal precision
and units for displayed values. Fraction to % multiplies ratios by 100, while %
labels numbers that are already percentages. MB and GB label the input units.

The Filters bar applies an inclusive ISO date range and exact matches across
widgets before aggregation. Each filter only affects sources containing its
field. The 30, 60 and 90 day ranges end at the latest date in the selected
field. Filters are local to the view and do not change shared widget settings.

Use Arrange to reorder widgets with the grip or arrow buttons. Edit a widget to
set its width and starting column on the 12-column grid and its height in rows.
Narrow screens stack widgets in order. Expand a widget to inspect it alone.
Remove or reconnect dependent widgets before deleting their source.

A plugin can contribute `ClientPlugin.datasets`, keyed by channel type and then
stable dataset key. Each provider has a label and a `read(LinkContext)` function
returning an array of records with scalar fields. An optional second argument is a callback
for reporting category names by field, including categories with no records. Clients use the optional
`ChannelContext.datasets` interface to list, watch and read visible datasets. A provider's `widgets` are the graphs
that **Start from a channel** adds to a dashboard, together with the source, as one change (version control, socials).
Its columns must be the same in every row, whatever the channel holds.

### Search (Sear)

Sear (`builtin/sear/`) adds the Search channel: a search field, what to search (web, news, code, science, images or
videos) and how old it may be, and results to read there or send to another channel. A result shows its site's first
letter instead of its icon, since loading icons would tell every site in the list. What is searched for and opened
stays in the view: nothing is saved in the workspace, so Sear declares no data and ships no package. Only SearXNG
answers there: one Sear runs on this computer, else the server whose address is in its settings, else an AI Node's.
When none can, the channel offers to run one here (**Run Sear on this computer**, also a switch in its settings), or
in the web and phone apps says what to do instead.

A result opens over the results as the live page (`context.showPage`), never in a web browser, and so do the links in
it. Page and bar are one window in the theme's frame (`mw-frame`); the page itself looks as in any browser. The bar has
Back, Forward, Reload, the address, Copy link, Send to a channel, and an X that goes straight to the results. Back goes
through the pages and then to the results, where they were left. The web and phone apps show pages through an AI Node
that opens them; without one, the start of the page's text (about 6,000 characters). Narrow screens have no frame.
