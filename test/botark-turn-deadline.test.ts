import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type RequestListener } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { json } from 'node:stream/consumers';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { AgentChannels, type AgentChannel } from '../src/server/agent-channels.js';
import { ApiTaskRunner } from '../src/server/api-task-runner.js';
import { botArkTurnTimeout } from '../src/server/botark-native.js';
import { CollaborationBoard } from '../src/server/collaboration-board.js';
import { DirectChats } from '../src/server/direct-chats.js';
import { botArkReplyError } from '../web/src/botark-reply-error.js';

async function nativeFixture(t: TestContext, handle: RequestListener) {
  const directory = await mkdtemp(join(tmpdir(), 'dot-deadline-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const token = 'isolated-native-turn-test-credential';
  const tokenFile = join(directory, 'token');
  await writeFile(tokenFile, token);
  const server = createServer(handle);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise<void>(resolve => server.close(() => resolve()));
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  for (const [key, value] of Object.entries({
    BRIDGE_BOTARK_NATIVE_URL: 'http://127.0.0.1:' + address.port,
    BRIDGE_BOTARK_NATIVE_TOKEN_FILE: tokenFile,
  })) {
    const old = process.env[key];
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
    process.env[key] = value;
  }
  const channels = new AgentChannels(null);
  const dot = channels.importBotArk('cloud', {
    id: 'fixture-bot', accountId: 'fixture-account', platform: 'dot', name: 'Dot', accountName: 'Fixture', status: 'online',
  });
  return { channels, dot, directory, token };
}

test('native Dot accepts delayed response headers, preserving the request and the upstream protocol error', async t => {
  const requests: { method?: string; url?: string; authorization?: string; body: unknown }[] = [];
  t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected global fetch for a long-running native POST'); });
  const { channels, dot, token } = await nativeFixture(t, async (req, res) => {
    requests.push({ method: req.method, url: req.url, authorization: req.headers.authorization, body: await json(req) });
    await delay(30);
    if (requests.length === 1) res.end(JSON.stringify({ text: 'fixture reply' }));
    else {
      res.writeHead(409);
      res.end(JSON.stringify({ error: 'botark_native_login_required' }));
    }
  });
  const signal = AbortSignal.timeout(5000);
  assert.equal(await channels.runDirect(dot.id, 'first', 'first-id', signal), 'fixture reply');
  await assert.rejects(channels.runDirect(dot.id, 'second', 'second-id', signal), { message: 'botark_native_login_required' });
  assert.deepEqual(requests, ['first', 'second'].map(text => ({
    method: 'POST', url: '/v1/turns', authorization: 'Bearer ' + token,
    body: { botId: dot.model, accountId: 'fixture-account', platform: 'dot', text, requestId: text + '-id' },
  })));
});

for (const failure of ['deadline', 'shutdown'] as const) {
  test('direct native Dot ' + failure + ' closes the pending request and keeps the failed receipt across duplicate sends and reload', { timeout: 5000 }, async t => {
    let requests = 0;
    let received!: () => void, disconnected!: () => void, released!: () => void;
    const accepted = new Promise<void>(resolve => { received = resolve; });
    const closed = new Promise<void>(resolve => { disconnected = resolve; });
    const finished = new Promise<void>(resolve => { released = resolve; });
    const { channels, dot, directory } = await nativeFixture(t, (req, res) => {
      requests++;
      res.once('close', disconnected);
      req.resume();
      req.once('end', received);
    });
    const timeout = new AbortController();
    const nativeTimeout = AbortSignal.timeout.bind(AbortSignal);
    const timer = t.mock.method(AbortSignal, 'timeout', () => timeout.signal);
    const open = () => new DirectChats(directory, channels.runDirect.bind(channels), () => {}, released);
    const store = open();
    t.after(() => store.close());
    const send = (chats: DirectChats) => chats.send('member', dot.id, 'stable-id', 'test', false, botArkTurnTimeout(dot, 480_000));
    assert.equal(send(store).status, 'pending');
    await accepted;
    assert.equal(send(store).status, 'pending');
    if (failure === 'deadline') {
      const expiry = nativeTimeout(1);
      expiry.addEventListener('abort', () => timeout.abort(expiry.reason), { once: true });
    } else await store.close();
    await Promise.all([closed, finished]);
    const expectedError = failure === 'deadline' ? 'botark_dot_reply_timeout' : 'botark_native_turn_aborted';
    const receipt = send(store);
    assert.equal(receipt.status, 'failed');
    assert.equal(receipt.error, expectedError);
    assert.deepEqual(send(open()), receipt);
    assert.deepEqual(timer.mock.calls.map(c => c.arguments), [[510_000]]);
    assert.equal(requests, 1);
  });
}

test('the task runner gives only native Dot 510 seconds and other channels retain their original deadlines', async t => {
  const kinds: Pick<AgentChannel, 'provider' | 'botArkMode'>[] = [
    { provider: 'botark-dot', botArkMode: 'cloud' }, { provider: 'botark-dot', botArkMode: 'desktop' },
    { provider: 'botark-muse', botArkMode: 'cloud' }, { provider: 'deepseek' },
  ];
  const rows = kinds.map((kind, i) => ({ ...kind, id: 'api:fixture-' + i, enabled: true, name: 'channel', model: 'fixture', baseUrl: '' }));
  const channels = new AgentChannels(null);
  t.mock.method(channels, 'list', () => rows);
  t.mock.method(channels, 'run', async () => 'fixture reply');
  const timer = t.mock.method(AbortSignal, 'timeout');
  const board = new CollaborationBoard(null, () => []);
  const identity = (id: string) => id;
  const projectId = board.edit('collab.createProject', { name: 'Fixture' }, identity).project.id;
  for (const channel of rows) {
    board.edit('collab.configureMember', { projectId, deviceId: channel.id, enabled: true }, identity);
    board.edit('collab.addTask', { projectId, title: channel.id, targetDeviceId: channel.id }, identity);
  }
  const runner = new ApiTaskRunner(board, channels, () => {});
  runner.wake();
  await runner.close();
  assert.deepEqual(timer.mock.calls.map(c => c.arguments), [[510_000], [300_000], [300_000], [300_000]]);
  assert.deepEqual(board.list().projects[0].tasks.map(task => task.result), rows.map(() => 'fixture reply'));
  assert.deepEqual(rows.map(channel => botArkTurnTimeout(channel, 480_000)), [510_000, 480_000, 480_000, 480_000]);
  assert.equal(botArkTurnTimeout({ provider: 'botark-cue', botArkMode: 'cloud' }, 300_000), 300_000);
  assert.equal(botArkTurnTimeout({ provider: 'dot' }, 300_000), 300_000);
});

test('non-dot native assistant timeouts map to botark_reply_timeout instead of raw DOMException message', async t => {
  const { channels } = await nativeFixture(t, () => {});
  const muse = channels.importBotArk('cloud', {
    id: 'muse-bot', accountId: 'muse-account', platform: 'meta-muse', name: 'Muse', accountName: 'Muse', status: 'online',
  });
  await assert.rejects(channels.runDirect(muse.id, 'hi', 'muse-req', AbortSignal.timeout(5)), { message: 'botark_reply_timeout' });
  assert.match(botArkReplyError('This operation was aborted') ?? '', /服务重启|连接中断/);
  assert.match(botArkReplyError('botark_native_turn_aborted') ?? '', /服务重启|连接中断/);
});
