export type BotArkBot = { id: string; accountId: string; platform: 'meta-muse' | 'dot'; name: string; accountName: string; status: string };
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

export async function pairBotArk(token: unknown, fp: unknown, fetcher: typeof fetch = fetch): Promise<BotArkPairing> {
  if (typeof token !== 'string' || !/^[\w-]{12,128}$/.test(token) ||
      typeof fp !== 'string' || !/^[\da-f]{8}$/i.test(fp)) throw new Error('botark_invalid_pairing');
  const baseUrl = botArkBaseUrl();
  const signal = AbortSignal.timeout(15_000);
  async function call(path: string, options: RequestInit = {}) {
    let response: Response;
    try { response = await fetcher(baseUrl + '/api/mobile/v1/' + path, { ...options, redirect: 'error', signal }); }
    catch { throw new Error('botark_desktop_unreachable'); }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(response.status === 401 ? 'botark_pairing_expired' : 'botark_desktop_unavailable');
    }
    return await response.json() as DesktopResponse;
  }
  const ping = await call('ping');
  if (!ping?.ok || ping.app !== 'botark' || ping.fp !== fp.toUpperCase()) throw new Error('botark_desktop_mismatch');
  const result = await call('pair', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pairToken: token, deviceName: 'AI Anywhere', deviceModel: 'AI Anywhere relay' }) });
  if (!result?.ok || result.fp !== ping.fp || typeof result.deviceToken !== 'string' ||
      !/^[\w-]{20,128}$/.test(result.deviceToken) || !Array.isArray(result.snapshot?.bots)) throw new Error('botark_invalid_response');
  const bots: BotArkBot[] = [];
  for (const bot of result.snapshot.bots) {
    if (!bot || (bot.platformId !== 'meta-muse' && bot.platformId !== 'dot') || typeof bot.id !== 'string' || !bot.id ||
        typeof bot.activeAccountId !== 'string' || !bot.activeAccountId) continue;
    const account = result.snapshot.accounts?.[bot.activeAccountId];
    if (!account || account.platformId !== bot.platformId || account.id !== bot.activeAccountId) continue;
    const fallback = bot.platformId === 'dot' ? 'ChatGPT Dot' : 'Meta Muse';
    bots.push({ id: bot.id, platform: bot.platformId, accountId: account.id, name: String(bot.name || fallback).slice(0, 120),
      accountName: String(account.displayName || '').slice(0, 120), status: String(account.status || 'offline') });
  }
  return { baseUrl, deviceToken: result.deviceToken, bots, expires: Date.now() + 10 * 60_000 };
}
