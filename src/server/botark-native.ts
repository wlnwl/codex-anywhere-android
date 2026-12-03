import { readFile } from 'node:fs/promises';
import { isBotArkPlatform } from '../shared/agent-providers.js';
import type { BotArkBot } from './botark-pairing.js';

export type BotArkMode = 'cloud' | 'desktop';
export type BotArkNode = 'cloud' | 'windows';

export function botArkNodes(): Partial<Record<BotArkNode, string>> {
  const nodes: Partial<Record<BotArkNode, string>> = {};
  if (process.env.BRIDGE_BOTARK_NATIVE_URL || process.env.BRIDGE_BOTARK_NATIVE_TOKEN_FILE) {
    nodes.cloud = process.env.BRIDGE_BOTARK_CLOUD_NAME?.trim() || 'Cloud BotArk';
  }
  if (process.env.BRIDGE_BOTARK_WINDOWS_NATIVE_URL || process.env.BRIDGE_BOTARK_WINDOWS_NATIVE_TOKEN_FILE) {
    nodes.windows = process.env.BRIDGE_BOTARK_WINDOWS_NAME?.trim() || 'Windows';
  }
  return nodes;
}

export function botArkMode(): BotArkMode {
  return Object.keys(botArkNodes()).length ? 'cloud' : 'desktop';
}

export function requestedBotArkNode(value: unknown = 'cloud'): BotArkNode {
  if (value !== 'cloud' && value !== 'windows') throw new Error('botark_unknown_node');
  if (!botArkNodes()[value]) throw new Error('botark_node_unavailable');
  return value;
}

async function callNative(node: BotArkNode, path: string, fetcher: typeof fetch, signal: AbortSignal, body?: object) {
  const prefix = node === 'windows' ? 'BRIDGE_BOTARK_WINDOWS_NATIVE_' : 'BRIDGE_BOTARK_NATIVE_';
  let url: URL;
  try { url = new URL(process.env[prefix + 'URL'] || ''); }
  catch { throw new Error('botark_cloud_config_invalid'); }
  if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('botark_cloud_config_invalid');
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
  let token: string;
  try { token = (await readFile(process.env[prefix + 'TOKEN_FILE'] || '', 'utf8')).trim(); }
  catch { throw new Error('botark_cloud_config_invalid'); }
  if (token.length < 32 || /[^!-~]/.test(token)) throw new Error('botark_cloud_config_invalid');
  let response: Response;
  try {
    response = await fetcher(url.origin + path, {
      method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + token, ...(body && { 'content-type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) }), signal, redirect: 'error',
    });
  } catch {
    signal.throwIfAborted();
    throw new Error('botark_cloud_unreachable');
  }
  const raw: unknown = await response.json().catch(() => null);
  signal.throwIfAborted();
  const packet = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null;
  if (!response.ok) {
    const code = packet?.error;
    throw new Error(typeof code === 'string' && /^botark_[a-z0-9_]{1,96}$/.test(code) ? code : 'botark_cloud_http_' + response.status);
  }
  if (!packet) throw new Error('botark_cloud_invalid_response');
  return packet;
}

export async function nativeBotArkAssistants(node: BotArkNode, fetcher: typeof fetch) {
  const packet = await callNative(node, '/v1/assistants', fetcher, AbortSignal.timeout(15_000));
  if (typeof packet.ready !== 'boolean' || !Array.isArray(packet.bots)) throw new Error('botark_cloud_invalid_response');
  const bots: BotArkBot[] = packet.bots.map((row: Record<string, unknown> | null) => {
    if (!row || !isBotArkPlatform(row.platform) ||
        typeof row.botId !== 'string' || !row.botId || typeof row.accountId !== 'string' || !row.accountId ||
        typeof row.name !== 'string' || typeof row.accountName !== 'string' || typeof row.status !== 'string') {
      throw new Error('botark_cloud_invalid_response');
    }
    return { id: row.botId, accountId: row.accountId, platform: row.platform, name: row.name, accountName: row.accountName, status: row.status };
  });
  return { ready: packet.ready, bots };
}

export async function runNativeBotArkAgent(node: BotArkNode, turn: {
  botId: string; accountId: string; platform: BotArkBot['platform']; text: string; requestId: string;
}, signal: AbortSignal, fetcher: typeof fetch): Promise<string> {
  const packet = await callNative(node, '/v1/turns', fetcher, signal, turn);
  if (typeof packet.text !== 'string' || !packet.text.trim()) throw new Error('botark_cloud_invalid_response');
  return packet.text;
}
