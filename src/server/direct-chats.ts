import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DIRECT_TEXT_LIMIT, type DirectHistory, type DirectTurn } from '../shared/direct-chat.js';
import { MAX_FRAME_BYTES } from '../shared/protocol.js';

type Send = (channelId: string, text: string, requestId: string, signal: AbortSignal) => Promise<string>;
type Dialog = Map<string, DirectTurn>;
const pageBytes = MAX_FRAME_BYTES - 4096;

/** Per-account receipts are durable before the upstream call starts. An interrupted send is never replayed. */
export class DirectChats {
  private readonly dialogs = new Map<string, Dialog>();
  private readonly unsaved = new WeakMap<Dialog, DirectTurn[]>();
  private readonly active = new Map<string, Promise<void>>();
  private readonly shutdown = new AbortController();

  constructor(
    private readonly directory: string | null,
    private readonly run: Send,
    private readonly changed: (accountId: string, channelId: string) => void,
    private readonly released: () => void
  ) {}

  busy(channelId: string) {
    return this.active.has(channelId);
  }

  private open(accountId: string, channelId: string) {
    const key = createHash('sha256')
      .update(JSON.stringify([accountId, channelId]))
      .digest('hex');
    const dir = this.directory && join(this.directory, key);
    let turns = this.dialogs.get(key);
    if (!turns) {
      turns = new Map();
      try {
        if (dir && existsSync(dir)) {
          for (const name of readdirSync(dir).filter((n) => n.endsWith('.json'))) {
            const turn: DirectTurn = JSON.parse(readFileSync(join(dir, name), 'utf8'));
            if (turn.status === 'pending') {
              this.save(dir, turns, {
                ...turn,
                updatedAt: Date.now(),
                status: 'failed',
                error: 'direct_delivery_unknown'
              });
            } else turns.set(turn.clientMessageId, turn);
          }
        }
      } catch {
        throw new Error('direct_history_unavailable');
      }
      this.dialogs.set(key, turns);
    }
    const unsaved = this.unsaved.get(turns);
    if (unsaved) {
      for (const turn of unsaved) this.save(dir, turns, turn);
      this.unsaved.delete(turns);
    }
    return { dir, turns };
  }

  private save(dir: string | null, turns: Dialog, turn: DirectTurn) {
    if (dir) {
      const path = join(dir, createHash('sha256').update(turn.clientMessageId).digest('hex') + '.json');
      try {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        writeFileSync(path + '.tmp', JSON.stringify(turn), { mode: 0o600 });
        renameSync(path + '.tmp', path);
      } catch {
        throw new Error('direct_history_unavailable');
      }
    }
    turns.set(turn.clientMessageId, turn);
  }

  history(accountId: string, channelId: string, before: unknown): DirectHistory {
    const rows = [...this.open(accountId, channelId).turns.values()].sort(
      (a, b) => a.createdAt - b.createdAt || a.clientMessageId.localeCompare(b.clientMessageId)
    );
    const end = before === undefined ? rows.length : rows.findIndex((t) => t.clientMessageId === before);
    if (end < 0) throw new Error('direct_history_cursor_invalid');
    let start = end,
      bytes = 0;
    while (start > 0 && end - start < 40) {
      const additional = Buffer.byteLength(JSON.stringify(rows[start - 1])) + 1;
      if (bytes + additional > pageBytes) break;
      bytes += additional;
      start--;
    }
    return { turns: rows.slice(start, end), hasMore: start > 0 };
  }

  send(accountId: string, channelId: string, clientMessageId: unknown, text: unknown, occupied: boolean, timeoutMs = 8 * 60_000) {
    if (typeof clientMessageId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(clientMessageId))
      throw new Error('direct_message_id_invalid');
    if (typeof text !== 'string' || !text.trim() || text.length > DIRECT_TEXT_LIMIT)
      throw new Error('direct_message_invalid');
    const { dir, turns } = this.open(accountId, channelId);
    const previous = turns.get(clientMessageId);
    if (previous) {
      if (previous.text !== text) throw new Error('direct_message_id_conflict');
      return previous;
    }
    if (this.shutdown.signal.aborted) throw new Error('direct_service_closing');
    const now = Date.now();
    const turn: DirectTurn = { clientMessageId, text, createdAt: now, updatedAt: now, status: 'pending' };
    if (occupied || this.busy(channelId)) Object.assign(turn, { status: 'failed', error: 'botark_native_busy' });
    this.save(dir, turns, turn);
    this.changed(accountId, channelId);
    if (turn.status === 'failed') return turn;

    const signal = AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(timeoutMs)]);
    const finish = async () => {
      let result: DirectTurn;
      try {
        const reply = await this.run(channelId, text, randomUUID(), signal);
        if (typeof reply !== 'string' || !reply.trim()) throw new Error('direct_reply_empty');
        result = { ...turn, status: 'completed', reply, updatedAt: Date.now() };
        if (Buffer.byteLength(JSON.stringify(result)) + 1 > pageBytes) throw new Error('direct_reply_too_large');
      } catch (error) {
        const message = error instanceof Error ? error.message : '';
        let code = /^(?:botark|agent|direct)_[a-z0-9_]{1,96}$/.test(message) ? message : 'direct_send_failed';
        if (signal.aborted && code !== 'botark_dot_reply_timeout' && code !== 'botark_reply_timeout' && code !== 'botark_native_turn_aborted') {
          code = 'direct_delivery_unknown';
        }
        result = { ...turn, status: 'failed', error: code, updatedAt: Date.now() };
      }
      try {
        this.save(dir, turns, result);
      } catch {
        // Preserve the real reply for the next history read when storage is writable again.
        this.unsaved.set(turns, [...(this.unsaved.get(turns) ?? []), result]);
        console.error('Could not persist a direct message receipt. Check the relay state directory.');
      }
      this.changed(accountId, channelId);
    };
    this.active.set(
      channelId,
      Promise.resolve()
        .then(finish)
        .finally(() => {
          this.active.delete(channelId);
          this.released();
        })
    );
    return turn;
  }

  async close() {
    this.shutdown.abort();
    await Promise.all(this.active.values());
  }
}
