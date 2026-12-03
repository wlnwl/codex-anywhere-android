import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import { AgentChannels } from '../src/server/agent-channels.js';
import { pairBotArk, refreshBotArk } from '../src/server/botark-pairing.js';

const fingerprint = 'A56DBE12';
const deviceToken = 'fixture-secret-for-paired-device';
function desktop(pingFingerprint: string, calls: string[]) {
  const fetcher: typeof fetch = async (url, options) => {
    const path = new URL(String(url)).pathname;
    calls.push(path);
    assert.equal(options?.redirect, 'error');
    if (path.endsWith('/ping')) return Response.json({ ok: true, app: 'botark', fp: pingFingerprint });
    assert.ok(path.endsWith('/pair'));
    const account = { id: 'account', platformId: 'meta-muse', displayName: 'Team Muse', status: 'online' };
    const bot = { id: 'assistant', platformId: 'meta-muse', activeAccountId: 'account', name: 'Muse' };
    return Response.json({ ok: true, fp: fingerprint, deviceToken, directCredentialsEnc: 'private-credential-bundle',
      snapshot: { bots: [bot, { ...bot, id: 'private', platformId: 'hermes' }],
        accounts: { account }, messages: { assistant: ['unrelated chat history'] } } });
  };
  return fetcher;
}
test('desktop identity is checked before posting a pairing secret', async () => {
  const calls: string[] = [];
  await assert.rejects(pairBotArk('example-pair-token', fingerprint, desktop('ABABABAB', calls)), /desktop_mismatch/);
  assert.deepEqual(calls, ['/api/mobile/v1/ping']);
});
test('pairing projects only eligible assistants, keeps secrets private and reimports the same account in place', async () => {
  const pairing = await pairBotArk('example-pair-token', fingerprint, desktop(fingerprint, []));
  assert.deepEqual(pairing.bots, [{ id: 'assistant', name: 'Muse', accountId: 'account', platform: 'meta-muse',
    accountName: 'Team Muse', status: 'online' }]);
  const store = new AgentChannels(null);
  const channel = store.importBotArk(pairing, pairing.bots[0]);
  const again = store.importBotArk({ ...pairing, deviceToken: 'replacement-test-token' }, pairing.bots[0]);
  assert.equal(channel.id, again.id);
  assert.throws(() => store.importBotArk(pairing, pairing.bots[0], id => id === channel.id), /agent_channel_busy/);
  assert.equal(channel.provider, 'botark-muse');
  assert.equal(store.list().length, 1);
  assert.doesNotMatch(JSON.stringify(store.list()), /private-credential|fixture-secret|replacement-test-token|chat history/);
  assert.throws(() => store.save({ id: channel.id, provider: 'deepseek', model: 'other' }), /botark_pairing_required/);
  assert.throws(() => store.save({ name: 'wrong', provider: 'botark-dot' }), /botark_pairing_required/);
});

test('a paired desktop survives reconnects in the encrypted store and refresh accepts a live renderer snapshot', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'botark-linked-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, 'channels.json');
  const server = createServer((_req, res) => { res.end(JSON.stringify({ ok: true, snapshot: { bots: [] } })); });
  const ws = new WebSocketServer({ server });
  ws.on('connection', (socket, req) => {
    assert.equal(req.headers.authorization, 'Bearer ' + deviceToken);
    assert.equal(req.url, '/api/mobile/v1/ws');
    socket.send(JSON.stringify({ type: 'snapshot', snapshot: { accounts: { a: { id: 'a', platformId: 'dot' } },
      bots: [{ id: 'd', platformId: 'dot', activeAccountId: 'a' }] } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const old = process.env.BRIDGE_BOTARK_URL;
  const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  process.env.BRIDGE_BOTARK_URL = url;
  t.after(() => { ws.close(); server.closeAllConnections(); server.close();
    if (old === undefined) delete process.env.BRIDGE_BOTARK_URL; else process.env.BRIDGE_BOTARK_URL = old; });
  const store = new AgentChannels(file);
  store.save({ provider: 'deepseek', apiKey: 'fixture-key', name: 'DeepSeek', model: 'test' });
  store.saveDesktop({ baseUrl: url, deviceToken, bots: [], expires: 0 });
  assert.ok(!readFileSync(file, 'utf8').includes(deviceToken));
  const reloaded = new AgentChannels(file);
  assert.equal(reloaded.list().length, 1);
  const pairing = reloaded.pairedDesktop()!;
  assert.equal((await refreshBotArk(pairing))[0].platform, 'dot');
  assert.equal(reloaded.importBotArk(pairing, pairing.bots[0]).provider, 'botark-dot');
});
