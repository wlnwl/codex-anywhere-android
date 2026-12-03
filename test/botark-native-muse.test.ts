import assert from 'node:assert/strict';
import test from 'node:test';
import { sendNativeMuse, type NativeMuseManager } from '../native-botark/muse.js';

const turn = { accountId: 'account-a', conversationId: 'muse-bot', requestId: 'request-a', text: '分析代码' };
const noCancel: NativeMuseManager['cancelChat'] = async () => assert.fail('Unexpected cancel');

test('native Muse routes the turn through the account manager and returns the exact assistant text', async () => {
  const controller = new AbortController();
  const assistantText = '  第一行\n\n第二行\n';
  const result = await sendNativeMuse({
    async rpc(...args) {
      assert.deepEqual(args, [turn.accountId, 'chat.stream', { items: [{ type: 'text', text: turn.text }] },
        turn.conversationId, turn.requestId]);
      return { assistant_message_id: 'muse_native_reply', text: assistantText };
    },
    cancelChat: noCancel,
  }, { ...turn, signal: controller.signal });
  assert.equal(result, assistantText);
  controller.abort();
});

test('native Muse rejects a send receipt, an echoed prompt, and an empty assistant response', async () => {
  for (const result of [{ ok: true, message_id: 'user' }, { text: turn.text }, { assistant_message_id: 'reply', text: ' \n ' }]) {
    await assert.rejects(sendNativeMuse({ rpc: async () => result, cancelChat: noCancel },
      { ...turn, signal: new AbortController().signal }), /botark_muse_no_reply/);
  }
});

test('native Muse propagates upstream errors and only cancels the matching in-flight request', async () => {
  const signal = new AbortController().signal;
  const upstream = new Error('Muse account is not signed in');
  await assert.rejects(sendNativeMuse({ rpc: async () => { throw upstream; }, cancelChat: noCancel },
    { ...turn, signal }), error => error === upstream);

  const controller = new AbortController();
  let rejectTurn!: (reason: unknown) => void;
  let cancelArgs: unknown[] = [];
  const pending = sendNativeMuse({
    rpc: () => new Promise((_resolve, reject) => { rejectTurn = reject; }),
    async cancelChat(...args) {
      cancelArgs = args;
      rejectTurn(controller.signal.reason);
      return { ok: true };
    },
  }, { ...turn, signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.deepEqual(cancelArgs, [turn.accountId, undefined, turn.requestId]);
  await assert.rejects(sendNativeMuse({ rpc: async () => assert.fail('Unexpected send'), cancelChat: noCancel },
    { ...turn, signal: controller.signal }), { name: 'AbortError' });
});
