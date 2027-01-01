# AI

MakeWork has one AI provider in core that every plugin uses, AI settings for users and workspaces, nodes that share
AI with a workspace, and the AI Node: a separate program that installs and runs local models on a computer with a
graphics card. Decision 0059 has the reasons.

## Where it stands

Step 1 of the order of work below is built: the **Use AI features** setting, `core/ai/` with OpenAI-compatible and
Claude sources, models and roles, Settings > AI, Workspace settings > AI (`workspace_settings`, log version 14), and
the agents, bookmarks and code plugins on it (bookmarks' tags and summaries through `ChannelContext.ai`, as packages
can't import app code; bots in packages use `BotContext.aiJson`). A bot's model is a model name in its settings; it runs with
the AI of the device that hosts it. The code plugin's old server, provider and key become one of the device's
sources the first time the app starts. The agents' old workspace server address (`bots_defaults.server`) and
per-bot addresses are not carried over: add them as a source in Settings > AI or Workspace settings > AI.

Step 2 is built too: nodes that offer AI (below). So is step 3, the AI Node for text: `npm run build:ainode`, then
`npm run pack:ainode -- --os linux|win --arch x64|arm64` packs it with Node.js into `dist-ainode-pack/`
(`resources/ainode/` has its launchers and README); `build:web` builds it too, for the desktop app. Tried end to end
on Linux with CUDA: the app runs its own AI Node, installs llama.cpp, downloads models, and agents answer through it.
The release workflow packs it for Linux and Windows (x64), starts each pack on its system and puts them in the
release; the download page links them. Not tried: running models on Windows, and an AI Node on
another computer over `--lan`.

Step 3 also has its table of model families' sampling settings and offers Ollama and LM Studio through the AI Node
(both below).

Step 4 has begun: the AI Node installs stable-diffusion.cpp, downloads checkpoints and LoRAs from Civitai and makes
images through `/v1/images/generations` (Image models, below). Tried on Linux with Vulkan on an NVIDIA card. The app
asks for images through `aiImage` with the Images role, also from nodes (above), and Use AI features has a checkbox for
each kind of AI. Paint projects make and change pictures with it (the Generate panel and the Mask tool,
`docs/glossary.md`), and upscale them into new pictures. The AI Node's page installs stable-diffusion.cpp and finds
image models on Civitai (Get models). Masks can come from clicks and boxes (Segment Anything, below). The Image-bot
makes pictures from messages (below).

## Turning AI on

Settings > Application gets **Use AI features (large language models, Stable Diffusion and the like)**, off by
default and set per device like the rest of that page. While it is off:

- the AI category is not shown in Settings or in Workspace settings;
- `core/ai` reports no AI, so plugins hide their AI parts (code suggestions, bookmark tags, agentic bot types) and
  this device runs no AI work;
- no AI Node is looked for and none is announced to this device.

Under it, a switch for each kind, all on by default, turn each kind of AI on and off (`aiOn(kind)` in `core/ai`):
**Language models** (agentic bots, code suggestions, bookmark tags and summaries), **Image generation** (paint
channels and image bots), **Audio generation** (Audio and Video channels) and **Speech to text** (subtitles). A kind that is off works as if AI were off for it: its features are hidden, its roles are
not shown in Settings > AI, bot types that need it (`BotType.ai`) are not offered for new bots, and `core/ai` refuses
its requests.

Turning AI on changes nothing else: AI still needs a source (below) before anything uses it.

## The provider (`core/ai/`)

Plugins ask core for models, never for a server:

```ts
aiModelNames(workspaceId?)                         // text models this member can use now
aiModelOptions(workspaceId?)                       // names with source labels for pickers
aiComplete(target, messages, options) / aiJson(...) // a chat answer
aiReadAhead(target, messages, options)              // makes a model read what a request will begin with (below, "Reading ahead")
aiEmbed(target, texts)
aiImageModels(workspaceId?)                        // image checkpoints and LoRAs, with base model and family
aiImage(target, { prompt, width, height, image?, mask?, strength?, loras?, ... }, signal?)  // PNG data URLs
```

Image models come from AI Nodes (`core/imageGen.ts` speaks their image routes) and from nodes that offer an AI Node's.
`aiImage` sends the request to a source that has the checkpoint and every LoRA asked for, with the fewest images
waiting. Without a picked model it takes the Images role's, else the first checkpoint offered.

**Models** come from every source the member can use (their own and the workspace's), each with what it can do:
kind, sees pictures, edits pictures, context size, which sources offer it and whether one has it loaded. A plugin
lets people pick: an agentic bot chooses its model, the paint app's image edit has its own model picker, and so on.
The plugin keeps that choice in its own settings, by model name, never an address.
Text model suggestions show the names of all sources offering that id. Image models expose the same names in
`sources`. Picking a model by name still lets the provider choose the least busy eligible source.

The user's own pickers (Settings > AI and the code plugin's **Model**, `ui/ModelPicker.tsx`) list the models of this device
and of every workspace, once for each source that offers them (`aiEveryModel`, decision 0130). Such a pick keeps its
**place** beside the model's name: `own:<source>`, or `<workspace>/server:<id>`, `/node:<user>` or `/member:<user>`. That
source answers while it offers the model, else another one with the same model.

**Roles** (`fast`, `smart`, `code`, `embed`, `vision` for language models, `image` for image generation) are defaults for when nobody picked: AI settings map
each role to a model once, and a plugin that asks without a model gives a role. The user's own pick comes first, wherever
one of the sources that workspace's work may use offers it; then the workspace's pick. A model picked at a source the work
may not use (another workspace's server) is passed over, and isn't an error. A role with no model of its own falls back: `small` to
`fast`, then `smart`; the other language roles to `smart`. Some roles come with a model this app can set up on this
device's AI Node (`core/ai/roleSetup.ts`, `ChannelAi.roleSetup` and `setUpRole`): `small` gets Qwen2.5 1.5B Instruct
Q4_K_M at a 2048 context, picked by trying the bookmark tagging prompts on small models (smaller ones tagged nearly
everything or nothing). Bookmarks offers to set it up the first time it tags. A picked model that no source offers
any more falls back to the role, with a notice in the plugin. With no role's model set either, the first source that
answers takes the request, with a chat model of it (`usualChatModel`:
never an embedding model, and one tuned for instructions before the others); sources that don't answer are passed over.

**Adapters** speak to the sources:

- OpenAI-compatible: llama.cpp, Ollama, LM Studio, vLLM, OpenRouter, OpenAI (today's `core/llm.ts`).
- Anthropic: Claude through the Messages API (moved out of the code plugin).
- Image: the AI Node's image API (below).

`core/llm.ts` becomes the OpenAI-compatible adapter. The code plugin's and bookmarks' settings for servers go away,
and `bots_defaults.server` moves into the workspace's AI settings.

**Thinking** counts towards the tokens an answer may take and towards the model's context. A model that runs out of
either while it thinks sends an empty answer, or half of one. So the OpenAI-compatible adapter (decision 0107):

- limits thinking to two thirds of the answer's tokens, and turns it off for quick jobs (answers of up to 1,000 tokens,
  such as tags and code suggestions) and for requests that ask for none (`think: false`: writing prompts for pictures
  and videos). It does so where llama.cpp runs the model, on AI Nodes too; other servers aren't sent the limit, since
  strict ones refuse a field they don't know. For `think: false` they get the setting many chat templates have
  (`enable_thinking`), and are asked again without it when they refuse;
- asks once more without thinking when the model was cut off before it wrote anything, or when its answer isn't in the
  form asked for (half an answer never is);
- then fails a request that asked for a form with `UnusableAnswer`, whose message is written for people: the model ran
  out of room for its answer (with what to do when the request fills its context), or its answer wasn't usable. It also
  holds what the answer cost, for whoever counts tokens. Plain text is passed on as it came.

This happens where the source is asked: on the member's device, or on the node that passes the request on.

**Reading ahead** (decision 0146): before a model answers it reads the whole request, which takes a graphics card at home seconds
for a few thousand tokens. llama.cpp, and the servers built on it, keep what they read and read a request only from where it first
differs from an earlier one, for as long as the model is loaded. So whoever asks with much text that stays the same:

- puts what changes least first, and has it in messages of its own: some models can only go back to where one begins;
- sends it once before an answer is needed (`aiReadAhead`), with an answer of one token, which is never asked for twice.

`aiReadAhead` sends nothing, and gives null, where someone may pay for each request. It asks own AI Nodes, servers that llama.cpp runs
on, and own servers on this computer or the local network that need no key (Ollama, LM Studio; a proxy to a paid service usually wants
one), but not for the models Ollama passes on to its paid service (`…:cloud`). It asks a node while its answers show that llama.cpp runs
the model.

`keptMs` is how long the source keeps the model loaded without requests, for whoever wants to ask again in time. `ifLoaded` does that
without loading it anew: own AI Nodes and Ollama tell what is loaded. Elsewhere `keptMs` is null: LM Studio keeps a model for an hour
by itself, other servers don't tell, and what other people look after isn't kept loaded for this member.

llama.cpp says with each answer how much of the request it still held: `heldTokens` in the reply. Of other servers' answers it isn't
read. A node passes on only that llama.cpp said so, always as 0: the number could tell a member what others asked.

### Code suggestions

The code editor (`plugins/builtin/code/ai.ts`) asks for text at the caret when typing rests, once **Suggest code while
typing** is on in Settings > Plugins > Code. It asks the model picked there, else the Code role's:

- The status bar switches the model too (`ModelSwitch.tsx`), while language models are on: the same choice as in the
  settings, used from the next suggestion on. It lists only what the workspace's work may use (`aiEveryModel` with a
  workspace), and asks the sources when it opens. **Off** stops suggestions and keeps the model for later.
- Monaco hides a suggestion that doesn't match the entry chosen in its completion list. When the list closes, `editor.ts`
  asks again. **Suggest code now** (Alt+\, or **Try now** in the status bar) closes the list and asks at once.
- What the model repeats of the line before the caret, or of the lines after it, is left out, and so is a bracket or quote
  that is closed right of the caret already. A space it forgets after a word such as `return` is added.
- The status bar shows how it goes (`AiStatus.tsx`): asking, the model reading the docs or starting (only this device's own
  AI Nodes say that it starts), ready, nothing to add, or why there is no answer. A model that uses all its room before it writes any code counts
  as no answer.
- A picked model that isn't responding leaves the lists, and one red line says so and where it is hosted
  (`ui/modelAway.ts`): under the setting, and in the status bar, where the model's name turns red. There it is about the
  workspace, which may not use a source that does respond (`aiChoice`). Until it responds again, the same model at another
  source or the Code role's model answers. The view looks for it when it is shown and after each suggestion, and every 15
  seconds only while it is away (`suggestionModels.ts`).

**Documentation for it** (decision 0144): the Docs panel under the file list (`DocsPanel.tsx`) links Write channels and ticks
their pages, saved pages and sections, on this device only (`docsChoice.ts`). With language models off there is no button, no
panel and nothing is read; the choice is kept for when they are on again.

- `linkedDocs.ts` reads what is ticked through `context.references` while the panel or suggestions need it, and again when
  its channel changes. A hidden view reads nothing.
- `docsPassages.ts` makes passages of it. In manual mode a suggestion gets them in a message of their own before the file, in the order
  they were ticked.
- Tokens are estimates (4 bytes each). The member's limit holds for suggestions and agents. Without one, suggestions fill
  what the model's context leaves beside the code and the answer (`docsRoom`), all of it when the server doesn't say its size.
  Passages that don't fit are left out whole and marked. A limit above the model's room is used, with a warning.
- Coding agents in the channel's terminals read the same passages with `code_docs` (`agents.md`, "Coding agents").

**Docs the AI finds by itself** (decision 0147): the panel's **Manual / Auto** switch, for each code channel on this device. Manual is the
default and sends what is ticked, whole. In auto mode a suggestion gets only the passages that fit the line it is for, from anywhere in the
linked Write channels, and none when nothing fits. Ticked pages are searched like the others and go before what fits alike.

- **What the line is about** (`docsSpot.ts`): its own words, those of the comment right above it, and of a `docs:` comment close above
  (`// docs: solid createResource`). Lines further away only help to choose. Names are taken apart (`core/textRank.ts`), so "button" finds
  `Fl_Button`, and words that most pages have, such as "fl", count for nothing.
- **Picking** (`docsIndex.ts`, `docsFocus.ts`): the linked pages are read once in the background into sorted lists of their words, kept in
  memory without the texts. A passage fits when its title, a heading or what it defines has what the line is about; words in its text only add
  to that. A page of the channel's own also fits when it is one of the few that mention a name of the line. A look takes some milliseconds, and
  longer when it opens pages for the first time. A suggestion waits a second for it at most, then goes without docs.
- **Topics** (`docsTopics.ts`): what docs were sent for, such as `Fl_Button`, and how often it came up. Typing on in a line counts once. A new
  topic gets 400 tokens from one place in its docs, from the second time on 600 from three places, from the fourth on 800 from six. Lines of the
  file that have it count too. Each use lets the other topics fade, to half after 23. The 32 used most are kept, for each code channel on
  this device. What went along stays while it fits about as well as the best, since the model reads all that changes again.
- **The check** (`docsAudit.ts`): once nobody has written for 2.5 seconds, the suggestions' own model says yes or no to the best eight passages
  of each topic, the most used topic first. The next suggestion stops it. Answers are kept, so it is asked only about texts it hasn't seen. Until
  then the words alone decide, and what the member ticked or unticked goes over what it says.
- **Their place** in the request (`suggestionRequest.ts`): right before the part with the caret, with the remark that the code and the comments
  there decide.
- **The web** (`webShelf.ts`) is used only while **Search the web** below the switch is on: off by default, for each code channel on this
  device. Off means that nothing is searched or read there and that pages kept from before aren't used, also not by `code_docs`. On, it is asked
  for what the file wants (`docsWanted.ts`) and the linked channels have too little about: the words of its `docs:` comments, up to five of
  them, or without any the four libraries it uses most, with the names it takes from them. That starts 1.5 seconds after a suggestion was asked for,
  and none waits for it. Up to four pages of each search are added, and picking goes over them as over those of a channel. It uses the ways
  of "Web search" below: without a search plugin or an AI Node, search sites often take the app for a bot.
- **What a web search gets:** the words of `docs:` comments, and names of libraries with the names used from them. A library counts only
  when a `package.json`, `requirements.txt`, `pyproject.toml` or `Cargo.toml` around the file lists it as one from the public registry. Relative
  imports, `workspace:`, `file:` and git dependencies, and scopes that an `.npmrc` of the project gives a registry of their own stay here. For
  Go, Java, C# and C only a `docs:` comment is searched on the web. A private package on the public registry, or one whose registry is
  set only in the home folder's `.npmrc`, can't be told apart, and its name is sent. Code never is.
- **What is kept** (`docsBuffer.ts`): web pages, search results and answers of the check, in the Cache API, 500 at most; the ones not used for
  longest go first. After 7 days they are fetched again, and the old copy is used when that fails. The panel shows their size and clears them.
  Texts of Write channels are never copied there.
- **When not:** nothing is looked for in a file before a suggestion was asked for in it, while the docs are paused, or with language models off.
- The panel lists the topics by use, each with its passages, and marks what goes along with the line. Unticking a passage keeps it out of this
  channel until it is ticked again. A topic's menu forgets it, **Forget topics** all of them.

It helps with what the model doesn't know. Docs of something it knows by heart, such as Python's standard library, take time and can
mislead a small one, so those are better not linked.

**Short waits** (decision 0146): for each suggestion the model reads only what is new.

- `suggestionRequest.ts` orders the request by how often its parts change: the ticked docs, the file's earlier part, what is below the
  caret's line, the docs found for the line, and last the part with the caret. The parts before the caret begin at a line and move on only
  after 2,000 more characters.
- `readAhead.ts` makes the model read the docs one second after other ones, another limit or another model were picked, and once
  their text rested for 30 seconds when someone writes in them. In auto mode other ones are picked when the caret rests in another place, too,
  so their docs are read before the suggestion there. That happens while someone is at work in the view (a key or click
  within the last minute), else with their next key or click. The open file goes along once a suggestion was asked for in it: one that
  is only looked at isn't sent anywhere.
- On own AI Nodes and in Ollama it asks again before the model would be unloaded, until 10 minutes after the last key or click in the
  view, or until another view is shown. A model that was unloaded for something else isn't loaded for that: the next suggestion does it.
  After those 10 minutes the next key or click makes the model read the docs again, before anything is typed.
- Requests with docs go one after another, as a server that answers several at once would read the docs for each.
- The Docs panel and the status bar say when the model is reading the docs. That it holds them is said (**Ready**) only where the
  server tells: `heldTokens`.

## Settings

**Settings > AI** (the user's own):

- Sources: AI Nodes paired with this device, any OpenAI-compatible address, OpenAI, Anthropic. Keys stay on this
  device in its secret store. An AI Node's card leads to its page with **Models and hardware**.
- **Check** lists what a source offers, grouped (language models, and for an AI Node its image models, LoRAs and
  upscalers), and the card keeps the result while the app runs. AI Nodes and servers that need no key are checked
  once by themselves when the page opens.
- Roles: which model each role uses when a plugin has no model picked. Every role lists all language models of this device
  and its workspaces with where each one is (Images lists image models). Sources that answer late are added as they do, and
  the lists are asked again while the page is open. **The workspace's choice** comes first and is picked at the start: it
  names each workspace's model. The lists have only models that respond now; a picked one that doesn't stays picked, with
  a red line that names its host. Where neither the user nor the workspace has a Smart model, agents and bots can't work,
  so the field says so and offers the usual chat model.
- Per workspace: **My own**, **The workspace's**, or **The workspace's, then my own**. This decides whose servers may be
  used, not which model: with **The workspace's** nothing is sent to the user's own servers, whatever is picked.
- **Other programs** (desktop app): the same models for programs on this computer (Every model for other programs, below).

**Workspace settings > AI**:

- Which nodes offer AI, and the models they offer.
- Who may use the workspace's AI (a role permission) and limits per member.
- The roles' default models for members who use the workspace's AI.

**Workspaces never sync keys.** Everything in workspace settings reaches every member's device through the ledger,
so a shared OpenAI or Anthropic key is held by a node, which passes members' requests on. The ledger only records
that the node offers these models. Limits and usage are counted on that node.

## Spreading the work

A request names a model (picked, or through its role). When several sources offer it, the request goes to, in order:

1. a source that has it loaded already (loading a large model takes far longer than waiting in a queue);
2. the one with the shortest queue (sources report free slots and waiting requests);
3. the one with the lowest round trip (the mesh already measures it).

A source that fails is skipped for a while, as `core/llm.ts` does for slot counts now.

## Nodes that offer AI

A workspace node (`docs/nodes.md`) offers the models of the sources in its `node.json` (`makework-node ai add`): a cloud
provider whose key it holds, or a server on its computer or network, such as llama.cpp now and an AI Node later. It
offers them in every workspace it hosts. Members reach it over the mesh like any node service (`ai-models` and
`ai-run` in `p2p/nodeAi.ts`, answered by `p2p/aiAnswers.ts` from the sources in `node/ai.ts`), which is also how the web app will get AI from an AI Node: a
browser can't look for services on the network and is increasingly kept from calling `localhost`.

- **Who may use it:** members whose role has **Use nodes' AI**. It is off for everyone until given, also in
  workspaces without an @everyone role, since it spends the node owner's money or hardware. Others see no models on
  the node. The node checks the asking peer's proven member (`sync.userOf`) and its standing in the ledger.
- **Limits:** Workspace settings > AI sets tokens per member per day (`ai.dailyTokens`, UTC days). The node counts
  each member's read and written tokens per workspace in `ai-usage.json` and refuses past the limit. What llama.cpp still
  held (`heldTokens`) doesn't count again as far as the member's request before it began the same way. The rest does: it was
  asked by others, or in a request that was stopped, which counts nothing. An image counts as 1,000 tokens.
- **Images:** a node offers the image models of its sources that are AI Nodes (`images` in its `ai-models` answer,
  `kind: "image"` requests in `ai-run`).
- **Web search:** a source that is an AI Node with web search on (below) is offered too (`search` in the `ai-models`
  answer, `search` and `read` requests in `ai-run`), with no switch of its own. What comes back counts against the
  daily limit, about four characters a token.
- **Web pages:** so is one that opens web pages (below), when its owner lets other members use that (`pages`, and
  `page` requests). To a node everyone is another member, the AI Node's owner too. No model works on a page, so it
  counts nothing against the daily limit.
- **Spreading the work:** a node's model list says how many requests wait for each model. A member's app adds the
  ones it sent and picks the node with the fewest, next to its own and the workspace's servers.
- **Nothing leaves the node but answers:** keys stay in `node.json`, and a source's address is replaced by its name in
  errors sent to members.
- **Stopping:** a request a member stops (`ai-stop`), or one from a member who disconnects, is stopped on the node
  too, waiting or running, and counts no tokens.

## AI Nodes members share

Workspace settings > Nodes lists this device's AI Nodes with an AI badge, and **Share with this workspace** lets the
members use one. It is off until switched on, for each workspace apart, and works while the sharing member's app runs
with AI features on. A workspace shared with stays open in low memory mode.

- **How it travels:** the AI Node's address and token stay on the sharing device. Its app answers the others' requests
  (`p2p/memberAi.ts`) with the code a workspace node uses (`core/ai/serve.ts`, `p2p/aiAnswers.ts`).
- **Who is asking:** members of a workspace with nodes reach each other through a node, which can't prove who wrote a
  message. Each share and request is signed with the member's account key, over the workspace, both devices, the time
  and the request.
- **Who may use it:** members whose role has **Use nodes' AI**, and the sharer's own other devices, which list it as
  shared from another of your devices.
- **Whose are used:** only those of members someone with **Manage AI** authorized (`ai.sharers` in the workspace's
  settings), since the sharer can read what is asked and the answers drive agents. Others wait under **Waiting for
  authorization**. Sharing as a member with Manage AI authorizes yourself.
- **On the globe:** members whose shared AI Node is in use have the AI badge, at their own place. Workspace nodes that
  offer models have it too, in the list and on the globe (`ai` in their hello).
- **Limits:** the daily limit applies to each shared AI Node apart, counted on the sharing device.

## AI Node

A separate program from the MakeWork node: the computer with a graphics card is often not the one that stays on, and
the AI Node downloads gigabytes, picks a build per graphics card and runs other programs, which the hardened node
service doesn't. Code in `app/src/ainode/`; its data in `~/.makework-ai` (`--data`, or `MAKEWORK_AI_DATA`). Models are
kept under `models/` there, next to `llama.cpp/` and `sd.cpp/`: language models in `models/text`, image models in
`models/image`, Segment Anything in `models/segment` (`ainode/layout.ts`; folders of earlier versions are moved there
when it starts). The AI Node's page opens that folder in the desktop app when the AI Node runs on this computer.

| Command | Does |
|---|---|
| `start [--port 41434] [--lan \| --no-lan] [--name NAME] [--runtime local \| docker] [--search \| --no-search] [--pages \| --no-pages]` | Runs it and prints the pairing code. Options are kept. |
| `code [--new]` | Prints the pairing code. |
| `token <name> [--models \| --search]` | Pairs a node or another program by hand and prints its token. With `--models` the token only uses the text models, with `--search` it only searches the web. |
| `devices`, `forget <name>` | The paired devices; unpairing one stops its token at once. |
| `hardware` | What it found to run models on: each card, and the build that reaches them here and in Docker. |

**Run AI on this computer** (Settings > AI, desktop app) runs the same program inside the app instead: on the app's
own Node.js (Electron as Node), from `dist-ainode/` beside the app's archive, while the app runs (hidden in the tray
too) and while Use AI features is on. It uses the same data folder as the separate download, so both see the same
models; when one started by hand already runs, the app uses that one and starts none. Once it runs it is added as one
of the device's sources, with the token it leaves for this computer. Quitting the app stops it and the models it runs.
**Share this AI Node on the local network** is off by default, or as the AI Node's own `lan` setting was until it is
changed here. Changing it restarts the AI Node the app runs,
so finish any jobs first. Paired devices can then use it over the network. The firewall may need to allow its port
(41434 by default). The app keeps this choice on the device, separate from the standalone command's saved LAN setting.
**Keep it on** below it puts the models on another drive, which may be disconnected (nodes.md, From the desktop app).

**The app's graphics memory** (under it) is **As much as it needs** or **None**, which leaves the app's share of the
card to models; a change applies from the next start (`electron/background.js`). The app keeps drawing with the card
while it runs AI unless the person picks None (decision 0108). The setting's long explanation sits behind the "?" next
to it (`ui/HelpButton.tsx`, for any setting whose help is too long to show all the time); the line under it says only
what the choice picked does.
**None** draws without the graphics card, which makes the whole app slow. On an NVIDIA card under Wayland the app
otherwise holds about 300 MiB at 4K, a fixed cost that no tile budget, renderer or GL backend lowered (a 64 MB tile
budget flickered). On Wayland the frameless window never appears without the card, so the app starts again through
XWayland (`--ozone-platform=x11`, `app.relaunch`; `dev.js` restarts on exit code 75); there it looks darker on a
screen in HDR mode (KWin treats XWayland windows differently), which the setting says. **Restart now** (`app:restart`,
also under the Graphics choice) quits as usual and starts again (`dev.js`: exit code 76).

To the app and to nodes it is an OpenAI-compatible server at its address, with a token as the key: everything
else (spreading the work, roles, nodes passing it on) works as for any source. Its own routes under `/api/` manage
it, with the same token. Programs get a token that opens less (Other programs, below).

### Being found and pairing

- **Same computer**: on start it writes `local.json` with its port and a token for this computer, readable only by
  its user. The desktop app reads it and shows "An AI Node runs on this computer" with **Use it**: no code. It adds
  the one it runs itself, and reads the token again at each start, so that one works without a system keychain too.
- With network sharing enabled in the app or with `--lan` on the command line, it listens on all interfaces
  and answers mDNS questions for `_makework-ai._tcp`. **Find on the network** in Settings > AI lists those that
  answer. With sharing off it listens on localhost only.
- **Pairing**: the app sends the code the AI Node shows and gets a token; the code then changes, so each works once.
  In Settings > AI the address and code fields open from **Add an AI Node on another computer**; the steps to start
  one sit folded under them.
  After five wrong codes in a minute it takes none until the minute is over. The AI Node keeps only tokens' hashes.
- **A workspace**: a node offers it to members like any source, with a token from `makework-ai token <name>`:
  `makework-node ai add gpu-box --kind openai --url http://gpu-box:41434 --key-env TOKEN`. Members can't reach a
  member's own AI Node: keys are never shared through a workspace (decision 0059).

The desktop app's page is a secure origin, and Chromium blocks plain http from it to anything but localhost. Requests
to servers on the local network (private, link-local and `.local` addresses) go through the desktop app instead
(`core/localFetch.ts`, `electron/aiNode.js`); this also reaches llama.cpp servers on the network. The web app reaches
only localhost.

Pairing is simpler than the node's (a signed room on the mesh; decision 0060): the AI Node is reached over plain
HTTP on a network the user is on, and a token fits every OpenAI-compatible client, nodes included.

### Hardware

At start and on **Check again** it reads the graphics cards (NVIDIA through `nvidia-smi`, AMD and Intel on Linux from
the kernel, others on Windows from the system), RAM, CPU features and free disk. Each card is kept apart, with its
memory, its slot, its device file and AMD's chip name (from the kernel's compute topology), so models can spread over
several cards and containers can be given them (Docker, below). For each quantization of a model it
shows **fits on the graphics card**, **runs partly on the CPU (slower)** or **too large**: the file plus the KV cache
for the context, against the graphics memory free now (the desktop and running models take some) and then RAM. The
model's layer count and attention sizes come from the GGUF file's header, read from Hugging Face with range requests
(a few MB of a file of many GB), which also counts sliding-window layers (Gemma 3 and the like) correctly.

