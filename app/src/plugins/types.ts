// The contract between the app and client plugins. Documented for authors in docs/plugins.md.
import type { JSX } from "solid-js";
import type { PluginClient } from "../api/client";
import type { Row } from "../api/types";
import type { Credit } from "../core/credits";
import type { JsonRow } from "../system/data";
import type { SoundName, ThemeFile } from "../theme/schema";

export interface ChannelTypeInfo {
  id: string;      // the workspace plugin behind the channel, e.g. "chat"
  label: string;
  // One line on what it is for, in the new channel dialog.
  description?: string;
  icon: string;    // an icon name (see theme/icons.tsx) or a data:image/svg+xml URL
  // The shape shown while its view loads: messages, board, grid, canvas, collage, list, document, pages, voice
  // (else generic).
  loader?: string;
  // false: the view mounts fresh each visit. A number: seconds a hidden kept view is kept after it was last
  // shown, so coming back shows it as it was in the meantime. Omitted: kept until the window's bound lets it go.
  keepAlive?: number | false;
  // Seconds a hidden kept view is kept while the whole window is hidden too (in the tray, minimized), for views that
  // hold a lot (a web page's own process). Omitted: `keepAlive` applies then too.
  keepAliveAway?: number;
  // false: the view only works in the main window, so its tabs can't be popped out (voice: calls and their media
  // stay in the main window). Omitted: the view can have its own window.
  ownWindow?: boolean;
}

export interface ViewerInfo {
  id: string;
  label: string;
  mimeTypes?: string[];
  extensions?: string[];   // without the dot, e.g. "md"
}

// The set of values a plugin's declared tables can hold (the reason they sync without running the plugin's code
// during replay). "user" is the id of one of the workspace's members.
export type DeclaredType = "text" | "integer" | "real" | "bool" | "json" | "user" | "time";

export interface DeclaredTable {
  // Column names with their types; a column of a child table holding rows of `channel` may declare any of these.
  columns: Record<string, DeclaredType>;
  // Rows belong to a channel (they have a channel_id column); without it the table is channel-wide and only the
  // declared plugin itself can change it.
  channel?: boolean;
  // The column naming who added each row: checked on insert, and the only column an update may change on someone
  // else's row (besides the table's own rules).
  authored?: string;
  // Rows are their author's, or anyone's with manage_messages.
  owned?: boolean;
  // Rows are never changed, by anyone, only added and deleted: what someone said yes to stays what they saw.
  final?: boolean;
}

export interface PluginDataManifest {
  // The channel type this plugin backs, when it isn't its first contributed channel type.
  type?: string;
  // Table name -> how its rows sync. Names start with the plugin's data name (its type, or its id with '.' and
  // '-' mapped to '_', e.g. pingpong_games for id "pingpong" or "example.pingpong").
  tables: Record<string, DeclaredTable>;
}

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  description?: string;
  author?: string;
  // An SVG path in the .mwp package (for example "icon.svg"), drawn in the theme's text color. Built-in plugins
  // give an icon name instead.
  icon?: string;
  // The app version this plugin needs (the install is refused when the app is older).
  minApp?: string;
  // Declared tables the workspace plugin keeps (see docs/plugins.md); without them the plugin can't store anything.
  data?: PluginDataManifest;
  contributes?: {
    channelTypes?: ChannelTypeInfo[];
    viewers?: ViewerInfo[];
    themes?: ThemeFile[];
    iconSets?: Record<string, Record<string, string>>;
  };
}

export interface UserInfo {
  id: number;
  username: string;
  displayName: string;
  color: string;
  // "gen:<seed>" or a data:image URL; see ui/Avatar.
  avatar: string;
  bot?: boolean;
  botType?: string;
}

export type EffectValues = Record<string, number | string>;
export type EffectParameter = { key: string; label: string } & (
  | { type: "number"; min: number; max: number; default: number; step?: number; suffix?: string;
      // The number shown is the value times `scale` (100 for percentages). `curved` gives small values more of the slider.
      scale?: number; curved?: boolean }
  | { type: "layer" | "palette"; default: 0 }
  | { type: "color"; default: string }
  | { type: "choice"; options: readonly string[]; default: string }
);

export interface EffectInputs {
  layers: Record<string, ImageData>;
  palettes: Record<string, readonly string[]>;
}

export interface ImageEffect {
  presets?: readonly { label: string; values: EffectValues }[];
  label: string;
  category?: string;
  parameters?: readonly EffectParameter[];
  apply(image: ImageData, amount: number, values?: EffectValues, inputs?: EffectInputs): void;
  previewSteps?(image: ImageData, amount: number, values?: EffectValues, inputs?: EffectInputs): Generator<number | void>;
}

export type HomeCardContext = Pick<ChannelContext, "api" | "channel" | "datasets" | "active"> & {
  open(): void;
};

export type DatasetCategories = Record<string, string[]>;
// A graph a dashboard can start with (the fields of a dashboard's widget; what is left out has its usual value).
export interface DatasetWidget {
  title: string;
  view: "Bar" | "Line" | "Stacked area" | "Pie" | "Spider" | "Scatter" | "Number" | "Table";
  group?: string; split?: string; value?: string; series?: string[]; filter?: string; match?: string;
  measure?: "Count" | "Sum" | "Average" | "Median" | "Percentile" | "Minimum" | "Maximum" | "Values";
  sort?: "Source order" | "Highest first" | "Lowest first" | "Label";
  unit?: string; decimals?: number; color?: string;
  // On 12 columns, and in rows.
  width: number; height: number;
}
export interface DatasetProvider {
  label: string;
  // The graphs "Start from a channel" makes of it.
  widgets?: DatasetWidget[];
  read(context: LinkContext, categories?: (values: DatasetCategories) => void): Promise<Record<string, string | number | boolean | null>[]>;
}

