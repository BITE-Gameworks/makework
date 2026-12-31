# MakeWork

MakeWork is an extensible communication and collaboration platform: the client app, its serverless
workspaces (signed, peer-to-peer), and two Cloudflare workers. This glossary covers concepts unique to the
project; general programming terms don't belong here.

## Language

**credit**:
Who made something a work uses, under which license, where it is from, and the AI model and voice if one made it
(`core/credits`). Clips, layers and pictures keep them; "Export credits" lists those of a channel or category. What has no
credit yet, no license, or one without commercial use is listed first, to sort out.
_Avoid_: attribution, copyright

**place**:
The rough location (`{lat, lon, country}`) a member optionally shares with the Nodes page. Sent only
when the member opted in. A map answer always has a place field, but it is `null` when not shared.
_Avoid_: location, position

**connected channel**:
The channel a task board's work happens in, such as a version control channel. Tasks mention its newest things
(commits), and agents given the board's tasks do the work there.
_Avoid_: linked channel, source

**crowd**:
The members and nodes the Nodes page globe draws around one place (or a few places too close to tell apart at
the current zoom), each on a spot of its own, scattered but always a little apart.
_Avoid_: cluster, group

**crowd badge**:
The "+N" marker standing in for a crowd's members who don't fit around its place. Zooming in fits more.

**crowd card**:
The table a crowd badge opens on the globe: a few of its members while hovered, all of them once clicked.

**map ask**:
The signed mesh message ("map-ask") the Nodes page broadcasts to collect each member's place, primary
node, direct peers and (when shared) traffic. Every member answers (signed), even without opting in.

**map answer**:
A peer's signed reply ("map-place") to a map ask; a member running several peers sends several, and the globe
draws the member once. When the peer shares its place the answer includes it; otherwise the place field is `null`
and only the primary node and direct peers are sent.

**primary node**:
The authorized node a member is reached through with the lowest RTT. Reported in map answers as `via`;
the NodeLink's `closest()`.
_Avoid_: first node, closest node

**peer**:
One running copy of the app (a main window, a view window or a browser tab) connected to a workspace, known by its
peer id for as long as its page lives. A member can have several at once (two devices, a view window), and a
restart or reload makes a new one; the old one is gone once the others notice.
_Avoid_: device (one device can run several peers), session (a room session is one stay in one room)

**direct peer**:
Another peer this one is connected to directly (no go-between). Map answers carry a peer's direct peers as peer
ids.

**relayed peer**:
A peer this one reaches through one or more go-betweens (its route) instead of directly.

**go-between**:
The node or member that passes messages on for a relayed peer. Never media: a call's streams go only over the
callers' direct links.
_Avoid_: relay (that word is for Nostr relays), middle member

**route**:
The go-betweens, in order, that a device's messages to a relayed peer pass through; at most three.
_Avoid_: relay path, relay link

**route table**:
A device's routes, one for each relayed peer it reaches.
_Avoid_: relay table

**route list**:
What a node or a grid member tells its direct peers of its route table. The receiver's copy always stands for the
sender's latest list, so a route nobody tells any more is gone.
_Avoid_: relay list (that is the Nostr relays every room uses)

**Nostr relay**:
A public server where devices announce the rooms they are in so they can find each other and set up their
connections. Workspace data never goes through it.
_Avoid_: relay (alone), signaling server

**joiner**:
A device holding an invite code whose account isn't a member of the workspace yet. It becomes a member when its join
is accepted.
_Avoid_: invitee, guest

### Rooms

