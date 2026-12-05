import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CollaborationBoard } from '../src/server/collaboration-board.js';
import { COLLAB_ROOM_MAX_MESSAGES } from '../src/shared/collaboration.js';

const agents = [
  { id: 'codex', name: 'Codex on Work-PC', aliases: [], webSearch: true },
  { id: 'agy', name: 'AGY', aliases: [], webSearch: false },
];
const identity = (route: string) => route + '-approved';

test('room invitations survive restart and bind one reply per agent to the original message', t => {
  const dir = mkdtempSync(join(tmpdir(), 'anywhere-room-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'board.json');
  let board = new CollaborationBoard(path, () => []);
  const projectId = board.edit('collab.createProject', { name: 'Team' }, identity).project.id;
  for (const agent of agents) board.edit('collab.configureMember', { projectId, deviceId: agent.id, enabled: true, workspace: '/repo' }, identity);
  const author = { id: 'alice', name: 'Alice' };
  const sender = (payload: Record<string, unknown>) => board.sendRoomMessage({ projectId, messageId: randomUUID(), ...payload }, author, agents, identity);
  sender({ text: 'We ship on Tuesday.' });
  const request = { projectId, messageId: randomUUID(), text: 'Any blockers?', targetDeviceIds: ['codex', 'agy'] };
  const { project } = sender(request);
  assert.equal(project.roomMessages!.length, 2);
  assert.deepEqual(project.tasks.map(task => task.roomAgentName), agents.map(agent => agent.name));
  board = new CollaborationBoard(path, () => []);
  assert.equal(sender(request).project.tasks.length, 2);
  assert.throws(() => sender({ ...request, text: 'Other' }), /message_conflict/);
  assert.throws(() => board.sendRoomMessage(request, { id: 'other', name: 'Other' }, agents, identity), /message_conflict/);
  assert.throws(() => sender({ text: 'Hi', targetDeviceIds: ['elsewhere'] }), /unknown_target/);
  sender({ text: 'Future conversation' });
  const first = board.claim('codex', identity('codex')).assignment!;
  assert.equal(first.task.roomMessageId, request.messageId);
  assert.equal(first.task.workspaceEdits, false);
  assert.equal(first.task.worktreeMode, 'off');
  assert.match(first.previousResults.join(''), /ship on Tuesday/);
  assert.doesNotMatch(first.previousResults.join(''), /Future conversation/);
  board.finish('codex', identity('codex'), { projectId, taskId: first.task.id, claimId: first.claimId, result: 'Tests passed', status: 'completed' });
  sender({ text: 'What was the verdict?', targetDeviceIds: ['codex'] });
  assert.match(board.claim('codex', identity('codex')).assignment!.previousResults.join(''), /Tests passed/);
  const restored = new CollaborationBoard(path, () => []).list().projects[0];
  assert.equal(restored.tasks.find(task => task.id === first.task.id)?.result, 'Tests passed');
});

test('bounded room history preserves pending conversations and their invited agents', () => {
  const board = new CollaborationBoard(null, () => []);
  const projectId = board.edit('collab.createProject', { name: 'Room' }, identity).project.id;
  board.edit('collab.configureMember', { projectId, deviceId: 'agy', enabled: true, workspace: '/repo' }, identity);
  const post = (text: string, targetDeviceIds: string[] = []) => board.sendRoomMessage({ projectId, messageId: randomUUID(), text, targetDeviceIds },
    { id: 'bob', name: 'Bob' }, agents, identity).project;
  const first = post('Review this?', ['agy']).roomMessages![0];
  for (let i = 0; i < COLLAB_ROOM_MAX_MESSAGES; i++) post('Update ' + i);
  const saved = board.list().projects[0];
  assert.equal(saved.roomMessages!.length, COLLAB_ROOM_MAX_MESSAGES);
  assert.ok(saved.roomMessages!.some(message => message.id === first.id));
  assert.equal(saved.roomMessages!.at(-1)!.text, 'Update ' + (COLLAB_ROOM_MAX_MESSAGES - 1));
  const assign = (value: unknown) => board.edit('collab.addTask', { projectId, title: 'From discussion', targetDeviceId: 'agy',
    worktreeMode: 'auto', workspaceEdits: value }, identity).project.tasks.at(-1)!;
  assert.equal(assign(false).workspaceEdits, false);
  assert.equal(assign(true).workspaceEdits, true);
  assert.equal(assign('node').workspaceEdits, undefined);
  assert.throws(() => assign('false'), /invalid_permissions/);
});

test('a search request is validated for each actual target and only claimed by a capable worker', () => {
  const board = new CollaborationBoard(null, () => []);
  const projectId = board.edit('collab.createProject', { name: 'Search' }, identity).project.id;
  const edit = (action: string, data: Record<string, unknown>) => board.edit('collab.' + action, { projectId, ...data }, identity, agents);
  for (const agent of agents) edit('configureMember', { deviceId: agent.id, workspace: '/repo', enabled: true });
  const send = (targetDeviceIds: string[], webSearch: unknown) => board.sendRoomMessage({ projectId, messageId: randomUUID(),
    text: 'Look up the release', webSearch, targetDeviceIds }, { id: 'alice', name: 'Alice' }, agents, identity);
  assert.throws(() => send([], true), /web_search_unavailable/);
  assert.throws(() => send(['codex', 'agy'], true), /web_search_unavailable/);
  assert.throws(() => send(['codex'], 'false'), /invalid_web_search/);
  assert.throws(() => edit('addTask', { title: 'Search', targetDeviceId: 'agy', webSearch: true }), /web_search_unavailable/);
  assert.throws(() => edit('addPlan', { title: 'Plan', workflowId: randomUUID(), webSearch: true,
    planText: 'First\nSecond', stepTargets: ['codex', 'agy'] }), /web_search_unavailable/);
  assert.throws(() => edit('addWorkflow', { title: 'Work', workflowId: randomUUID(), webSearch: true, expectedOutput: 'Proof',
    targetDeviceId: 'codex', parts: [{deviceId:'agy', scope:'verify'}, {deviceId:'codex', scope:'read'}] }), /web_search_unavailable/);
  assert.equal(board.list().projects[0].tasks.length, 0);
  assert.equal(send(['codex'], true).project.roomMessages?.[0].webSearch, true);
  assert.equal(board.claim('codex', identity('codex')).assignment, null);
  assert.equal(board.claim('codex', identity('codex'), true, { webSearch: true }).assignment?.task.webSearch, true);
  const plan = edit('addPlan', { title: 'Supported steps', workflowId: randomUUID(), webSearch: true, planText: 'Read\nReview' });
  assert.ok(plan.project.tasks.every(task => task.webSearch));
});

type Member = (typeof agents)[number];
function createRoom(members: Member[], path: string | null = null) {
  const identities = new Map(members.map(agent => [agent.id, identity(agent.id)]));
  const resolve = (id: string) => identities.get(id);
  const directory = { agents: () => members, identityForRoute: resolve };
  const board = new CollaborationBoard(path, () => [], directory);
  const projectId = board.edit('collab.createProject', { name: 'Team' }, resolve).project.id;
  for (const member of members) board.edit('collab.configureMember', { projectId, deviceId: member.id, enabled: true, workspace: '/repo' }, resolve);
  const send = (text: string, extra: Record<string, unknown> = {}) => board.sendRoomMessage({ projectId, messageId: randomUUID(), text, ...extra },
    { id: 'alice', name: 'Alice' }, members, resolve).project;
  const finish = (id: string, result: string, search = false) => {
    const assignment = board.claim(id, identity(id), true, { webSearch: search }).assignment!;
    assert.ok(assignment);
    const receipt = { projectId, taskId: assignment.task.id, claimId: assignment.claimId, result, status: 'completed' };
    board.finish(id, identity(id), receipt);
    return { assignment, receipt };
  };
  return { board, projectId, send, finish, identities, resolve, directory };
}

test('room resolves human mentions on the relay and preserves the original request for replay after membership changes', () => {
  const { board, send, identities } = createRoom(agents);
  const messageId = randomUUID();
  const request = { messageId, targetDeviceIds: ['codex'] };
  const text = '请 @AGY 检查这个建议。';
  const project = send(text, request);
  assert.deepEqual(project.roomMessages![0].targetDeviceIds, ['codex', 'agy']);
  assert.equal(project.roomMessages![0].text, text);
  assert.deepEqual(project.tasks.map(task => task.targetDeviceId), ['codex', 'agy']);
  identities.set('agy', 'replaced-key');
  assert.equal(send(text, request).tasks.length, 2);
  assert.throws(() => send(text), /collab_mention_unknown/);
  assert.throws(() => send('Use this target', { targetDeviceIds: ['agy'] }), /collab_unknown_target/);
  assert.throws(() => send(text, { messageId, targetDeviceIds: [] }), /collab_room_message_conflict/);
  assert.equal(board.list().projects[0].roomMessages!.length, 1);
  const code = '    @AGY this is an indented code sample';
  const sample = send(code);
  assert.equal(sample.roomMessages!.at(-1)!.text, code);
  assert.deepEqual(sample.roomMessages!.at(-1)!.targetDeviceIds, []);
});

test('only deliberate room calls dispatch safe child tasks with caller context, depth, and exactly-once receipts', t => {
  const dir = mkdtempSync(join(tmpdir(), 'anywhere-room-call-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'board.json');
  const members = [...agents, { id: 'third', name: 'Third', aliases: [], webSearch: false },
    { id: 'fourth', name: 'Fourth', aliases: [], webSearch: false }];
  const { board, send, finish, directory } = createRoom(members, path);
  const initial = send('Original human request', { targetDeviceIds: ['codex'] });
  const root = initial.roomMessages![0];
  const reply = ['Review notes mention @Fourth.', '> @Fourth quoted', '```text', '@Fourth code', '```',
    '@Unknown skip', '@AGY check the readme', '@AGY duplicate dispatch', '@[codex] ping myself'].join('\n');
  const { assignment, receipt } = finish('codex', reply);
  assert.match(assignment.previousResults.join('\n'), /@\[AGY\]/);
  assert.deepEqual(board.finish('codex', identity('codex'), receipt), { ok: true });
  const project = board.list().projects[0];
  assert.equal(project.tasks[0].result, reply);
  assert.equal(project.tasks.length, 2);
  const child = project.tasks[1];
  assert.deepEqual([child.targetDeviceId, child.roomParentTaskId, child.roomCallerName, child.roomMessageId, child.roomCallDepth],
    ['agy', assignment.task.id, 'Codex on Work-PC', root.id, 1]);
  assert.equal(child.instructions, 'check the readme');
  assert.equal(child.workspaceEdits, false);
  assert.equal(child.worktreeMode, 'off');
  assert.deepEqual(child.fileIds, []);
  const peer = finish('agy', '@Third verify the example\n@[agy] call myself').assignment;
  assert.match(peer.previousResults.join('\n'), /Original human request/);
  assert.match(peer.previousResults.join('\n'), /Codex on Work-PC/);
  const last = finish('third', '@Fourth try a third hop').assignment;
  assert.equal(last.task.roomCallDepth, 2);
  assert.match(last.previousResults.at(-1)!, /Return to your direct caller.*@\[AGY\]/);
  assert.doesNotMatch(last.previousResults.at(-1)!, /Fourth/);
  const restored = new CollaborationBoard(path, () => [], directory);
  assert.equal(restored.list().projects[0].tasks.length, 3);
  assert.deepEqual(restored.finish('codex', identity('codex'), receipt), { ok: true });
  assert.equal(restored.list().projects[0].tasks.length, 3);
});

test('room forwarding respects search, current binding, enabled membership, and the total participant budget', () => {
  const members = Array.from({ length: 13 }, (_, i) => ({ id: 'p' + i, name: 'P' + i, aliases: [], webSearch: i !== 1 }));
  const { board, projectId, send, finish, identities, resolve } = createRoom(members);
  send('Research this', { targetDeviceIds: ['p0'], webSearch: true });
  identities.set('p2', 'new-owner');
  board.edit('collab.configureMember', { projectId, deviceId: 'p3', enabled: false, workspace: '/repo' }, resolve);
  const result = members.map(agent => '@[' + agent.id + '] investigate').join('\n');
  const { assignment } = finish('p0', result, true);
  const roster = assignment.previousResults.at(-1)!;
  assert.doesNotMatch(roster, /@\[P[0123]\]/);
  assert.match(roster, /@\[P4\]/);
  const tasks = board.list().projects[0].tasks;
  assert.equal(tasks[0].result, result);
  assert.deepEqual(tasks.map(t => t.targetDeviceId), ['p0','p4','p5','p6','p7','p8','p9','p10']);
  assert.ok(tasks.every(t => t.webSearch));
  assert.equal(board.claim('p4', identity('p4')).assignment, null);
  finish('p4', '@P0 Here are the search results.', true);
  assert.equal(board.list().projects[0].tasks.length, tasks.length);
});

test('reply with unresolved calls is retained when no safe dispatch is possible', () => {
  const members = [agents[0], { id: 'a', name: 'Twin', aliases: [], webSearch: false }, { id: 'b', name: 'Twin', aliases: [], webSearch: false }];
  const { board, send, finish } = createRoom(members);
  send('Reply', { targetDeviceIds: ['codex'] });
  const result = '@Twin take a look\n@[missing] no such member\n@[b]';
  const { assignment } = finish('codex', result);
  assert.match(assignment.previousResults.join(''), /@\[a\]/);
  assert.equal(board.list().projects[0].tasks.length, 1);
  assert.equal(board.list().projects[0].tasks[0].result, result);
});

test('a full room saves a substantial completed reply even when its optional child cannot fit', () => {
  const { board, send, finish } = createRoom(agents);
  let posts = 0;
  for (; posts < 50; posts++) {
    try { send('x'.repeat(1000), { targetDeviceIds: ['codex'] }); }
    catch (err) { assert.match(String(err), /collab_room_busy/); break; }
  }
  assert.ok(posts > 10 && posts < 50);
  const reply = 'x'.repeat(30_000) + '\n@AGY final review';
  finish('codex', reply);
  assert.equal(board.list().projects[0].tasks[0].result, reply);
  assert.equal(board.list().projects[0].tasks.length, posts);
});

test('a direct caller can receive one explicit result across sibling branches and its follow-up is terminal', () => {
  const members = [...agents, { id: 'extra', name: 'Extra', aliases: [], webSearch: false },
    { id: 'last', name: 'Last', aliases: [], webSearch: false }];
  const { board, send, finish } = createRoom(members);
  send('Original', { targetDeviceIds: ['codex'] });
  const caller = finish('codex', '@AGY inspect the release\n@Extra check documentation').assignment;
  const reply = 'The tests passed.\n@[codex] Use this result in your answer.';
  const { assignment: peer, receipt } = finish('agy', reply);
  assert.match(peer.previousResults.at(-1)!, /Return to your direct caller.*@\[Codex on Work-PC\]/);
  board.finish('agy', identity('agy'), receipt);
  const second = finish('extra', '@[codex] Here is my summary.');
  assert.doesNotMatch(second.assignment.previousResults.at(-1)!, /Return to your direct caller/);
  const followup = finish('codex', '@Last do more').assignment;
  assert.equal(followup.task.roomReturnForTaskId, caller.task.id);
  assert.equal(followup.task.roomParentTaskId, peer.task.id);
  assert.equal(followup.task.roomCallerName, 'AGY');
  assert.equal(followup.task.roomMessageId, caller.task.roomMessageId);
  assert.deepEqual([followup.task.workspaceEdits, followup.task.worktreeMode, followup.task.fileIds], [false, 'off', []]);
  assert.match(followup.previousResults.join('\n'), /inspect the release/);
  assert.match(followup.previousResults.join('\n'), /The tests passed/);
  assert.equal(board.list().projects[0].tasks.length, 4);
});

test('depth two may return to its immediate caller and cannot address the original speaker', () => {
  const members = [...agents, { id: 'third', name: 'Third', aliases: [], webSearch: false }];
  const { board, send, finish } = createRoom(members);
  send('Start', { targetDeviceIds: ['codex'] });
  finish('codex', '@AGY inspect');
  const middle = finish('agy', '@Third verify').assignment;
  finish('third', '@[codex] Try to skip the caller\n@AGY Verified, please summarize.');
  const result = finish('agy', '@[codex] Try forwarding the result again.').assignment;
  assert.equal(result.task.roomReturnForTaskId, middle.task.id);
  assert.equal(result.task.roomCallDepth, 2);
  assert.deepEqual(board.list().projects[0].tasks.map(task => task.targetDeviceId), ['codex', 'agy', 'third', 'agy']);
});

test('an identity replacing a caller cannot claim its queued return', () => {
  const { board, projectId, send, finish, identities, resolve } = createRoom(agents);
  send('Start', { targetDeviceIds: ['codex'] });
  finish('codex', '@AGY inspect');
  finish('agy', '@[codex] Read my report.');
  identities.set('codex', 'replacement');
  board.edit('collab.configureMember', { projectId, deviceId: 'codex', enabled: true, workspace: '/repo' }, resolve);
  const stale = board.list().projects[0].tasks.at(-1)!;
  assert.equal(stale.status, 'failed');
  assert.throws(() => board.edit('collab.retryTask', { projectId, taskId: stale.id }, resolve), /collab_unknown_target/);
  assert.equal(board.claim('codex', 'replacement').assignment, null);
});

test('muse and dot assistants reply directly without @ while other members still require @ or explicit selection', () => {
  const members = [
    ...agents,
    { id: 'api:botark-muse:1', name: 'Muse · muse · xjpvps', aliases: ['muse'], runtime: 'botark-muse', webSearch: false },
    { id: 'api:botark-dot:1', name: 'Dot · one · xjpvps', aliases: ['dot'], runtime: 'botark-dot', webSearch: false },
    { id: 'api:botark-dot:2', name: 'Dot · xjpvps', aliases: ['dot'], runtime: 'botark-dot', webSearch: false },
    { id: 'api:botark-cue:1', name: 'Cue · cue · xjpvps', aliases: ['cue'], runtime: 'botark-cue', webSearch: false },
    { id: 'api:deepseek', name: 'deepseek', aliases: [], runtime: 'api', webSearch: false },
  ];
  const { board, projectId, send, identities, resolve } = createRoom(members);
  const autoId = randomUUID();
  const auto = send('Hello team', { messageId: autoId, targetDeviceIds: [] });
  assert.deepEqual(auto.roomMessages![0].explicitTargetDeviceIds, []);
  assert.deepEqual(auto.roomMessages![0].targetDeviceIds, ['api:botark-muse:1', 'api:botark-dot:1', 'api:botark-dot:2']);
  assert.deepEqual(auto.tasks.map(task => task.targetDeviceId), ['api:botark-muse:1', 'api:botark-dot:1', 'api:botark-dot:2']);

  // Replay after membership changes must remain idempotent with explicit empty targets.
  identities.set('api:botark-dot:2', 'changed');
  assert.equal(send('Hello team', { messageId: autoId, targetDeviceIds: [] }).tasks.length, 3);

  const mention = send('@[codex] Please review');
  assert.deepEqual(mention.tasks.slice(3).map(task => task.targetDeviceId), ['codex']);

  const manual = send('Check cue status', { targetDeviceIds: ['api:botark-cue:1'] });
  assert.deepEqual(manual.tasks.slice(4).map(task => task.targetDeviceId), ['api:botark-cue:1']);

  assert.throws(() => send('Search without explicit target', { webSearch: true, targetDeviceIds: [] }), /collab_web_search_unavailable/);
  void board;
  void projectId;
  void resolve;
});