export interface ChannelContext {
  datasets?: {
    list(): { channelId: number; key: string; label: string; widgets?: DatasetWidget[] }[];
    read(channelId: number, key: string, categories?: (values: DatasetCategories) => void): ReturnType<DatasetProvider["read"]>;
    watch(channelId: number, refresh: () => void): () => void;
  };
  imageEffects?(): ImageEffect[];
  workspace: { id: string; name: string };
  /** @deprecated Use workspace. */
  readonly server: { id: string; name: string };
  channel: { id: number; name: string; type: string; category: string };
  user: { username: string; displayName: string };
  // Profiles on this workspace; me() is the signed-in user's id there.
  users: {
    me(): number | null;
    get(id: number): UserInfo;
    list(): UserInfo[];
    // Who work can be assigned to: people, and bots set to be assignable in Workspace settings > Bots.
    assignable(): UserInfo[];
  };
  // Pinned to the channel's plugin on its workspace.
  api: PluginClient;
  // Opens the side panel; a `key` (unique within this channel) names it for isSidePanelOpen. Panels a channel opened
  // close when the user leaves it.
  openSidePanel(title: string, mount: Mount, key?: string): void;
  // For buttons that open a panel: opens it, or closes it when that panel is already open.
  toggleSidePanel(key: string, title: string, mount: Mount): void;
  // Whether the panel named `key` is the one open; reactive.
  isSidePanelOpen(key: string): boolean;
  closeSidePanel(): void;
  // Opens a file in the best installed viewer, full window.
  openFile(file: FileContext): void;
  // Files kept in the channel's content: rows point at them by their url (an mwc: ref), and members fetch what the
  // channel's rows point at. Missing in sandboxed views.
  files?: ChannelFiles;
  // The object a link pointed at when it opened this channel (a new object each time a link is followed).
  target(): LinkTarget | null;
  // A makework:// link to this channel, or to an object in it.
  linkTo(target?: LinkTarget): string;
  // Channels and objects on this workspace whose names match, for a link picker (exports only, if asked).
  searchLinks(query: string, exportsOnly?: boolean): Promise<SearchHit[]>;
  // Shows markdown in `element` the way the app does (links, embeds, custom emoji); set() changes the text. `breaks`
  // keeps single line breaks. `files` is where a document's relative pictures and links lead; older apps show those as text.
  markdown(element: HTMLElement, options?: {
    breaks?: boolean; files?: { image(path: string): Promise<string | null>; open(path: string): void };
  }): { set(source: string): void; dispose(): void };
  // Channels this one can be connected to, and what is newest in one (MentionSource). Optional: older apps have none,
  // so packages check for it. list() is reactive.
  connectable?: {
    list(): ConnectableChannel[];
    recent(channelId: number, query: string, limit: number, part?: string): Promise<SearchHit[]>;
    // What recent() can be narrowed to (the source's `parts`), null when there is nothing to choose. Newer than
    // connectable itself, so packages check for it too.
    parts?(channelId: number): Promise<{ noun: string; plural: string; names: string[] } | null>;
  };
  // Files in other channels that things here can be made from (FileSource). Older apps have none, so packages check
  // for it. channels() is reactive.
  sources?: {
    channels(): SourceChannel[];
    list(channelId: number): Promise<SourceItem[]>;
    // The item with a file to use, made now if there is none. Refuses what is itself made from this channel.
    ready(channelId: number, itemId: number): Promise<SourceItem>;
    // The item as it is now, made anew the way `how` says ("" is the plugin's usual way), as a file of its own.
    remake?(channelId: number, itemId: number, how: string): Promise<File>;
    // Null when the user cancelled.
    add(channelId: number, file: File): Promise<SourceItem | null>;
    watch(channelId: number, refresh: () => void): () => void;
    // Goes to the file in its channel.
    open(channelId: number, itemId: number): void;
  };
  // Pages in other channels to hand to a language model (ReferenceSource), as they are now. Older apps have none, so
  // packages check for it. channels() is reactive.
  references?: {
    channels(): ReferenceChannel[];
    list(channelId: number, inside?: string): Promise<ReferenceItem[]>;
    read(channelId: number, id: string): Promise<ReferenceText | null>;
    // Items with a text that fit the words, best first. Missing in older apps.
    search?(channelId: number, words: readonly string[]): Promise<ReferenceHit[]>;
    watch(channelId: number, refresh: () => void): () => void;
    // Goes to the item in its channel.
    open(channelId: number, id: string): void;
  };
  // The credits of what something here is made with (an id as in the type's CreditSource), with those of the files it
  // takes from other channels. Missing in older apps.
  credits?(itemId: number): Promise<import("../core/creditList").CreditList>;
  // Offers the item to the workspace's channels that take it ("Send to..."): the user picks one.
  share(item: ShareItem): void;
  // Public web pages and images, fetched by the desktop app (missing elsewhere: a browser can't read other sites).
  webPages?: {
    // `rendered`: as a browser shows it, after the page's scripts ran (slower; for reading, not previews).
    html(url: string, options?: { rendered?: boolean }): Promise<{ url: string; html: string; type?: string }>;
    image(url: string): Promise<Blob>;
    // A web font (WOFF2, WOFF, OpenType or TrueType). Older apps have none, so packages check for it.
    font?(url: string): Promise<Blob>;
    // Opens the page in a window of its own, for the user to get past a site's check (a click, a captcha); take()
    // reads the page as it is then and closes the window.
    open(url: string): Promise<{ isOpen(): Promise<boolean>; take(): Promise<{ url: string; html: string }>; close(): void }>;
  };
  // Sound and video through ffmpeg. Older apps have none, so packages check for it.
  convert?: {
    // Sound (a WAV) as AAC in an .m4a.
    aac(sound: Blob, signal?: AbortSignal): Promise<Blob>;
    // The URL of a copy of a video that the app can decode (H.264 and AAC). `onProgress` hears the share done.
    video(url: string, onProgress: (share: number) => void, signal?: AbortSignal): Promise<string>;
  };
  // Shows a live web page in `element`, filling it, in private browsing of this view's own: cookies and logins stay in
  // memory and are wiped when the view closes. The desktop app shows it itself, other devices through an AI Node that
  // opens web pages (docs/ai.md, Web pages), one at a time; null when nothing here can. Comes back once there is something
  // to see, so a view shows its loading shape until then. Resting while the view is hidden is up to the app. Its own keys
  // (Ctrl+K, Alt+Left) reach `element` as if pressed there. Optional: older apps have none, so packages check for it.
  showPage?(element: HTMLElement, url: string, onChange: (state: PageState) => void): Promise<ShownPage | null>;
  // The app's reactions bar in `element`, with its emoji picker; set() changes the reactions shown.
  reactions(element: HTMLElement, options: { placement?: "above" | "below"; onToggle(code: string): void }): {
    set(reactions: { code: string; count: number; users: number[] }[]): void; dispose(): void;
  };
  // The app's rich text editor in `element` (formatting, links, mentions, emoji), writing markdown.
  editor(element: HTMLElement, options: EditorOptions): EditorHandle;
  // Draws the overview's web in `element`: things joined by their links, with its tools and side panels. set() changes
  // what it shows.
  web(element: HTMLElement, options: WebOptions): { set(data: WebData): void; dispose(): void };
  // Another channel's export (a mw link to it) drawn as a PNG, and the pixels per unit it was drawn at.
  exportImage(url: string): Promise<{ blob: Blob; scale: number }>;
  // Follows a makework:// link: opens its channel and points the view at the object.
  openLink(url: string): void;
  // A right-click menu at the pointer.
  openContextMenu(event: MouseEvent, entries: MenuEntry[]): void;
  // A file in the plugin's package ("assets/logo.svg", "icon.svg") as a data URL, or null when the device
  // doesn't have the package or the file.
  asset(path: string): Promise<string | null>;
  // The app's right-click menu for a member (profile, copy name, ...).
  openUserMenu(event: MouseEvent, userId: number): void;
  // One of the theme's sounds, for example "task-done", "upload-done" or "error".
  playSound(name: SoundName): void;
  // Undo/redo for this channel: push what the user did, with how to undo and redo it.
  history: History;
  // Whether the view is shown; reactive. False while the view of a channel type with `keepAlive` stays open,
  // hidden, after the user left it (presence and cursor are held back meanwhile).
  active(): boolean;
  // Live, unsaved state shared with the other members who have this channel open (selections, what they have
  // open). set() sends yours (a JSON object, null to clear; rate-limited); others() is reactive. The key `cursor`
  // is reserved for `cursors`.
  presence: {
    set(state: { [key: string]: PresenceState } | null): void;
    others(): { userId: number; state: PresenceState }[];
  };
  // Virtual cursors: every member's pointer, in the view's own coordinates (board or page units), shown in
  // their color with their name.
  hosting?(url: string, size?: number | null): import("../p2p/nodes").ContentHosting | null;
  cursors: {
    // Yours; null when the pointer left the view. Call it on every pointer move (rate-limited).
    move(at: CursorPoint | null): void;
    // Others' pointers; reactive.
    others(): ({ userId: number } & CursorPoint)[];
    // Draws the others' cursors into `element` (which should cover the view, position: relative or absolute).
    // `toScreen` maps view coordinates to px from the element's top left; call redraw() after the view pans or
    // zooms. Solid views can use ui/RemoteCursors instead.
    draw(element: HTMLElement, toScreen: (at: CursorPoint) => CursorPoint): { redraw(): void; remove(): void };
  };
  // Media for the other members who have this channel open (a shared page's video): one stream at a time, null
  // stops it. others() is reactive.
  streams: {
    share(stream: MediaStream | null): void;
    others(): { userId: number; stream: MediaStream }[];
  };
  // Short messages to the other members who have this channel open, sent at once and never stored (a click in a
  // shared browser). Each member's messages arrive in order. listen() returns a function that stops listening.
  events: {
    // `to` sends to that member alone.
    send(message: PresenceState, to?: number): void;
    listen(handler: (userId: number, message: PresenceState) => void): () => void;
  };
  // Whether the signed-in user has a workspace permission ("send_messages", "edit_content", "manage_messages", ...);
  // reactive. Changes without it are refused by the workspace, so views hide or disable those controls.
  can(permission: string): boolean;
  // The plugin's own settings (ClientPlugin.settings) on this device, reactive; the declared default when unset.
  setting(key: string): unknown;
  secret(key: string): Promise<string | null>;
  // Workspace credentials by name (Workspace settings > Credentials), for members who hold them. Plugins not by MakeWork
  // ask the member first. Optional: older apps have none, so packages check for it.
  credentials?: {
    names(): Promise<string[]>;
    // Null when there is no such credential, this member doesn't hold it, or they said no.
    secret(name: string): Promise<string | null>;
  };
  // Accounts on outside services. Only for MakeWork's own plugins; older apps have none, so packages check for it.
  services?: ChannelServices;
  // The device's AI for this workspace (core/ai), for views in declared plugins' packages, which can't import it.
  // Optional: older apps have none, so packages check for it.
  ai?: ChannelAi;
  // GIFs and photos found on the web (core/pictureSearch.ts). `on` is reactive. Optional: older apps have none.
  pictures?: {
    on(source: import("../core/userServer").PictureSource): boolean;
    search(source: import("../core/userServer").PictureSource, query: string, page: number): Promise<{ results: import("../core/userServer").FoundPicture[]; more: boolean }>;
    fetch(source: import("../core/userServer").PictureSource, picture: import("../core/userServer").FoundPicture): Promise<File>;
  };
  // Web search with what this device has for it (docs/ai.md, Web search), the first that works: a search plugin
  // (SearchProvider), AI Nodes, the desktop app. In a plugin that is a SearchProvider itself: only it and AI Nodes.
  // Optional: older apps have none, so packages check for it.
  search?: ChannelSearch;
  // Draws the workspace's conversation for this channel (ClientPlugin.conversation), for views that show one beside
  // their own. Missing when no plugin offers it, and in channels of the type that offers it. With `host`, the side
  // panels it opens (search, threads) go there instead of the app's side panel.
  conversation?: (host?: SidePanelHost) => Mount;
}

