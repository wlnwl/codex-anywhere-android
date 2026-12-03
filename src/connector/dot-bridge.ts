import { createHmac, timingSafeEqual } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const TIMEOUT_MS = 7_000;
const MAX_RESPONSE_BYTES = 1024 * 1024;
export const DOT_MAX_TEXT_LENGTH = 8_000;
const MAX_REPLY_LENGTH = 32_000;
const REQUEST_ID = /^[A-Za-z0-9_-]{1,128}$/;
const CLIENT_REQUEST_ID = /^[A-Za-z0-9_-]{16,128}$/;
const CHANNEL = /^[A-Za-z0-9_.-]{1,128}$/;

type DotMessage = { id: string; kind: 'progress' | 'reply'; text: string };
type DotResult = { state: 'pending' | 'completed' | 'cancelled'; messages: DotMessage[] };

const BRIDGE_ERRORS = new Map([
  ['message_not_found', 'dot_request_not_found'],
  ['no_subscription', 'dot_no_subscription'],
  ['subscription_required', 'dot_ambiguous_subscription'],
  ['idempotency_conflict', 'dot_idempotency_conflict'],
]);

export class DotBridge {
  constructor(
    private readonly base: URL,
    private readonly apiKey: string,
    private readonly channel: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async send(deviceId: string, text: unknown, clientRequestId: unknown, signal?: AbortSignal) {
    const prompt = typeof text === 'string' ? text.trim() : '';
    if (!prompt || prompt.length > DOT_MAX_TEXT_LENGTH) throw new Error('dot_invalid_text');
    if (typeof clientRequestId !== 'string' || !CLIENT_REQUEST_ID.test(clientRequestId)) {
      throw new Error('dot_invalid_client_request_id');
    }
    const result = await this.request('api/messages', {
      text: prompt,
      channel: this.channel,
      idempotency_key: this.sign('send', deviceId, clientRequestId),
    }, signal);
    const upstreamId = result.request_id;
    if (typeof upstreamId !== 'string' || !REQUEST_ID.test(upstreamId)) throw new Error('dot_invalid_response');
    return { requestId: `${upstreamId}.${this.sign('read', deviceId, upstreamId)}` };
  }

  async read(deviceId: string, requestId: unknown, signal?: AbortSignal): Promise<DotResult> {
    const upstreamId = this.unwrap(deviceId, requestId);
    const path = `api/messages/${upstreamId}`;
    const [status, page] = await Promise.all([
      this.request(path, undefined, signal),
      this.request(`${path}/responses?limit=100`, undefined, signal),
    ]);
    if (status.request_id !== upstreamId || !Array.isArray(page.messages) || page.messages.length > 100) {
      throw new Error('dot_invalid_response');
    }
    const messages: DotMessage[] = [];
    for (const value of page.messages) {
      const item = asObject(value);
      if (!item || item.request_id !== upstreamId || typeof item.id !== 'string' || !REQUEST_ID.test(item.id)) {
        throw new Error('dot_invalid_response');
      }
      if ((item.kind === 'progress' || item.kind === 'reply') && typeof item.text === 'string') {
        messages.push({ id: item.id, kind: item.kind, text: item.text.slice(0, MAX_REPLY_LENGTH) });
      }
    }
    if (messages.some(item => item.kind === 'reply')) return { state: 'completed', messages };
    if (status.reply_status === 'replied') {
      if (typeof status.reply !== 'string') throw new Error('dot_invalid_response');
      messages.push({ id: 'final', kind: 'reply', text: status.reply.slice(0, MAX_REPLY_LENGTH) });
      return { state: 'completed', messages };
    }
    if (status.reply_status === 'expired') throw new Error('dot_reply_expired');
    if (status.reply_status === 'cancelled' || status.delivery_status === 'cancelled') {
      return { state: 'cancelled', messages };
    }
    if (status.delivery_status === 'failed') throw new Error('dot_delivery_failed');
    if (status.reply_status !== 'pending') throw new Error('dot_invalid_response');
    return { state: 'pending', messages };
  }

  async waitForReply(caller: string, text: string, attempt: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const { requestId } = await this.send(caller, text, attempt, signal);
    for (;;) {
      signal.throwIfAborted();
      const result = await this.read(caller, requestId, signal);
      if (result.state === 'completed') {
        const reply = result.messages.find(message => message.kind === 'reply')?.text.trim();
        if (!reply) throw new Error('dot_empty_reply');
        return reply;
      }
      if (result.state === 'cancelled') throw new Error('dot_request_cancelled');
      await delay(2500, undefined, { signal });
    }
  }

  private sign(purpose: string, deviceId: string, value: string) {
    return createHmac('sha256', this.apiKey)
      .update(JSON.stringify(['codex-anywhere-dot-v1', this.base.href, this.channel, purpose, deviceId, value]))
      .digest('base64url');
  }

  private unwrap(deviceId: string, value: unknown) {
    if (typeof value !== 'string' || value.length > 172) throw new Error('dot_request_not_found');
    const [id, signature, extra] = value.split('.');
    if (extra !== undefined || !REQUEST_ID.test(id) || !signature || !/^[A-Za-z0-9_-]{43}$/.test(signature)) {
      throw new Error('dot_request_not_found');
    }
    const expected = this.sign('read', deviceId, id);
    if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) throw new Error('dot_request_not_found');
    return id;
  }

  private async request(path: string, payload?: Record<string, string>, signal?: AbortSignal) {
    let response: Response;
    try {
      response = await this.fetcher(new URL(path, this.base), {
        method: payload ? 'POST' : 'GET',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          Accept: 'application/json',
          ...(payload ? { 'Content-Type': 'application/json' } : {}),
        },
        body: payload ? JSON.stringify(payload) : undefined,
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new Error('dot_unreachable');
    }
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel().catch(() => {});
      throw new Error('dot_not_authorized');
    }
    let value: Record<string, unknown> | null = null;
    try { value = asObject(await readBoundedJson(response)); }
    catch { throw new Error(response.ok ? 'dot_invalid_response' : 'dot_bridge_error'); }
    if (!response.ok) {
      const code = typeof value?.code === 'string' ? BRIDGE_ERRORS.get(value.code) : undefined;
      throw new Error(code || 'dot_bridge_error');
    }
    if (!value) throw new Error('dot_invalid_response');
    return value;
  }
}

export function loadDotBridge(environment: NodeJS.ProcessEnv = process.env) {
  const address = environment.DOTS_BRIDGE_URL?.trim();
  const key = environment.DOTS_BRIDGE_API_KEY?.trim();
  const channel = environment.DOTS_BRIDGE_CHANNEL?.trim() || 'default';
  if (!address && !key) return undefined;
  let base: URL;
  try { base = new URL(address || ''); }
  catch { throw new Error('dot_configuration_invalid'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
  if ((base.protocol !== 'https:' && !(base.protocol === 'http:' && local))
      || base.username || base.password || base.search || base.hash
      || !key || !/^[!-~]+$/.test(key) || !CHANNEL.test(channel)) {
    throw new Error('dot_configuration_invalid');
  }
  if (!base.pathname.endsWith('/')) base.pathname += '/';
  return new DotBridge(base, key, channel);
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

async function readBoundedJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error('dot_response_too_large');
      }
      chunks.push(chunk.value);
    }
    return JSON.parse(Buffer.concat(chunks, size).toString('utf8')) as unknown;
  } finally { reader.releaseLock(); }
}
