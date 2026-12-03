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