export interface ServiceInit { method?: string; headers?: Record<string, string>; body?: string | Uint8Array<ArrayBuffer> }
// `headers`: content-type, location, range and retry-after, where the answer has them.
export interface ServiceReply { status: number; headers: Record<string, string>; body: string }

export interface ChannelServices {
  // Whether a member (the signed-in one when left out) may work through a credential, holding its secret or not.
  mayUse(credentialId: number, userId?: number): boolean;
  // The chat channels this member sees, for choosing where the plugin's bot writes; reactive.
  chats(): { id: number; name: string }[];
  // Connecting accounts; only in the desktop app.
  connect?: {
    redirect: string;
    allowed(): boolean;
    // Public https addresses only; redirects aren't followed.
    request(url: string, init?: ServiceInit): Promise<ServiceReply>;
    // Opens a sign-in page in the system browser; resolves with the address it came back to.
    signIn(url: string, state: string): Promise<string>;
    // The user id of the plugin's bot this member runs, added when there is none.
    bot(): Promise<number>;
    // Keeps a secret as a credential that the bot may use; resolves with its id.
    keep(name: string, secret: string, botId: number): Promise<number>;
    drop(credentialId: number): Promise<void>;
  };
}

// Outside services for a bot. All but `available` and `mayUse` need its services permission.
export interface BotServices {
  available(): boolean;
  request(url: string, init?: ServiceInit): Promise<ServiceReply>;
  // A credential's secret, when the bot was given it and its host holds it.
  credential(id: number): Promise<string | null>;
  mayUse(credentialId: number, userId: number): boolean;
  // A file kept in the workspace's content, fetched first if needed.
  file(url: string): Promise<Blob | null>;
  // Kept on this device only: `session` for secrets that change by themselves (tokens), `notes` for the rest.
  session: { get(key: string): Promise<string | null>; set(key: string, value: string): Promise<void> };
  notes: { get(key: string): string | null; set(key: string, value: string): void };
}

// A live web page as it is now (ChannelContext.showPage).
export interface PageState {
  url: string;
  // "" until the page has one.
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  // Why there is no page to see, for the person; "" while there is.
  error: string;
  // The AI Node that opened the page, by name, when it isn't this app. Whoever runs it could see the page.
  from?: string;
}

export interface ShownPage {
  back(): void;
  forward(): void;
  reload(): void;
  // Gives it the keyboard.
  focus(): void;
  close(): void;
}

export interface ChannelSearch {
  // `from`: what answered, for showing it.
  find(query: import("../core/searchResults").SearchQuery, signal?: AbortSignal): Promise<import("../core/searchResults").SearchReply & { from: string }>;
  // A public page's text.
  read(url: string, signal?: AbortSignal): Promise<import("../core/searchResults").WebPageText>;
  // Whether anything here can search now.
  ready?(): Promise<boolean>;
  // For a SearchProvider's own view.
  server?: SearchServer;
}

// Web search a plugin adds to the app, for agents and views, asked before the app's own ways. Neither side knows the
// other: the app asks every plugin that is ready.
export interface SearchProvider {
  // Whether it is set up on this device (an address is set, or its server is on).
  ready(context: SearchContext): boolean;
  // Throws when it can't answer; the next way is tried then. `from`: what answered, when it isn't just the plugin.
  search(query: import("../core/searchResults").SearchQuery, context: SearchContext, signal?: AbortSignal): Promise<import("../core/searchResults").SearchReply & { from?: string }>;
  read?(url: string, context: SearchContext, signal?: AbortSignal): Promise<import("../core/searchResults").WebPageText>;
}

export interface SearchContext {
  // The plugin's own settings and secrets, as in ChannelContext.
  setting(key: string): unknown;
  secret(key: string): Promise<string | null>;
  // GET from a server the person set as an address in the plugin's settings, or from its SearchServer (refused for any
  // other), also where a page can't reach it itself: the desktop app asks for it.
  fetch(url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }): Promise<Response>;
  // Starts the plugin's SearchServer when it isn't up, and gives its address. Missing while it is off or can't run.
  server?(): Promise<string>;
}

// A SearXNG of the plugin's own on this computer (docs/ai.md, On one computer): the desktop app runs it in a container
// while it is used, once the person turned it on. Only this computer reaches it. Missing in the web and phone apps, and in
// older ones.
export interface SearchServer {
  // Tells the state now and with every change, until the function it returns is called.
  watch(onState: (state: SearchServerState) => void): () => void;
  // On: it is downloaded when it isn't here, and started. In a Flatpak the person is asked, and it stays off when they say no.
  setOn(on: boolean): Promise<void>;
  // Starts it ahead of a search.
  start(): Promise<void>;
  // Tries again at once, after it failed.
  again(): Promise<void>;
  // Gets the newest version.
  update(): Promise<void>;
  // Deletes the download, while it is off.
  remove(): Promise<void>;
}

export interface SearchServerState {
  on: boolean;
  // Whether its download is on this computer.
  kept: boolean;
  // "resting": it isn't running, and the next search starts it.
  state: "resting" | "getting" | "starting" | "ready" | "failed";
  version: string | null;
  // Bytes of a download, `total` once it is known; an update that failed has an `error`.
  progress: { done: number; total: number | null; error: string | null } | null;
  // Why it doesn't run, for the person: programs to install for it, or what allows it in a terminal, when that is why.
  error: string | null;
  get: { name: string; url: string }[];
  command: string | null;
  // This computer's AI Node searches the web already.
  aiNode: boolean;
}

