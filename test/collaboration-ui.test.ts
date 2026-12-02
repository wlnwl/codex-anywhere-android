import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CollabProject, CollabTask } from '../src/shared/collaboration.js';
import { CollaborationTasks } from '../web/src/collaboration-tasks.js';

test('project review selector targets enabled native AGY members and persists the choice through the relay', async () => {
  // Vite loads component styles in production. Node only needs their module boundary for this DOM test.
  register('data:text/javascript,' + encodeURIComponent(`export function load(url, context, next) {
    return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
  }`), import.meta.url);
  const { default: CollaborationBoard } = await import('../web/src/collaboration-board.js');
  const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>');
  const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true });
  Object.assign(window.HTMLElement.prototype, { showModal() {}, close() {} });
  const root = createRoot(document.getElementById('root')!);
  const agents = ['local-agy', 'codex', 'paused', 'api:agy'].map(id => ({ id, name: id,
    runtime: id === 'codex' ? 'codex' : 'antigravity', aliases: [] }));
  let project: CollabProject = { id: 'p', name: 'Project', context: '', createdAt: 1, tasks: [],
    members: agents.map(a => ({ deviceId: a.id, workspace: '/work', enabled: a.id !== 'paused' })) };
  const writes: unknown[] = [];
  const request = async <T,>(action: string, payload: Record<string, unknown>) => {
    if (action === 'collab.list') return { projects: [project], agentCatalog: agents } as T;
    if (action === 'collab.configureReview') {
      writes.push(payload);
      project = { ...project, reviewDeviceId: payload.reviewDeviceId as string || undefined };
      return { project } as T;
    }
    return { files: [] } as T;
  };
  try {
    await act(async () => root.render(createElement(CollaborationBoard, { view: 'board', setView() {}, isOwner: false,
      request, revision: 0, relayOnline: true, onClose() {}, deviceIds: [], onlineIds: [], labels: {} })));
    const label = [...document.querySelectorAll('label')].find(node => node.textContent?.includes('失败任务复查节点'));
    const select = label!.querySelector('select')!;
    assert.deepEqual([...select.querySelectorAll('option')].map(option => option.value), ['', 'local-agy']);
    for (const value of ['local-agy', '']) {
      select.querySelector(`option[value="${value}"]`)!.selected = true;
      await act(async () => { select.dispatchEvent(new window.Event('change', { bubbles: true })); });
    }
    assert.deepEqual(writes, [{ projectId: 'p', reviewDeviceId: 'local-agy' }, { projectId: 'p', reviewDeviceId: null }]);
  } finally {
    await act(async () => root.unmount());
    delete (window.HTMLElement.prototype as any).showModal;
    delete (window.HTMLElement.prototype as any).close;
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('review history displays the original failure and guards manual retry until the review finishes', () => {
  const task: CollabTask = { id: 'original', title: 'Build', fileIds: [], instructions: '', status: 'failed',
    result: 'Failed test', deviceId: 'native', targetDeviceId: 'native', createdAt: 1, updatedAt: 1 };
  const review: CollabTask = { ...task, id: 'review', title: 'Review Build', reviewOfTaskId: task.id,
    targetDeviceId: 'agy', deviceId: null, status: 'queued', result: '',
    reviewEvidence: { deviceId: 'native', reason: 'Failed test', worktree: { path: '/tree', branch: 'b', base: '0'.repeat(40) } } };
  const rows = (original: CollabTask, inspection: CollabTask) => parseHTML(renderToStaticMarkup(createElement(CollaborationTasks, {
    tasks: [original, inspection], name: id => id, busy: false, onRetry() {}, onDecision() {},
  }))).document.querySelectorAll('.collab-tasks > li');
  const [pending, log] = rows(task, review);
  assert.match(pending.querySelector('summary')!.textContent!, /等待 AGY 复查/);
  assert.equal(pending.querySelector('button'), null);
  assert.equal(log.querySelector('button'), null);
  assert.match(log.textContent!, /原任务失败记录Failed test/);
  assert.equal(log.querySelector('.collab-worktree dd')?.textContent, '/tree');
  const [blocked] = rows(task, { ...review, status: 'completed', reviewDecision: 'blocked', result: 'Investigate.' });
  assert.match(blocked.querySelector('summary')!.textContent!, /复查受阻/);
  assert.ok(blocked.querySelector('button'));
  const [retry] = rows({ ...task, status: 'queued', resumeAfterReviewId: review.id }, { ...review, status: 'completed', reviewDecision: 'retry' });
  assert.match(retry.querySelector('summary')!.textContent!, /已重新排队/);
});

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
