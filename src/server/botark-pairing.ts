import { WebSocket } from 'ws';
import type { BotArkPlatform } from '../shared/agent-providers.js';

export type BotArkBot = { id: string; accountId: string; platform: BotArkPlatform; name: string; accountName: string; status: string };
export type BotArkPairing = { baseUrl: string; deviceToken: string; bots: BotArkBot[]; expires: number };
type DesktopResponse = { ok?: boolean; app?: string; fp?: string; deviceToken?: string;
  snapshot?: { bots?: { id: string; platformId: string; name?: string; activeAccountId: string }[];
    accounts?: Record<string, { id: string; platformId: string; displayName?: string; status?: string }> } };

// The pairing link identifies the desktop. Only the operator chooses where the relay connects.
export function botArkBaseUrl() {
  const uri = new URL(process.env.BRIDGE_BOTARK_URL || 'http://127.0.0.1:19472');
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(uri.hostname);
  if ((uri.protocol !== 'https:' && !(loopback && uri.protocol === 'http:')) ||
      uri.username || uri.password || uri.search || uri.hash) throw new Error('botark_endpoint_invalid');
  return uri.href.replace(/\/+$/, '');
}

async function call(baseUrl: string, path: string, fetcher: typeof fetch, options: RequestInit = {}) {
  let response: Response;
  try { response = await fetcher(baseUrl + '/api/mobile/v1/' + path, { ...options, redirect: 'error', signal: AbortSignal.timeout(15_000) }); }
  catch { throw new Error('botark_desktop_unreachable'); }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(response.status === 401 ? 'botark_pairing_expired' : 'botark_desktop_unavailable');
  }
  return await response.json() as DesktopResponse;
}

export async function pairBotArk(token: unknown, fp: unknown, fetcher: typeof fetch = fetch): Promise<BotArkPairing> {
  if (typeof token !== 'string' || !/^[\w-]{12,128}$/.test(token) ||
      typeof fp !== 'string' || !/^[\da-f]{8}$/i.test(fp)) throw new Error('botark_invalid_pairing');
  const baseUrl = botArkBaseUrl();
  const ping = await call(baseUrl, 'ping', fetcher);
  if (!ping?.ok || ping.app !== 'botark' || ping.fp !== fp.toUpperCase()) throw new Error('botark_desktop_mismatch');
  const result = await call(baseUrl, 'pair', fetcher, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pairToken: token, deviceName: 'AI Anywhere', deviceModel: 'AI Anywhere relay' }) });
  if (!result?.ok || result.fp !== ping.fp || typeof result.deviceToken !== 'string' ||
      !/^[\w-]{20,128}$/.test(result.deviceToken)) throw new Error('botark_invalid_response');
  return { baseUrl, deviceToken: result.deviceToken, bots: assistants(result), expires: Date.now() + 10 * 60_000 };
}

function assistants(result: DesktopResponse) {
  const snapshot = result.snapshot;
  if (!Array.isArray(snapshot?.bots)) throw new Error('botark_invalid_response');
  const bots: BotArkBot[] = [];
  for (const bot of snapshot.bots) {
    if (!bot || (bot.platformId !== 'meta-muse' && bot.platformId !== 'dot') || typeof bot.id !== 'string' || !bot.id ||
        typeof bot.activeAccountId !== 'string' || !bot.activeAccountId) continue;
    const account = snapshot.accounts?.[bot.activeAccountId];
    if (!account || account.platformId !== bot.platformId || account.id !== bot.activeAccountId) continue;
    const fallback = bot.platformId === 'dot' ? 'ChatGPT Dot' : 'Meta Muse';
    bots.push({ id: bot.id, platform: bot.platformId, accountId: account.id, name: String(bot.name || fallback).slice(0, 120),
      accountName: String(account.displayName || '').slice(0, 120), status: String(account.status || 'offline') });
  }
  return bots;
}

export async function refreshBotArk(pairing: BotArkPairing, fetcher: typeof fetch = fetch) {
  if (pairing.baseUrl !== botArkBaseUrl()) throw new Error('botark_pairing_required');
  const result = await call(pairing.baseUrl, 'snapshot', fetcher, { headers: { authorization: 'Bearer ' + pairing.deviceToken } });
  if (!result?.ok) throw new Error('botark_invalid_response');
  pairing.bots = assistants(result);
  // The desktop publishes renderer-side changes to connected Mobile Sync clients.
  // During sign-in a snapshot request can hit the login window and return an empty cache.
  if (!result.snapshot?.bots?.length) {
    const url = new URL(pairing.baseUrl + '/api/mobile/v1/ws');
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    pairing.bots = await new Promise<BotArkBot[]>(resolve => {
      const socket = new WebSocket(url, { headers: { authorization: 'Bearer ' + pairing.deviceToken }, handshakeTimeout: 5_000 });
      const finish = (bots: BotArkBot[]) => { clearTimeout(timer); socket.terminate(); resolve(bots); };
      const timer = setTimeout(() => finish([]), 7_000);
      socket.on('error', () => finish([]));
      socket.on('close', () => { clearTimeout(timer); resolve([]); });
      socket.on('message', raw => {
        try {
          const packet = JSON.parse(raw.toString());
          if (packet.type === 'snapshot' && packet.snapshot?.bots?.length) finish(assistants(packet));
        } catch { /* Wait for a complete snapshot. */ }
      });
    });
  }
  return pairing.bots;
}