// AI for a channel's view (docs/ai.md). `on` is reactive: a view shows its AI parts only while their kind is on.
export interface ChannelAi {
  on(kind: import("../core/ai").AiKind): boolean;
  json<T>(target: { model?: string; role?: import("../core/ai").AiRole }, messages: import("../core/llm").LlmMessage[],
    schema: Record<string, unknown>, options?: { maxTokens?: number; temperature?: number; think?: boolean; signal?: AbortSignal }): Promise<T>;
  // The language models offered now, for a picker, and the one the role uses when none is picked. Optional: older apps
  // have none.
  chatModels?(role: import("../core/ai").AiRole): Promise<{ models: string[]; usual: string | null; sources?: Record<string, string> }>;
  // Whether a role has a model of its own (else its work goes to another role's), and the model this app can set up
  // for it on this device's AI Node, null when it can't. Optional: older apps have none.
  roleSetup?(role: import("../core/ai").AiRole): Promise<{ set: boolean; offer: { label: string; bytes: number } | null }>;
  // Sets that model up and picks it for the role; `onProgress` hears the share downloaded, 0 to 1.
  setUpRole?(role: import("../core/ai").AiRole, onProgress: (share: number) => void, signal?: AbortSignal): Promise<void>;
  imageModels(): Promise<import("../core/imageGen").ImageModelInfo[]>;
  // `onProgress` hears how far it is, when the AI Node can tell.
  image(target: { model?: string }, request: Omit<import("../core/imageGen").ImageGenRequest, "model">, signal?: AbortSignal, onProgress?: import("../core/imageGen").OnImageProgress): Promise<string[]>;
  // A picture (data URL) made larger; `model` is an upscaler from imageModels, else the first offered.
  upscale(request: { image: string; model?: string }, signal?: AbortSignal, onProgress?: import("../core/imageGen").OnImageProgress): Promise<string>;
  // A drawn character (data URL) taken apart into layers, by what imageModels lists as "layers". Optional: older apps have none.
  layers?(request: { image: string; seed?: number }, signal?: AbortSignal, onProgress?: import("../core/imageGen").OnImageProgress): Promise<import("../core/imageGen").PictureLayers>;
  // Videos with sound, by the video models offered (docs/ai.md, Video models). Optional: older apps have none.
  video?: {
    models(): Promise<import("../core/videoGen").VideoModelInfo[]>;
    make(request: import("../core/videoGen").VideoGenRequest, signal?: AbortSignal, onProgress?: import("../core/imageGen").OnImageProgress): Promise<Blob>;
  };
  // Music, sound effects and speech, and changes to a sound (docs/ai.md, Audio models). Optional: older apps have none.
  audio?: {
    models(): Promise<import("../core/audioGen").AudioModelInfo[]>;
    make(request: import("../core/audioGen").AudioGenRequest, signal?: AbortSignal, onProgress?: import("../core/imageGen").OnImageProgress): Promise<import("../core/audioGen").MadeAudio[]>;
    // Voices to speak in, kept on an AI Node.
    voices(): Promise<import("../core/savedVoice").SavedVoice[]>;
    addVoice(model: string, voice: import("../core/savedVoice").NewVoice): Promise<import("../core/savedVoice").SavedVoice>;
    removeVoice(id: string): Promise<void>;
  };
  // Whether the language model asked can look at pictures in a message. Optional: older apps have none.
  seesPictures?(target: { model?: string; role?: import("../core/ai").AiRole }): Promise<boolean>;
  // Segment Anything, on this device or an AI Node; null when neither has it.
  segmenter(): Promise<import("../core/ai/segment").Segmenter | null>;
  // The cut-out model on this device, which finds a picture's subject: `downloaded` is reactive; `plan` is null without
  // WebGPU; `mask` takes a 1024 by 1024 RGBA picture and gives 0 to 255 a pixel.
  cutout: {
    downloaded(): boolean;
    plan(): Promise<{ size: number } | null>;
    download(onProgress: (share: number) => void, signal: AbortSignal): Promise<void>;
    mask(rgba: Uint8ClampedArray): Promise<Uint8Array | null>;
  };
  // The speech model on this device: `downloaded` is reactive; `transcribe` takes mono sound at 16 kHz and gives what is
  // said in it with times in seconds, in one of `languages` or the one it hears. Optional: older apps have none.
  speech?: {
    languages: readonly string[];
    downloaded(): boolean;
    plan(): Promise<{ size: number }>;
    download(onProgress: (share: number) => void, signal: AbortSignal): Promise<void>;
    transcribe(sound: Float32Array, options?: { language?: string; signal?: AbortSignal; onProgress?(share: number): void }): Promise<{ parts: import("../core/speech").SpeechPart[]; language: string }>;
  };
  // Gives an image model or LoRA on this member's AI Nodes a new picture (a small data URL).
  setPicture(model: string, picture: string): Promise<void>;
}

export type { History, HistoryEntry } from "../core/history";
export type { CursorPoint, PresenceState } from "../core/presence";
import type { CursorPoint, PresenceState } from "../core/presence";
import type { History } from "../core/history";

export type { MenuEntry, MenuItem } from "../ui/contextMenu";
export type { SoundName } from "../theme/schema";
import type { MenuEntry } from "../ui/contextMenu";

// An object inside a channel that links can point at, e.g. { kind: "task", id: 7 }.
export interface LinkTarget {
  kind: string;
  id: number | string;
}

export interface LinkInfo {
  title: string;
  icon?: string;     // icon name, defaults to the channel type's icon
  detail?: string;   // a short second line in search results
}

export interface LinkResult extends LinkTarget, LinkInfo {}

export interface EditorOptions {
  value?: string;
  placeholder?: string;
  minRows?: number;
  // When set, Enter sends (Shift+Enter, lists and code blocks make new lines; Ctrl+Enter always sends).
  onSubmit?(markdown: string): void;
  onBlur?(markdown: string): void;
  onKeyDown?(event: KeyboardEvent): void;
  onPasteFiles?(files: File[]): void;
  // Extra buttons at the end of the editor's row (a send button).
  actions?: Mount;
}

export interface EditorHandle {
  focus(atEnd?: boolean): void;
  clear(): void;
  markdown(): string;
  setMarkdown(markdown: string): void;
  insertText(text: string): void;
  // Puts a link (a chip for one to a channel's object) at the caret. Optional: older apps have none.
  insertLink?(url: string, title?: string): void;
  dispose(): void;
}

// What a channel view's web shows (ChannelContext.web).
export interface WebData {
  subjects: import("../overview/WebPanels").Subject[];
  links: import("../overview/links").WebLink[];
  // False while the first data is being read.
  ready: boolean;
}

export interface WebOptions {
  // What a thing is called ("page"), and what shows while reading, when there is nothing, and when nothing is linked.
  noun: string;
  loading: string;
  empty: string;
  unlinked: string;
  onOpen(id: number): void;
  onMenu(event: MouseEvent, id: number): void;
  // The view's own controls, beside the web's.
  tools?: Mount;
}

// A link picker's match: where it is, and its link.
export interface SearchHit extends LinkResult {
  url: string;
  icon: string;
  where: string;
}

// What a link provider gets: the channel the object lives in.
export type LinkContext = Pick<ChannelContext, "workspace" | "server" | "channel" | "user" | "users" | "api" | "files">;

// Something one channel hands to another ("Send to..."): a link, a page as it is shown (its HTML), text, or files
// made for it (an exported video or picture). The
// sender doesn't know who takes it; channel types say what they take (ShareTarget).
export type ShareItem =
  | { kind: "link"; url: string; title?: string }
  | { kind: "page"; url: string; title?: string; html: string }
  | { kind: "text"; text: string; title?: string }
  | { kind: "files"; files: MadeFile[]; title?: string };

// Where a file sent on comes from, for making it again once that changed: an item of a FileSource, and `how` it was made
// in that plugin's own words.
export interface MadeFrom { channelId: number; itemId: number; how: string }
export interface MadeFile { file: File; from?: MadeFrom }

export type ShareContext = LinkContext & Pick<ChannelContext, "webPages">;

// What a channel type takes from others, and how it keeps it.
export interface ShareTarget {
  accepts: ShareItem["kind"][];
  // What sending there does, for the picker: "Save to bookmarks".
  label?: string;
  // Keeps the item in the channel; what to tell the sender ("Saved to bookmarks."), or nothing for the default.
  receive(item: ShareItem, context: ShareContext): Promise<string | void>;
}

// Lets links point at objects in a channel type's channels: names them and finds them for the link picker.
export interface LinkProvider {
  resolve?(target: LinkTarget, context: LinkContext): Promise<LinkInfo | null>;
  search?(query: string, context: LinkContext): Promise<LinkResult[]>;
  // Draws the linked thing as it is now, kept up to date, where markdown embeds the link (`![label](link)`): a quoted
  // or forwarded message. Without it, such a link shows as a link chip.
  embed?(target: LinkTarget, context: LinkContext, label: string): Mount | null;
}

