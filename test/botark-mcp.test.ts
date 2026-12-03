import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createBotArkMcpServer } from '../src/botark-mcp/index.js';

test('BotArk MCP lists local accounts and routes each tool to the selected assistant without changing accounts', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'botark-mcp-'));
  const keyFile = join(folder, 'host.token');
  const key = 'test-only'.repeat(6);
  await writeFile(keyFile, key);
  const settings = { BRIDGE_BOTARK_WINDOWS_NATIVE_URL: 'http://127.0.0.1:19473', BRIDGE_BOTARK_WINDOWS_NATIVE_TOKEN_FILE: keyFile };
  const original = Object.fromEntries(Object.keys(settings).map(k => [k, process.env[k]]));
  Object.assign(process.env, settings);
  t.after(async () => {
    for (const [k, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[k]; else process.env[k] = value;
    }
    await rm(folder, { recursive: true, force: true });
  });
  const rows = ['meta-muse', 'dot', 'dot', 'cue'].map((platform, i) => ({
    platform, botId: 'bot' + i, accountId: 'account' + i, name: platform + i, accountName: 'Local ' + i, status: 'online', sessionId: 'private-chat',
  }));
  const received: { botId: string; accountId: string; requestId: string; text: string; platform: string }[] = [];
  const server = createBotArkMcpServer(async (input, init) => {
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + key);
    if (String(input).endsWith('/v1/assistants')) return Response.json({ ready: true, bots: rows });
    assert.equal(String(input), 'http://127.0.0.1:19473/v1/turns');
    const turn = JSON.parse(String(init?.body));
    received.push(turn);
    const match = rows.find(r => r.botId === turn.botId && r.accountId === turn.accountId && r.platform === turn.platform);
    return match ? Response.json({ text: 'Reply from ' + match.name }) : Response.json({ error: 'botark_native_account_changed' }, { status: 409 });
  });
  const client = new Client({ name: 'botark-test', version: '1' });
  const [left, right] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(left), client.connect(right)]);
  t.after(async () => { await client.close(); await server.close(); });
  assert.deepEqual((await client.listTools()).tools.map(tool => tool.name).sort(), ['ask_cue', 'ask_dot', 'ask_muse', 'list_assistants']);
  const catalog = await client.callTool({ name: 'list_assistants', arguments: {} });
  assert.ok(!catalog.isError);
  assert.equal(JSON.parse((catalog.content as { text: string }[])[0].text).length, 4);
  assert.doesNotMatch(JSON.stringify(catalog), /private-chat|test-only/);
  assert.equal(received.length, 0);
  for (const [index, name] of [[0, 'ask_muse'], [2, 'ask_dot'], [3, 'ask_cue']] as const) {
    const { botId, accountId, platform } = rows[index];
    const answer = await client.callTool({ name, arguments: { botId, accountId, text: 'hello' } });
    assert.ok(!answer.isError);
    assert.equal(received.at(-1)?.platform, platform);
    assert.equal((answer.content as { text: string }[])[0].text, 'Reply from ' + rows[index].name);
  }
  assert.equal(new Set(received.map(t => t.requestId)).size, 3);
  const stale = await client.callTool({ name: 'ask_dot', arguments: { botId: 'bot2', accountId: 'account1', text: 'hello' } });
  assert.equal(stale.isError, true);
  assert.match(JSON.stringify(stale.content), /botark_native_account_changed/);
});
