import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CollaborationBoard } from '../src/server/collaboration-board.js';
import { CollabFiles } from '../src/server/collaboration-files.js';

const identityForRoute = (route: string) => ({ alpha: 'key-a', beta: 'key-b' } as Record<string,string>)[route];

test('worktree reports belong to the live claim, survive disconnect and clear before the next attempt', t => {
  const directory = mkdtempSync(join(tmpdir(), 'ai-anywhere-git-report-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'board.json');
  const board = new CollaborationBoard(path, () => []);
  const { id: projectId } = board.edit('collab.createProject', { name: 'Project' }, identityForRoute).project;
  board.edit('collab.configureMember', { projectId, deviceId: 'alpha', workspace: '/repo', enabled: true }, identityForRoute);
  board.edit('collab.addTask', { projectId, title: 'Task' }, identityForRoute);
  const { claimId, task } = board.claim('alpha', 'key-a').assignment!;
  const metadata = { path: '/worktrees/job', branch: 'aianywhere/job', base: 'f'.repeat(40) };
  const payload = { projectId, taskId: task.id, claimId, ...metadata };
  assert.throws(() => board.recordWorktree('beta', 'key-b', payload), /claim_mismatch/);
  assert.throws(() => board.recordWorktree('alpha', 'bad-key', payload), /claim_mismatch/);
  assert.throws(() => board.recordWorktree('alpha', 'key-a', { ...payload, base: 'HEAD' }), /invalid_worktree/);
  assert.throws(() => board.recordWorktree('alpha', 'key-a', { ...payload, path: 'relative' }), /invalid_worktree/);
  assert.equal(board.recordWorktree('alpha', 'key-a', payload), true);
  assert.equal(board.recordWorktree('alpha', 'key-a', payload), false);
  assert.throws(() => board.recordWorktree('alpha', 'key-a', { ...payload, branch: 'elsewhere' }), /worktree_mismatch/);
  assert.deepEqual(board.list().projects[0].tasks[0].worktree, metadata);
  board.disconnected(claimId);
  const recovered = new CollaborationBoard(path, () => []);
  assert.deepEqual(recovered.list().projects[0].tasks[0].worktree, metadata);
  recovered.edit('collab.retryTask', { projectId, taskId: task.id }, identityForRoute);
  const retry = recovered.claim('alpha', 'key-a').assignment!;
  assert.equal(retry.task.worktree, undefined);
  assert.throws(() => recovered.recordWorktree('alpha', 'key-a', payload), /claim_mismatch/);
});

test('two workers edit in parallel and the integrator receives both complete handoffs after the join', () => {
  const board = new CollaborationBoard(null, () => []);
  const {id:projectId} = board.edit('collab.createProject', {name:'Team'}, identityForRoute).project;
  for (const deviceId of ['alpha','beta']) board.edit('collab.configureMember', {projectId,deviceId,workspace:'/' + deviceId,enabled:true}, identityForRoute);
  const payload = {projectId, title:'Build a feature', workflowId:'20ff19b1-6bba-4112-a49f-240ad05030de',
    expectedOutput:'Tests pass',targetDeviceId:'alpha', parts:[{deviceId:'alpha',scope:'API'}, {deviceId:'beta',scope:'UI'}]};
  assert.throws(() => board.edit('collab.addWorkflow', {...payload,parts:[payload.parts[0],payload.parts[0]]}, identityForRoute), /distinct_workers/);
  assert.equal(board.list().projects[0].tasks.length,0);
  board.edit('collab.addWorkflow', payload, identityForRoute);
  assert.equal(board.edit('collab.addWorkflow', payload, identityForRoute).project.tasks.length,3);
  const first = board.claim('alpha','key-a').assignment!;
  const second = board.claim('beta','key-b').assignment!;
  assert.equal(first.task.scope,'API');
  assert.equal(second.task.scope,'UI');
  const finish = (assignment:typeof first,result:string) => board.finish(assignment.task.deviceId!,identityForRoute(assignment.task.deviceId!)!,{
    projectId,taskId:assignment.task.id,claimId:assignment.claimId,status:'completed',result,
  });
  finish(first, 'API patch');
  assert.equal(board.claim('alpha','key-a').assignment,null);
  finish(second,'UI patch');
  const merge=board.claim('alpha','key-a').assignment!;
  assert.deepEqual(merge.task.prerequisiteIds,[first.task.id,second.task.id]);
  assert.ok(merge.previousResults[0].includes('API patch'));
  assert.ok(merge.previousResults[1].includes('UI patch'));
});

test('project deletion refuses live runs and durably removes only that project, its claims, members and files', t => {
  const directory = mkdtempSync(join(tmpdir(), 'ai-anywhere-delete-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'board.json');
  const filesPath = join(directory, 'files.json');
  const files = new CollabFiles(filesPath);
  const board = new CollaborationBoard(path, (id, ids) => files.resolve(id, ids));
  const remove = (id: string) => files.removeProject(board.deleteProject(id));
  const { id } = board.edit('collab.createProject', { name: 'Disposable' }, identityForRoute).project;
  const other = board.edit('collab.createProject', { name: 'Keep' }, identityForRoute).project;
  for (const projectId of [id, other.id]) files.handle('collab.files.add', { projectId, name: 'spec.md', text: projectId });
  board.edit('collab.configureMember', { projectId: id, deviceId: 'alpha', enabled: true, workspace: '/alpha' }, identityForRoute);
  board.edit('collab.addTask', { projectId: id, title: 'First' }, identityForRoute);
  const assignment = board.claim('alpha', 'key-a').assignment!;
  assert.throws(() => remove(id), /collab_project_busy/);
  assert.equal(files.handle('collab.files.list', { projectId: id }).files.length, 1);
  board.finish('alpha', 'key-a', { projectId: id, taskId: assignment.task.id, claimId: assignment.claimId, status: 'failed', result: 'failed' });
  remove(id); remove(id);
  assert.equal(readFileSync(path, 'utf8').includes(id), false);
  assert.equal(readFileSync(path, 'utf8').includes(assignment.claimId), false);
  assert.deepEqual(new CollaborationBoard(path, () => []).list().projects.map(p => p.id), [other.id]);
  const saved = new CollabFiles(filesPath);
  assert.equal(saved.handle('collab.files.list', { projectId: id }).files.length, 0);
  assert.equal(saved.handle('collab.files.list', { projectId: other.id }).files[0].text, other.id);
});

test('eligible workers claim the oldest eligible task once and pass completed context to the next worker', () => {
  const board = new CollaborationBoard(null, (_project, ids) => ids.map(id => ({ id, name: 'spec.md', text: 'requirements' })));
  const project = board.edit('collab.createProject', { name: 'Example', context: 'Shared context' }, identityForRoute).project;
  const edit = (action: string, payload: Record<string, unknown>) =>
    board.edit('collab.' + action, { projectId: project.id, ...payload }, identityForRoute).project;
  edit('configureMember', { deviceId: 'alpha', enabled: true, workspace: 'C:\\alpha' });
  edit('configureMember', { deviceId: 'beta', enabled: true, workspace: '/beta' });
  assert.throws(() => edit('configureMember', { deviceId: 'unapproved', enabled: true, workspace: '/z' }), /not_approved/);
  edit('addTask', { title: 'Design', instructions: 'Read spec', fileIds: ['doc'], targetDeviceId: 'alpha' });
  assert.equal(board.claim('beta', 'key-b').assignment, null);
  assert.equal(board.claim('alpha', 'new key at reused route').assignment, null);
  assert.equal(board.fileInUse(project.id, 'doc'), true);
  const first = board.claim('alpha', 'key-a').assignment!;
  assert.equal(first.context, 'Shared context');
  assert.equal(first.workspace, 'C:\\alpha');
  assert.equal(first.files[0].text, 'requirements');
  assert.doesNotMatch(JSON.stringify(board.list()), new RegExp(first.claimId));
  edit('addTask', { title: 'Review' });
  assert.equal(board.claim('alpha', 'key-a').assignment, null);
  assert.throws(() => edit('configureMember', { deviceId: 'alpha', enabled: false, workspace: '' }), /member_busy/);
  const done = { projectId: project.id, taskId: first.task.id, claimId: first.claimId, status: 'completed', result: 'ready' };
  assert.throws(() => board.finish('beta', 'key-b', done), /claim_mismatch/);
  assert.throws(() => board.finish('alpha', 'wrong', done), /claim_mismatch/);
  board.finish('alpha', 'key-a', done);
  board.finish('alpha', 'key-a', done);
  assert.equal(board.fileInUse(project.id, 'doc'), false);
  const second = board.claim('beta', 'key-b').assignment!;
  assert.deepEqual(second.previousResults, ['Design\nready']);
  assert.equal(second.task.title, 'Review');
  assert.equal(board.claim('alpha', 'key-a').assignment, null);
  assert.equal(board.disconnected(first.claimId), false);
  assert.equal(board.disconnected(second.claimId), true);
  assert.equal(board.claim('alpha', 'key-a').assignment, null);
  edit('retryTask', { taskId: second.task.id });
  const retry = board.claim('alpha', 'key-a').assignment!;
  assert.notEqual(retry.claimId, second.claimId);
  assert.equal(retry.task.id, second.task.id);
  assert.throws(() => board.finish('beta', 'key-b', { ...done, taskId: retry.task.id, claimId: second.claimId }), /claim_mismatch/);
});

test('restarting preserves queued work and marks interrupted work failed without executing it twice', t => {
  const directory = mkdtempSync(join(tmpdir(), 'ai-anywhere-board-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'board.json');
  const board = new CollaborationBoard(path, () => []);
  const { id } = board.edit('collab.createProject', { name: 'Example' }, identityForRoute).project;
  board.edit('collab.configureMember', { projectId: id, deviceId: 'alpha', enabled: true, workspace: '/alpha' }, identityForRoute);
  for (const title of ['first', 'second']) board.edit('collab.addTask', { projectId: id, title }, identityForRoute);
  const first = board.claim('alpha', 'key-a').assignment!;
  const recovered = new CollaborationBoard(path, () => []);
  assert.deepEqual(recovered.list().projects[0].tasks.map(task => task.status), ['failed', 'queued']);
  assert.throws(() => recovered.finish('alpha', 'key-a', {
    projectId: id, taskId: first.task.id, claimId: first.claimId, status: 'completed', result: 'stale',
  }), /claim_mismatch/);
  assert.equal(recovered.claim('alpha', 'key-a').assignment!.task.title, 'second');
});

test('a failed atomic write leaves the last published snapshot available for retry', t => {
  const directory = mkdtempSync(join(tmpdir(), 'ai-anywhere-board-write-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'board.json');
  const board = new CollaborationBoard(path, () => []);
  const { id } = board.edit('collab.createProject', { name: 'Example' }, identityForRoute).project;
  // A directory at the temporary filename forces the write to fail on both Windows and Unix.
  const temporary = path + '.' + process.pid + '.tmp';
  mkdirSync(temporary);
  assert.throws(() => board.edit('collab.addTask', { projectId: id, title: 'One' }, identityForRoute));
  assert.equal(board.list().projects[0].tasks.length, 0);
  rmSync(temporary, { recursive: true });
  assert.equal(board.edit('collab.addTask', { projectId: id, title: 'One' }, identityForRoute).project.tasks.length, 1);
});
test('a dependent task is withheld through failure and retry and gets the full prerequisite result', () => {
  const board = new CollaborationBoard(null, () => []);
  const { id } = board.edit('collab.createProject', { name: 'Example' }, identityForRoute).project;
  const edit = (action: string, payload: Record<string, unknown>) =>
    board.edit('collab.' + action, { projectId: id, ...payload }, identityForRoute).project;
  for (const deviceId of ['alpha', 'beta']) edit('configureMember', { deviceId, enabled: true, workspace: '/' + deviceId });
  const first = edit('addTask', { title: 'Design', targetDeviceId: 'alpha' }).tasks[0];
  assert.throws(() => edit('addTask', { title: 'Invalid', dependsOnTaskId: 'future' }), /task_not_found/);
  edit('addTask', { title: 'Review', dependsOnTaskId: first.id, targetDeviceId: 'beta' });
  const claimed = board.claim('alpha', 'key-a').assignment!;
  assert.equal(board.claim('beta', 'key-b').assignment, null);
  board.finish('alpha', 'key-a', { projectId: id, taskId: first.id, claimId: claimed.claimId, status: 'failed', result: 'error' });
  assert.equal(board.claim('beta', 'key-b').assignment, null);
  edit('retryTask', { taskId: first.id });
  const retry = board.claim('alpha', 'key-a').assignment!;
  const fullResult = 'x'.repeat(16384);
  board.finish('alpha', 'key-a', { projectId: id, taskId: first.id, claimId: retry.claimId, status: 'completed', result: fullResult });
  assert.deepEqual(board.claim('beta', 'key-b').assignment!.previousResults, ['Design\n' + fullResult]);
});
