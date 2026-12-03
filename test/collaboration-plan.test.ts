import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CollaborationBoard } from '../src/server/collaboration-board.js';
import { parseCollaborationPlan } from '../src/shared/collaboration-plan.js';

test('plans can inherit each worker’s permissions while explicit ask and older clients retain their choices', () => {
  const board = new CollaborationBoard(null, () => []);
  const identity = () => 'test-key';
  const { id: projectId } = board.edit('collab.createProject', {name: 'Permissions'}, identity).project;
  const choices = ['node', true, false, undefined] as const;
  for (const [index, choice] of choices.entries()) {
    const workflowId = '00000000-0000-0000-0000-00000000000' + index;
    const {project} = board.edit('collab.addPlan', {projectId, workflowId, title: 'Permissions', planText: 'Build\nVerify',
      ...(choice === undefined ? {} : { workspaceEdits: choice })}, identity);
    const planned = project.tasks.filter(task => task.workflowId === workflowId);
    assert.equal(planned.length, 3);
    assert.ok(planned.every(task => task.workspaceEdits === (choice === 'node' ? undefined : choice === true)));
  }
});

test('native worktrees receive verified incremental patches once in dependency order', () => {
  const board = new CollaborationBoard(null, () => []);
  const key = (id: string) => 'key-' + id;
  const { id: projectId } = board.edit('collab.createProject', { name: 'Handoff' }, key).project;
  const edit = (action: string, payload: Record<string, unknown>) =>
    board.edit('collab.' + action, { projectId, ...payload }, key);
  for (const deviceId of ['native', 'api:reviewer']) edit('configureMember', { deviceId, enabled: true, workspace: '/repo' });
  edit('addPlan', { title: 'Work', workflowId: '6bcf92df-b725-4bf8-96e9-ac86fec01a20', integrate: false,
    planText: 'Write a file\nRead first [after: 1]\nExtend first [after: 2]\nJoin [after: 1, 3]',
    stepTargets: ['native', 'api:reviewer', 'native', 'native'] });
  const claim = (route: string) => board.claim(route, key(route)).assignment!;
  const base = 'c'.repeat(40);
  function native(text: string) {
    const assignment = claim('native');
    const payload = { projectId, taskId: assignment.task.id, claimId: assignment.claimId };
    const tree = { path: '/repo/trees/' + assignment.task.id, branch: 'task-' + assignment.task.id, base };
    board.recordWorktree('native', key('native'), { ...payload, ...tree });
    const content = 'diff --git a/example b/example\n' + text + '\n';
    const hash = createHash('sha256').update(content).digest('hex');
    const result = 'Done\n\nGit worktree: ' + tree.path + '\nBranch: ' + tree.branch + '\nBase: ' + base + '\n\n```diff\n' + content + '```';
    const done = { ...payload, result, status: 'completed', worktreePatchHash: hash };
    assert.throws(() => board.finish('native', key('native'), { ...done, worktreePatchHash: '0'.repeat(64) }), /invalid_worktree_patch/);
    assert.throws(() => board.finish('native', key('native'), { ...done, result: result.replace(tree.path, '/other') }), /invalid_worktree_patch/);
    board.finish('native', key('native'), done);
    board.finish('native', key('native'), done);
    return { assignment, patch: { taskId: payload.taskId, base, content } };
  }
  const first = native('first');
  const api = claim('api:reviewer');
  assert.equal(api.patches, undefined);
  assert.match(api.previousResults.join(''), /diff --git/);
  const response = { projectId, taskId: api.task.id, claimId: api.claimId, result: 'Reviewed', status: 'completed' };
  assert.throws(() => board.finish('api:reviewer', key('api:reviewer'), { ...response, worktreePatchHash: '0'.repeat(64) }), /invalid_worktree_patch/);
  board.finish('api:reviewer', key('api:reviewer'), response);
  const next = native('second');
  assert.deepEqual(next.assignment.patches, [first.patch]);
  const last = claim('native');
  assert.deepEqual(last.patches, [first.patch, next.patch]);
  assert.doesNotMatch(last.previousResults.join(''), /diff --git/);
});

