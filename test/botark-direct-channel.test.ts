import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AgentChannels } from '../src/server/agent-channels.js';

test('direct chat sends the original text to the exact BotArk node, assistant and account', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'botark-direct-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const tokenFile = join(directory, 'fixture-token');
  writeFileSync(tokenFile, 'isolated-test-token-for-the-native-transport');
  const urls = { windows: 'http://127.0.0.1:19871', cloud: 'http://127.0.0.1:19872' };
  const fixtureEnv = {
    BRIDGE_BOTARK_WINDOWS_NATIVE_URL: urls.windows,
    BRIDGE_BOTARK_WINDOWS_NATIVE_TOKEN_FILE: tokenFile,
    BRIDGE_BOTARK_NATIVE_URL: urls.cloud,
    BRIDGE_BOTARK_NATIVE_TOKEN_FILE: tokenFile,
  };
  for (const [key, value] of Object.entries(fixtureEnv)) {
    const old = process.env[key];
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
    process.env[key] = value;
  }
  const sent: { url: string; body: unknown }[] = [];
  const channels = new AgentChannels(null, { fetch: async (url, init) => {
    sent.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    return Response.json({ text: 'fixture reply' });
  } });
  const assistants = [
    { node: 'windows', platform: 'dot', accountId: 'dot-1' },
    { node: 'windows', platform: 'dot', accountId: 'dot-2' },
    { node: 'cloud', platform: 'dot', accountId: 'dot-1' },
    { node: 'windows', platform: 'meta-muse', accountId: 'muse' },
    { node: 'windows', platform: 'cue', accountId: 'cue' },
  ] as const;
  const text = '  你好\n\n  code()\n';
  const signal = new AbortController().signal;
  for (const [index, { node, platform, accountId }] of assistants.entries()) {
    const channel = channels.importBotArk(node, { id: platform, name: platform, platform, accountId,
      accountName: accountId, status: 'online' });
    const requestId = 'direct-test-' + index;
    assert.equal(await channels.runDirect(channel.id, text, requestId, signal), 'fixture reply');
    assert.deepEqual(sent[index], { url: urls[node] + '/v1/turns',
      body: { botId: platform, accountId, platform, text, requestId } });
  }
  const generic = channels.save({ provider: 'deepseek', name: 'Example', model: 'fixture', apiKey: 'fixture-key' });
  await assert.rejects(channels.runDirect(generic.id, text, 'wrong', signal), /agent_channel_not_found/);
  await assert.rejects(channels.runDirect('missing', text, 'wrong', signal), /agent_channel_not_found/);
  assert.equal(sent.length, assistants.length);
});
