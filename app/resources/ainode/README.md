# MakeWork AI Node

Runs AI models on this computer, best one with a graphics card, for MakeWork: it installs llama.cpp in the build for
the graphics cards (or runs it in Docker), downloads models from Hugging Face and Civitai and runs them with their own
settings. This folder has
everything it runs on (Node.js included).

## Start

- Linux: in a terminal in this folder, `./makework-ai start`
- Windows: open `makework-ai.cmd`, or run `makework-ai start` in this folder

It prints a pairing code. Then in MakeWork, turn on Settings > Application > Use AI features, and in Settings > AI:

- on this computer's desktop app, **Use it** next to "An AI Node runs on this computer";
- from another computer, start the AI Node with `--lan`, then **Find on the network** (desktop app) or type its
  address, and **Pair** with the code.

Open the AI Node's **Models and hardware** to install llama.cpp and find models. It keeps its settings and models in
`~/.makework-ai` (`--data DIR` for elsewhere). `makework-ai help` lists the commands.

## Sharing it with a workspace

A MakeWork node can offer the AI Node's models to members of the workspaces it hosts:

```sh
./makework-ai token my-node             # prints a token
makework-node ai add gpu-box --kind openai --url http://THIS-COMPUTER:41434 --key-env TOKEN
```

The AI Node must run with `--lan` for a node on another computer to reach it.

## Using the models from other programs

OpenCode, or any program that takes an OpenAI-compatible server, can use the text models. Give it the address
`http://localhost:41434/v1`, a model's name, and a token that can do nothing else as its API key:

```sh
./makework-ai token opencode --models         # prints a token
```

**Use them from other programs** on the AI Node's page in MakeWork does the same, and copies OpenCode's settings.

## Searching the web

The AI Node can search the web for agents, with SearXNG in a container only this computer reaches. That needs Podman or
Docker (on Windows: Docker Desktop or Podman Desktop). It is off until you turn it on: **Web search** on its
page, or `./makework-ai start --search`.

Claude Code, Codex and other programs get it as tools over MCP, with a token that can do nothing else:

```sh
./makework-ai token claude-code --search      # prints a token
claude mcp add --transport http web-search http://localhost:41434/mcp --header "Authorization: Bearer TOKEN"
```

MakeWork's web and phone apps can't show the pages a search finds. On Linux the AI Node can open them in a private
Chromium, in a container beside SearXNG: turn on **Open web pages** under Web search, or `./makework-ai start --pages`. It downloads
about 250 MB from Debian and takes 880 MB on the disk. Pages load over this computer's internet connection, so other
members of a workspace can use it only once you allow it there.

## On a server with Docker

On Linux the AI Node can run each model in a Docker (or Podman) container, from llama.cpp's own image for the graphics
cards: CUDA, ROCm or Vulkan. One model spreads over every card. Turn it on under **Running models** on its page, or
start it with `./makework-ai start --runtime docker`. NVIDIA cards need the NVIDIA Container Toolkit.

The AI Node can run in a container too, from the `docker` folder here:

```sh
cd docker
docker compose up -d --build                                          # data in /srv/makework-ai
docker compose -f compose.yml -f compose.nvidia.yml up -d --build     # with NVIDIA cards
docker compose logs makework-ai                                       # the pairing code
docker compose exec makework-ai makework-ai token my-node             # a token for a node
```

`MAKEWORK_AI_DATA=/elsewhere` keeps its data elsewhere. With rootless Podman, set
`DOCKER_SOCKET=$XDG_RUNTIME_DIR/podman/podman.sock` too.