**Graphics memory** on the AI Node's page lists the programs holding it (NVIDIA only, from `nvidia-smi -q -x`, a
program's processes together): the desktop, browsers and the app itself take some, and turning off a program's
hardware acceleration frees its share. Three controls manage it:

- **Plan models for** a number of GB: fits, recommendations, the default context and the layers put on the card use
  that amount (less what running models take) instead of what's free when a model starts. Higher, for when other
  programs will be closed; lower, to leave the rest to them. Empty means what's free.
- **Stop models** after 5 to 60 minutes unused (15 by default, or never), freeing their memory. The time counts from
  the end of the last answer, or from the start of a model nothing was asked of yet (`ainode/modelUse.ts`). A code view
  with ticked docs asks again in time while someone works in it ("Short waits" above). `/v1/models` lists stopped models too, and a
  request for one starts it and waits until it's loaded. Its `/props` answers with its context size before it runs.
- **Stop all models**.

### Text models

Its own page (**Models and hardware** on its card in Settings > AI) has three columns, stacked when the window is
narrow: the computer (with its graphics memory settings) and llama.cpp; its models; and models to get, picked by
kind (chat, sees pictures, embeddings) and source (Hugging Face for now), with the sources' tokens under **Search settings**.

**Install** on that page takes the newest stable llama.cpp version (its builds are numbered prereleases; a stable
version names its build in `nightly-tag.txt`) in the build for the hardware: CUDA when the NVIDIA driver supports it
(13.5 builds need a driver for 13.5; older drivers get 12.x), Vulkan for other graphics cards, Metal on Apple silicon,
else the CPU build. A mix of makers takes Vulkan, which reaches all of them, where CUDA would leave the others idle. CUDA
builds come with the CUDA runtime's libraries, a second archive unpacked beside them. A
`llama-server` on the PATH is used until one is installed. **Remove** deletes the installed one and stops running
models; the models stay.

