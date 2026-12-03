import { setTimeout as delay } from 'node:timers/promises';

type BotArkPlatform = 'meta-muse' | 'dot';

interface BotArkRequest {
  baseUrl: string;
  deviceToken: string;
  botId: string;
  accountId: string;
  platform: BotArkPlatform;
  text: string;
  requestId: string;
  signal: AbortSignal;
}

interface SyncedMessage {
  id: string;
  botId: string;
  accountId: string;
  role: 'bot' | 'user';
  text: string;
  delivery?: 'sending' | 'accepted' | 'sent' | 'failed' | 'no-reply';
}

interface Snapshot {
  bots: { id: string; platformId: string; activeAccountId: string }[];
  accounts: Record<string, { id: string; platformId: string; status: string }>;
  messages: Record<string, SyncedMessage[]>;
}

// Both desktop adapters track the active send per account, even across its bots.
const busyAccounts = new Set<string>();

export async function runBotArkAgent({ baseUrl, deviceToken, botId, accountId, platform, text, requestId, signal }: BotArkRequest): Promise<string> {
  signal.throwIfAborted();
  const base = baseUrl.replace(/\/+$/, '');
  const key = JSON.stringify([base, accountId]);
  if (busyAccounts.has(key)) throw new Error('botark_account_busy');
  busyAccounts.add(key);
  try {
    const headers = { Authorization: 'Bearer ' + deviceToken, 'Content-Type': 'application/json' };
    const request = async (path: string, body?: object) => {
      const response = await fetch(base + '/api/mobile/v1/' + path, {
        method: body ? 'POST' : 'GET', headers, signal, redirect: 'error', ...(body && { body: JSON.stringify(body) }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error('botark_http_' + response.status);
      }
      return response.json();
    };
    const read = async () => {
      const packet = await request('snapshot') as { ok?: boolean; snapshot?: Snapshot };
      const snapshot = packet?.snapshot;
      if (!packet?.ok || !Array.isArray(snapshot?.bots) || !snapshot?.accounts || !snapshot.messages) throw new Error('botark_invalid_snapshot');
      const bot = snapshot.bots.find(b => b.id === botId);
      const account = snapshot.accounts[accountId];
      if (bot?.platformId !== platform || bot.activeAccountId !== accountId || account?.id !== accountId || account.platformId !== platform) {
        throw new Error('botark_binding_changed');
      }
      if (!['online', 'busy'].includes(account.status)) throw new Error('botark_account_unavailable');
      const messages = snapshot.messages[botId] ?? [];
      if (!Array.isArray(messages)) throw new Error('botark_invalid_snapshot');
      return { status: account.status, messages: messages.filter(m => m.botId === botId && m.accountId === accountId) };
    };

    // Mobile Sync exposes the user message ID, but drops the assistant's replyTo
    // and publishes unfinished bubbles in snapshots. Require an end-of-reply
    // receipt as well as the desktop's final delivery for this exact request.
    const receipt = '[AI-Anywhere:' + requestId + ']';
    const prompt = text.trim() + '\n\nAppend this delivery receipt on a final line of its own, after your complete answer and outside any code block:\n' + receipt;
    let current = await read();
    if (!current.messages.some(m => m.id === requestId)) {
      if (current.status === 'busy' || current.messages.some(m => m.role === 'user' && (m.delivery === 'sending' || m.delivery === 'accepted'))) {
        throw new Error('botark_account_busy');
      }
      const ack = await request('bots/' + encodeURIComponent(botId) + '/send', {
        text: prompt, clientMessageId: requestId,
      }) as { ok?: boolean; messageId?: string };
      if (!ack?.ok || ack.messageId !== requestId) throw new Error('botark_send_unconfirmed');
      current = await read();
    }
    for (;;) {
      const index = current.messages.findIndex(m => m.id === requestId);
      if (index !== -1) {
        const own = current.messages[index];
        if (own.role !== 'user' || own.text !== prompt) throw new Error('botark_request_mismatch');
        if (own.delivery === 'failed' || own.delivery === 'no-reply') throw new Error('botark_turn_' + own.delivery.replace('-', '_'));
        for (const message of current.messages.slice(index + 1)) {
          if (message.role === 'user') throw new Error('botark_turn_interleaved');
          if (own.delivery !== 'sent' || typeof message.text !== 'string') continue;
          const answer = message.text.trimEnd();
          if (answer.endsWith('\n' + receipt)) {
            const content = answer.slice(0, -receipt.length - 1).replace(/\r$/, '');
            if (content.trim()) return content;
          }
        }
      }
      await delay(1200, undefined, { signal });
      current = await read();
    }
  } finally {
    busyAccounts.delete(key);
  }
}
