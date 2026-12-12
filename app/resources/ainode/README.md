# MakeWork AI Node

Runs AI models on this computer, best one with a graphics card, for MakeWork: it installs llama.cpp in the build for
the graphics card, downloads models from Hugging Face and Civitai and runs them with their own settings. This folder has
everything it runs on (Node.js included).

## Start

- Linux and macOS: in a terminal in this folder, `./makework-ai start`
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