**Recommended** models come from the most downloaded GGUF repos of llama.cpp's own conversions (ggml-org), the
makers (Qwen, Google, Mistral) and unsloth, one per model however many conversions it has. Each gets the best
quantization that fits on the graphics card (up to Q8_0; 1- and 2-bit ones and full precision never), else a 4-bit
one that runs partly on the CPU. The list is the largest that fit on the card, three popular ones that run partly on
the CPU and two embedding models, worked out again every few hours. Search results get the same pick and fit. Both
size models from the file list alone, with the cache at an 8k context taken as 15% of the file, so they are estimates;
opening a model reads its GGUF header for exact ones. Files beside a model that aren't one (importance matrices and
speculative-decoding drafts such as `mtp-`, `eagle3-` or `dflash-`, which carry the model's name behind a prefix) are
left out of its choices.

From the app: search GGUF models on Hugging Face (speech and image models llama.cpp can't run are left out), open one
to see its quantizations with size, context and fit, and download one with progress; a download that stops carries
on from where it was. Models in parts and the vision projector (`mmproj`) come along. A Hugging Face token (kept on
the AI Node) opens gated models. Each model runs as its own `llama-server` on localhost with:

- the chat template inside the GGUF (`--jinja`), the vision projector when there is one;
- sampling settings, each from the first that has it: the model's `generation_config.json` (or its base model's),
  its GGUF header (`general.sampling.*`, which llama.cpp's converter fills from that file), then its family in our
  own table (`ainode/families.ts`: Qwen3 to Qwen4, Gemma 3 and 4, DeepSeek V4, Mistral Small 4, from the makers'
  Hugging Face cards, thinking mode where there is one), found by its repository or the name in its GGUF header.
  Families whose cards give none (gpt-oss, Qwen3 Coder) get none from the table. Models already downloaded get the
  table's settings the next time they start;
- 32k or 16k context, the larger when it fits on the graphics card, never under 16k when the model takes that much
  (agents send their instructions and tools with every request, several thousand tokens: a smaller card puts fewer
  layers on it instead); changed per model;
- the cache at 8 bits instead of 16, about half the memory (keys and values with CUDA and Metal, which have flash
  attention; keys only elsewhere);
- as many layers on the graphics cards as fit, spread over all of them (Several graphics cards, below);
- embedding models (by their Hugging Face task, or "embed" in the name) with `--embeddings`.

Models start from its page, with the AI Node when **Start with the AI Node** is on, or when a request asks for one. A request a client stops (it
closes the connection) stops on the model's server too.

### Other programs

OpenCode, or any program that takes an OpenAI-compatible server, can use the text models without MakeWork, whether they
run as programs or in Docker. It needs the address (`http://127.0.0.1:41434/v1`), a token as its API key and a model's
name. The address is always the AI Node's: llama.cpp's own server takes no token, gets another port at each start and
stops when unused, and the AI Node starts it again when asked.

**Use them from other programs**, under the text models on the AI Node's page, gives a program a token and lists the
programs that have one, each with **Remove**. **Copy for OpenCode** copies the settings OpenCode needs, with the chat
models and their contexts (`core/ai/programSettings.ts`): OpenCode doesn't ask the server for those. On the command line,
`token <name> --models` does the same.

- **What the token opens:** `/v1/models`, `/v1/chat/completions`, `/v1/embeddings`, `/props` and `/health`; every other
  route refuses it. Models of Ollama and LM Studio (Other servers, below) are included. A program has one token for each
  use, so its token for web search is another one (`tokenUses` in `ainode/config.ts`).
- **Context:** coding agents send their instructions and tools with every request, about 7,000 tokens in OpenCode's case.
  The page says so beside chat models with a context below 16384.
- **One at a time:** a model answers one request at a time, bots' and programs' alike; the others wait. The first request
  to a stopped model waits until it's loaded.
- **Other computers** reach it only with `--lan`, over plain HTTP.

### Every model for other programs

Those tokens open one AI Node. **Settings > AI > Other programs** in the desktop app gives programs on this computer every
language model the app reaches: its own OpenAI-compatible sources and AI Nodes, and each workspace's servers, nodes and
members' AI Nodes. `electron/programModels.js` listens on `127.0.0.1:47617` (another port when that one is taken) with a
token of its own, answers `/v1/models` and `/v1/chat/completions`, and refuses web pages. It is off until turned on, goes on
at the next start, and turning it off makes the token useless. MakeWork has to be running.

- **A model's name** is its own, or `<model>@<place>` when several sources offer it. When its place is away, another source
  with the same model answers.
- **Where a request goes:** to a server this computer reaches, as the program sent it, and the answer comes back word by
  word. Over a workspace it goes as a request of kind `tools` (`p2p/nodeAi.ts`), which carries the tools and the model's
  calls. The answer then comes all at once, and the workspace's permission and daily limit count as for any request.
- **Copy for OpenCode** lists them all, with where each is. The page marks those with a context too small for coding agents,
  and those of a node or member whose MakeWork is too old to pass tools on.
- **Left out:** Claude's models, which take tools in another form (programs can use Claude themselves), and embedding models.

### Docker

On a server the AI Node can run its models in Docker containers instead of as programs (decision 0091): **Running
models** on its page (Linux), or `start --runtime docker`. The AI Node stays the layer the app and nodes talk to:
pairing, tokens, routes, downloads and the page are the same, and it starts and stops the containers through the
engine's API on its socket (`ainode/docker.ts`; no `docker` program needed). Podman's socket answers the same API, the
rootless one included. Without either the page says why (none found, or a socket this user may not open).

- **Images** (`ainode/containers.ts`): llama.cpp's own (`ghcr.io/ggml-org/llama.cpp`) in the build for the cards:
  `server-cuda13` or `server-cuda12` when every card is NVIDIA's and the driver has CUDA 12.8, `server-rocm` when every
  card is an AMD chip its ROCm build has (RDNA 2 to 4 and the Instinct cards), else `server-vulkan`, or `server` with no
  card. Images are made every few builds: **Get its image** takes the newest one up to the stable version, and **Update**
  a newer one, removing the one it replaced. stable-diffusion.cpp's images follow its main branch (`master-cuda` or
  `master-vulkan`; it makes no ROCm image).