// Lets other channels connect to a channel type's channels and mention what is newest in them: a task board and the
// repository its work happens in. Neither plugin knows the other.
export interface MentionSource {
  // What one of its things is called ("commit").
  noun: string;
  // The newest `limit` of the channel's things that match `query` (all without one), newest first.
  // `part`: only those in this one of `parts`.
  recent(query: string, limit: number, from: { channelId: number; read: MentionRead; part?: string }): Promise<LinkResult[]>;
  // What its things can be narrowed to, the most used first: `noun` is what one is called, with its plural ("branch",
  // "branches").
  parts?: { noun: string; plural: string; list(from: { channelId: number; read: MentionRead }): Promise<string[]> };
  // Tells an agent given work in a connected channel how to do it in this one; `channel` is the name skills take,
  // `at` the channel itself.
  work?(channel: string, at: { workspaceId: string; channelId: number }): string;
}
// Reads one of the source plugin's own tables, as the member or the bot looking.
export type MentionRead = (table: string, where?: Record<string, string | number | boolean | null>) => Promise<Record<string, unknown>[]>;

// A channel that can be connected to (its type has a MentionSource).
export interface ConnectableChannel { id: number; name: string; category: string; icon: string; noun: string }

// A file or folder of a FileSource. `url` is its newest version, "" for a folder and for work no file was made of yet.
export interface SourceItem {
  id: number; parentId: number | null; kind: "folder" | "file"; name: string; mime: string; size: number; url: string;
  // The files in other channels it is made from, so nothing ends up made from itself.
  uses?: { channelId: number; itemId: number }[];
}

// A channel type whose files other channels can use, such as the sounds of a timeline. They keep the url of the
// version they used, so a file changed or deleted here never breaks them.
export interface FileSource {
  // Everything in the channel that isn't deleted.
  list(context: LinkContext): Promise<SourceItem[]>;
  // Makes the file of an item without a url and gives its url. A source whose items are live work has it.
  make?(context: LinkContext & Pick<ChannelContext, "convert" | "imageEffects">, itemId: number): Promise<string>;
  // Makes an item's file as it is now the way `how` says (MadeFrom), without keeping it here.
  remake?(context: LinkContext & Pick<ChannelContext, "convert" | "imageEffects">, itemId: number, how: string): Promise<File>;
  // Adds a file and gives its id, null when the user cancelled.
  add?(context: LinkContext, file: File): Promise<number | null>;
  // The kind of a link to one of the files (LinkTarget).
  linkKind: string;
}
// What a channel type's work is made with, for its credits.
export interface CreditSource {
  // `items`: only what these are made with (ids as in its FileSource); null is the whole channel. `all`: also what the
  // channel keeps without using it. One that is from another channel says so in `link`, and the app adds what that is
  // made with; one without an author, license or source is shown as still to be credited.
  list(context: LinkContext, options: { items: number[] | null; all: boolean }): Promise<Credit[]>;
}
export interface SourceChannel { id: number; name: string; category: string; icon: string; canAdd: boolean }

// A channel type with pages that other channels hand to a language model: the code view gives the ones picked to its
// suggestions and to coding agents. They are read when they are needed and never copied, so changes to them count.
export interface ReferenceSource {
  // The channel's items in their order, each after the one it is in. What an item with `more` holds is only listed
  // when asked for by its id (`inside`).
  list(from: ReferenceFrom, inside?: string): Promise<ReferenceItem[]>;
  // Null when there is no such item (any more). Throws when its text can't be had now.
  read(from: ReferenceFrom, id: string): Promise<ReferenceText | null>;
  // The few items with a text that fit the words best, best first (core/textRank.ts). It looks through all of them, so it
  // gives way in between. Without it the app goes by the titles.
  search?(from: ReferenceFrom, words: readonly string[]): Promise<ReferenceHit[]>;
  // The item as a link that the channel's view opens.
  link(id: string): LinkTarget;
}
// Where from and on whose behalf: a member's view or a bot, each with what it may see.
export interface ReferenceFrom {
  channelId: number;
  read: MentionRead;
  // What a file ref (mwc:) points at, fetched when it isn't on this device; null when it can't be had now.
  content(ref: string): Promise<Blob | null>;
}
export interface ReferenceItem {
  // Unique in the channel. It stays the same when the item is changed, renamed or moved.
  id: string;
  // Null at the top of its list.
  parentId: string | null;
  title: string;
  icon: string;
  // It has a text to read; without one it only holds others.
  text: boolean;
  // It holds more items than are listed with it.
  more?: boolean;
  // Bytes of its text, when they are known without reading it.
  size?: number;
}
// Its text is markdown. `title` also says what it is part of ("React: useState"). `web`: the address of a text saved
// from the web, which nobody in the workspace wrote.
export interface ReferenceText { title: string; text: string; web?: string }
export interface ReferenceHit { id: string; title: string }
export type ReferenceChannel = Omit<SourceChannel, "canAdd">;

export interface ExportInfo {
  id: number | string;
  name: string;
  kinds: ("image" | "svg" | "table" | "text")[];
}

export interface ExportProvider {
  list(context: LinkContext): Promise<ExportInfo[]>;
  render(
    id: number | string,
    kind: ExportInfo["kinds"][number],
    context: LinkContext,
    element: HTMLElement,
  ): void | (() => void) | Promise<void | (() => void)>;
  file?(id: number | string, format: string, context: LinkContext): Promise<{ name: string; blob: Blob }>;
  // The object an export is made from, as a link the channel's view opens; null (or without this) opens the channel.
  link?(id: number | string): LinkTarget | null;
}

// What a channel holds, for the workspace's overview: every set at once, so a provider reads its rows once.
export interface ChannelOverview {
  // What is in it, in titled groups, the most interesting group and item first. Empty groups are
  // left out by the app.
  content: { title: string; items: OverviewItem[] }[];
  // Figures that matter for the type ({ value: 251, label: "messages" }), the most telling first. Zeros are fine: the
  // app leaves them out.
  stats: OverviewStat[];
  // Who took part and how much, in the type's own unit (`contribution`). People who aren't members (a repository's
  // commit authors) go by name.
  members: OverviewMember[];
  // One contribution, in words: "message", "change". "" when `count` says nothing worth showing.
  contribution: string;
  // Text of the channel that may hold links to other channels; the app finds them. `in` names what the text is part of
  // (asked for only when there is a link in it).
  texts?: OverviewText[];
}
// Opens `target` in the channel, or just the channel without one.
export interface OverviewItem extends LinkInfo { target?: LinkTarget }
export interface PreviewItem extends OverviewItem {
  id?: number;
  mount?: Mount;
  sections?: { label: string; body?: string }[];
}
export interface OverviewText { text: string; in?: () => OverviewItem }
// A Date shows as the time since it ("5 minutes ago").
export interface OverviewStat { label: string; value: number | string | Date }
export type OverviewMember = ({ userId: number } | { name: string }) & { count: number };

export interface OverviewContext extends LinkContext {
  // The channel's rows of one of the plugin's tables (its channel_id), or for a child table the rows whose `by.column`
  // is one of `by.ids`. Tables are read once for all channels of the type.
  rows(table: string, by?: { column: string; ids: Iterable<number> }): Promise<Row[]>;
}
export type OverviewProvider = (context: OverviewContext) => Promise<ChannelOverview>;

// Renders into the element; the returned function is called on unmount.
export type Mount = (element: HTMLElement) => void | (() => void);

// Where a view hosting another one shows the side panels that one opens (ChannelContext.conversation).
export interface SidePanelHost {
  open(title: string, mount: Mount, key?: string): void;
  toggle(key: string, title: string, mount: Mount): void;
  isOpen(key: string): boolean;
  close(): void;
}
export type ChannelView = (element: HTMLElement, context: ChannelContext) => void | (() => void);

export interface FileContext {
  name: string;
  mimeType: string;
  size: number;
  // The content; fetched once, on first call.
  read(): Promise<Blob>;
  // An address the page can load the content from directly (mwc://content/<hash> on desktop), so media streams and
  // is known by its hash (converted copies are kept per hash); null while there is none.
  src?(): string | null;
  // Set when the file can be edited in place; the viewer then offers an Edit button.
  edit?(): void;
  // More buttons in the viewer's header (Start a watch party).
  actions?: { label: string; icon: string; run: () => void }[];
  // Open the pictures around this one (of its message or folder); left out at either end.
  previous?: () => void;
  next?: () => void;
}
export interface StoredFile {
  url: string;
  name: string;
  mime: string;
  size: number;
  // A small preview of an image (data URL), for members who don't have the content yet.
  thumb: string | null;
  // An image's size in pixels, when it is one.
  width?: number | null;
  height?: number | null;
}

