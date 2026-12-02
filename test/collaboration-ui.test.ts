import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CollabTask } from '../src/shared/collaboration.js';
import { CollaborationTasks } from '../web/src/collaboration-tasks.js';

test('workflow groups show completion and the actual worktree on a task', () => {
  const task: CollabTask = { id: 'a', workflowId: 'plan', title: 'Feature · 1', scope: 'First step',
    fileIds: [], instructions: '', status: 'completed', result: '', deviceId: 'native', targetDeviceId: null,
    createdAt: 1, updatedAt: 2, worktree: { path: '/trees/first', branch: 'worker/first', base: 'a'.repeat(40) } };
  const review: CollabTask = { ...task, id: 'b', title: 'Feature · 2', status: 'queued',
    worktree: undefined, deviceId: null, prerequisiteIds: [task.id] };
  const { document } = parseHTML(renderToStaticMarkup(createElement(CollaborationTasks, {
    tasks: [task, review], name: id => id, busy: false, onRetry() {}, onDecision() {},
  })));
  assert.equal(document.querySelectorAll('.collab-workflow').length, 1);
  assert.match(document.querySelector('.collab-workflow summary')!.textContent!, /Feature.*1\/2/);
  assert.deepEqual([...document.querySelectorAll('.collab-worktree dd')].map(el => el.textContent),
    ['/trees/first', 'worker/first', 'a'.repeat(40)]);
});

test('dependent task names the blocking worker and only a failed task can be requeued', () => {
  const first: CollabTask = {
    id: 'patch', title: 'Patch', instructions: 'Fix issue', dependsOnTaskId: null, targetDeviceId: 'worker-1',
    fileIds: [], status: 'failed', deviceId: 'worker-1', result: '<test> & details', createdAt: 1, updatedAt: 2,
  };
  const second: CollabTask = {
    ...first, id: 'review', title: 'Review', status: 'queued', deviceId: null, targetDeviceId: 'worker-2',
    result: '', dependsOnTaskId: first.id, createdAt: 3, updatedAt: 3,
  };
  const { document } = parseHTML(renderToStaticMarkup(createElement(CollaborationTasks, {
    tasks: [second, first], name: id => id === 'worker-2' ? 'Antigravity' : 'Codex',
    busy: false, onRetry: () => {}, onDecision: () => {},
  })));
  const [review, patch] = document.querySelectorAll('.collab-tasks li');
  assert.match(review.querySelector('summary')!.textContent!, /Antigravity.*等待 Patch（需检查）/);
  assert.equal(review.querySelector('button'), null);
  assert.equal(patch.querySelector('.collab-result pre')?.textContent, '<test> & details');
  assert.equal(patch.querySelector('test'), null);
  assert.equal(patch.querySelector('button')?.textContent, '已检查，重新排队');
});

test('only a pending approval on a running task shows the exact operation and decision controls', () => {
  const task: CollabTask = {
    id: 'task', title: 'Review', instructions: '', targetDeviceId: 'worker', fileIds: [],
    status: 'running', deviceId: 'worker', result: '', createdAt: 1, updatedAt: 2,
    approval: { id: 'approval', summary: 'Run <check> & inspect', decision: null },
  };
  const render = (row: CollabTask, busy = false) => parseHTML(renderToStaticMarkup(createElement(CollaborationTasks, {
    tasks: [row], name: id => id, busy, onRetry: () => {}, onDecision: () => {},
  }))).document;
  const ready = render(task);
  assert.match(ready.querySelector('summary')!.textContent!, /等待批准/);
  assert.equal(ready.querySelector('.collab-result pre')!.textContent, 'Run <check> & inspect');
  assert.equal(ready.querySelector('check'), null);
  assert.deepEqual([...ready.querySelectorAll('.collab-approval-actions button')].map(b => b.textContent), ['允许一次', '拒绝']);
  assert.equal(render(task, true).querySelectorAll('.collab-approval-actions button:disabled').length, 2);
  for (const decision of ['allow', 'deny'] as const) {
    const decided = render({ ...task, approval: { ...task.approval!, decision } });
    assert.equal(decided.querySelector('.collab-approval-actions'), null);
    assert.equal(decided.querySelector('.collab-result h4')!.textContent, decision === 'allow' ? '已允许一次' : '已拒绝');
  }
  assert.equal(render({ ...task, status: 'completed' }).querySelector('.collab-approval-actions'), null);
});