test('detached native patches survive restart, skip older workers, verify their hash and leave with the project', t => {
  const dir = mkdtempSync(join(tmpdir(), 'anywhere-patches-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'board.json');
  let board = new CollaborationBoard(path, () => []);
  const key = () => 'key';
  const { id: projectId } = board.edit('collab.createProject', { name: 'Handoff' }, key).project;
  const edit = (action: string, payload: Record<string, unknown>) => board.edit('collab.' + action, { projectId, ...payload }, key);
  edit('configureMember', { deviceId: 'node', enabled: true, workspace: '/repo' });
  edit('addPlan', { title: 'Build', workflowId: 'b15223b2-60a7-49da-bd72-8cc66ad442d4', integrate: false,
    planText: 'Produce src/a.ts\nValidate [after: 1]\nAdditional check [after: 1]' });
  const claim = (largePatches: boolean) => board.claim('node', key(), true, { largePatches }).assignment;
  const first = claim(true)!;
  const payload = { projectId, taskId: first.task.id, claimId: first.claimId };
  assert.throws(() => board.taskPatch(projectId, first.task.id), /patch_unpublished/);
  const other = edit('createProject', { name: 'Other' }).project;
  assert.throws(() => board.taskPatch(other.id, first.task.id), /task_not_found/);
  const base = 'f'.repeat(40);
  board.recordWorktree('node', key(), { ...payload, path: '/repo/tree', branch: 'feature', base });
  const worktreePatch = 'diff --git a/a b/a\n+' + 'abcdef'.repeat(10000) + '\n';
  const worktreePatchHash = createHash('sha256').update(worktreePatch).digest('hex');
  const done = { ...payload, status: 'completed', result: 'Changes available', worktreePatch, worktreePatchHash };
  assert.throws(() => board.finish('node', key(), { ...done, worktreePatchHash: '1'.repeat(64) }), /invalid_worktree_patch/);
  board.finish('node', key(), done);
  board.finish('node', key(), done);
  const saved = join(path + '.patches', first.task.id);
  assert.equal(readFileSync(saved, 'utf8'), worktreePatch);
  assert.ok(!readFileSync(path, 'utf8').includes(worktreePatch.slice(0, 64)));
  board = new CollaborationBoard(path, () => []);
  edit('addTask', { title: 'Independent' });
  const independent = claim(false)!;
  assert.equal(independent.task.title, 'Independent');
  board.finish('node', key(), { projectId, taskId: independent.task.id, claimId: independent.claimId, status: 'completed', result: 'Done' });
  assert.equal(claim(false), null);
  assert.deepEqual(board.taskPatch(projectId, first.task.id), { content: worktreePatch });
  const next = claim(true)!;
  assert.deepEqual(next.patches, [{ taskId: first.task.id, base, content: worktreePatch }]);
  assert.equal(next.previousResults.some(item => item.includes(worktreePatch)), false);
  board.finish('node', key(), { projectId, taskId: next.task.id, claimId: next.claimId, status: 'completed', result: 'Verified' });
  writeFileSync(saved, 'unexpected modification');
  assert.throws(() => board.taskPatch(projectId, first.task.id), /saved_patch_unavailable/);
  assert.equal(claim(true), null);
  assert.ok(board.list().projects[0].tasks.some(task => task.result === 'collab_saved_patch_unavailable' && task.status === 'failed'));
  board.deleteProject(projectId);
  assert.ok(!existsSync(saved));
});

test('a verified integration snapshot replaces its ancestors for later native tasks, including an empty resolution', t => {
  for (const clean of [true, false]) {
    const dir = mkdtempSync(join(tmpdir(), 'anywhere-integration-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'board.json');
    const key = () => 'key';
    let board = new CollaborationBoard(path, () => []);
    const { id: projectId } = board.edit('collab.createProject', { name: 'Integration' }, key).project;
    const edit = (action: string, payload: Record<string, unknown>) => board.edit('collab.' + action, { projectId, ...payload }, key).project;
    edit('configureMember', { deviceId: 'native', enabled: true, workspace: '/repo' });
    const { tasks } = edit('addPlan', { title: 'Build', workflowId: 'b15223b2-60a7-49da-bd72-8cc66ad442d4',
      workspaceEdits: true, planText: 'One\nTwo' });
    const [first, second, integration] = tasks;
    const after = edit('addTask', { title: 'Consumer', worktreeMode: 'required', dependsOnTaskId: integration.id }).tasks.at(-1)!;
    const saved = JSON.parse(readFileSync(path, 'utf8'));
    const stored = saved.projects[0].tasks;
    // A previously created board and a consumer with both the original and integrated inputs.
    delete stored.find((t: {id:string}) => t.id === integration.id).integration;
    stored.find((t: {id:string}) => t.id === after.id).prerequisiteIds = [first.id, integration.id, second.id];
    writeFileSync(path, JSON.stringify(saved));
    board = new CollaborationBoard(path, () => []);
    const claim = () => board.claim('native', key(), true, { conflictResolution: true }).assignment!;
    const base = 'a'.repeat(40);
    for (const source of [first, second, integration]) {
      const assignment = claim();
      assert.equal(assignment.task.id, source.id);
      const integrates = source.id === integration.id;
      assert.equal(assignment.allowConflictResolution === true, integrates);
      const ref = { projectId, taskId: source.id, claimId: assignment.claimId };
      board.recordWorktree('native', key(), { ...ref, base, branch: 'b', path: '/repo/tree' });
      const patch = 'diff --git a/a b/a\n+' + source.title + '\n';
      const finish = { ...ref, status: 'completed', result: 'Done',
        ...(!(integrates && clean) && { worktreePatch: patch, worktreePatchHash: createHash('sha256').update(patch).digest('hex') }) };
      if (!integrates) assert.throws(() => board.finish('native', key(), { ...finish, worktreePatchScope: 'integrated' }), /invalid_worktree_patch_scope/);
      board.finish('native', key(), { ...finish, ...(integrates && { worktreePatchScope: 'integrated' }) });
    }
    board = new CollaborationBoard(path, () => []);
    const downstream = claim();
    assert.equal(downstream.task.id, after.id);
    assert.deepEqual((downstream.patches || []).map(item => item.taskId), clean ? [] : [integration.id]);
  }
});

test('the plan preview identifies independent scopes, shared paths and explicit or sequential dependencies', () => {
  const steps = parseCollaborationPlan([
    '1. Edit src/backend/login.ts',
    '2. Edit ui/Login.tsx',
    '3. Document src/backend/',
    '4. 验证所有修改',
    '5. Then record results',
    '6. Follow up [after: 2, 3]',
  ].join('\n'));
  assert.deepEqual(steps.map(step => step.after), [[], [], [1], [1, 2, 3], [4], [2, 3]]);
  assert.deepEqual(steps[1].paths, ['ui/login.tsx']);
  assert.deepEqual(parseCollaborationPlan('Fix login and update the dashboard')[0].after, []);
  assert.equal(parseCollaborationPlan('Fix login and update the dashboard').length, 1);
  assert.deepEqual(parseCollaborationPlan('Prepare src/a.ts [依赖: 2]\nInspect src/a.ts').map(s => s.after), [[2], []]);
  assert.throws(() => parseCollaborationPlan('A [after: 2]\nB [依赖: 1]'), /cycle/);
  assert.throws(() => parseCollaborationPlan('A [after: 3]\nB'), /dependency/);
  assert.throws(() => parseCollaborationPlan('A [after: 2\nB'), /dependency/);
  assert.throws(() => parseCollaborationPlan('1. A\n3. B'), /numbering/);
});

test('plan creation is atomic, replay-safe, and dispatches ready native and explicitly targeted API tasks', () => {
  const board = new CollaborationBoard(null, () => []);
  const identity = (route: string) => 'identity-' + route;
  const { id: projectId } = board.edit('collab.createProject', { name: 'Team' }, identity).project;
  const edit = (action: string, payload: Record<string, unknown>) => board.edit('collab.' + action, { projectId, ...payload }, identity).project;
  for (const deviceId of ['native', 'second', 'api:model']) {
    edit('configureMember', { deviceId, enabled: true, workspace: deviceId.startsWith('api:') ? '' : '/repo' });
  }
  edit('addTask', { title: 'Old automatic job' });
  assert.equal(board.claim('api:model', identity('api:model')).assignment, null);
  const claim = (route: string, capable = true) => board.claim(route, identity(route), capable).assignment;
  const finish = (assignment: NonNullable<ReturnType<typeof claim>>, status = 'completed') => {
    const route = assignment.task.deviceId!;
    board.finish(route, identity(route), { projectId, taskId: assignment.task.id, claimId: assignment.claimId,
      status, result: 'result ' + assignment.task.title });
  };
  finish(claim('native', false)!);
  const plan = { title: 'Feature', workflowId: 'b6425aff-0c99-4716-b872-d55921cc32b9',
    planText: '- Change code\n- Draft spec\n- Review [after: 1, 2]', stepTargets: [null, 'api:model', null],
    workspaceEdits: true, targetDeviceId: 'second' };
  assert.throws(() => edit('addPlan', { ...plan, stepTargets: ['missing', null, null] }), /unknown_target/);
  assert.throws(() => edit('addPlan', { ...plan, targetDeviceId: 'api:model' }), /native_integrator_required/);
  assert.equal(board.list().projects[0].tasks.length, 1);
  assert.equal(edit('addPlan', plan).tasks.length, 5);
  assert.equal(edit('addPlan', plan).tasks.length, 5);
  assert.equal(claim('native', false), null);
  const api = claim('api:model')!;
  assert.equal(api.task.scope, 'Draft spec');
  assert.equal(api.task.worktreeMode, 'off');
  assert.equal(api.task.workspaceEdits, false);
  const first = claim('second')!;
  assert.equal(first.task.scope, 'Change code');
  assert.equal(first.task.worktreeMode, 'auto');
  assert.equal(claim('native'), null);
  finish(first);
  finish(api, 'failed');
  assert.equal(claim('native'), null);
  edit('retryTask', { taskId: api.task.id });
  finish(claim('api:model')!);
  const review = claim('native')!;
  assert.equal(review.previousResults.length, 2);
  finish(review);
  assert.equal(claim('native'), null);
  assert.equal(claim('api:model'), null);
  const integration = claim('second')!;
  assert.equal(integration.previousResults.length, 3);
  finish(integration);
  edit('configureMember', { deviceId: 'api:model', enabled: false, workspace: '' });
  assert.equal(board.list().projects[0].members.some(member => member.deviceId === 'api:model'), false);
});

test('relay resolves mentions only inside the project and rejects conflicting explicit routes atomically', () => {
  const board = new CollaborationBoard(null, () => []);
  const key = (id: string) => 'key-' + id;
  const { id: projectId } = board.edit('collab.createProject', { name: 'Mentions' }, key).project;
  const agents = [
    { id: 'api:first', name: 'Claude Team', aliases: ['claude'] },
    { id: 'api:other', name: 'Claude Research', aliases: ['claude'] },
    { id: 'native', name: 'Codex', aliases: ['codex'] },
  ];
  const enable = (deviceId: string) => board.edit('collab.configureMember', { projectId, deviceId, workspace: '/repo', enabled: true }, key);
  const payload = { projectId, title: 'Plan', workflowId: 'c3bbd272-f185-47a7-9ef6-c5d2d86713a3',
    planText: '1. #claude review the spec\n2. #codex implement [after: 1]' };
  enable('api:first');
  assert.throws(() => board.edit('collab.addPlan', payload, key, agents), /mention_unknown/);
  enable('native');
  assert.throws(() => board.edit('collab.addPlan', { ...payload, stepTargets: ['native', null] }, key, agents), /mention_target_mismatch/);
  enable('api:other');
  assert.throws(() => board.edit('collab.addPlan', payload, key, agents), /mention_ambiguous/);
  assert.equal(board.list().projects[0].tasks.length, 0);
  const { project } = board.edit('collab.addPlan', { ...payload, planText: payload.planText.replace('#claude', '#[Claude Team]') }, key, agents);
  assert.deepEqual(project.tasks.map(task => task.targetDeviceId), ['api:first', 'native', null]);
  assert.equal(project.tasks[0].scope, 'review the spec');
  assert.deepEqual(project.tasks[1].prerequisiteIds, [project.tasks[0].id]);
});