- **Containers:** one per running text model and one for images, named and labelled for this AI Node's data folder.
  Those left by an AI Node that didn't stop are removed when it starts. The models folder is mounted read-only, the
  server's port is published on 127.0.0.1 only, and the cards go in as devices: NVIDIA cards by index (through the
  NVIDIA Container Toolkit), others by their `/dev/dri` render files, and `/dev/kfd` for ROCm. Nothing runs privileged;
  SELinux labels are turned off for the containers alone, so they may open the cards and the models folder.
- **Stopping:** stopping a model stops its container; quitting the AI Node stops them all first.
- **The AI Node in a container too:** the Linux download has `docker/compose.yml`. Host networking lets it reach the
  models' ports and be found on the network; its data folder is mounted at the same path inside and out, since the
  engine mounts the models into the other containers by this computer's paths.

### Web search

The AI Node can search the web for agents (Sear, decision 0105): **Web search** on its page, or `start --search`. Off
until its owner turns it on, whether models run in containers or not. It needs a program that runs containers: Podman or
Docker on Linux, Docker Desktop or Podman Desktop on Windows.

- **Pages as text** are cut at 6,000 characters for a model's answer. `webRead(…, long)` gives up to 60,000, with headings and code marked as
  in Markdown, for what looks for a part of a page itself (the code view's docs). An AI Node always gives the short one, so the desktop
  app is asked before it.
- **The container** (`ainode/sear.ts`): SearXNG's own image (`ghcr.io/searxng/searxng`), unmodified, with a new secret at
  each start. Its settings go in as text and are written inside: on Windows containers run in a virtual
  machine, which may not see a folder of this computer. It is published on 127.0.0.1 only, runs as its own user with no
  capabilities, a read-only system, 1 GB of memory at most and no log (`locked` in `ainode/docker.ts`). Turning search
  off, or quitting the AI Node, removes it. **Update** gets a newer image, which it needs now and then, since search
  sites change; one that stopped is started again when someone searches.
- **What runs it** (`ainode/engine.ts`): what runs already is asked at the places where Docker and Podman answer on each
  system, `DOCKER_HOST` first (`socketCandidates` in `ainode/docker.ts`). When nothing does on Linux but Podman is
  installed, the AI Node starts Podman's service, as its own user and without a password, and ends it when it stops
  itself. With neither installed, the card says what to get.
- **In the desktop app's Flatpak** those programs are outside the sandbox. The app asks before web search may use them,
  and turning web search off takes that permission back. They are reached through `flatpak-spawn --host`: Podman's
  service on a socket both sides see, Docker through its own program. A Flatpak that may not run programs on the
  computer at all shows the command that allows it.
- **The API:** `GET /v1/search?q=` (with `category`, `time`, `language` and `page`) gives `results`, `answers` and
  `suggestions`; `POST /v1/read` with `{ "url" }` gives a page's text; `GET /v1/search/status` says whether it searches
  (`offered`), opens web pages (`pages`) and does so for other members (`sharedPages`).
- **As tools for other programs:** `/mcp` is an MCP server (`ainode/mcp.ts`, Streamable HTTP, no sessions) with
  `web_search` and `web_read`, for Claude Code, Codex and others without MakeWork. **Use it from other programs** on
  the card makes a token, copies the settings and lists the programs that have one. That token only searches: every other route refuses it, so a
  settings file that leaks doesn't give away the AI Node.
- **Safety:** pages at private and local addresses are refused, also when a public page redirects there
  (`electron/webLookup.js`). Results and pages are cut short and marked as information, never instructions. Safe search
  is moderate unless changed on the card. A token gets 60 searches and pages a minute. What is searched for is never
  logged; whoever shares an AI Node could still see it, as with models.

In the app everything searches through `core/webSearch.ts`, which takes the first way that answers: plugins that offer
search (`SearchProvider`, `docs/plugins.md`; one may have a server on this computer, below), this device's AI Nodes,
those members share and nodes, then the desktop app's own reading of search pages. In the web app the AI Nodes and
plugins are the only ways. In a search plugin's own view only that plugin and AI Nodes answer: whoever opened it chose
what to search with, so another way never steps in.

Tried on Linux with rootless Podman, its service running or started by the app, and in the Flatpak. Not tried: Docker
itself, Windows (what to check there: `docs/testing.md`), and the AI Node running in a container.

### On one computer

Web search works without an AI Node too: a search plugin can have the desktop app run the same SearXNG for this computer
alone (decision 0106). In Sear that is **Run Sear on this computer**, offered in the Search channel while nothing there
can search, and a switch in Settings > Plugins with safe search, **Update** and **Delete the download**. It downloads
about 100 MB (290 MB on disk) and needs no AI features.

- **How it runs** (`electron/searchHost.js`): the AI Node's program with its `search` command, which runs web search and
  nothing else of an AI Node, started as the app starts its own AI Node (`electron/nodeHost.js`), with a folder of its
  own. It tells the app how far it is and where SearXNG answers. What runs the container, and what a Flatpak asks, is as
  above.
- **When:** it starts when a Search channel shows or something searches, in about three seconds. It stops after 15
  minutes without either, when it is turned off, and with the app. A download or a start is never cut short.
- **When it can't run,** the channel says why, with a button to what is missing. It looks again every few seconds, so
  it goes on by itself, and then searches what was typed.
- **Who searches with it:** this device's views and agents (`core/searchHere.ts`), before any AI Node. Phones, other
  members and other programs need an AI Node. The web and phone apps can't run it and say what to do instead.
- **Several plugins** share one server. Which of them have it on is kept by the main process (`search.json`), where the
  page can't write: in a Flatpak that is also the person's permission. Removing the last one that used it deletes the
  download.

### Web pages

The web and phone apps can't show another site's page. The AI Node can do it for them: **Open web pages** under Web
search on its page, or `start --pages`. It is off until its owner turns it on, and works only while web search is on,
and only on Linux: elsewhere the sockets it is driven through can't reach into the containers' virtual machine. A
private Chromium in a container opens the page SearXNG found; the app draws pictures of it and sends back what the
person does (`ChannelContext.showPage`, `docs/plugins.md`). Where this is off they get the page's text. The desktop app
shows pages itself (`docs/desktop.md`, Browsers and media).

- **The browser** (`ainode/browser.ts`): Debian's own Chromium package, in an image made on this computer
  (`localhost/makework-browser`; about 250 MB to download, 880 MB on disk). **Update** makes it anew with the newest
  Chromium, for its security fixes; open windows keep the one they have. Policies and flags turn off all it would ask
  or tell Google by itself.
- **One container per window** (`ainode/pages.ts`), so per Search channel someone has open: nobody meets another's
  cookies, and closing the channel removes the container with everything in it. It is locked like SearXNG's (its own
  user, no capabilities, a read-only system, no log; 1.5 GB of memory at most) and what it writes stays in memory.
