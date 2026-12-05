import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { nativeBotArkAssistants, runNativeBotArkAgent } from '../server/botark-native.js';

const assistants = [
  { tool: 'ask_muse', platform: 'meta-muse', label: 'Muse' },
  { tool: 'ask_dot', platform: 'dot', label: 'Dot' },
  { tool: 'ask_cue', platform: 'cue', label: 'Cue' },
] as const;

function toolError(error: unknown) {
  const message = error instanceof Error && /^botark_[a-z0-9_]+$/.test(error.message)
    ? error.message : 'botark_request_interrupted';
  return { isError: true, content: [{ type: 'text' as const, text: message }] };
}

export function createBotArkMcpServer(fetcher?: typeof fetch) {
  const server = new McpServer({ name: 'botark', version: '1.0.0' }, {
    instructions: 'Use list_assistants to find the requested assistant on this PC. Use its current botId and accountId. When there are several matching accounts, use the one requested or ask which one to use. Send only the material the user intends to share with that assistant.',
  });
  server.registerTool('list_assistants', {
    title: 'List local BotArk assistants', description: 'List configured Muse, Dot and Cue assistants on this Windows PC, with account labels, IDs and current status.',
    inputSchema: z.object({}).strict(), annotations: { readOnlyHint: true, openWorldHint: false },
  }, async () => {
    try {
      const { ready, bots } = await nativeBotArkAssistants('windows', fetcher);
      if (!ready) throw new Error('botark_native_not_ready');
      const rows = bots.map(({ id: botId, accountId, platform, name, accountName, status }) =>
        ({ botId, accountId, platform, name, accountName, status }));
      return { content: [{ type: 'text', text: JSON.stringify(rows) }] };
    } catch (error) { return toolError(error); }
  });
  for (const { tool, platform, label } of assistants) {
    server.registerTool(tool, {
      title: 'Ask local ' + label,
      description: 'Send text to the selected ' + label + ' on this PC and wait for its reply. This posts a message using the selected BotArk account.',
      inputSchema: z.object({ botId: z.string().min(1).max(512), accountId: z.string().min(1).max(512),
        text: z.string().trim().min(1).max(64_000) }).strict(),
      annotations: { readOnlyHint: false, idempotentHint: false, openWorldHint: true },
    }, async ({ botId, accountId, text }, { signal }) => {
      try {
        const reply = await runNativeBotArkAgent('windows', { botId, accountId, platform, text, requestId: randomUUID() },
          AbortSignal.any([signal, AbortSignal.timeout(8 * 60_000)]), fetcher);
        return { content: [{ type: 'text', text: reply }] };
      } catch (error) { return toolError(error); }
    });
  }
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const directory = process.env.LOCALAPPDATA;
  if (!directory) throw new Error('botark_local_appdata_required');
  process.env.BRIDGE_BOTARK_WINDOWS_NATIVE_URL = 'http://127.0.0.1:19473';
  process.env.BRIDGE_BOTARK_WINDOWS_NATIVE_TOKEN_FILE = process.env.BOTARK_NATIVE_TOKEN_FILE || join(directory, 'AIAnywhere', 'BotArkNative', 'host.token');
  await createBotArkMcpServer().connect(new StdioServerTransport());
}
