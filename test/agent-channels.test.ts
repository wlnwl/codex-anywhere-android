import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AgentChannels, type AgentProvider } from '../src/server/agent-channels.js';
import type { CollabAssignment } from '../src/shared/collaboration.js';

const secret = 'private-test-value';
const input = { provider: 'anthropic', model: 'fixture-model', name: 'Reviewer', apiKey: secret };
const assignment: CollabAssignment = {
  workspace: '/host/private/project', claimId: 'private-claim', projectId: 'project', projectName: 'Demo', context: 'Project goal',
  task: { id: 'task', title: 'Review widget', instructions: 'Check widget.ts', expectedOutput: 'Report', fileIds: ['f'],
    deviceId: 'api:test', targetDeviceId: null, status: 'running', result: '', createdAt: 0, updatedAt: 0 },
  files: [{ id: 'f', name: 'widget.ts', text: 'export const color = 42;' }], previousResults: ['Style handoff'],
};

test('channel store encrypts credentials, survives reload and keeps public projections secret-free', t => {
  const root = mkdtempSync(join(tmpdir(), 'agent-channels-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'channels.json');
  const store = new AgentChannels(file);
  const channel = store.save({...input, baseUrl: ''});
  assert.equal(channel.baseUrl, 'https://api.anthropic.com/v1');
  assert.match(channel.id, /^api:[0-9a-f-]{36}$/);
  assert.ok(!('apiKey' in channel));
  assert.deepEqual(store.get(channel.id), channel);
  assert.ok(!readFileSync(file, 'utf8').includes(secret));
  assert.ok(!JSON.stringify(store.list()).includes(secret));
  assert.equal(readFileSync(file + '.key').length, 32);
  if (process.platform !== 'win32') for (const path of [file, file + '.key']) assert.equal(statSync(path).mode & 0o777, 0o600);
  const loaded = new AgentChannels(file);
  assert.deepEqual(loaded.list(), [channel]);
  assert.equal(loaded.save({ id: channel.id, name: 'Updated', apiKey: '' }).name, 'Updated');
  loaded.remove(channel.id);
  assert.deepEqual(new AgentChannels(file).list(), []);
  writeFileSync(file + '.key', Buffer.alloc(32));
  assert.throws(() => new AgentChannels(file), /store_unreadable/);
});

test('operator controls allowed HTTPS origins and changing the credential target requires a new key', async () => {
  const origin = 'https://models.example.org:441';
  const store = new AgentChannels(null, { allowedOrigins: [origin] });
  const x = store.save(input);
  for (const provider of ['toString', '__proto__', 'unknown', 42]) {
    assert.throws(() => store.save({ ...input, provider }), /invalid_agent_provider/);
  }
  for (const baseUrl of ['http://models.example.org', 'https://api.anthropic.com.evil.example', origin + '.evil', 'https://user@api.anthropic.com', 'https://api.anthropic.com/?x=1']) {
    assert.throws(() => store.save({ ...input, baseUrl }), /base_url|origin_not_allowed/);
  }
  assert.throws(() => store.save({ id: x.id, baseUrl: origin }), /key_required/);
  assert.throws(() => store.save({ id: x.id, provider: 'deepseek' }), /key_required/);
  const changed = store.save({ id: x.id, provider: 'openai-compatible', baseUrl: origin + '/v2/', apiKey: 'second-key', enabled: false });
  assert.equal(changed.baseUrl, origin + '/v2');
  await assert.rejects(store.run(changed.id, assignment), /channel_disabled/);
});

test('each provider uses its official authenticated endpoint and sends only selected project data', async () => {
  const endpoint = {
    anthropic: 'https://api.anthropic.com/v1/messages', deepseek: 'https://api.deepseek.com/chat/completions',
    amd: 'https://developer.amd.com.cn/radeon/api/v1/responses', longcat: 'https://api.longcat.chat/openai/v1/chat/completions',
    gemini: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    qwen: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    'openai-compatible': 'https://api.openai.com/v1/chat/completions',
  } satisfies Record<AgentProvider, string>;
  for (const provider of Object.keys(endpoint) as AgentProvider[]) {
    let calls = 0;
    const store = new AgentChannels(null, { fetch: async (url, init) => {
      calls++;
      assert.equal(String(url), endpoint[provider]);
      const headers = new Headers(init?.headers);
      assert.equal(headers.get(provider === 'anthropic' ? 'x-api-key' : 'authorization'), provider === 'anthropic' ? secret : 'Bearer ' + secret);
      assert.equal(headers.get('anthropic-version'), provider === 'anthropic' ? '2023-06-01' : null);
      assert.equal(init?.redirect, 'manual');
      assert.equal(init?.method, 'POST');
      const body = JSON.parse(String(init?.body));
      assert.equal(body.model, input.model);
      const prompt = provider === 'amd' ? body.input : body.messages.at(-1).content;
      if (provider !== 'amd') assert.equal(body.messages.at(-1).role, 'user');
      if (calls === 2) {
        assert.match(prompt, /widget\.ts/);
        assert.match(prompt, /Style handoff/);
        assert.doesNotMatch(prompt, /private-claim|host\/private|private-test-value/);
      } else {
        assert.equal(prompt, 'Reply with OK.');
        if (provider === 'amd') assert.deepEqual(body, { model: input.model, input: prompt, max_output_tokens: 128, stream: false });
      }
      if (provider === 'amd') return Response.json({ status: 'completed', output: [
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Proposal' }] },
      ] });
      return Response.json(provider === 'anthropic'
        ? { content: [{ type: 'thinking', thinking: 'hidden' }, { type: 'text', text: 'Proposal' }], stop_reason: 'end_turn' }
        : { choices: [{ message: { content: 'Proposal', reasoning_content: 'hidden' }, finish_reason: 'stop' }] });
    } });
    const row = store.save({ ...input, provider });
    assert.equal(calls, 0);
    assert.deepEqual(await store.test(row.id), { ok: true });
    assert.equal(await store.run(row.id, assignment), 'Proposal');
    assert.equal(calls, 2);
  }
});

test('incomplete answers and oversized or erroneous provider responses never complete a task or expose error bodies', async () => {
  const results: Array<[Response, RegExp]> = [
    [new Response(secret, {status: 401}), /agent_api_http_401/],
    [new Response(null, {status: 307,headers:{location:'https://other.example'}}), /agent_api_http_307/],
    [new Response('a'.repeat(1024 * 1024 + 1)), /response_too_large/],
    [Response.json({content: [{type:'text',text:'partial'}],stop_reason:'max_tokens'}), /output_limit/],
    [Response.json({content: [{type:'text',text:'x'.repeat(33 * 1024)}]}), /output_limit/],
    [Response.json(null), /empty_response/],
    [new Response('invalid'), /invalid_response/],
  ];
  for (const [response, error] of results) {
    const store = new AgentChannels(null, { fetch: async () => response });
    const { id } = store.save(input);
    await assert.rejects(store.run(id, assignment), error);
  }
  const store = new AgentChannels(null, { fetch: async (_u, init) => { init?.signal?.throwIfAborted(); throw new Error(secret); } });
  const { id } = store.save(input);
  await assert.rejects(store.run(id, assignment), {message:'agent_api_unavailable'});
  await assert.rejects(store.run(id, assignment, AbortSignal.abort()), {message:'agent_api_cancelled'});
});


test('project search uses the real provider tool and preserves returned citation URLs for the room', async () => {
  const source = 'https://example.org/docs';
  for (const provider of ['anthropic', 'openai-compatible'] as const) {
    let requestSeen = false;
    const channels = new AgentChannels(null, { fetch: async (url, init) => {
      requestSeen = true;
      const body = JSON.parse(String(init?.body));
      assert.match(String(url), provider === 'anthropic' ? /api\.anthropic\.com\/v1\/messages$/ : /api\.openai\.com\/v1\/responses$/);
      assert.match(provider === 'anthropic' ? body.system[0].text : body.instructions, /shared project chat/);
      assert.equal(body.tools[0].type, provider === 'anthropic' ? 'web_search_20250305' : 'web_search');
      return Response.json(provider === 'anthropic'
        ? { content: [{ type: 'text', text: 'References', citations: [{ url: source }, { url: 'javascript:example' }] }], stop_reason: 'end_turn' }
        : { status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'References',
          annotations: [{ type: 'url_citation', url: source }] }] }] });
    } });
    const channel = channels.save({ ...input, provider });
    assert.equal(channel.webSearch, true);
    assert.equal(await channels.run(channel.id, { ...assignment, task: { ...assignment.task, webSearch: true, roomMessageId: 'room' } }),
      'References\n\n<' + source + '>');
    assert.equal(requestSeen, true);
  }
  const store = new AgentChannels(null, { allowedOrigins: ['https://example.org'], fetch: () => { throw Error('unexpected network call'); } });
  for (const [provider, baseUrl] of [['amd', undefined], ['openai-compatible', 'https://example.org/v1'], ['longcat', undefined]]) {
    const channel = store.save({ ...input, provider, baseUrl });
    assert.equal(!!channel.webSearch, false);
    await assert.rejects(store.run(channel.id, { ...assignment, task: { ...assignment.task, webSearch: true } }), /collab_web_search_unavailable/);
  }
});

