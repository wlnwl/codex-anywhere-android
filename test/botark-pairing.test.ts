import assert from 'node:assert/strict';
import test from 'node:test';
import { AgentChannels } from '../src/server/agent-channels.js';
import { pairBotArk } from '../src/server/botark-pairing.js';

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