export interface ChannelFiles {
  // Copies the file into this device's content store, with its progress shown, and hands it to `post`, which writes
  // its url into the plugin's rows. Null when the user cancelled.
  upload<T>(file: File, post: (stored: StoredFile) => Promise<T>): Promise<T | null>;
  // A URL to show the content from, reactive; null while it isn't on this device (asking for it fetches it).
  src(url: string): string | null;
  // Opens it in the full-window viewer, fetched first if needed.
  open(file: Omit<StoredFile, "thumb">): void;
  // The file's bytes when this device has them, else null.
  blob(url: string): Promise<Blob | null>;
  // Keeps every file the channel's rows point at on this device from now on (a view that shows them all).
  keep(): void;
  // Copies the file into the content store without posting it, for content a row names (an image made from an export).
  store(file: File): Promise<Omit<StoredFile, "name" | "mime" | "size">>;
}

export type FileViewer = (element: HTMLElement, file: FileContext) => void | (() => void);

// A channel in the workspace's readable folder on disk (desktop): content files by hash and generated text files, by
// path inside the channel's folder.
export type DiskEntry = { path: string[]; hash: string } | { path: string[]; text: string };

export interface DiskContext {
  channel: { id: number; name: string };
  // The channel's rows of a table (its channel_id), or for a child table without one, the rows whose `by.column`
  // is one of `by.ids` (attachments by message_id).
  rows(plugin: string, table: string, by?: { column: string; ids: Iterable<number> }): JsonRow[];
  // The content hash of an mwc: ref when this device keeps it, else null.
  kept(url: unknown): string | null;
  // The file extension kept content's first bytes show (".png"), for content stored without a type; "" until known.
  fileExtension(hash: string): string;
  // A file name no other entry in that folder has (ignoring case), the same for the same key on every call. Key it
  // by what the file is (a row id, a hash), so text that refers to it can ask again.
  name(folder: string[], key: string, wanted: string): string;
  exportFile?(url: string, format: string): Promise<{ name: string; blob: Blob } | null>;
}

// A file in the channel's folder that someone changed on disk (path inside the folder). "moved": a file the app
// wrote, found at another path with the same content (`from`). `base` is what the app last wrote at the path (a
// content hash, or "text:" and the text's SHA-256); `hash` (and `text` for small .md/.json/.json5/.csv/.svg/.txt files), size
// and time are the file now.
export interface DiskChange {
  kind: "added" | "changed" | "removed" | "moved";
  path: string[];
  from?: string[];
  base?: string;
  hash?: string;
  text?: string;
  size?: number;
  mtimeMs?: number;
}

export interface DiskApplyContext extends DiskContext {
  workspaceId: string;
  api(plugin: string): PluginClient;
  // After the change is in the data: the file on disk is what the app wrote there (content is found there from now
  // on). `moveTo` (a path in the channel folder) moves it first, e.g. to "name (conflict).ext". False when the file
  // changed again meanwhile. `text`: the layout writes this file as text (else it is content, found by hash).
  adopt(change: DiskChange, moveTo?: string[], text?: boolean): Promise<boolean>;
  // Size and preview of an image that is on this computer.
  imageInfo(hash: string, mime: string): Promise<{ thumb: string | null; width: number | null; height: number | null }>;
  // A change that couldn't be made, shown to the user.
  problem(change: DiskChange, message: string): void;
  // Asks whether what an edited file no longer lists is deleted for everyone. Until then, and if not, the app writes
  // it into the file again.
  confirmRemoval(removal: DiskRemoval): void;
}

// Deleting in the data what was deleted on disk; `what` names it for the question ("3 files were").
export interface DiskRemoval {
  what: string;
  remove(): Promise<void>;
}

export interface DiskLayout {
  // How a channel of this type is laid out in its folder and what edits there do, for the folder's AGENTS.md. Plain
  // sentences of Markdown.
  about?: string;
  entries(context: DiskContext): DiskEntry[] | Promise<DiskEntry[]>;
  // Added, changed and moved files made into changes of the data. The context's names are those of a fresh
  // `entries` call, so paths map back to rows the same way.
  apply?(changes: DiskChange[], context: DiskApplyContext): Promise<void>;
  // What to delete for files removed on disk, or null to write them again.
  removal?(changes: DiskChange[], context: DiskApplyContext): DiskRemoval | null | Promise<DiskRemoval | null>;
}

// What an agent can do in a channel of some type: a typed function the model picks. The plugin that owns the channel type
// contributes these (`ClientPlugin.agentSkills`), so a new plugin works with agents without agents knowing it.
export interface SkillEnv {
  ai: import("../core/ai").AiTarget;
  imageSide: number;
  channelId?: number;
  threadId?: number | null;
  // The member the agent works for: who asked in chat, or who runs a connected coding agent.
  askerId?: number;
  // The model sees pictures, as the agent loop or the connector knows: skills don't ask, so declared plugins'
  // packages need no app code for it. Unset means it doesn't.
  seesPictures?: boolean;
  // The job the skill runs for: a long skill stops when it is stopped. (A bot can run several jobs at once.)
  signal?: AbortSignal;
}
// A picture in a result goes to the model as an image (data URL) next to the text.
// `embeds` are markdown embeds (like ![name](makework://...)) added to the end of the final answer as they are, so the
// reader sees the picture without the model having to copy a link.
export type SkillResult = string | { text: string; images?: string[]; embeds?: string[] };

export interface AgentSkill {
  name: string;
  description: string;
  // Property name -> JSON schema type, all required.
  args: Record<string, "string" | "number">;
  // A full JSON schema for the arguments instead (an MCP tool's); `args` then only names them for the prompt.
  schema?: Record<string, unknown>;
  // It only looks: its result is not echoed in the status note. By default told by its name (agents/skillKit.ts isLookup).
  lookup?: boolean;
  // Bot permissions it needs, for example "read:docs" and "write:docs".
  permissions: string[];
  // Workspace permissions the bot's own roles must hold for the change to pass the workspace's rules, as for any
  // member ("manage_channels"). Without them the skill isn't offered, and the bot says who can give them.
  roles?: string[];
  // The channel type this skill works in; it is only offered when the workspace has one.
  channelType?: string;
  // It shows the model pictures: only offered to models that see them.
  sees?: boolean;
  // The kind of AI it uses on this device: only offered while that kind is on (Settings > AI).
  ai?: import("../core/ai").AiKind;
  run(context: BotContext, args: Record<string, any>, env: SkillEnv): Promise<SkillResult>;
}

export interface AgentItem {
  channelId: number;
  id: number;
  // A name or title (searched with more weight); for chat the author.
  label: string;
  // Body text, if the item has one.
  text?: string;
}

// How agents look at what a channel type holds: search, the workspace overview and the index cards are all made from
// this, so none of them knows any plugin's tables.
export interface AgentIndexer {
  permissions: string[];
  // What the channel holds, for the overview ("files and folders", "pages", "tasks").
  noun: string;
  // The items of these channels (read once for all of them: never one read per channel).
  items(context: BotContext, channels: { id: number; name: string }[]): Promise<AgentItem[]>;
  // The overview line when the first few labels are not the interesting part (chat: the latest message).
  overview?(items: AgentItem[], context: BotContext): string;
  // Every item is an index card of its own, of this kind (docs pages), instead of one card per channel.
  cards?: { kind: string };
  // Channels with fewer items are left out of the index.
  minItems?: number;
  // The text an index card of a channel is written from; by default the sorted labels, 300 at most.
  cardText?(items: AgentItem[], context: BotContext): string;
}