test('Dot waits for the bridge reply and uses the selected event channel for both tests and assignments', async () => {
  const origin = 'https://bridge.example.test';
  const submissions: string[] = [];
  let subscribed = true;
  let pending: AbortController | undefined;
  const store = new AgentChannels(null, { allowedOrigins: [origin], fetch: async (url, init) => {
    assert.equal((init?.headers as Record<string,string>).Authorization, 'Bearer ' + secret);
    const endpoint = new URL(String(url));
    if (endpoint.pathname === '/bridge/api/messages') {
      const body = JSON.parse(String(init?.body));
      assert.equal(body.channel, 'design');
      submissions.push(body.text);
      return subscribed ? Response.json({ request_id: 'received' }, { status: 202 })
        : Response.json({ code: 'no_subscription' }, { status: 409 });
    }
    if (endpoint.pathname.endsWith('/responses')) return Response.json({ messages: [] });
    assert.equal(endpoint.pathname, '/bridge/api/messages/received');
    if (pending) {
      setTimeout(() => pending?.abort(), 0);
      return Response.json({ request_id: 'received', reply_status: 'pending' });
    }
    return Response.json({ request_id: 'received', reply_status: 'replied', reply: 'Finished' });
  } });
  const input = { provider: 'dot', name: 'Dot', model: 'design', baseUrl: origin + '/bridge', apiKey: secret };
  assert.throws(() => new AgentChannels(null).save(input), /agent_api_origin_not_allowed/);
  assert.throws(() => store.save({ ...input, model: 'bad channel' }), /invalid_dot_channel/);
  const local = 'http://127.0.0.1:8765';
  assert.throws(() => new AgentChannels(null).save({ ...input, baseUrl: local }), /agent_api_origin_not_allowed/);
  assert.equal(new AgentChannels(null, { allowedOrigins: [local] }).save({ ...input, baseUrl: local }).baseUrl, local);
  assert.throws(() => store.save({ ...input, baseUrl: 'http://bridge.example.test' }), /invalid_agent_base_url/);
  const row = store.save(input);
  assert.deepEqual(await store.test(row.id), { ok: true });
  assert.equal(await store.run(row.id, assignment), 'Finished');
  assert.match(submissions.at(-1)!, /widget.ts/);
  const room = { ...assignment, task: { ...assignment.task, roomMessageId: 'post', instructions: 'latest message' },
    previousResults: ['x'.repeat(14000), 'recent reply'] };
  assert.equal(await store.run(row.id, room), 'Finished');
  assert.ok(submissions.at(-1)!.length <= 8000);
  assert.match(submissions.at(-1)!, /recent reply.*latest message/s);
  pending = new AbortController();
  await assert.rejects(store.test(row.id, pending.signal), /dot_reply_timeout_or_cancelled/);
  pending = undefined;
  subscribed = false;
  await assert.rejects(store.test(row.id), /dot_no_subscription/);
  await assert.rejects(store.run(row.id, { ...assignment, task: { ...assignment.task, webSearch: true } }), /collab_web_search_unavailable/);
});