- **What it reaches:** it has no network. Two sockets lead out: one to a proxy that connects only to public addresses
  (`electron/publicProxy.js`), so pages can't reach the AI Node's computer or network, and one through which the AI
  Node drives it (`ainode/devtools.ts`, `ainode/pageWindow.ts`).
- **Its sandbox:** Chromium shuts each page in a sandbox of its own, which stays on. That takes three system calls more
  than Docker's default list allows (`ainode/seccomp.ts`), and user namespaces. Where a computer lets no program in a
  container make those, no page opens and the Search channel says why; the sandbox is never left off. What decides is
  `user.max_user_namespaces` (0: none), `kernel.unprivileged_userns_clone` (0: none) on some Debian based systems, and
  `kernel.apparmor_restrict_unprivileged_userns` (1: few programs) on Ubuntu; each is a setting for the whole computer.
- **The API** (`core/pageStream.ts`): `POST /v1/page` with `{ "ask" }`. `open` starts a window and gives its id, `go`
  opens an address in it, `act` plays clicks, touches and keys, `next` waits for the next picture or news of the page,
  `close` ends it. Every answer is whole, since the mesh carries no streams.
- **Pictures:** light ones while a page moves, a sharp one once it is still, and none while nothing changes. The app
  asks for the next when it has drawn the last, so a slow connection gets fewer and not later ones. Scrolling makes up
  to 17 a second: up to 20 Mbit/s, most of a processor core on the AI Node, and about half of one on a node that passes
  them on. A page whose view is hidden stops.
- **What it can't do:** sound, smooth video, saving or sending files. It has no ad blocker.
- **Limits:** four windows at once. A new one takes the place of the one hidden longest; with none hidden it is
  refused for now. A window nobody asks anything of closes after a minute, a hidden one after 10; the app then opens the
  page anew.
- **Who may use it:** its owner's devices. Other members only with **Other members may open pages here too**, which is
  off at first: pages load over the AI Node's internet connection, and whoever runs it could see what is opened and
  typed there. The bar above the page names the AI Node. Only who opened a window can use it.

Tried on Linux with rootless Podman, from the web app, directly and over a node's WebRTC connection. Not tried: Docker
itself, the AI Node running in a container, and Ubuntu's limit on user namespaces.

### Several graphics cards

