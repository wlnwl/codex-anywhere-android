import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AgentChannels } from '../src/server/agent-channels.js';

const channel = { provider: 'deepseek', name: 'Test route', apiKey: 'fixture-key', model: 'alpha' };

test('a model selection survives reload and uses the original key when testing its own route', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-models-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'channels.json');
  const store = new AgentChannels(file);
  const models = ['alpha', 'beta'];
  const first = store.save({ ...channel, models });
  const second = store.save({ ...channel, models, apiKey: 'second-fixture-key' });
  assert.notEqual(first.id, second.id);
  assert.deepEqual(store.save({ id: first.id, model: 'beta' }), { ...first, model: 'beta' });

  const calls: unknown[] = [];
  const loaded = new AgentChannels(file, { fetch: async (_url, init) => {
    calls.push([JSON.parse(String(init?.body)).model, new Headers(init?.headers).get('authorization')]);
    return Response.json({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] });
  } });
  assert.deepEqual(loaded.list(), [{ ...first, model: 'beta' }, second]);
  assert.ok(loaded.list().every(row => !('apiKey' in row)));
  await loaded.test(first.id);
  await loaded.test(second.id);
  assert.deepEqual(calls, [['beta', 'Bearer fixture-key'], ['alpha', 'Bearer second-fixture-key']]);
});

test('model lists validate both imports and edits while single-model channels remain editable', () => {
  const store = new AgentChannels(null);
  const legacy = store.save(channel);
  assert.ok(!('models' in legacy));
  assert.equal(store.save({ id: legacy.id, model: 'manual' }).model, 'manual');
  const models = Array.from({ length: 100 }, (_, i) => 'model-' + i);
  const imported = store.save({ ...channel, model: models[0], models });
  for (const invalid of [null, 'model-0', [], [...models, 'extra'], [models[0], ''], [models[0], 'x'.repeat(201)],
    [models[0], ' ' + models[0]], [models[0], 5]]) {
    assert.throws(() => store.save({ id: imported.id, models: invalid }), /invalid_agent_models/);
  }
  assert.throws(() => store.save({ id: imported.id, model: 'unknown' }), /agent_model_not_in_list/);
  assert.throws(() => store.save({ id: imported.id, models: ['other'] }), /agent_model_not_in_list/);
  assert.deepEqual(store.get(imported.id), imported);
  assert.deepEqual(store.save({ id: imported.id, model: 'other', models: ['other'] }).models, ['other']);
});
