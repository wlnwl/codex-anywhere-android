import assert from 'node:assert/strict';
import test from 'node:test';
import { projectNativeAccounts, parseNativeAccounts } from '../native-botark/accounts.js';
import { runNativeCue, type NativeCueRequest } from '../native-botark/cue.js';

const turn = {
  botId: 'bot', accountId: 'account', cueAgentId: 'selected', sessionId: 'task', text: 'Check the project.',
  requestId: 'once', signal: new AbortController().signal,
};
const success = (data: unknown) => ({ ok: true as const, data });
const agent = { id: 'selected', sessionId: 'task' };
const sent = { sessionId: 'task', messageId: 'final', reply: { id: 'final', text: 'Answer' } };
const current = (session: string) => session === 'task';
const noCancel = () => assert.fail('Unexpected cancellation');

test('projects only a selected Cue assistant from its active matching account and preserves other platforms', () => {
  const accounts = Object.fromEntries(['cue', 'dot', 'meta-muse'].map(platform =>
    [platform, { id: platform, platformId: platform, status: 'online', label: 'Main', unrelated: 'private' }]));
  const bots = Object.keys(accounts).map(platform => ({
    id: platform + '-bot', platformId: platform, activeAccountId: platform, selectedAgentId: 'selected',
  }));
  const invalid = [
    { ...bots[0], selectedAgentId: 'cue_default_account' }, { ...bots[0], selectedAgentId: '' },
    { ...bots[0], activeAccountId: 'dot' },
  ];
  const rows = projectNativeAccounts([...bots, ...invalid], accounts);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[0], { botId: 'cue-bot', accountId: 'cue', platform: 'cue', status: 'online', name: 'Cue',
    accountName: 'Main', cueAgentId: 'selected' });
  assert.ok(rows.slice(1).every(row => !Object.hasOwn(row, 'cueAgentId')));
  assert.deepEqual(parseNativeAccounts(rows), rows);
});

test('native socket sends one text turn to the selected agent, session and account', async () => {
  const ops: NativeCueRequest[] = [];
  assert.equal(await runNativeCue(async req => {
    ops.push(req);
    if (req.op === 'listAgents') return success([agent, { id: 'other', sessionId: 'another-task' }]);
    return success(sent);
  }, noCancel, turn, current), 'Answer');
  assert.deepEqual(ops, [
    { accountId: 'account', op: 'listAgents' },
    { accountId: 'account', agentId: 'selected', sessionId: 'task', conversationId: 'bot',
      requestId: 'anywhere-cue:once', op: 'sendMessage', text: turn.text },
  ]);
});

test('rejects a stale, ambiguous or unauthorized roster before sending', async () => {
  for (const roster of [[{ ...agent, id: 'other' }], [agent, agent], [{ ...agent, sessionId: undefined }],
    [{ ...agent, sessionId: 'other' }]]) {
    await assert.rejects(runNativeCue(async req => {
      assert.equal(req.op, 'listAgents');
      return success(roster);
    }, noCancel, turn, current), /botark_native_account_changed/);
  }
  await assert.rejects(runNativeCue(async req => {
    assert.equal(req.op, 'listAgents');
    return { ok: false, status: 401 };
  }, noCancel, turn, current), /botark_native_login_required/);
});

test('ignores ACKs and tool-only native finishes, rejects another session or a changed selection', async () => {
  for (const reply of [{ ...sent, reply: undefined }, { ...sent, reply: { id: 'old', text: 'History' } },
    { ...sent, reply: { id: 'final', tools: ['done'] } }, { ...sent, sessionId: 'different' }]) {
    await assert.rejects(runNativeCue(async req => success(req.op === 'listAgents' ? [agent] : reply),
      noCancel, turn, current), /botark_cue_no_reply|botark_native_account_changed/);
  }
  let selected = true;
  await assert.rejects(runNativeCue(async req => {
    if (req.op === 'listAgents') return success([agent]);
    selected = false;
    return success(sent);
  }, noCancel, turn, () => selected), /botark_native_account_changed/);
});

test('OpenAPI waits on the same task, exact posted text and snapshot, including an explicitly empty first session', async () => {
  const texts = new Set<string>();
  for (const afterMessageId of ['before-send', undefined]) {
    const ops: NativeCueRequest[] = [];
    const reply = await runNativeCue(async req => {
      ops.push(req);
      if (req.op === 'listAgents') return success([{ id: 'selected', taskId: 'task' }]);
      if (req.op === 'sendMessage') {
        assert.ok(req.text.startsWith(turn.text + '\n\n[AI Anywhere '));
        assert.ok(!texts.has(req.text));
        texts.add(req.text);
        return success({ sessionId: 'task', awaitReply: true, afterMessageId, emptyBeforeSend: afterMessageId === undefined });
      }
      assert.equal(req.afterMessageId, afterMessageId);
      assert.equal(req.sessionId, 'task');
      assert.ok(texts.has(req.expectedUserText));
      return success({ done: true, reply: { id: 'new', text: 'Bound answer' } });
    }, noCancel, turn, current);
    assert.deepEqual(ops.map(op => op.op), ['listAgents', 'sendMessage', 'watchUntilReply']);
    assert.equal(reply, 'Bound answer');
  }
});

test('OpenAPI never scans prior history when neither an anchor nor proof of empty history was returned', async () => {
  await assert.rejects(runNativeCue(async req => {
    assert.notEqual(req.op, 'watchUntilReply');
    return success(req.op === 'listAgents' ? [{ id: 'selected', taskId: 'task' }] :
      { sessionId: 'task', awaitReply: true });
  }, noCancel, turn, current), /botark_cue_no_reply/);
});

test('aborting a native turn cancels only the matching socket request and discards late output', async () => {
  const controller = new AbortController();
  const cancelled: unknown[] = [];
  await assert.rejects(runNativeCue(async req => {
    if (req.op === 'listAgents') return success([agent]);
    controller.abort();
    return success(sent);
  }, selectedTurn => cancelled.push(selectedTurn), { ...turn, signal: controller.signal }, current), { name: 'AbortError' });
  assert.deepEqual(cancelled, [{ accountId: 'account', sessionId: 'task', requestId: 'anywhere-cue:once' }]);
});