export interface ClientPlugin {
  imageEffects?: ImageEffect[];
  manifest: PluginManifest;
  channelViews?: Record<string, ChannelView>;   // by channel type id
  viewers?: Record<string, FileViewer>;         // by viewer id
  links?: Record<string, LinkProvider>;         // by channel type id
  // A conversation any channel can show beside its own view (a voice channel's chat), kept under that channel's id.
  // `type` is the channel type whose API the view uses. The newest enabled plugin's is used.
  conversation?: { type: string; view: ChannelView };
  exports?: Record<string, ExportProvider>;     // by channel type id
  share?: Record<string, ShareTarget>;          // by channel type id
  mentions?: Record<string, MentionSource>;     // by channel type id
  sources?: Record<string, FileSource>;          // by channel type id
  references?: Record<string, ReferenceSource>;  // by channel type id
  credits?: Record<string, CreditSource>;        // by channel type id
  datasets?: Record<string, Record<string, DatasetProvider>>;
  homeCard?: Record<string, {
    label: string;
    icon: string;
    wide?: boolean;
    render(context: HomeCardContext): Mount;
  }>;
  preview?: Record<string, {
    label: string;
    icon: string;
    items(context: OverviewContext): Promise<PreviewItem[]>;
  }>;
  overview?: Record<string, OverviewProvider>;  // by channel type id
  disk?: Record<string, DiskLayout>;            // by channel type id
  bots?: Record<string, BotType>;
  agentSkills?: Record<string, AgentSkill[]>;   // by channel type id
  agentIndex?: Record<string, AgentIndexer>;    // by channel type id
  search?: SearchProvider;
  // Shown under the plugin in Settings > Plugins and kept on this device; views read them with context.setting.
  settings?: PluginSetting[];
  // What the plugin has set for a whole workspace, drawn in Workspace settings > Plugins and synced by the plugin itself.
  workspaceSettings?: (props: { workspaceId: string }) => JSX.Element;
  // A short line after a category's name in the channel bar.
  categoryNote?: (name: string) => string | undefined;
}

// One setting a plugin offers. `when` shows it only while it applies (reads the other values); `desktop` only in
// the desktop app. A "secret" is kept in the system keychain on desktop and read with context.secret.
export type PluginSetting = {
  key: string;
  label: string;
  hint?: string;
  desktop?: boolean;
  when?: (value: (key: string) => unknown) => boolean;
} & (
  | { type: "heading" }
  | { type: "text"; default?: string; placeholder?: string }
  | { type: "secret"; placeholder?: string }
  | { type: "toggle"; default?: boolean }
  | { type: "number"; default?: number; min?: number; max?: number }
  | { type: "select"; default?: string; options: { value: string; label: string }[] }
  // A text field with suggestions asked for when it shows, again when one of `dependsOn` changes (a workspace's models).
  | { type: "suggest"; default?: string; placeholder?: string; dependsOn?: string[];
      suggest: (value: (key: string) => unknown, secret: (key: string) => Promise<string | null>) => Promise<import("../ui/Combobox").Suggestion[]> }
  // Something of the plugin's own drawn in place (a list of downloads with their sizes); `label` names it. A package, with its
  // own copy of the framework, draws into an element with `mount`; what that returns cleans up.
  | { type: "custom"; render: () => JSX.Element }
  | { type: "custom"; mount: (element: HTMLElement, context: SettingContext) => void | (() => void) }
);

export interface SettingContext {
  // The plugin's own settings: any key, declared or not.
  setting(key: string): unknown;
  set(key: string, value: unknown): void;
  // For a SearchProvider.
  searchServer?: SearchServer;
}

// What a bot may ask for. Approved by an admin when the bot is added; the bot gets nothing else.
//   read:<plugin>  read that plugin's tables and watch its changes (tasks, git, files, members, channels)
//   write:<plugin> change that plugin's tables as the bot (checked by the bot's own roles, shown as the bot's work)
//   spawn          create helper bots of its own (they get at most the permissions it has)
//   memory         keep its own data (shown, with a clear button, in the Bots tab)
//   presence       see who is online
//   web            search the web and read public pages (desktop app only)
//   services       work with accounts on outside services, with the credentials it was given (desktop app only)
//   voice          join a voice channel as a member of the call and send sound and picture there
//   mcp:<name>     use the tools of the workspace's MCP server of that name
// Reading and writing chat in the channels it can see, and sending messages, need no permission.
export type BotPermission = `read:${string}` | `write:${string}` | `mcp:${string}` | "run:code" | "memory" | "presence" | "spawn" | "web" | "voice" | "services";

export interface BotAttachment { name: string; mime: string; url: string; thumb: string | null }
export interface BotMessage { id: number; channelId: number; threadId: number | null; authorId: number; body: string; createdAt: string; attachments?: BotAttachment[] }

export interface BotCommandCall {
  readonly message: BotMessage;
  readonly args: string;
  readonly words: string[];
  // Members named with @ in the arguments.
  readonly mentioned: number[];
}

export interface BotCommand {
  usage: string;
  help: string;
  // A reply is sent in the message's thread (or channel); null or "" sends none.
  run(context: BotContext, call: BotCommandCall): string | { text: string; buttons?: { label: string; command: string }[] } | null | Promise<string | { text: string; buttons?: { label: string; command: string }[] } | null>;
}

export interface BotMemory {
  get(key: string): string | null;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  keys(prefix?: string): string[];
}

// One entry of the workspace index: what a channel, page or note is about, for finding it without reading everything.
export interface LibraryEntry {
  channelId: number | null;
  kind: string;
  ref: string;
  title: string;
  summary: string;
  tags: string[];
  sourceHash: string;
}

// The workspace index (needs memory). Only entries of channels the bot sees are listed.
export interface BotLibrary {
  entries(): Promise<LibraryEntry[]>;
  save(entry: LibraryEntry): Promise<void>;
  remove(ref: string): Promise<void>;
}

// A bot in a call (needs voice). The call shows the bot as a member; its host's device sends what the bot gives.
export interface BotCall {
  // The voice channel a member is in now, or null.
  channelOf(userId: number): number | null;
  // The voice channel the bot is in, or null.
  current(): number | null;
  // Joins a voice channel, or moves to another one, sending these streams: `mic` as the bot's voice, `screen` as a
  // share named `label`. Called again in the same channel, it replaces the streams. Throws when the bot's host is in
  // a call of its own in another channel, or the channel is not a voice channel the bot may use.
  join(channelId: number, media: { mic?: MediaStream | null; screen?: MediaStream | null; label?: string }): Promise<void>;
  leave(): void;
  // `handler` runs after a moderator removed the bot from its call.
  onRemoved(handler: () => void): void;
}

