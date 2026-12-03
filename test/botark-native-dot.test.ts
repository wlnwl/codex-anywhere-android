import assert from 'node:assert/strict';
import test from 'node:test';
import { runNativeDot, type NativeDotRpc } from '../native-botark/dot.js';

const turn = { botId: 'bot', accountId: 'account', text: 'Check the project.', requestId: 'task-1', signal: new AbortController().signal };
const auth = (roomId?: string) => ({ ok: true as const, data: { accountId: turn.accountId, signedIn: true, roomId } });
const isAck = (reply: { text: string; turnTrigger?: string }) => reply.turnTrigger === 'aeon_transplant' || reply.text === 'Working on it';
const roomMessage = (id: string, text: string, role = 'bot', roomId = 'room') => ({
  id, text, role, roomId, accountUserId: role === 'bot' ? 'calpico-member-1' : 'user-1', createdAtMs: 10,
});

test('new Dot login lets the native send initialize its default room and returns only its marked final answer', async () => {
  const ops: string[] = [];
  const result = await runNativeDot(async req => {
    ops.push(req.op);
    if (req.op === 'authStatus') return auth();
    assert.equal(req.op, 'sendMessage');
    assert.deepEqual([req.mode, req.accountId, req.botId, req.turnId], ['dot', turn.accountId, turn.botId, turn.requestId]);
    assert.equal(req.roomId, undefined);
    const receipt = req.text.split('\n').at(-1)!;
    assert.match(receipt, /^\[AI-Anywhere:[0-9a-f-]{36}\]$/);
    return { ok: true, data: { mode: 'dot', roomId: 'room', sentMessage: roomMessage('out', req.text, 'user'), replies: [
      roomMessage('dot_final', 'First line\n\nSecond line\r\n' + receipt),
      roomMessage('dot_interleaved', 'Reply to a different client'),
      roomMessage('dot_ack', 'Working on it\n' + receipt),
    ] } };
  }, isAck, turn);
  assert.deepEqual(ops, ['authStatus', 'sendMessage']);
  assert.equal(result, 'First line\n\nSecond line');
});

test('restored UI room and first-login account without a cached room require canonical profile initialization before sending', async () => {
  for (const actual of ['room', 'other']) {
    const ops: string[] = [];
    const rpc: NativeDotRpc = async req => {
      ops.push(req.op);
      if (req.op === 'authStatus') return auth();
      if (req.op === 'listDots') {
        assert.deepEqual(req, { op: 'listDots', accountId: turn.accountId, ensureDefault: true });
        return { ok: true, data: { target: { dotId: 'dot-1', roomId: actual } } };
      }
      assert.equal(req.op, 'sendMessage');
      assert.equal(req.roomId, 'room');
      return { ok: false, status: 429 };
    };
    await assert.rejects(runNativeDot(rpc, isAck, { ...turn, sessionId: 'room' }), actual === 'room' ? /dot_send_failed_429/ : /dot_room_changed/);
    assert.deepEqual(ops, actual === 'room' ? ['authStatus', 'listDots', 'sendMessage'] : ['authStatus', 'listDots']);
  }
  await assert.rejects(runNativeDot(async req => {
    assert.equal(req.op, 'authStatus');
    return auth('other');
  }, isAck, { ...turn, sessionId: 'room' }), /dot_room_changed/);
});

test('Dot ignores wrong-room or user messages, echoes, ACKs, empty bodies and old receipts from a retry', async () => {
  let oldReceipt = '[AI-Anywhere:old]';
  const rpc: NativeDotRpc = async req => {
    if (req.op === 'authStatus') return auth('room');
    assert.equal(req.op, 'sendMessage');
    assert.equal(req.roomId, 'room');
    const receipt = req.text.split('\n').at(-1)!;
    assert.notEqual(receipt, oldReceipt);
    const replies = [
      roomMessage('dot_other', 'wrong room\n' + receipt, 'bot', 'other'),
      roomMessage('human', 'wrong role\n' + receipt, 'user'),
      roomMessage('dot_out', 'same message\n' + receipt), roomMessage('dot_echo', req.text),
      roomMessage('dot_ack', 'Working on it\n' + receipt),
      roomMessage('dot_empty', '\n' + receipt), roomMessage('dot_retry', 'stale\n' + oldReceipt),
    ];
    oldReceipt = receipt;
    return { ok: true, data: { mode: 'dot', roomId: 'room', sentMessage: roomMessage('out', req.text, 'user'), replies } };
  };
  for (let attempt = 0; attempt < 2; attempt++) await assert.rejects(runNativeDot(rpc, isAck, turn), /dot_no_confirmed_reply/);
});

test('Dot requires its own outbound confirmation and cancels only the in-flight turn', async () => {
  await assert.rejects(runNativeDot(async req => {
    if (req.op === 'authStatus') return auth();
    assert.equal(req.op, 'sendMessage');
    return { ok: true, data: { mode: 'dot', roomId: 'room', sentMessage: roomMessage('out', 'another prompt', 'user'), replies: [] } };
  }, isAck, turn), /dot_send_unconfirmed/);

  const controller = new AbortController();
  let start!: () => void, finish!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const calls: string[] = [];
  const pending = runNativeDot(async req => {
    calls.push(req.op);
    if (req.op === 'authStatus') return auth('room');
    if (req.op === 'sendMessage') {
      start();
      await new Promise<void>(resolve => { finish = resolve; });
      return { ok: false, status: 499 };
    }
    assert.deepEqual(req, { op: 'cancelTurn', accountId: turn.accountId, turnId: turn.requestId });
    finish();
    return { ok: true, data: null };
  }, isAck, { ...turn, signal: controller.signal });
  await started;
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.deepEqual(calls, ['authStatus', 'sendMessage', 'cancelTurn']);
});
