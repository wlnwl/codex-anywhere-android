import assert from 'node:assert/strict';
import test from 'node:test';
import { AgentChannels } from '../src/server/agent-channels.js';
import type { CollabAssignment } from '../src/shared/collaboration.js';

const assignment: CollabAssignment = {
  workspace: '', claimId: 'claim', projectId: 'demo', projectName: 'Demo', context: '',
  task: { id: 'task', title: 'Review', instructions: 'Check the change', expectedOutput: 'Report', fileIds: [],
    deviceId: 'api:fixture', targetDeviceId: null, status: 'running', result: '', createdAt: 0, updatedAt: 0 },
  files: [], previousResults: [],
};

test('AMD Responses requests and output distinguish assistant text from reasoning and tool calls', async () => {
  const store = new AgentChannels(null, { fetch: async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, 'amd-model');
    assert.match(body.instructions, /API collaborator/);
    assert.equal(JSON.parse(body.input).instructions, 'Check the change');
    assert.equal(body.store, false);
    assert.equal(body.max_output_tokens, 4096);
    assert.ok(!('messages' in body));
    return Response.json({ status: 'completed', output: [
      { type: 'reasoning', summary: [{ type: 'summary_text', text: 'private' }] },
      { type: 'function_call', arguments: 'private' },
      { type: 'message', role: 'user', content: [{ type: 'output_text', text: 'echo' }] },
      { type: 'message', role: 'assistant', content: [
        { type: 'output_text', text: 'First' }, { type: 'refusal', refusal: 'other' }, { type: 'output_text', text: 'Second' },
      ] },
    ] });
  } });
  const { id } = store.save({ provider: 'amd', model: 'amd-model', name: 'AMD', apiKey: 'fixture' });
  assert.equal(await store.run(id, assignment), 'First\nSecond');
});

test('LongCat disables thinking only for the small test call', async () => {
  const bodies: Record<string, unknown>[] = [];
  const store = new AgentChannels(null, { fetch: async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'OK' } }] });
  } });
  const { id } = store.save({ provider: 'longcat', model: 'LongCat-2.0', name: 'LongCat', apiKey: 'fixture' });
  assert.deepEqual(await store.test(id), { ok: true });
  assert.equal(await store.run(id, assignment), 'OK');
  assert.deepEqual(bodies[0].thinking, { type: 'disabled' });
  assert.equal(bodies[0].max_tokens, 128);
  assert.ok(!('thinking' in bodies[1]));
});

test('a connection test requires a completed assistant reply with visible text', async () => {
  const cases = [
    ['amd', { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }, 'agent_api_output_limit'],
    ['amd', { status: 'failed' }, 'agent_api_incomplete_response'],
    ['amd', { status: 'completed', output: [{ type: 'reasoning', summary: [{ text: 'hidden' }] }] }, 'agent_api_empty_response'],
    ['longcat', { choices: [{ finish_reason: 'length', message: { reasoning_content: 'hidden' } }] }, 'agent_api_output_limit'],
    ['longcat', { choices: [{ finish_reason: 'stop', message: { role: 'user', content: 'echo' } }] }, 'agent_api_empty_response'],
    ['longcat', { choices: [{ finish_reason: 'stop', message: { content: ' ', reasoning_content: 'hidden' } }] }, 'agent_api_empty_response'],
    ['anthropic', { stop_reason: 'max_tokens', content: [{ type: 'thinking', thinking: 'hidden' }] }, 'agent_api_output_limit'],
  ] as const;
  for (const [provider, result, message] of cases) {
    const store = new AgentChannels(null, { fetch: async () => Response.json(result) });
    const { id } = store.save({ provider, model: 'fixture', name: 'Fixture', apiKey: 'fixture' });
    await assert.rejects(store.test(id), { message });
  }
});
