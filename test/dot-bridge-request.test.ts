import assert from 'node:assert/strict';
import test from 'node:test';
import { BridgeRequestManager } from '../web/src/bridge-request-manager.js';

test('a reconnect replays only Dot reads and exposes an unconfirmed submission for explicit retry', async () => {
  const sent: Array<{ requestId: string; action: string; payload: Record<string, unknown> }> = [];
  let sequence = 0;
  const manager = new BridgeRequestManager({
    isConnected: () => true,
    createId: () => String(++sequence),
    send: frame => { sent.push(frame); return true; },
  });
  const submission = { text: 'Send a task to Dot', clientRequestId: 'same-user-submission' };
  const write = assert.rejects(manager.request('dot.send', submission), /^Error: dot_delivery_unknown$/);
  const read = manager.request('dot.read', { requestId: 'existing-dot-task' });
  manager.handle({ type: 'ack', requestId: '1' });

  assert.equal(manager.replay(), 1);
  await write;
  assert.deepEqual(sent.map(frame => frame.requestId), ['1', '2', '2']);
  manager.handle({ type: 'response', requestId: '2', ok: true, data: { state: 'completed' } });
  assert.deepEqual(await read, { state: 'completed' });

  const retry = manager.request('dot.send', submission);
  assert.equal(sent[3].action, 'dot.send');
  assert.deepEqual(sent[3].payload, submission);
  manager.handle({ type: 'response', requestId: '3', ok: true, data: { requestId: 'accepted-dot-task' } });
  assert.deepEqual(await retry, { requestId: 'accepted-dot-task' });
  assert.equal(manager.size, 0);
});
