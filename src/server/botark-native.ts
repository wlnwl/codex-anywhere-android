import { readFile } from 'node:fs/promises';
import type { BotArkBot } from './botark-pairing.js';

export type BotArkMode = 'cloud' | 'desktop';

export function botArkMode(): BotArkMode {
  return process.env.BRIDGE_BOTARK_NATIVE_URL || process.env.BRIDGE_BOTARK_NATIVE_TOKEN_FILE ? 'cloud' : 'desktop';
}

async function callNative(path: string, fetcher: typeof fetch, signal: AbortSignal, body?: object) {
  let url: URL;
  try { url = new URL(process.env.BRIDGE_BOTARK_NATIVE_URL || ''); }
  catch { throw new Error('botark_cloud_config_invalid'); }
  if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('botark_cloud_config_invalid');
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
  let token: string;
  try { token = (await readFile(process.env.BRIDGE_BOTARK_NATIVE_TOKEN_FILE || '', 'utf8')).trim(); }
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

export async function nativeBotArkAssistants(fetcher: typeof fetch) {
  const packet = await callNative('/v1/assistants', fetcher, AbortSignal.timeout(15_000));
  if (typeof packet.ready !== 'boolean' || !Array.isArray(packet.bots)) throw new Error('botark_cloud_invalid_response');
  const bots: BotArkBot[] = packet.bots.map((row: Record<string, unknown> | null) => {
    if (!row || (row.platform !== 'meta-muse' && row.platform !== 'dot') ||
        typeof row.botId !== 'string' || !row.botId || typeof row.accountId !== 'string' || !row.accountId ||
        typeof row.name !== 'string' || typeof row.accountName !== 'string' || typeof row.status !== 'string') {
      throw new Error('botark_cloud_invalid_response');
    }
    return { id: row.botId, accountId: row.accountId, platform: row.platform, name: row.name, accountName: row.accountName, status: row.status };
  });
  return { ready: packet.ready, bots };
}

export async function runNativeBotArkAgent(turn: {
  botId: string; accountId: string; platform: BotArkBot['platform']; text: string; requestId: string;
}, signal: AbortSignal, fetcher: typeof fetch): Promise<string> {
  const packet = await callNative('/v1/turns', fetcher, signal, turn);
  if (typeof packet.text !== 'string' || !packet.text.trim()) throw new Error('botark_cloud_invalid_response');
  return packet.text;
}
