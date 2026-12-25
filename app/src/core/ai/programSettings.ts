// What to paste into another program so it uses an AI Node's text models (docs/ai.md, Other programs).

// Coding agents send their instructions and tools with every request, several thousand tokens before the chat: below
// this context a model is of little use to them.
export const agentContext = 16384;

// Tokens kept free for an answer. OpenCode shortens a chat once it no longer leaves this much.
const answerTokens = (context: number) => Math.min(8192, Math.floor(context / 4));

// OpenCode's opencode.json (https://opencode.ai/v1/docs/providers). It doesn't ask the server which models it has, so
// they are listed, each with its context.
export function openCodeSettings(node: { name: string; url: string; token: string }, models: { id: string; context: number }[]): string {
  return JSON.stringify({
    $schema: "https://opencode.ai/config.json",
    provider: {
      makework: {
        npm: "@ai-sdk/openai-compatible",
        name: node.name,
        options: { baseURL: node.url, apiKey: node.token },
        models: Object.fromEntries(models.map(({ id, context }) => [id, { name: id, limit: { context, output: answerTokens(context) } }])),
      },
    },
  }, null, 2);
}
