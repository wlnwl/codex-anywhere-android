import assert from 'node:assert/strict';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { runBotArkAgent } from '../src/connector/botark.js';

const botId = 'desk-bot';
const accountId = 'account';
const requestId = 'request-1';
const receipt = '[AI-Anywhere:' + requestId + ']';
const answer = 'Result\n\n```ts\nconst n = 1;\n```';
type Msg = { id: string; botId: string; accountId: string; role: string; text: string; delivery?: string };

async function fixture(t: { after(cb: () => void): void }, respond: (req: IncomingMessage, body: Record<string, string>) => object) {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    assert.equal(req.headers.authorization, 'Bearer fixture-token');
    const reply = respond(req, JSON.parse(Buffer.concat(chunks).toString() || '{}'));
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { baseUrl: 'http://127.0.0.1:' + (server.address() as AddressInfo).port, deviceToken: 'fixture-token',
    botId, accountId, requestId, text: 'please send code', signal: AbortSignal.timeout(10_000) };
}

for (const platform of ['meta-muse', 'dot'] as const) {
  test('BotArk ' + platform + ' correlates a delivered reply and ignores partial or unrelated messages', async t => {
    let prompt: string | undefined;
    let posts = 0;
    let readsAfterPost = 0;
    const options = await fixture(t, (req, body) => {
      if (req.method === 'POST') {
        assert.equal(req.url, '/api/mobile/v1/bots/' + botId + '/send');
        assert.equal(body.clientMessageId, requestId);
        prompt = body.text;
        posts++;
        return { ok: true, messageId: requestId };
      }
      assert.equal(req.url, '/api/mobile/v1/snapshot');
      const old = { botId, accountId, role: 'bot', id: 'old', text: 'earlier' };
      const messages: Msg[] = [old];
      if (prompt) {
        readsAfterPost++;
        messages.push({ botId, accountId, role: 'user', id: requestId, text: prompt, delivery: readsAfterPost > 1 ? 'sent' : 'accepted' },
          { ...old, accountId: 'other', text: 'wrong\n' + receipt },
          { ...old, id: 'proactive', text: 'unrelated message' },
          { ...old, id: 'response', text: (readsAfterPost > 1 ? answer : 'partial') + '\n' + receipt });
      }
      return { ok: true, snapshot: { bots: [{ id: botId, platformId: platform, activeAccountId: accountId }],
        accounts: { [accountId]: { id: accountId, platformId: platform, status: 'online' } }, messages: { [botId]: messages } } };
    });
    const first = runBotArkAgent({ ...options, platform });
    await assert.rejects(runBotArkAgent({ ...options, platform, requestId: 'parallel' }), /botark_account_busy/);
    assert.equal(await first, answer);
    assert.equal(await runBotArkAgent({ ...options, platform }), answer);
    assert.equal(posts, 1);
    assert.ok(prompt?.endsWith(receipt));
  });
}

test('BotArk stops when the desktop switches accounts or another user starts a turn', async t => {
  let sent: Msg | undefined;
  let switched = true;
  const platform = 'dot';
  const options = await fixture(t, (req, body) => {
    if (req.method === 'POST') {
      sent = { id: body.clientMessageId, text: body.text, botId, accountId, role: 'user', delivery: 'sent' };
      return { ok: true, messageId: sent.id };
    }
    const thread = sent ? [sent, { ...sent, id: 'external-turn', text: 'different user' },
      { ...sent, role: 'bot', id: 'unrelated', text: 'wrong\n' + receipt }] : [];
    return { ok: true, snapshot: { bots: [{ id: botId, platformId: platform, activeAccountId: switched ? 'other' : accountId }],
      accounts: { [accountId]: { id: accountId, platformId: platform, status: 'online' } }, messages: { [botId]: thread } } };
  });
  await assert.rejects(runBotArkAgent({ ...options, platform }), /botark_binding_changed/);
  assert.equal(sent, undefined);
  switched = false;
  await assert.rejects(runBotArkAgent({ ...options, platform }), /botark_turn_interleaved/);
});