**room**:
A meeting point where devices of a workspace find each other and connect peer to peer. Every room of a workspace is
named and locked by its room secret (an invite room by its invite instead).
_Avoid_: channel (a workspace's conversation or tool), server

**room secret**:
The workspace's shared secret that names and locks its rooms. It changes when a member is removed or an invite is
revoked; the old ones are kept so recovery rooms can be found.

**hub**:
The workspace's main room under the current room secret, where members reach the workspace's nodes.
_Avoid_: main room, server room

**member room**:
The room where members connect to each other directly, used while no node is reachable.
_Avoid_: fallback room

**invite room**:
An open invite's own room, where a joiner holding that invite code finds a node or member to let it in.

**recovery room**:
The hub of an earlier room secret, kept so a device that missed a room secret change still finds the others.

**group room**:
The room of one node group: its nodes are active there, and the members nearest to that group wait there.

**call room**:
A voice channel's own room, where the call's participants connect to each other directly (members otherwise reach
only the nodes). Locked by the room secret like the other rooms.

**active**, **passive**:
How a device is in a room. An active device announces itself and connects to everyone there; a passive one only
answers active ones, so two passive devices never connect.

**room session**:
One stay of a device in a room, from joining to leaving. Leaving and joining the same room again starts a new room
session, which the other devices see as a new arrival.
_Avoid_: membership (being a member of the workspace)

### Invites

**invite**:
A code someone with Manage invites shares so a joiner can be let into the workspace. An invite can carry an expiry
and a use limit (both optional), and it has its own invite room while it is open.
_Avoid_: invite link (the code is what a joiner pastes), key

**open invite**:
An invite that can still let someone in: not revoked, not expired and with uses left.
_Avoid_: valid invite, active invite

**closed invite**:
An invite that can no longer let anyone in, because it was revoked, expired or used up (its use limit reached).
_Avoid_: dead invite, spent invite

**revoke** (an invite):
To close an invite early, before it expires or runs out of uses. The room secret changes (as when a member is
removed), so the code can no longer reach the workspace's rooms.
_Avoid_: delete (a delete is permanent)

**permanently delete** (an invite):
To remove a closed invite from the workspace for good, so it is gone from every member's invite list. Only a closed
invite can be permanently deleted. Who was let in through it stays on record.
_Avoid_: revoke (that only closes the invite)

### Calls

**call node**:
The authorized node serving a voice channel's call through its SFU. It is the single arbiter of the
channel's call mode, so every participant reaches the same node (the first authorized node that answers
in the deterministic order everyone computes).
_Avoid_: SFU node, primary node (that is only the lowest-RTT node)

**mesh call**:
A call where every participant sends media directly to every other participant, over a direct link between each
pair, never through another member. Used while no call node serves the channel.
_Avoid_: peer call, direct call

**SFU call**:
A call routed through a call node: each participant sends its media once to the node and receives the
others' from it.
_Avoid_: server call, hosted call

**media port**:
The one port (UDP and TCP) of a call node where every participant's call media arrives.
_Avoid_: RTC server, RTC port, media server

**call mode**:
Whether a voice channel's call is a mesh call or an SFU call. Chosen by the call node so no two
participants use different modes; switching mid-call is make before break, so a participant's call connection
stays on the mesh until its own media reaches the call node.
_Avoid_: call type, call path

**call connection**:
This device's media path into a voice channel's call. Joining a call puts you in it; you are connected
once its other members who can be heard (not muted, and not voice-muted by a moderator) are audible. In an SFU call
it goes through the call node once this device's media reaches the node's media port, over the mesh until then.
_Avoid_: session, call session

**call kick**:
Keeps a member out of one channel's call for a chosen time (30 seconds to 24 hours). A signed message ("voice-kick"), not
a row: every device and node checks that its sender has "Mute members" and a higher role (or the same role, above
@everyone; the owner only by someone with every permission), then leaves the member out of the call itself, so it holds with a modified app too. Devices keep the kicks until they end and give them to each other
when they connect. A kick covers the bots the member hosts, and a moderator can end it early.
_Avoid_: disconnect, kick (removing a member from the workspace)

**call presence**:
A peer's word on which call it is in, sent peer to peer: again every 20 s while in a call, and three times after
leaving one. A member that stops sending it is taken out of the call after a few missed refreshes. It also says how
many members the peer counts in its call.
_Avoid_: voice presence (presence is the online status), voice state