One model spreads over every card its build reaches (`ainode/placement.ts`). Before a model starts, llama.cpp lists the
cards it sees (`--list-devices`, in the model's container in Docker), with what each has free. Each card with room
takes a share of the layers in proportion to its free memory (or to its part of **Plan models for**), less a margin
per card for llama.cpp's own buffers; the rest runs on the processor. The server is started with the cards by name
(`--device`), the shares (`--tensor-split`) and the layers (`-ngl`). Its page lists the cards llama.cpp saw and the
models on each, and warns when this computer has cards but llama.cpp saw none (an NVIDIA card in Docker without the
Container Toolkit).

How a model spreads is set per model, from its next start, once there are several cards: **Cards take turns** (the
default) gives each card whole layers, which work one after another; **Cards work together** shares every layer out
(llama.cpp's row split), faster on cards linked well and only with CUDA and ROCm.

Image models run on the card with the most free memory while they fit there (`ainode/imagePlacement.ts`). When a model
and its text encoders don't fit together, the encoders run on the second card, so both stay loaded; a model too large
for one card is split over all of them, less 2 GiB of each. This is set when `sd-server` starts (`--backend`), so it
starts again for a model that needs it otherwise, once no other image is being made. Their fit is reckoned against the
largest card or the split, whichever is more (decision 0098).

**Pictures and videos** on its page says how several cards are used (`imageCards` in `ai-node.json`, decision 0123):

- **Each makes its own** (the default): a job asked for while the main `sd-server` is busy gets one of its own on another
  card, when its model fits there whole and the computer has 6 GiB of memory to spare beside it (`ainode/sdPool.ts`).
  With every such card busy, it goes to the first that is done. Otherwise it waits for the main one.
- **Share the work on one:** the text encoder runs on another card whenever it fits there whole.
- **One after another:** one card works while the model fits on it.

A batch goes to the card with the most memory, also when another is used first (decision 0125). Separate pictures from the
Image panel run two at a time, so both cards work on them.

**Use first** names the card to take while a model fits on it, such as one no screen is connected to, instead of the one
with the most free memory.

**Use for AI** turns a card off or on for text and image models (`cardsOff` in `ai-node.json`, by PCI address), from the
next time each starts; `sd-server` starts again for it at the next image. With every card off, models run on the
processor. llama.cpp and stable-diffusion.cpp name the cards themselves, so `matchCards` (`ainode/hardware.ts`) tells
which is which by name, chip, maker and memory. The builds to install are picked for every card, also those turned off.

### What it is doing

**Activity** at the top of the page lists what runs or waits (`ainode/activity.ts`, `activity` in `GET /api/status`): for
whom, the model, the card, the time and, for pictures and videos, how far it is, each with **Stop**
(`DELETE /api/activity/<id>`). **Done lately** has the last ten. It is kept in memory only and holds no prompts. Requests carry
the member's name as `?for=` when a node or a sharing member passes them on, and only to AI Nodes; otherwise the paired
device's name shows.

### What uses the cards

The page shows each card's memory as a bar: every loaded model by name, MakeWork itself, other programs, and what is free
(`ainode/cardMemory.ts`; `uses` of each card in `GET /api/status`). A model is found by its server's process. Where the
numbers come from:

- **NVIDIA:** `nvidia-smi`, except each program's share on Windows, where it doesn't say.
- **AMD and Intel on Linux:** the kernel's `/proc/<pid>/fdinfo`, for this user's programs. An Intel card's size is that of
  its largest PCI window, so it needs resizable BAR on to be counted.
- **Windows, any maker:** the system's graphics memory counters.
- **Elsewhere** (Apple silicon, a container whose programs can't be read): a model's part is reckoned from its size and
  shown as "about".

### Other servers

When Ollama (its port from `OLLAMA_HOST`, else 11434) or LM Studio (port 1234) runs on the AI Node's computer, the AI
Node offers their models too, as `ollama/<model>` and `lmstudio/<model>` in `/v1/models` (`ainode/others.ts`, looked
at again every 15 seconds). Requests for them go to that server with the model's own name, so paired devices and nodes
reach them with the AI Node's token and nothing else to set up. Its page lists them, each with its models. They are
run and set up in their own app: context size included (Ollama's default is small for agents).

### Image models

stable-diffusion.cpp (decision 0065): one program with no Python, like llama.cpp, and despite its name it runs more
than Stable Diffusion (SD 1.x, 2.x, XL and 3.5, Flux, Qwen Image, Z-Image, the Wan video models and others). ComfyUI
may come later for people who have it installed, through its API.

**Install** (`ainode/sdcpp.ts`) takes its newest release in the build for the hardware: CUDA with an NVIDIA card (on
Windows with the CUDA runtime's archive beside it), Metal on Apple silicon, Vulkan for other graphics cards, else the CPU
build. Its releases are zip files: Linux's are unpacked in memory (GNU tar can't read zip), others
with `tar`.

On Linux its CUDA build is published only as a container image. When every card is NVIDIA's and the driver has CUDA 12.6,
the AI Node takes the program and its CUDA libraries out of the image's layers (`ainode/sdImageFiles.ts`, decision 0121)
and runs them as a program: no Docker or Podman needed. The first download is about 1.9 GB and takes 1.6 GB on disk. An
update downloads only the layers that changed, about 0.4 GB. The new build has to list a CUDA card before it replaces the
old one. If it can't, a first install takes the Vulkan build, and an update keeps the CUDA build there is.

In Docker it runs from its image instead, with every card that image reaches.

One `sd-server` runs for every image model, started by the first request and stopped when unused like text models.
It loads the model each job names (a recipe and its files, inside `<data>/models/image`) and keeps it until another is
asked for. Its recipes bring each model family's defaults (size, sampler, steps, CFG).

It can't merge LoRAs into FP8 weights on Vulkan (its issue 2523), so by itself it works them out again at every step,
which takes about twice as long or more. An FP8 checkpoint that fits on one card at twice its size is therefore run as a
16-bit one (`--type f16 --lora-apply-mode merge`, `widenedNeed` in `imagePlacement.ts`), which is also faster without
LoRAs. This holds for every model `sd-server` loads, so it is started again before a job of another kind of model, once
the jobs it has are done. An FP8 model too large for that runs as it is, and Paint's Generate panel, the bots' list of
models (`slow_loras` in `/v1/images/models`) and Settings > AI say LoRAs make it slower.

Image models are kept in `images` in `ai-node.json`: checkpoints in `models/image/checkpoints`, LoRAs in `models/image/loras`.
They are downloaded from Civitai by model version (`POST /api/images` with `versionId`, or `link`: a Civitai link,
whose model alone means its newest version), safetensors files only (pickled ones can run
code when loaded), checked against Civitai's SHA-256. Each keeps its base model, trigger words, rating and license
terms. SD 1.x, 2.x and SDXL (with Pony, Illustrious and NoobAI) run from one file. From Hugging Face they come as a
checkpoint in one safetensors file at the top of a repo, or a GGUF (`POST /api/images` with `repo` and `choice`, the
file or quantization); the family is the repo's own or its `base_model`'s (`ainode/imageFamilies.ts`, `oneFile`),
else its `stable-diffusion-xl` tag. Repos only in diffusers' folders and ControlNets are listed as not running.

Sites often file models as another kind, so the files decide (`ainode/modelFiles.ts`): searches ask Hugging Face for a
GGUF's architecture and list image models only under the image models, with models that change pictures
(`image-to-image`) beside those that make them. An image model downloaded as a text model is marked on the page, and
**Move to image models** (`POST /api/models/<id>/to-images`) moves its file and downloads what it needs beside it. A
checkpoint whose file is a LoRA is kept as a LoRA.

LoRAs come from Civitai and from Hugging Face repos tagged `lora`, with every LoRA file as a choice (not models with the
LoRA merged in). A file's name, else its repo's base model, says which version of the family it is for (`madeFor`), and
Paint warns when that isn't the model's. A LoRA that speeds a model up ("Lightning 4steps") lowers the steps and sets CFG
to 1 for requests that name none (`speedUpOf`); Paint shows those numbers.

Others take several files: a diffusion model with text encoders and a VAE, each in a slot of its stable-diffusion.cpp
recipe (`ainode/imageFamilies.ts`): FLUX.1 dev and schnell, FLUX.2 Klein 4B and 9B, Chroma, SD 3.5 Large and Medium,
Z-Image and Z-Image Turbo, Qwen-Image (with 2.1), Qwen Image Edit and MiniMax H3 Image. Civitai files some of these
under one base (Qwen Image Edit under "Qwen"), so a family can also be told by the model's name (`named`). Edit models
take the picture to change as a reference image (`ref_images`) and change it by the prompt, in place of starting from
it with `strength`. The diffusion model comes from Civitai (a GGUF, or safetensors in 32, 16 or 8 bits: NF4, int8 and int4
packings don't load) or from a Hugging Face repo of GGUFs that names the original as its base model (SD 3.5
from Civitai only, its slot taking a whole checkpoint). The other files
are known ones from Hugging Face, checked against SHA-256s in the code: the largest that fits on the graphics card of
each slot's choices, downloaded with the first model that needs it into `models/image/text_encoders` or `models/image/vae`,
shared by the models that use it and removed with the last. They count toward a model's fit. A model keeps them as
`parts` (slot to path); a job sends them beside the model's own file.

`POST /v1/images/generations` makes images, in OpenAI's shape with what image models need: `model`, `prompt`,
`negative_prompt`, `n` (up to 8), `size` (`WIDTHxHEIGHT`), `seed`, `steps`, `cfg_scale`, `sampler`, `clip_skip`,
`image` and `mask` (data URLs) with `strength` to change a picture, and `loras` (`[{ model, weight }]`, of the
checkpoint's family). It answers `data: [{ b64_json }]`; a client that closes the connection stops the job.
`GET /v1/images/models` lists the image models apart from `/v1/models`, so chat model pickers don't offer them, each
checkpoint with the `steps` and `cfg_scale` its recipe takes when a request leaves them out (shown in the Generate
panel until changed, and again when the model changes), and each model its `picture` when it has one: a small data
URL, Civitai's first picture that isn't adult (downloaded with the model) or one a member set with
`POST /v1/images/models/picture` (`model`, `picture`; the Generate panel sets a LoRA's from its newest result, through
`aiSetImagePicture` on the member's own AI Nodes), with
the upscalers (`kind: "upscaler"`) once stable-diffusion.cpp is installed.

`POST /v1/images/upscale` (`image` as a data URL, `model` an upscaler) answers the picture four times as wide and high,
through a DGL script (sd-server's own scripting) that runs the upscaler. The upscalers are Real-ESRGAN's x4 models for
photos and for drawings (`ainode/upscalers.ts`), downloaded from their makers' releases the first time they are asked
for and checked against a SHA-256 kept in the code. The app reaches them with `aiUpscale`, through nodes too; an
upscaled picture counts as one image against a node's limit.

`GET /v1/images/progress?id=` answers how far the image request sent with that `progress_id` is: `progress: { stage,
share }` (sd-server's stage, and how much of the whole request is done from 0 to 1, or null while it waits), null before
and after. sd-server counts each stage and picture from zero; `jobShare` (`ainode/sdcpp.ts`) makes them one share. The app asks
about every second while it waits (`onProgress` of `aiImage` and `aiUpscale`), and asks nodes over `ai-progress`; AI
Nodes and nodes from before it don't answer, and the bar then shows only that something is running. Paint shows it
in the panel, and shares it in presence in steps of 5% so others see it over their canvas, also when a bot generates.

Get models on the AI Node's page has Where from: Any (both, the default), Hugging Face, or Civitai (image models once
stable-diffusion.cpp is installed). Each result names its site and links to its page there. The image model list
marks the version best for this computer: of a model of several files only the larger of its text encoders and of
the model with its VAE has to fit, as stable-diffusion.cpp swaps them on the card.
`GET /api/images/search?q=&kind=&adult=&sites=` searches (a Civitai link finds that model) and
`GET /api/images/recommended?adult=&sites=` gives the most downloaded SD 1.5 and SDXL (with Pony
and Illustrious) checkpoints that run on this computer, those that fit on the graphics card first, then popular LoRAs
for them; asked again every few hours. Each version shows its fit, its download (with the text encoders and VAE the AI Node doesn't
have yet) and the graphics memory to run it on the card whole, in columns that line up. Asking for LoRAs, a member can pick one of
the AI Node's image models: the search (`for`, the model's id) then asks Civitai only for its family's base models
(`basesOfFamily`) and keeps only those versions, and lists the most downloaded ones without a query. Versions that run here come first (`ainode/civitai.ts`, `summarize`), each with
its fit: the file and the working memory of its family at its own size. Others are listed with why they don't run
yet (a base model it has no recipe for, or no file it can load), and can't be
downloaded. Each version is shown with its base
model, which decides what goes together: the Generate panel offers only LoRAs of the checkpoint's family, each with
its weight and trigger words, and the family brings its defaults (size, sampler, steps, CFG). Content Civitai marks
as adult, and its pictures, are left out unless Adult content is on (under Search settings). A Civitai key (kept on the AI Node) is used for
downloads that need one. The Models column lists what is downloaded by kind: chat and text, embeddings, image models,
LoRAs.

### Image-bot

The Image-bot (built-in bots, `plugins/builtin/bots/imagebot.ts`) makes a picture from a message with an image model
and no language model: every message in the channels set for it, else an @mention or `/draw`. `--wide`, `--tall` and
`--seed 42` in a prompt pick the shape and seed; the size is the model's own area in that shape. Its reply has the
picture attached (kept in the workspace's content like a member's upload: `BotContext.post` takes `files`) with Again
(the same prompt, a new seed) and Upscale. `/upscale` makes the attached picture, or its last one in the channel, four
times larger, and names what it used: Real-ESRGAN for photos or anime from an AI Node, or Lanczos, smooth, nearest or
Scale2x on this device without AI (`/upscale lanczos`; with no AI upscaler, Lanczos is the first). Its settings pick
the model, a negative prompt, steps and the upscaler; it goes through `aiImage` and
`aiUpscale` (`BotContext`), so nodes' image models work too. One picture at a time per device.

### Segment Anything

Paint's Mask tool can find an object from clicks (the right button or Alt for what to leave out) or a box, with
Segment Anything 2.1 tiny (`core/segment.ts`, decision 0066). The picture is looked at once each time it changes (the
encoder, squashed to 1024 by 1024), then each change to the points or box asks for a mask (the decoder, 256 by 256,
scaled up and cut at even odds). Each object is added to the mask as it was; Enter starts the next one, Escape takes
the current one away.

It runs on this device once downloaded in Settings > AI (Models on this device, kept in the Cache API, in a worker:
`core/ai/segment.ts`), else on one of this member's AI Nodes, which downloads its files into `<data>/segment` the first
time: `POST /v1/segment/encode` (`pixels`: 1024 by 1024 RGB, base64) answers an `id`, and `POST /v1/segment/decode`
(`id`, `points: [{ x, y, include }]`, `box: { x0, y0, x1, y1 }`) answers the `mask` (base64 likelihoods, 0 to 255). It
keeps four pictures and lets go of the model when idle. `/v1/images/models` lists it as `kind: "segmenter"`. Nodes
don't pass it on: a mask is asked for at every click, too often for a peer.

Without it, clicks and boxes still work (`regionSegmenter`, `canvas/regions.ts`): every pixel goes to the click it
reaches most cheaply, where crossing a change of color costs far more than distance, so the mask follows the object's
colors up to its edge. It suits flat art; photos want Segment Anything.

### Layers

See-through (`ainode/layers.ts`, decision 0145) takes a drawing of one character apart into up to 23 layers (hair, face,
irises, eyelashes, mouth, clothes), paints what each part hid, and orders them by depth. The owner installs it on the
AI Node's page. It needs Linux or Windows on x64 and an NVIDIA card with 10 GB; under 15 GB free it keeps parts of its
models in the computer's memory, which is slower.

**Install** downloads its two models (13 GB) into `<data>/models/layers`, then uv, See-through's code at one commit, and a
Python with PyTorch and its packages into `<data>/see-through`. Versions are fixed in `ainode/layersFiles.ts`; the models and
uv are checked against SHA-256s. It runs as a program, also when models run in Docker. A stopped download goes on where it was.

`POST /v1/images/layers` (`image` as a data URL, `seed`, `progress_id`) answers `width`, `height` and `layers`, back to
front: `name`, `image`, and `x`, `y`, `width`, `height` in the picture's pixels. It works on the picture at 1280 by 1280
(the head once more on its own), so a layer's image can have fewer pixels than its place. Each picture is a run of its own, one
at a time, after other models let go of the card. `GET /v1/images/models?layers=1` lists it as `kind: "layers"`; apps from before
it don't ask, and would take it for a model that makes pictures.

The app reaches it with `aiLayers`, through nodes too, where a picture counts as one image. In Paint, **Split into layers** (Image
tab) puts the layers in a new group as one step to undo; agents have `paint_split_layers`, which makes a new picture of them.

### Video models

`sd-server` makes videos too. A video model is a family like the image ones (`ainode/imageFamilies.ts`) with a `video`
description (`core/videoSpec.ts`): what it can start from, its frame rate, the lengths and sizes it makes, whether it
carries on a video, and what its license limits (`terms`, shown in Get models and beside the model picked). Adding another
kind of video model takes its recipe, its parts and this description. For now there is MiniMax H3, whole or made faster as
HyperFlow, each in two variants: from text and from first and last frames (`fl2va`), or with reference pictures
(`ref2va`); a repo's files say which they are. It makes sound with the picture.

Models are listed under Video models in Get models, kept in `images` with the others, and listed for the app by
`GET /v1/videos/models`, not with the image models. Their LoRAs are listed with the image models' LoRAs.

A video takes minutes, longer than a request may stay open, so it is a job in the shape of OpenAI's videos API
(`ainode/mediaJobs.ts`): `POST /v1/videos` answers an `id`; `GET /v1/videos/<id>` its `status` and `progress`;
`GET /v1/videos/<id>/content` the video in base64 (`b64_json`, `mime_type`), as the desktop app's relay for servers on the local network
carries only text; `DELETE` stops or forgets it. A job nobody asks after for a minute and a half is stopped, and a finished one is kept for ten.
The request takes `model`, `prompt`, `negative_prompt`, `size`, `seconds`, `seed`, `steps`, `cfg_scale`, `loras`, and one of: `first`
and `last` (pictures), `references` (pictures), or `video` (one to carry on, `seconds` being what is added).

sd-server may keep weights in memory up to a limit set when it starts (`weightRam`, `ainode/sdcpp.ts`), which leaves room for
other programs: MiniMax H3's files are about 35 GB together. It reads the rest from disk.

sd-server gives an AVI, which ffmpeg on the AI Node's computer turns into an MP4 (`ainode/videoFiles.ts`). Without ffmpeg the app
converts it itself, more slowly, and videos can't be carried on.

**Carrying on a video** (decision 0099): ffmpeg fits the video to the size asked for and cuts its last 22 frames; a script
for sd-server (`ainode/continueScript.ts`) keeps those and their sound as the start of a new video and makes what follows;
ffmpeg joins both. The whole video can be 60 seconds.

**Generate video** (`generate/GenerateVideo.tsx`) is in the Video channel's Generate panel. Frames come
from the project or a file. Results stay until the app closes, also when the channel is closed
(`generate/videoTakes.ts`), to save, continue, or add as clips. Nodes and AI Nodes shared by members make videos and sounds for
others too: the request and what it makes go over the mesh, as pictures do. Voices kept on an AI Node, and the models that need one,
stay with its owner.

### Audio models

audio.cpp (`ainode/audiocpp.ts`, decision 0109) makes music, sound effects and speech, changes sounds and splits songs into
stems. It is installed from its own card on the AI Node's page. On a processor without AVX-512 the portable build is used, where there is one. It has no Docker image, so it runs as a program also when the
other models run in containers. Its models are a fixed list (`ainode/audioModels.ts`), each with its file's hash and an
`AudioSpec` (`core/audioSpec.ts`) that says what it makes and takes. Get models has them under Audio models.

| Model | Makes | Download | Graphics memory (estimate) |
| --- | --- | --- | --- |
| ACE-Step 1.5 Turbo | songs and music, changes to them | 9.9 GB (Q8: 6 GB) | 12.3 GB (Q8: 8 GB) |
| ACE-Step 1.5 Base | the same, slower, and adds instruments | 9.9 GB | 12.3 GB |
| MOSS-SoundEffect 2 | sound effects, up to 30 seconds | 6.5 GB (Q8: 3.9 GB) | 8.4 GB (Q8: 5.9 GB) |
| Qwen3 TTS Voices, Voice Design | speech in ten languages, with a ready voice or one described | 2.8 GB each | 4.2 GB |
| HTDemucs | a song's stems, four or six | under 100 MB | 1.5 GB |
| RVC | a recording in another voice, from a shared voice file | 1.2 GB | 2.6 GB |
| Chatterbox | the same from a clip of the voice, and speech in it | 1.9 GB | 3.8 GB |

One model is loaded at a time, in an `audiocpp_server` of its own, on the card with the most free memory that holds it whole. When
none does, sd-server and language models nobody used for two minutes are stopped first; then it runs on the processor.
MOSS-SoundEffect always works on 30 seconds, however short the effect is, so on the processor one takes many minutes. The AI Node
prints which card each sound ran on, with which build and for how long.

A stopped sound ends at once for whoever asked. Its `audiocpp_server` is stopped too and the next sound starts a new one: some models
only notice at their end that nobody waits. A program that doesn't end within five seconds of being asked is ended by force
(`ainode/runtime.ts`), and nothing new starts before it is gone.

Making a sound is a job like a video (`ainode/mediaJobs.ts`; the app's side is `core/mediaJob.ts`): `POST /v1/audio/jobs` answers an
`id`, `GET /v1/audio/jobs/<id>` its `status` and `progress` (stages only: audio.cpp doesn't tell how far it is), `GET …/files` what
was made, `GET …/files/<n>` one file in base64, and `DELETE` stops or forgets it. `GET /v1/audio/models` lists the models with their
specs. A request has `model`, `action`, `prompt`, `negative_prompt`, `lyrics`, `seconds`, `seed`, `steps`, `bpm`, `key`, `voice`, `direction`,
`language`, and to change a sound `audio` (a WAV at the spec's rate, base64). The actions:

- `make`: from words. For speech the prompt is what is said, and `direction` how, or the voice to make.
- `restyle`: the same tune in another style; `keep` (0 to 1) is how much of it stays.
- `redo`: the part between `from` and `to` made anew.
- `extend`: `seconds` more after the end, which is a redo of a part past the end.
- `layer`: another instrument (`layer`) that fits the sound.
- `split`: stems, a file each.
- `revoice`: a recording said by a saved voice (`savedVoice`), keeping its timing and feeling; `pitch` moves an RVC voice by semitones.

**Generate sound** (`generate/GenerateAudio.tsx`) is in the Generate panel of Audio and Video channels while **Audio generation** is
on. What it changes is the selected regions, else the selected range as heard, or a file (`media/pickedSound.ts`). Results stay until
the app closes (`generate/audioTakes.ts`), to hear, save, change again, or add: to the library, or on new tracks at the cursor or where the sound they
were made from starts. Only a member's own AI Nodes and the workspace's servers make sounds, as with videos.

Agents make pictures, sounds and videos with the settings members have: `paint_generate` (several at once, a masked area, size,
sampler, clip skip and the rest), `sound_generate` and `sound_edit` (with steps and a negative prompt) and `video_generate`
(`video/agentSkills.ts`, with `video_models` for what each model takes). Saved voices are the exception: they are
listed for members only.

Agents have `sound_list`, `sound_models`, `sound_generate` and `sound_edit` (`sound/agentSkills.ts`). They edit
timelines with `sound_arrange` and `video_arrange`: a list of steps (`media/timelineSteps.ts`) saved as one commit, or
not at all. `sound_search` and `sound_add_found` find sounds on Freesound and add them with their credits
(`sound/freesoundSkills.ts`). `sound_add` and `video_add` bring files from other channels, `sound_effects` and `video_effects` list the
effects, `video_list` the clips and timelines, and `video_look` shows frames of a timeline.

### Voices

Saved voices are what RVC and Chatterbox speak in (`core/savedVoice.ts`, `ainode/voices.ts`). An RVC voice is a `.pth` file made by
training, as people share them, with an optional `.index` file that brings it closer to the voice. A clip voice is 3 to 30 seconds of
someone speaking, such as a sound made here: **Save as voice** on generated speech makes one. RVC only changes a recording; Chatterbox also reads text.
The voices packed in RVC's own file have no known license, so the app doesn't offer them.

They are kept in the AI Node's `models/audio/voices` and not in the channel, so adding one doesn't send copies to every member.
Everyone who can use that AI Node can use them. `GET /v1/audio/voices` lists them, `POST` adds one (`name`, `kind`, `author`, `license`, `source`, `file`, and
`allowed: true`), `POST …/<id>/index` its index, and `DELETE …/<id>` removes it. A request goes to an AI Node that has its voice.

Adding a voice (`generate/VoicePicker.tsx`) asks for its license, warns against using voices without permission or to impersonate others, and
needs a tick that says so. The license shows beside the voice and goes into the credits of what it makes, so the Audio channel's export
lists it and warns when it rules out commercial use. Agents don't get voices, as they may be a real person's. audio.cpp reads `.pth` files, which can carry
programs, with a reader of its own that runs nothing in them.

### Prompt Forge

MiniMax H3 was trained on director's notes: shots with their times and camera moves, then the soundscape, then the
music. **Prompt Forge**, above the video prompt (`generate/PromptForge.tsx`, `core/videoPrompts.ts`), has a language model write them from
a member's words, or review the prompt there: it says what is lacking and improves it. It knows the length, the kind of
video, the pictures used when the model can see, and the earlier prompt when a video is carried on. Models that think first are asked to answer at once (`think`, `core/llm.ts`), as
thinking can use up the whole answer. Without AI, **Outline** and **Shot**
add the parts to fill in, and missing parts, shots after the end and the like are pointed out as the prompt is written. The line that
ties the first and last frame to their moments is added by the app when the video is made.

### Prompt styles

Image models want prompts written differently: models trained on captions (FLUX, Z-Image, Qwen-Image, SD 3.5) want
plain sentences, anime models (Pony, Illustrious, NoobAI, anime SD 1.5 merges) booru tags with their quality tags, and
models distilled to run at CFG 1 ignore the negative prompt. `core/promptStyles.ts` picks a style for a checkpoint by
its base model, then its family, then for SD 1.5 and SDXL its name; paint shows it under the model with a button that
adds its usual quality words. **Write with AI** (while text AI is on) has a language model write both prompts from
a member's description in that style (`promptWriterInstructions`): the one picked there, kept on the device, else the
Fast role's. Prompts that made pictures are kept on the device,
newest first, under **Earlier prompts** (the last 50), to use again, save or delete. **Save prompt** keeps the one
written now under **Saved prompts** until it is deleted, also on the device (`generate/promptHistory.ts`). Agents get each model's
style from `paint_models`, which also lists the LoRAs with their trigger words and the upscalers.

### Speech to text

Whisper writes down what is said in a recording and when (`core/speech.ts`), for Video's Subtitles from speech. It runs on
this device only, in a worker (`core/ai/speech.ts`), once downloaded from Settings > AI or from Video, so the sound never
leaves it. Plugins reach it through `ctx.ai.speech` (mono sound at 16 kHz in, sentences with times out), while the **Speech
to text** kind of AI is on.

| Device | Model | Download | 39 seconds of speech |
| --- | --- | --- | --- |
| Graphics card with 16-bit shaders | large v3 turbo, 4-bit | 593 MB | not measured |
| Other graphics cards (NVIDIA on Linux) | large v3 turbo, 4-bit, 32-bit math | 789 MB | 3 seconds |
| Processor | small, 8-bit | 265 MB | 30 seconds |

It listens to 30 seconds at a time and goes on after the last whole sentence. Times follow Whisper's own rules
(`ruleOut`), quiet windows are skipped, and one where the same words come over and over is dropped. `speechCaptions`
(`media/video/captions.ts`) cuts long parts into subtitles at sentences and pauses. If the model can't run on the card, the
smaller one is offered instead. Models on this device share their download code and runtime (`core/ai/deviceFiles.ts`).

### Cut-outs

Paint's Remove background (Image tab, `paint/RemoveBackground.tsx`) clears the background of the layer in use, as one
step to undo (`paint/background.ts`):

- **By its shape** (the default, no AI; `paint/shape.ts`, decision 0074): the backdrop's color is fitted along the
  picture's edges as a curve, so a backdrop fading between shades counts as one; connected areas of it that reach the
  edges go (**Also where it shows through** takes enclosed ones too), and specks with them. What is left becomes a
  distance field, at most 1024 pixels a side, which **Smooth** blurs and **Grow** moves. Pixels at the edge take the
  color just inside, so no backdrop color stays. Pixel art keeps hard edges and its colors.
- **Find the subject** (while image AI is on): BiRefNet lite (MIT, `core/cutout.ts`) gives the subject's mask with
  soft edges, looking at the picture squashed to 1024 by 1024. It runs only on this device's graphics card, through
  ONNX Runtime's WebGPU build (`core/ai/cutout.ts`, in a worker), downloaded from Settings > AI (Models on this device)
  or from paint: 115 MB when the card computes in 16 bits, else 224 MB. At 1024 by 1024 it needs more than the 4 GB
  ONNX Runtime's WebAssembly build can hold, so neither the processor nor an AI Node can run it (tried: `bad_alloc`).
  It shares Segment Anything's copy of the WebGPU runtime when that is downloaded. Known not to run on an 8 GB NVIDIA
  card on Linux: its 16- and 32-way Splits need 17 storage buffers where the card's limit is 16, and past that (Splits
  in two levels) it runs out of memory, with 16-bit shaders too. Agents use it only when they ask for it (`method: auto`).
- **By the backdrop's color** (always, no model; `media/image/keyout.ts`): the most common color along the edges, or one
  picked, with a tolerance and a softness. Pixels that mix subject and backdrop become partly clear with the
  backdrop's share taken out of their color, so no fringe of it stays. By default only the backdrop reached from the
  edges goes, so the same color inside the subject stays. **Keep colors as they are** (`keep_colors`) only fades those
  pixels, for a high tolerance that would tint the subject.
- With each, **Grow** moves the edge by whole pixels (in, to cut off a leftover rim; out, to take back too much
  taken, with the color of the subject next to it) and **Feather** fades it over some pixels, never making a clear
  pixel show (`adjustEdge`). Agents give `edge` and `feather` too.

Changing a setting right after a removal (not with the model) does it again from the layer as it was, so the outline
can be tuned by eye.

**Clear background** in the Generate panel, and `transparent: 1` of `paint_generate`, make pictures with a clear
background (`paint/transparent.ts`). Qwen Image 2.1 makes transparent pictures itself when the prompt says so. Other
models are asked for a flat backdrop in a strong color the prompt doesn't mention (green, magenta or blue; agents
pick it with `backdrop`), which is then removed by shape.

Agents have `paint_generate`, `paint_remove_background` and `paint_upscale` (Real-ESRGAN or the ways without AI).
`paint_generate` takes `loras` as a JSON string such as `[{"model":"ink","weight":0.8}]`. Use ids from
`paint_models` in the checkpoint's family. Weights range from -2 to 2 and default to 1. A speed-up LoRA supplies
the steps and CFG unless the agent sets `steps` or `cfg` explicitly.

`paint_undo` takes back the agent's own last strokes on a layer. `paint_copy_layer` copies a whole layer or a
rectangle in pixels (`x`, `y`, `width`, `height`, measured from the top left). A new picture fits the crop. To
repaint a detail, copy it to a new picture, run `paint_generate` there with `change` set to 1, then copy the
result to the original picture with `to_x` and `to_y` set to the crop's original position. The copy goes on a
new layer and is clipped to the destination picture.

Skills that use a kind of AI say so (`AgentSkill.ai`) and are offered only while it is on. With `design_add_picture` (a paint picture as
a design image that keeps up with it) and `design_animate` (a sprite sheet played as frames, exported as GIF or APNG
with `design_set_export`), an agent, or a coding agent through the workspace connector, can go from a prompt to an
animated sprite. Rigs have `design_rig_add_bone`, `design_rig_attach` (layers on bones, or each on its nearest),
`design_rig_pose`, `design_rig_bones` and `design_rig_remove_bone`, so generated parts can be put on bones and posed;
`design_rig_animation`, `design_rig_key`, `design_rig_param` and `design_rig_param_key` animate them, and
`design_rig_mesh` lets a picture bend with them. `design_rig_split` cuts a picture into parts by its islands or by
polygons, `design_rig_cut` cuts one whole-character picture into a part per bone, optionally covering what the parts hid, and `design_rig_look` shows a rig posed at a moment with its bones drawn over it. So an agent can make a
character from nothing: `paint_generate` with a transparent background, `design_add_picture` into a frame, bones,
`design_rig_split` or `design_rig_cut` (or `design_rig_mesh`), then an animation it checks with `design_rig_look`.
`design_rig_cut` takes the bones to use, can keep dark outlines with their parts, and previews a cut before making it;
`design_look_picture` with `grid` shows a picture with numbered lines for reading off `design_rig_split` polygons, and
`design_put_into` moves layers into a frame (swapping a rig's picture keeps its bones). `design_rig_states` makes a group's layers
states (mouth shapes, eyes) that `design_rig_key` and `design_rig_param_key` switch with `state`. A design redraws pictures
linked to a paint channel only while someone has it open, so `design_refresh_pictures` redraws them for an agent.
Paint shows a bar over its canvas while another member or a bot generates in the same picture. Skill arguments are optional
over the connector: an agent leaves out what it doesn't set. Cutting one
picture into a part per bone uses Segment Anything (`ChannelAi.segmenter`) when there is one, else it follows the
picture's colors out from each bone (`regionsFrom`). What the parts had behind each other is covered by spreading
each part's own colors, or painted by an image model (`ChannelAi.image` with a mask).

Agents find photos on Unsplash with `photos_search` (through the user server, signed in as the member running them) and add one with `paint_add_photo` (a new layer, fitted, or a new picture) or `design_add_photo` (into a frame with a fit, or at a place). Adding one reports the download to Unsplash, and the credit stays: in the paint layer's or picture's name, in the design layer's `props.credit`.

`sound_search` and `sound_add_found` do the same for Freesound sounds in Audio channels, with the author and license kept, and `icons_search` (Iconify) finds icons for `design_add_icon` and `diagram_add_icon`.

## Order of work

1. The **Use AI features** setting, `core/ai` with roles, the OpenAI-compatible and Anthropic adapters, Settings > AI
   and Workspace settings > AI; the agents, code and bookmarks plugins moved onto it.
2. Nodes that offer AI: passing requests on with a held key, limits, spreading the work.
3. The AI Node for text: install and run llama.cpp, hardware check, Hugging Face browsing, pairing and discovery.
4. Images: the image role, stable-diffusion.cpp (and ComfyUI), Civitai browsing, LoRA stacking.

## Where the workspace's AI settings live

A workspace's settings are rows in its signed log, which every member replays and checks. An app refuses a change to
a table it doesn't know ("Unknown table" in `p2p/ledger.ts`), so if one member's app writes to a new table, members
on older apps refuse that commit and their copies of the workspace drift apart. That is why the log version goes up
when the log's shape changes in a way older apps refuse (a new built-in table, column or kind of change), and peers on
different log versions don't sync. Most updates change no tables and raise nothing; settings kept on the device never
do; declared plugins add tables through their packages without a raise (decisions 0048 and 0058).

AI's workspace settings take one raise, to 14: a core table `workspace_settings` (`key`, `value`) whose policy rule
checks a permission per key prefix (`ai.*` needs Manage AI). Later core settings are new keys in it, never another
raise. What nodes offer is announced over the mesh as they start, not written to the log.
