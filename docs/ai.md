# AI

MakeWork has one AI provider in core that every plugin uses, AI settings for users and workspaces, nodes that share
AI with a workspace, and the AI Node: a separate program that installs and runs local models on a computer with a
graphics card. Decision 0059 has the reasons.

## Where it stands

Step 1 of the order of work below is built: the **Use AI features** setting, `core/ai/` with OpenAI-compatible and
Claude sources, models and roles, Settings > AI, Workspace settings > AI (`workspace_settings`, log version 14), and
the agents, bookmarks tagger and code plugins on it (the tagger, in the bookmarks package, through `BotContext.aiJson`,
as packages can't import app code). A bot's model is a model name in its settings; it runs with
the AI of the device that hosts it. The code plugin's old server, provider and key become one of the device's
sources the first time the app starts. The agents' old workspace server address (`bots_defaults.server`) and
per-bot addresses are not carried over: add them as a source in Settings > AI or Workspace settings > AI.

Step 2 is built too: nodes that offer AI (below). So is step 3, the AI Node for text: `npm run build:ainode`, then
`npm run pack:ainode -- --os linux|darwin|win --arch x64|arm64` packs it with Node.js into `dist-ainode-pack/`
(`resources/ainode/` has its launchers and README); `build:web` builds it too, for the desktop app. Tried end to end
on Linux with CUDA: the app runs its own AI Node, installs llama.cpp, downloads models, and agents answer through it.
Not tried: the Windows and macOS packs, Vulkan and Metal builds, and an AI Node on another computer over `--lan`.

Step 3 also has its table of model families' sampling settings and offers Ollama and LM Studio through the AI Node
(both below). Publishing the packs (release workflow, download page) is still to do. Next is step 4, images, when it
is asked for.

## Turning AI on

Settings > Application gets **Use AI features (large language models, Stable Diffusion and the like)**, off by
default and set per device like the rest of that page. While it is off:

- the AI category is not shown in Settings or in Workspace settings;
- `core/ai` reports no AI, so plugins hide their AI parts (code suggestions, bookmark tags, agentic bot types) and
  this device runs no AI work;
- no AI Node is looked for and none is announced to this device.

Turning it on changes nothing else: AI still needs a source (below) before anything uses it.

## The provider (`core/ai/`)

Plugins ask core for models, never for a server:

```ts
ai.models({ kind: "chat" | "embed" | "image", vision?, edit? })  // what this member can use now, with capabilities
ai.chat({ model?, role?, messages, schema?, signal? })
ai.embed({ model?, role?, texts })
ai.image({ model?, role?, prompt, image?, size?, loras?, ... })
ai.available(kind)   // false while AI is off or nothing offers that kind
```

**Models** come from every source the member can use (their own and the workspace's), each with what it can do:
kind, sees pictures, edits pictures, context size, which sources offer it and whether one has it loaded. A plugin
lets people pick: an agentic bot chooses its model, the paint app's image edit has its own model picker, and so on.
The plugin keeps that choice in its own settings, by model name only, never a source or address.

**Roles** (`fast`, `smart`, `code`, `embed`, `vision`, `image`) are defaults for when nobody picked: AI settings map
each role to a model once, and a plugin that asks without a model gives a role. A picked model that no source offers
any more falls back to the role, with a notice in the plugin. With no role's model set either, the first source that
answers takes the request, with its first model that isn't for embeddings; sources that don't answer are passed over.

**Adapters** speak to the sources:

- OpenAI-compatible: llama.cpp, Ollama, LM Studio, vLLM, OpenRouter, OpenAI (today's `core/llm.ts`).
- Anthropic: Claude through the Messages API (moved out of the code plugin).
- Image: the AI Node's image API (below).

`core/llm.ts` becomes the OpenAI-compatible adapter. The code plugin's and bookmarks' settings for servers go away,
and `bots_defaults.server` moves into the workspace's AI settings.

## Settings

**Settings > AI** (the user's own):

- Sources: AI Nodes paired with this device, any OpenAI-compatible address, OpenAI, Anthropic. Keys stay on this
  device in its secret store.
- Roles: which model each role uses when a plugin has no model picked.
- Per workspace: **My own**, **The workspace's**, or **The workspace's, then my own**.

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
`ai-run` in `p2p/nodeAi.ts`, answered by `node/ai.ts`), which is also how the web app will get AI from an AI Node: a
browser can't look for services on the network and is increasingly kept from calling `localhost`.

- **Who may use it:** members whose role has **Use nodes' AI**. It is off for everyone until given, also in
  workspaces without an @everyone role, since it spends the node owner's money or hardware. Others see no models on
  the node. The node checks the asking peer's proven member (`sync.userOf`) and its standing in the ledger.
- **Limits:** Workspace settings > AI sets tokens per member per day (`ai.dailyTokens`, UTC days). The node counts
  each member's read and written tokens per workspace in `ai-usage.json` and refuses past the limit.
- **Spreading the work:** a node's model list says how many requests wait for each model. A member's app adds the
  ones it sent and picks the node with the fewest, next to its own and the workspace's servers.
- **Nothing leaves the node but answers:** keys stay in `node.json`, and a source's address is replaced by its name in
  errors sent to members.
- **Stopping:** a request a member stops (`ai-stop`), or one from a member who disconnects, is stopped on the node
  too, waiting or running, and counts no tokens.

## AI Node

A separate program from the MakeWork node: the computer with a graphics card is often not the one that stays on, and
the AI Node downloads gigabytes, picks a build per graphics card and runs other programs, which the hardened node
service doesn't. Code in `app/src/ainode/`; its data in `~/.makework-ai` (`--data`, or `MAKEWORK_AI_DATA`).

| Command | Does |
|---|---|
| `start [--port 41434] [--lan \| --no-lan] [--name NAME]` | Runs it and prints the pairing code. Options are kept. |
| `code [--new]` | Prints the pairing code. |
| `token <name>` | Pairs a node or another program by hand and prints its token. |
| `devices`, `forget <name>` | The paired devices; unpairing one stops its token at once. |
| `hardware` | What it found to run models on. |

**Run AI on this computer** (Settings > AI, desktop app) runs the same program inside the app instead: on the app's
own Node.js (Electron as Node), from `dist-ainode/` beside the app's archive, while the app runs (hidden in the tray
too) and while Use AI features is on. It uses the same data folder as the separate download, so both see the same
models; when one started by hand already runs, the app uses that one and starts none. Once it runs it is added as one
of the device's sources, with the token it leaves for this computer. Quitting the app stops it and the models it runs.

**The app's graphics memory** (under it) leaves the card to models from the next start (`electron/background.js`).
**None** draws without the graphics card; on an NVIDIA card under Wayland the app otherwise holds about 300 MiB at 4K,
a fixed cost that no tile budget, renderer or GL backend lowered (a 64 MB tile budget flickered). On Wayland the
frameless window never appears without the card, so the app starts again through XWayland (`--ozone-platform=x11`,
`app.relaunch`; `dev.js` restarts on exit code 75); there it looks darker on a screen in HDR mode (KWin treats
XWayland windows differently), which the setting says. **Restart now** (`app:restart`, also under the Graphics choice)
quits as usual and starts again (`dev.js`: exit code 76). **Automatic**, the default, is None while the app runs its own
AI Node.

To the app and to nodes it is an OpenAI-compatible server at its address, with a token as the key: everything
else (spreading the work, roles, nodes passing it on) works as for any source. Its own routes under `/api/` manage
it, with the same token.

### Being found and pairing

- **Same computer**: on start it writes `local.json` with its port and a token for this computer, readable only by
  its user. The desktop app reads it and shows "An AI Node runs on this computer" with **Use it**: no code.
- **Same network**: with `--lan` it listens on every network and answers mDNS questions for `_makework-ai._tcp`.
  **Find on the network** in Settings > AI lists those that answer. Without `--lan` it listens on localhost only.
- **Pairing**: the app sends the code the AI Node shows and gets a token; the code then changes, so each works once.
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
the kernel, others on Windows from the system), RAM, CPU features and free disk. For each quantization of a model it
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
- **Stop models** after 5 to 60 minutes unused (15 by default, or never), freeing their memory. `/v1/models` lists stopped models too, and a
  request for one starts it and waits until it's loaded. Its `/props` answers with its context size before it runs.
- **Stop all models**.

### Text models

Its own page (**Models and hardware** on its card in Settings > AI) has three columns, stacked when the window is
narrow: the computer (with its graphics memory settings) and llama.cpp; its models; and models to get, picked by
kind (chat, sees pictures, embeddings) and source (Hugging Face for now), with the sources' tokens under **Accounts**.

**Install** on that page takes the newest stable llama.cpp version (its builds are numbered prereleases; a stable
version names its build in `nightly-tag.txt`) in the build for the hardware: CUDA when the NVIDIA driver supports it
(13.5 builds need a driver for 13.5; older drivers get 12.x), Vulkan for other graphics cards, Metal on Apple silicon,
else the CPU build. CUDA builds come with the CUDA runtime's libraries, a second archive unpacked beside them. A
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
- as many layers on the graphics card as fit;
- embedding models (by their Hugging Face task, or "embed" in the name) with `--embeddings`.

Models start from its page, with the AI Node when **Start with the AI Node** is on, or when a request asks for one. A request a client stops (it
closes the connection) stops on the model's server too.

### Other servers

When Ollama (its port from `OLLAMA_HOST`, else 11434) or LM Studio (port 1234) runs on the AI Node's computer, the AI
Node offers their models too, as `ollama/<model>` and `lmstudio/<model>` in `/v1/models` (`ainode/others.ts`, looked
at again every 15 seconds). Requests for them go to that server with the model's own name, so paired devices and nodes
reach them with the AI Node's token and nothing else to set up. Its page lists them, each with its models. They are
run and set up in their own app: context size included (Ollama's default is small for agents).

### Image models

stable-diffusion.cpp first: one program with no Python, like llama.cpp, and despite its name it runs more than
Stable Diffusion (SD 1.x, 2.x, XL and 3.5, Flux, Qwen Image, Z-Image, the Wan video models and others). ComfyUI is
supported as an existing install for people who have one, through its API. Both are tried in a spike before
committing.

Civitai browsing, from the app: each model version names its base model (SD 1.5, SDXL, Pony, Illustrious, Flux.1
and so on), which decides what goes together:

- LoRAs are listed for the chosen checkpoint's base model; others are shown as not compatible.
- LoRAs stack, each with its weight and trigger words.
- Each base model brings its defaults: resolution, sampler, steps, CFG, VAE, clip skip.

Content Civitai marks as adult is hidden unless turned on. Every model shows its license. A Civitai key (kept on the
AI Node) is used for downloads that need one.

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
