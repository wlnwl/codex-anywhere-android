import { readFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { json } from 'node:stream/consumers';
import { isBotArkPlatform } from '../shared/agent-providers.js';
import type { BotArkBot } from './botark-pairing.js';

export type BotArkMode = 'cloud' | 'desktop';
export type BotArkNode = 'cloud' | 'windows';
const nativeDotTurnMs = 8 * 60_000 + 30_000;
type NativeTurn = { botId: string; accountId: string; platform: BotArkBot['platform']; text: string; requestId: string };

export function botArkTurnTimeout(channel: { provider: string; botArkMode?: BotArkMode }, fallbackMs: number) {
  return channel.provider === 'botark-dot' && channel.botArkMode === 'cloud' ? nativeDotTurnMs : fallbackMs;
}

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

type NativeResponse = Pick<Response, 'status' | 'ok' | 'json'>;

// Native turns reply only when finished. Use the caller's deadline for the whole POST,
// including response headers, and never retry a message whose delivery is uncertain.
function postNativeTurn(url: URL, headers: Record<string, string>, body: string, signal: AbortSignal) {
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise<NativeResponse>((resolve, reject) => {
    const req = request(url, { method: 'POST', headers, signal, agent: false }, response => {
      const status = response.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status)) {
        response.destroy();
        reject(new Error('botark_cloud_unreachable'));
        return;
      }
      resolve({ status, ok: status >= 200 && status < 300, json: () => json(response) });
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function callNative(node: BotArkNode, path: string, fetcher: typeof fetch | undefined, signal: AbortSignal, turn?: NativeTurn) {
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
  const endpoint = new URL(path, url);
  const headers = { authorization: 'Bearer ' + token, ...(turn && { 'content-type': 'application/json' }) };
  let response: NativeResponse;
  let raw: unknown;
  try {
    response = turn && !fetcher
      ? await postNativeTurn(endpoint, headers, JSON.stringify(turn), signal)
      : await (fetcher ?? fetch)(endpoint.href, {
        method: turn ? 'POST' : 'GET', headers, ...(turn && { body: JSON.stringify(turn) }), signal, redirect: 'error',
      });
    raw = await response.json().catch(() => null);
    signal.throwIfAborted();
  } catch (error) {
    if (turn) {
      const reason = signal.aborted ? signal.reason : error;
      if (reason instanceof Error && reason.name === 'TimeoutError') {
        throw new Error(turn.platform === 'dot' ? 'botark_dot_reply_timeout' : 'botark_reply_timeout');
      }
      if (signal.aborted || (reason instanceof Error && reason.name === 'AbortError')) throw new Error('botark_native_turn_aborted');
    }
    signal.throwIfAborted();
    throw new Error('botark_cloud_unreachable');
  }
  const packet = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null;
  if (!response.ok) {
    const code = packet?.error;
    throw new Error(typeof code === 'string' && /^botark_[a-z0-9_]{1,96}$/.test(code) ? code : 'botark_cloud_http_' + response.status);
  }
  if (!packet) throw new Error('botark_cloud_invalid_response');
  return packet;
}

export async function nativeBotArkAssistants(node: BotArkNode, fetcher?: typeof fetch) {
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

export async function runNativeBotArkAgent(node: BotArkNode, turn: NativeTurn,
  signal: AbortSignal, fetcher?: typeof fetch): Promise<string> {
  const packet = await callNative(node, '/v1/turns', fetcher, signal, turn);
  if (typeof packet.text !== 'string' || !packet.text.trim()) throw new Error('botark_cloud_invalid_response');
  return packet.text;
}
