import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CollaborationBoard } from '../src/server/collaboration-board.js';
import type { CollabAssignment } from '../src/shared/collaboration.js';

function setup(path: string | null = null) {
  let board = new CollaborationBoard(path, () => []);
  const key = (id: string) => 'key:' + id;
  const agents = ['codex', 'antigravity'].map(runtime => ({ id: runtime, name: runtime, runtime, aliases: [] }));
  const projectId = board.edit('collab.createProject', { name: 'Build' }, key).project.id;
  const edit = (action: string, payload: Record<string, unknown>) =>
    board.edit('collab.' + action, { projectId, ...payload }, key, agents).project;
  const claim = (id: string, canReview = false) => board.claim(id, key(id), true, { taskReview: canReview }).assignment;
  const finish = (a: CollabAssignment, status: string, result: string, reviewDecision?: string) =>
    board.finish(a.task.deviceId!, key(a.task.deviceId!), { projectId, taskId: a.task.id, claimId: a.claimId, status, result, reviewDecision });
  for (const { id } of agents) edit('configureMember', { deviceId: id, workspace: '/' + id, enabled: true });
  const source = edit('addTask', { title: 'Build' }).tasks[0];
  edit('addTask', { title: 'Ship', targetDeviceId: 'antigravity', dependsOnTaskId: source.id });
  return { get board() { return board; }, reload: () => { board = new CollaborationBoard(path, () => []); },
    projectId, source, edit, claim, finish, enable: () => edit('configureReview', { reviewDeviceId: 'antigravity' }) };
}

test('an authenticated review of a backfilled failure resumes its own workspace once and unlocks dependants only on success', () => {
  const s = setup();
  const original = s.claim('codex')!;
  const worktree = { path: '/tasks/build', branch: 'aianywhere/build', base: 'a'.repeat(40) };
  s.board.recordWorktree('codex', 'key:codex', { ...worktree, projectId: s.projectId, taskId: original.task.id, claimId: original.claimId });
  s.finish(original, 'failed', 'Tests were interrupted.');
  for (const id of ['codex', 'api:antigravity', 'unknown']) {
    assert.throws(() => s.edit('configureReview', { reviewDeviceId: id }), /review_agent_required/);
  }
  s.enable();
  assert.equal(s.enable().tasks.length, 3);
  assert.equal(s.claim('antigravity'), null);
  assert.equal(s.board.claim('antigravity', 'replacement', true, { taskReview: true }).assignment, null);
  assert.throws(() => s.edit('retryTask', { taskId: original.task.id }), /review_pending/);
  const review = s.claim('antigravity', true)!;
  assert.equal(review.task.workspaceEdits, false);
  assert.equal(review.review?.reason, 'Tests were interrupted.');
  assert.deepEqual(review.review?.worktree, worktree);
  assert.throws(() => s.finish(review, 'completed', 'retry'), /invalid_review_decision/);
  assert.throws(() => s.edit('configureReview', { reviewDeviceId: null }), /review_busy/);
  s.finish(review, 'completed', 'Repeat the interrupted test.', 'retry');
  s.finish(review, 'completed', 'Repeat the interrupted test.', 'retry');
  assert.equal(s.claim('antigravity', true), null);
  assert.equal(s.board.claim('codex', 'key:codex', true, { resumeWorktree: false }).assignment, null);
  const retry = s.claim('codex')!;
  assert.equal(retry.task.id, original.task.id);
  assert.deepEqual(retry.resumeWorktree, worktree);
  assert.match(retry.previousResults.join(' '), /Repeat the interrupted test/);
  assert.throws(() => s.finish(retry, 'completed', 'fake', 'retry'), /invalid_review_decision/);
  assert.equal(s.claim('antigravity', true), null);
  s.finish(retry, 'completed', 'All tests passed.');
  assert.equal(s.claim('antigravity', true)?.task.title, 'Ship');
  assert.equal(s.board.list().projects[0].tasks[2].reviewEvidence?.reason, 'Tests were interrupted.');
});

test('relay restart queues one review, lost reviewers and repeated failures block further automatic attempts', t => {
  const directory = mkdtempSync(join(tmpdir(), 'agy-review-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const outcome of ['blocked', 'lost', 'retry'] as const) {
    const s = setup(join(directory, outcome + '.json'));
    s.enable();
    s.claim('codex');
    s.reload();
    s.reload();
    const review = s.claim('antigravity', true)!;
    assert.match(review.review!.reason, /restarted/);
    if (outcome === 'lost') s.board.disconnected(review.claimId);
    else s.finish(review, 'completed', 'AGY checked.', outcome);
    if (outcome === 'retry') {
      const retry = s.claim('codex')!;
      s.board.disconnected(retry.claimId);
    }
    assert.equal(s.enable().tasks.length, 3);
    assert.equal(s.board.list().projects[0].tasks[0].status, 'failed');
    assert.equal(s.claim('antigravity', true), null);
    assert.equal(s.claim('codex'), null);
  }
});