export interface BotContext {
  readonly workspaceId: string;
  // The device's AI for this workspace (core/ai), for bots in declared plugins' packages, which can't import it: a
  // reply in the shape of `schema` from the model named, else the role's.
  readonly aiJson: <T>(target: { model?: string; role?: import("../core/ai").AiRole }, messages: import("../core/llm").LlmMessage[],
    schema: Record<string, unknown>, options?: { maxTokens?: number; temperature?: number }) => Promise<T>;
  // Image generation (core/ai, like ChannelContext.ai): pictures as PNG data URLs.
  readonly aiImage: (target: { model?: string }, request: Omit<import("../core/imageGen").ImageGenRequest, "model">, signal?: AbortSignal,
    onProgress?: import("../core/imageGen").OnImageProgress) => Promise<string[]>;
  readonly aiUpscale: (request: { image: string; model?: string }, signal?: AbortSignal, onProgress?: import("../core/imageGen").OnImageProgress) => Promise<string>;
  readonly aiLayers: (request: { image: string; seed?: number }, signal?: AbortSignal, onProgress?: import("../core/imageGen").OnImageProgress) => Promise<import("../core/imageGen").PictureLayers>;
  readonly aiImageModels: () => Promise<import("../core/imageGen").ImageModelInfo[]>;
  readonly aiVideo: (request: import("../core/videoGen").VideoGenRequest, signal?: AbortSignal, onProgress?: import("../core/imageGen").OnImageProgress) => Promise<Blob>;
  readonly aiVideoModels: () => Promise<import("../core/videoGen").VideoModelInfo[]>;
  readonly aiAudio: (request: import("../core/audioGen").AudioGenRequest, signal?: AbortSignal, onProgress?: import("../core/imageGen").OnImageProgress) =>
    Promise<import("../core/audioGen").MadeAudio[]>;
  readonly aiAudioModels: () => Promise<import("../core/audioGen").AudioModelInfo[]>;
  // Segment Anything, on this device or an AI Node; null when neither has it.
  readonly aiSegmenter: () => Promise<import("../core/ai/segment").Segmenter | null>;
  readonly bot: { id: number; type: string; nickname: string; config: Record<string, unknown> };
  readonly api: PluginClient;
  readonly userId: number;
  readonly channel: (id: number) => Promise<{ id: number; name: string; type: string } | null>;
  readonly channels: () => Promise<{ id: number; name: string; type: string; category?: string }[]>;
  readonly messages: (channelId: number) => Promise<{ id: number; author_id: number; body: string; thread_id: number | null; created_at: string; action?: boolean }[]>;
  // Channel ids the bot works in: the configured ones, or every channel when none are set.
  readonly inChannel: (channelId: number) => boolean;
  readonly send: (channelId: number, text: string, options?: { threadId?: number | null; buttons?: { label: string; command: string }[] }) => Promise<void>;
  // Posts as the bot itself (its own signed change) and returns the message id; `edit` changes such a message.
  // `action` makes it a small italic note about what the bot is doing; `steps` are the operations it performed (shown folded under the text); buttons with `input` open a text box.
  // `files` are attached, kept in the workspace's content like a member's uploads.
  readonly post: (channelId: number, text: string, options?: {
    threadId?: number | null; action?: boolean; steps?: string[]; buttons?: { label: string; command: string; input?: boolean }[]; files?: File[];
  }) => Promise<number>;
  // `buttons` replaces the buttons (an empty list removes them); left out keeps them.
  readonly edit: (messageId: number, text: string, buttons?: { label: string; command: string; input?: boolean }[]) => Promise<void>;
  // A client for one plugin whose changes are made as the bot. Needs write:<plugin>.
  readonly write: (plugin: string) => PluginClient;
  // The bot's pointer in a channel view (the view's own units), eased from where it was over `glideMs`; null removes it.
  readonly cursor: (channelId: number, at: { x: number; y: number } | null, glideMs?: number) => Promise<void>;
  // "... is working" under a chat channel's (or thread's) message box.
  // Undoes the changes the given bots made in a time window (newest first, one history entry each); changes that
  // someone edited since are left and counted as skipped.
  readonly undoWork: (botUserIds: number[], from: number, to: number) => Promise<{ undone: number; skipped: number }>;
  // Sets (or with null removes) a marker the bot shows in a channel view; other members and bots see it in `marks`.
  readonly mark: (channelId: number, key: string, value: string | number | null) => void;
  // Markers other members and bots (on other devices) show in a channel.
  readonly marks: (channelId: number) => { userId: number; key: string; value: unknown }[];
  // Removes all of the bot's cursors and markers.
  readonly leave: () => void;
  readonly typing: (channelId: number, threadId: number | null, on: boolean) => void;
  readonly log: (text: string) => Promise<void>;
  readonly openChannel: (channelId: number) => void;
  readonly openLink: (url: string) => boolean;
  // Needs read:<plugin>.
  readonly read: (plugin: string, table: string, where?: Record<string, string | number | boolean | null>) => Promise<Record<string, unknown>[]>;
  // The workspace's plugins with their functions and tables (the API's `describe`), for agents that call them by name.
  readonly describe: () => Promise<import("../api/types").PluginInfo[]>;
  readonly onEvent: (plugin: string, handler: (event: { table: string; change: "insert" | "update" | "delete"; ids: number[] }) => void) => () => void;
  readonly member: (userId: number) => { id: number; displayName: string; username: string; bot: boolean };
  // Creates a bot of this workspace hosted by the same member; returns its user id. Needs spawn.
  readonly createBot: (type: string, nickname: string, config: Record<string, unknown>) => Promise<number>;
  // Renames one of the bots this bot created (name and member profile). Needs spawn.
  readonly renameBot: (botUserId: number, nickname: string) => Promise<void>;
  // Whether the admin gave the bot this permission (and, in a context for a member, whether they may use it).
  readonly granted: (permission: string) => boolean;
  // Why a permission the bot has can't be used now, in a context for a member; null when nothing stops it.
  readonly whyNot?: (permission: string) => string | null;
  // The same bot working for a member who asked it something: it sees only the channels both see, every change
  // must pass the workspace's rules as that member's too, and the web and MCP servers need their Use bots' outside
  // tools. Jobs nobody asked for (indexing, moderation) use the bot's own context.
  readonly forMember: (userId: number) => BotContext;
  // The secret a "credential" setting points to, when this device's account holds it (see core/credentials.ts).
  readonly secret: (setting: string) => Promise<string | null>;
  // Accounts on outside services. Only for bots of MakeWork's own plugins.
  readonly services: BotServices;
  // Needs memory; throws without it.
  readonly memory: BotMemory;
  // Needs memory.
  readonly library: BotLibrary;
  // Needs presence.
  readonly online: () => number[];
  // Needs voice.
  readonly call: BotCall;
  // Whether a member holds a workspace permission (manage_messages ...), for commands that act on others.
  readonly can: (userId: number, permission: string) => boolean;
}

// How a bot type's robot faces look (ui/BotIcon): body colors, head shape and an optional eye color. Bots of one type
// are siblings; the seed (the bot's id) still varies ears, antenna, eyes and mouth.
export type BotPalette = "blue" | "white" | "green" | "yellow" | "purple" | "orange" | "steel";
export type BotFrame = "square" | "round";
// `presets`: its bots can look like the coding agent they work for (ui/botPresets.ts).
export interface BotLook { palettes: BotPalette[]; frame: BotFrame; eyes?: string; presets?: boolean }

export interface BotType {
  label: string;
  // The kind of AI its bots need: new ones are offered only while that kind is on (Settings > Application).
  ai?: import("../core/ai").AiKind;
  // The faces of this type's bots, and how a bot of it is named when the admin gives no name.
  look?: BotLook;
  randomName?: (seed: number) => string;
  description?: string;
  // A long job in progress, and how to stop it: the bot's card then offers Stop.
  isBusy?: (botUserId: number) => boolean;
  stop?: (botUserId: number) => void;
  // How loud its voice and shared sound start for listeners in a call (1 is 100%), until they change it.
  defaultVolume?: number;
  // "channel" is one channel; "channels" lists channels, empty meaning any. "categories" under the key `categories`
  // limits everything the bot sees and changes to channels in them, empty meaning any (core/bots.ts).
  // `suggest` offers values for a text field (a dropdown that also takes typing); `secret` hides what is typed.
  settings?: Record<string, {
    label: string; type: "text" | "number" | "bool" | "channel" | "channels" | "categories" | "credential"; default?: string | number | boolean;
    // For channel settings: only channels of this type are offered ("voice").
    channelType?: string;
    // For number settings: the field's own short name ("Steps"), its bounds and decimals. Empty sets it back to the
    // default `placeholder` names.
    short?: string; min?: number; max?: number; decimals?: number;
    placeholder?: string; secret?: boolean;
    // A running bot gets a change of it in `context.bot.config` instead of being restarted, which ends what it works on.
    live?: boolean;
    // `models` lists the models the workspace's AI offers on this device, for a model setting (declared plugins'
    // packages can't import core/ai).
    suggest?: (config: Record<string, unknown>, secret: string | null, bots: PluginClient, workspaceId: string, models: () => Promise<string[]>) => Promise<import("../ui/Combobox").Suggestion[]>;
  }>;
  // Settings a new bot of this type starts with.
  defaultConfig?: () => Record<string, unknown>;
  // A permission ending in ":*" stands for every permission with that start ("mcp:*"); `permissionChoices` lists the
  // ones there are, for the bot's card.
  permissions?: BotPermission[];
  permissionChoices?: (workspaceId: string) => Promise<{ permission: string; label: string }[]>;
  // Typed after an @mention of the bot: "@bot /name args". A bare mention answers with these as buttons.
  commands?: Record<string, BotCommand>;
  // Free text after an @mention that is not a command. The reply is sent like a command's.
  mention?(context: BotContext, message: BotMessage, text: string): string | null | Promise<string | null>;
  start(context: BotContext): void | (() => void) | Promise<void | (() => void)>;
  fuzz?(context: BotContext): Promise<void>;
}