**call size**:
How many members a voice channel shows in its call: the members this device lists, or more when a member of that
call recently said it counts more (members this device hasn't heard from yet). A count stops counting once its
member goes quiet for a few refreshes.
_Avoid_: member count (the workspace's members), participants count

**sound share**:
A member sharing their device's sound with no picture. The call shows it as a visualizer around the sharer's picture.
_Avoid_: audio stream, shared audio

**share sound**:
The sound that comes with a member's screen share and plays with its picture.
_Avoid_: screen audio, shared audio

**share quality**:
The resolution, frame rate, favour (what gives way when bandwidth runs short) and bitrate a member picks for their
screen share. A per-device setting, like the audio devices.
_Avoid_: profile, stream settings

**copy**:
One viewer's stream of a member's picture (a screen share or a camera) in a mesh call; through a call node there is
one copy, which the node passes on.
_Avoid_: stream, sender

**upload budget**:
The most all copies of a member's share or camera may use together. A share's chosen bitrate is its upload budget;
on Auto it is a fixed one.
_Avoid_: cap, limit

**input mode**:
How a device decides when its microphone sends: voice activation (a noise gate) or push to talk. A
per-device setting, like the audio devices themselves.
_Avoid_: mic mode, talk mode

**push to talk**:
An input mode where the microphone sends only while its key is held (plus a short release tail). Others
see the member as unmuted; they simply hear nothing between presses. The key is chosen per device and
works while the window has focus.
_Avoid_: PTT (fine as an abbreviation in code), walkie-talkie mode

**sync mark**:
A per-device, per-account, per-workspace mark (kinds: channel, folder, file, attachment) saying this device
wants that content kept and fetched. Stored in the per-workspace `mw.sync.<account>.<server>` list.

**forgotten channel**:
A channel this device is told to hold no local data for: its sync mark is cleared, its stored content is
freed, its readable-folder copies are removed, and it stops fetching. The signed rows always
stay — every member replays the whole log to check permissions. Shows dimmed until re-synced.
_Avoid_: deleted channel, unfollowed, removed from workspace

**ghost**:
Content referenced in a channel's rows but not fetched to this device. Fetched when opened or when the
auto-download size allows; a forgotten channel's content stays a ghost.

**custom emoji**:
A workspace's own emoji: a small image uploaded under a shortcode name (`:party_parrot:`), kept as workspace content
and drawn wherever the workspace's markdown is rendered: messages, comments, documents and reactions. Its name stays
reserved after removal; removed emoji leave the picker but stay on old messages and reactions.
_Avoid_: server emoji, sticker, emote

**readable folder**:
The folder on this device mirroring a workspace's channel files and uploads so members can browse them from
their file manager. Edits of those files are taken back into the channels (decision 0077). The mirror only
ever changes files it wrote and nobody edited.
_Avoid_: mirror, disk view (implementation names)

**account**:
A person's identity: an ECDSA key pair (the id is made from the public key), a profile, and optional
ways to sign in (password, Google, GitHub). Kept on each computer's own storage and published to a user
server, so others can find it and send it private messages. Workspaces, roles and messages key on the id,
never on the display name.

**sign-in code**:
The 6-digit code the user server mails to an account's email when someone signs in with its email and password
on a computer that doesn't hold the account. The user server hands out the account's locked key only with it.
Sign-ins with Google or GitHub, with an account already on the computer, and accounts without an email have none.
_Avoid_: 2FA code, OTP, verification code (the code that confirms a new email is a different one)

**profile**:
The public part of an account (display name, color, avatar) that follows it to every signed-in computer.
Carries an `updatedAt` stamp (the client keeps it as `profileUpdatedAt`); the user server keeps the newest,
so a device signing in with an old local copy can't overwrite a newer one.

**synced preference**:
A setting kept in the account's encrypted `prefs` vault document so every computer signed in to the
account shares it: theme and its user themes, icon pack, sound pack, sound volume, editor markdown mode,
notification switch, "is typing", "show online", the workspace order, the category order and the workspace
groups. Settings tied to the device (audio devices, call volumes, panel widths, the readable-folder setup) stay
local on purpose.

**stream quality**:
What a member's screen share favours on this device (smooth motion, balanced or sharp detail) and the most
bandwidth each copy of it may use. A setting of the device, not a synced preference; it only shapes the share,
never the microphone or camera.
_Avoid_: share settings, video quality

**viewer**:
A participant whose call view shows another participant's shared screen or camera. In a mesh call only viewers get a
copy of the picture; a share's sound goes to every participant.

**upload budget**:
What all copies of one participant's shared screen, or of their camera, share in a mesh call: 8 Mbit/s for a screen,
3 Mbit/s for a camera, split between its viewers down to a floor per copy. A call through a node uploads one copy and
is never held to it.
_Avoid_: viewer cap

### Workspace bar

**workspace order**:
The order a member arranges workspaces and workspace groups in the workspace bar. Personal to the account and
synced like a preference, never part of a workspace's data. A workspace that is left keeps its place for a later
return, also inside a group.
_Avoid_: server order, connection order

**workspace group**:
Several workspaces folded under one tile in the workspace bar, which opens to show them in place. A personal
arrangement of the account, synced like a preference; one level only (a group holds workspaces, never another
group), and a group that loses its last workspace is gone. Which groups are open is a setting of the device.
_Avoid_: workspace folder, server category, workspace category

### Views

**overview**:
A workspace's own page showing its channels as a web of cards, joined where something in one links to another. Each card shows the channel's content, members or stats; picking one shows all three in the side panel. In stats mode each channel also shows its size on this computer, on the nodes reached now and in all (its rows and the files they point to, not those in deleted folders), and the bottom bar the whole workspace's, signed history included. A connection says in short why the two are joined, and picking it lists its links. It holds only channels the member can see. Cards stay where the member drags them, on that device only, and cards with changes since their last visit are highlighted. A docs channel has an overview of its pages that works the same.
_Avoid_: graph, map, nodes (a node is a device that hosts a workspace)

**kept view**:
A channel's view that stays loaded after the member leaves the channel, so coming back shows it as it was instead of loading its content again. Kept for the session only; the least recently shown is let go when many are kept, except channels with an open tab.
_Avoid_: cached channel, kept channel

**reading place**:
Where a member left a message list (a chat channel, a thread, a private conversation) while reading its history: the message at the top of the view and how far down the screen it was. Only the member's own scrolling (or a jump to a message) sets one, and it is remembered only once the list has finished loading; scrolling back to the newest message clears it. Coming back puts that message where it was; a list without one opens at its newest message. Kept for the session only.
_Avoid_: scroll position, saved scroll, place (that is the location shared with the Nodes page)

**fill**:
The part of a long list (a big folder) added a little at a time after its first screenful shows, so opening it never holds up the app or its animations. It stops at a set size; past that, more comes only as the member scrolls toward it. Message lists have none: they show a screenful (or down to the reading place), and older messages come only once the member scrolls up, as the top comes near.
_Avoid_: lazy load, progressive loading, background load

### Chat and members

**guest**:
A member who joined with a guest invite: in the Guest role, with its permissions instead of @everyone's, and unable
to read chat from before they joined, until someone makes them a full member.
_Avoid_: visitor, limited member

**chat key**:
A channel's key for one epoch, sealed to each member who may read it (ADR 0021). A new epoch starts when someone loses
access to the channel or a guest arrives.
_Avoid_: channel password, room secret (that is the workspace's room key)

**notes**:
Your own conversation under private messages, synced to your other computers through the account's vault.
_Avoid_: saved messages, memo

### Design

**imported export**:
An image layer made from another channel's export (`props.source`, its link). It is brought up to date when the design
opens, or from its menu; one whose source is gone keeps its last picture.
_Avoid_: embed (an export shown in a message)

**main component**:
A frame in a design document marked to be reused (`props.main`). Changing it changes its instances.
_Avoid_: master component, symbol

**instance**:
A frame that copies a main component (`props.instanceOf`). Its layers are copies that follow the main's layers
except for their overrides (ADR 0020).
_Avoid_: clone, linked frame

**override**:
A property or field changed on an instance or a layer in it; it no longer follows the main until reset.

**variant set**:
A frame holding main components that are variants of one component, each named by its properties
("State=Hover, Size=Large"). An instance of one picks another by those properties.
_Avoid_: component set, states

**constraints**:
Where a layer goes when its frame is resized: kept to a side, both sides, centered, or scaled.

**overlay**:
A page-level frame opened over the frame shown in play mode, closed with Close overlay, Back or a click outside.

**play mode**:
The design view's prototype player: one page-level frame at a time, going to others as its layers' interactions say.
_Avoid_: preview, presentation mode

**smart animate**:
A transition in play mode that moves, resizes and recolors the layers two frames share by name path.

**atlas**:
A frame that shows other layers packed side by side (`props.atlas`), in a grid or packed tightly, and takes the size
they need. Exporting it saves the image and a JSON file of where each layer is (ADR 0052).
_Avoid_: sprite sheet (that is any image of frames), texture page

**animation**:
A layer played as frames (`props.animation`): an atlas's layers in order, or the layer cut into a grid. It exports as
an animated GIF or APNG.

**rig**:
A frame with bones (`props.rig`): a tree where each bone turns with its parent. Layers inside it follow one bone
each (`props.bone`) as cut-out parts, so posing a bone moves them (ADR 0069). The Bone tool adds bones and fits them
to the picture without moving layers; the Move tool poses them.
_Avoid_: skeleton (Godot's name for the node that holds bones), armature

**bone**:
One joint of a rig, from its head (where it turns) to its tail, where its child bones usually start.

**rig animation**:
Keys of a rig's bone values, layer looks and parameters over time, played from the Animate button and exported as
a sprite sheet with JSON, an animated WebP, GIF or APNG, or a Godot scene (ADR 0070).
_Avoid_: animation alone (that is a layer played as sprite frames), clip, action

**state group**:
A group in a rig whose layers are states, such as mouth shapes or open and closed eyes: one shows at a time, and
animation and parameter keys switch which (`props.states`, ADR 0073).
_Avoid_: swap, variant (that is a component's)

**parameter**:
A rig's slider whose keys are poses at some of its values (head turn, blink, mouth open); it adds what it changes
from its default, and animations can key it.
_Avoid_: blend shape, morph

**mesh**:
An image layer in a rig split into triangles whose corners follow nearby bones by weight, so the picture bends. Its
corners can be moved over the picture, added and removed, and its weights painted bone by bone.

**island**:
A separate opaque area of a transparent picture; splitting a picture makes a layer of each, or of each shape drawn
over it.

### Paint

**picture**:
A project in a paint channel: a frame of a set size and resolution with layers to paint on. Its resolution is pixels
per unit of size, so a picture can be shown large and still be 32 pixels across (pixel art). Images become pictures
by importing, dropping them on the list or pasting; an image pasted with a picture open asks whether to add it as a
new layer (in the middle, no larger than the picture, with the move tool to place it) or make a new picture. Layers
are reordered by dragging the handle at the right of each, or with the arrow keys on it.
_Avoid_: canvas (the design and diagram board), image (any picture file), document

**stroke**:
What one drag of a brush, a shape or a fill paints on a layer, stored as a patch of pixels until the layer is baked
(ADR 0053).

**bake**:
Saving a layer's strokes into its base image, so the layer is one image again.

**brush**:
A tip stamped along a stroke, with how pressure changes its size and opacity. Built-in brushes come with the app;
installed ones (from image files, GIMP or Photoshop brushes, or icons) belong to the channel, for everyone in it.
Smudge and blur are brushes that change the pixels already there instead of adding color.

**selection**:
One or more outlines in a picture (a rectangle, drawn freehand, or the pixels of a color) that painting stays inside.
It can be added to, taken from, grown, shrunk, turned inside out and feathered (its edge fades). The move tool lifts what it holds,
or the whole layer, to move, scale and turn; the pixels float until they are put down as one change. Copy (Ctrl+C)
puts what is selected on the layer, the floating pixels or the whole layer on the clipboard as a PNG.

**layer group, mask, clipping (Paint)**:
A group is a layer row that holds others (`parent_id`), drawn as one picture with its own opacity and blend. A mask is
a layer row too, so every tool paints on it: it shows its layer or group where it has paint, in any color. A clipped
layer shows only where the first layer below it that isn't clipped has paint. The order and drawing are in
`paint/layerTree.ts` and `PaintDoc.composite`. These need Paint 1.1 in the workspace.

**painting aids (Paint)**:
Symmetry paints a brush stroke, eraser stroke or shape again mirrored or around a center; the lines have handles to drag
them by. The tiled view repeats the
picture around itself, and those strokes leaving one side come in on the other (`paint/symmetry.ts`). Onion skin shows
the frames before and after the one in use, in red and blue, and hides the others. Steady pulls the brush along on a
string, for smooth lines. All are kept on the device and change nothing for others.

**tool section (Paint)**:
The settings of the tool in use, at the top of the side panel (`paint/ToolPanel.tsx`; the mask's are in the Image tab).
The sections under it that the tool has no use for, such as color, are left out.

**text look (Paint)**:
A ready-made set of text effects: fill, outline, bevel, depth (3D), shadow, glow and bend. Effect sizes are shares of the
text's size (`paint/textArt.ts`). A bent text's underline follows the bend as one line, or one for each word; Join fills the
gaps between letters so the outline goes around each word.

**editable text and shapes, rasterize, revert (Paint)**:
A text (or a shape drawn with Keep editable on) is a layer of its own that remembers what it was made from, in the layer
row's `object`, beside its pixels, so every member and agent sees it without the font (`paint/objects.ts`). It can be
typed in, restyled, moved, resized and turned without losing sharpness, but not painted on. Rasterize makes pixels of
it to paint on, and of a whole group one layer; what it was made from is kept, and Revert goes back to that, losing
what was painted since. These need Paint 1.2 in the workspace.

**retouching (Paint)**:
Brushes that change the pixels there: smudge, blur, clone and heal (Alt-click where to copy from; heal matches the
colors to the surroundings when the stroke ends), sharpen, dodge and burn, which lighten and darken mostly the shadows,
midtones or highlights (`paint/tone.ts`), and warp, which pushes, swells, pinches or twirls. Adjust colors (in
the Image tab) changes hue and saturation, light, levels or maps the colors to a gradient, tried live on the layer in
use or the selection in it before it is applied.

**frame (Paint)**:
A layer or group outside any group, with what is clipped to it, played as one step of an animation, in the Animate tab of the panels (`paint/AnimatePanel.tsx`, no AI).
Layers play from the bottom up or the top down, and back again if asked; a layer can be in every frame (a background)
or left out, and hidden layers are left out unless asked for. It exports as an MP4 or WebM video (encoded by the browser,
written by `media/video/write.ts`; never transparent), an animated WebP, GIF or PNG, a sprite sheet, or a zip with a PNG per
frame. The settings are kept on the device for each picture.

**take (video)**:
A video made by a video model (`generate/GenerateVideo.tsx`), kept until the app closes. Continuing one gives a new take with
what happens next joined to it.

**take (audio)**:
A sound made by an audio model (`generate/GenerateAudio.tsx`), kept until the app closes. A song split into stems is one take with a
file for each.

**voice (saved)**:
A voice kept on an AI Node to speak in: an RVC voice file, or a clip of a voice (`core/savedVoice.ts`).

**stem**:
One part of a song by itself, such as its vocals or drums.

**flattened picture**:
The whole picture as one PNG, saved a few seconds after painting stops. The readable folder, `$` embeds and agents read
it, so they need no layers or strokes.

**image generation**:
With image generation on (Settings > Application), the Generate panel (in the Image tab of the panels, beside the Paint tab, with Upscale; LoRAs are added from a searchable list with their
pictures, and stacked with a weight each) of a paint project makes a new picture or
changes the picture with an image model (`paint/GeneratePanel.tsx`, through `ChannelContext.ai`). It works on the
mask, else the selection, else the whole picture; a change starts from the picture as it shows, the layer in use or a file
(`paint/PictureSource.tsx`): that part, with some room around it when changing, is made at the
model's own size (512 for SD 1.x, 768 for SD 2, 1024 for SDXL and newer models, by area) and put back as a new layer, kept inside the
mask with a soft edge. LoRAs of the model's family can be added with a weight, and their trigger words added to the
prompt. Earlier results stay in the panel to add again. Upscale makes a copy of the picture 2 or 4 times larger, with
an upscaler on an AI Node or plain resizing on this device (Lanczos, smooth, or nearest for pixel art), as a new
picture next to it. Steps, CFG and Seed each have a button to go back to the model's values, or to a new seed each
time. Count makes its pictures one after another, or together in one job (faster when the graphics card has room for
them all). Remove background, below them, clears the background of the layer in use: by its shape, by the
backdrop's color, or by finding the subject with a cut-out model on this device (docs/ai.md, Cut-outs).

**mask**:
Where image generation may change the picture, made with the Mask tool (shown while image generation is on) and
tinted over the picture: painted, or found from clicks or a box by Segment Anything (`docs/ai.md`); clicking a point
or Ctrl+Z takes it back. It is saved with the project a moment after it is changed, and
everyone in the picture sees it (`mask` of the picture's row, a PNG in the workspace's content). Members without image generation
have the tool while there is a mask, to clear it.

### Bookmarks

**bookmark**:
A link, note or picture kept in a bookmarks channel, with tags, lists, a star and an archive flag. A link's preview
(title, description, picture, icon and about 2 KB of the page's text) is read by the desktop app of whoever added it,
or after two minutes by any member's desktop app.
_Avoid_: favorite (the star), link (a `makework://` link)

**saved copy**:
A page's readable article (Mozilla Readability) with its pictures, kept as the channel's content: members fetch it
when they read it, like files. The reader shows it, or the live page in the desktop app when there is none.

**list**:
A named set of bookmarks; one bookmark can be in several. Tags say what a bookmark is about, lists what it is for.

**AI tags and summaries**:
With language models on, a bookmark's Tag with AI picks up to four of the channel's existing tags. With Suggest new
tags checked (next to Tag untagged) the model may also propose broad new tags. They wait in the right panel, listing
the bookmarks each would go on, and show faintly pulsing on those bookmarks (x leaves one bookmark out); they are made
and added only when approved. Summarize writes a few sentences at the top of its note, from its saved copy when this device has it. Tag
untagged in the header tags every bookmark without tags, one after another. Tagging uses the Small role (a yes or no
for each existing tag, then new ones in a second ask) and offers to set up its model when it has none; summaries use
the Fast role's model.

### Write

**saved site**:
A documentation site cloned into a docs channel, kept as the channel's content for reading without a connection. It is
read-only and has its own page list; updating it replaces the copy.
_Avoid_: mirror, archive (the file it is kept in), saved copy (a bookmark's)

### Diagrams

**connector**:
A line in a diagram from one shape to another (or to a free point), with a head at each end and labels in the middle
and at its ends. Its kind (generalization, composition, one to many, ...) is the pair of heads and its dash.
_Avoid_: edge (the code's word), arrow, link, wire

**cardinality**:
How many of one entity go with one of another, drawn as an ER connector's ends (crow's feet): one, exactly one, many,
one or many, zero or one, zero or many.
_Avoid_: multiplicity (UML's, written as text), crow's foot (one way of drawing it)

**multiplicity**:
The text at a UML connector's end saying how many take part there ("1", "0..*", "1..n"), sometimes with a role name.
_Avoid_: cardinality (the ER ends)

**relationship**:
An ER connector between two entities, its cardinality at each end.
_Avoid_: relation (a table, in database terms)

**row**:
One line of a structured shape: a column of an entity, an attribute or method of a class, a row of a table. The view
names it by the shape it is in; connectors can end on a row (a foreign key on its primary key).
_Avoid_: field, line

**structured shape**:
A diagram shape made of a header and compartments of rows: a UML class (and abstract class, interface, enumeration,
object, data type) or a database table (and view, junction table). Its rows are typed the usual way and kept one by
one; it is as tall as its rows.
_Avoid_: table shape, class box

**compartment**:
One part of a structured shape below its header, holding the rows of one kind: attributes, operations, literals or
columns.
_Avoid_: section (the code's word), panel

**stereotype**:
The kind written above a structured shape's name in guillemets: «interface», «enumeration», «datatype», «view».
_Avoid_: tag, label

### Windows and tabs

**quick switcher**:
The dialog opened with Ctrl+K or Ctrl+P, also shown on a tab with nothing open: goes to channels and commands, and searches things in channels and messages.
_Avoid_: command palette, global search

**tab**:
One place kept open in a window: a channel, private messages, or a workspace's empty view. A tab carries its own
back/forward history, and the main window's tabs are remembered across restarts.
_Avoid_: page, sheet

**main window**:
The app's primary window: it holds the tab bar and the workspace and channel bars, and it alone shows notifications,
plays sounds, sets the app badge and keeps the private-message mailbox up to date. Closing it puts the app in the
background without closing the view windows.
_Avoid_: primary window, host window

**view window**:
A window raised for a single tab (desktop only): that tab shows alone, with no workspace or channel bars. It
connects only to that tab's workspace, and anything pointing at another workspace opens in the main window. Closing
it closes its tab. Only a channel whose type can stand alone, or a private conversation, gets one; a voice channel
stays in the main window. A conversation's view window sends and receives through the main window. It is never in a
call and says nothing about calls to the other members, so a call in the main window goes on as before.
_Avoid_: popout window, detached tab, popup, secondary window

**editor window**:
The window another program's folder or file opens in (desktop only): a code channel and a Write channel beside each other,
one window per folder. It is a view window for both channels. The code channel moves to it from any other window.
_Avoid_: code window, external editor (that is what the other program calls it)

**open folder** (code channel):
A folder of this computer that one person works on in place in a code channel (desktop only), instead of the channel's
shared files. Nothing of it is uploaded and other members don't see it.
_Avoid_: imported folder (importing copies files into the channel), workspace folder (that one is the workspace console's)

**run folder**:
The desktop app's own copy of a code channel's shared files, where language servers, runs and terminals work.
_Avoid_: open folder, project folder

**Docs panel** (code channel):
Where a member links Write channels to a code channel and ticks what its AI may read of them. The choice is this device's
own: other members don't see it. To disconnect a channel is to stop using it here, and nothing in it changes.
In **manual mode** the AI gets what is ticked. In **auto mode** it finds what fits the line someone writes, and ticked pages go first.
_Avoid_: docs bar, context panel

**docs comment**:
A comment that begins with `docs:` and says what the AI should find documentation about, in auto mode.
_Avoid_: keyword comment, tag

**spot**:
The place in the code a suggestion is for, as what it is about: the words of the line and of the comment right above it.
_Avoid_: context, cursor position

**topic** (Docs panel):
What auto mode sent docs for, such as `Fl_Button`, with how often it came up in the code channel. The more often, the more of
its docs go along, and one that doesn't come up any more is forgotten.
_Avoid_: keyword, tag, subject

**found passage**:
A passage the AI found by itself for a spot, in a linked Write channel or on the web. A member can leave it out.
_Avoid_: result, hit

**kept web pages** (Docs panel):
The pages auto mode read on the web, kept on this device so it asks the web less. They aren't used while **Search the web** is off.
_Avoid_: docs cache, index

**passage**:
A ticked page, or one section of it, as the AI gets it: its text as it is now, with the name of where it is from. Also a
piece of a page that the AI found.
_Avoid_: snippet, chunk, excerpt

**terminal window**:
A window holding one terminal of a code channel (desktop only), popped out of the channel's terminal panel. It shows
only that terminal and connects to no workspace. The terminal keeps running and keeps its output while it moves.
Closing the window returns the terminal to the panel, where its tab waited; if the window it came from is gone, the
terminal ends. Leaving its shell (`exit`) closes both the window and the tab.
_Avoid_: view window (that one shows a tab and connects to its workspace), detached terminal, floating terminal

**pop out** (a tab or a terminal):
To give a tab its own view window, or a terminal its own terminal window: the tab leaves its window's tab bar, and the
terminal leaves its panel (its tab stays there, marked as away). The reverse is to return it: a tab by dragging it from
the view window back onto the main window, a terminal by closing its window or moving it back.
_Avoid_: detach, tear off, undock, float

### Version control

**receiving branch**:
The branch a merge lands on: the current branch for a pull or "merge into the current one", the other branch for
"switch to it and merge the current one in".
_Avoid_: ours, current (it isn't always the one checked out), target

**incoming branch**:
The branch whose commits a merge brings in: origin's copy of the branch on a pull, otherwise the branch being merged.
_Avoid_: theirs, source, remote

**conflict**:
One place in a file where the receiving and incoming branches changed the same lines differently since the last
commit they share. A file can hold several; a file deleted on one side and changed on the other is one conflict.
_Avoid_: merge error, hunk, chunk

**resolve** (a conflict):
To decide what a conflict becomes: some lines of either side, both, neither, or a result written by hand; a whole file
can also take one side's version. A merge or a stash restore with conflicts is made only once every one is resolved.
_Avoid_: fix

**discard** (changes):
To take uncommitted changes out of the files on this computer, so they are as in the last commit: whole files (new
ones are deleted) or the changes picked in a file's diff. Undo brings them back until the app closes.
_Avoid_: revert (that makes a commit), reset, delete

**host connection**:
A member's named token for a git host (github.com, a GitLab server) on one computer, from MakeWork's GitHub sign-in
or pasted in; a member can have several per host, and each version control channel uses one of them on that
computer. Each of its submodules can use another, since one host holds repositories of owners one token can't read;
a submodule's fetches and pushes never borrow the main repository's. A GitHub sign-in's token runs out after eight hours; the desktop
app keeps its refresh token and renews it before a fetch or push, so the sign-in lasts while the app is used at least
every six months (`electron/main.js`, `currentToken`). Releases are offered only with one that may write to the repository; a MakeWork account signed in with
GitHub is not one.
_Avoid_: login, GitHub account, credentials, saved token

**main repository**:
The repository a version control channel was connected to, as opposed to the submodules imported with it.
_Avoid_: root repository, parent repository (a submodule inside another submodule has a parent too)

**submodule**:
A repository that another repository includes at a path, as git's submodules; a version control channel shows its
main repository's submodules, at every level, each named by its path from the main repository's root.
_Avoid_: subrepo, nested repository, child repository

**pinned commit**:
The commit a repository records for one of its submodules on its default branch: what that submodule is at for
anyone who checks the repository out.
_Avoid_: submodule head, recorded sha

**release file**:
A file attached to a release, built for it or added by hand: an installer, a package, a program or a zip.
_Avoid_: binary, asset, attachment

**build configuration**:
A named, channel-wide way to build a branch's release files: the commands, the folder they run in, where the files
land and which of them to take. Each member's computer asks before running one that someone else last changed.
_Avoid_: build plan, recipe, build settings, build script

**usual build**:
The build the app knows for a kind of project, recognized from its files (a Cargo.toml, a package.json with
electron-builder), used when the channel has no build configuration for it.
_Avoid_: detected build, auto build, default build
**watch party**:
Members watching video files from a files channel together in a voice channel, each playing their own copy at full
quality in step (play, pause and seek for everyone). Planned from the file viewer, announced by a chat message.
_Avoid_: watch together, stream, screening

**thread reply in the channel**:
A reply in a thread that was also sent in the channel ("Also send in #channel"); it stays part of its thread.
_Avoid_: cross-post, broadcast reply
