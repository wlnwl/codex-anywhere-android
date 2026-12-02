import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { prepareTaskWorktree, worktreeHandoff } from '../src/connector/git-worktree.js';
import { reviewFailedTask, restoreReviewedWork } from '../src/connector/worktree-review.js';
import type { CollabAssignment } from '../src/shared/collaboration.js';

const signal = AbortSignal.timeout(180_000);
async function scenario(t: TestContext) {
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'anywhere-review-test-')));
  t.after(() => rm(temp, { recursive: true, force: true, maxRetries: 3 }));
  const root = join(temp, 'project'), store = join(temp, 'worktrees');
  await mkdir(root);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: root, windowsHide: true });
  git('init', '--quiet');
  git('config', 'core.autocrlf', 'false');
  await writeFile(join(root, 'tracked.txt'), 'base\n');
  git('add', 'tracked.txt');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'base');
  const job: CollabAssignment = { projectId: 'p', projectName: 'fixture', workspace: root, context: '', claimId: 'original', files: [], previousResults: [],
    task: { id: 'task', title: 'Add a glossary', instructions: 'Add a glossary, preserve the baseline file, and hand it to the next task.',
      deviceId: 'dev', status: 'running', result: '', fileIds: [], targetDeviceId: 'dev', worktreeMode: 'required', createdAt: 0, updatedAt: 0 } };
  const source = (await prepareTaskWorktree(root, job, signal, store))!;
  const contents = Array.from({ length: 1600 }, (_, i) => 'Term ' + i + ' means fixture value ' + i).join('\n') + '\n';
  await writeFile(join(source.path, 'glossary.txt'), contents);
  job.resumeWorktree = source;
  job.claimId = 'retry';
  const target = (await prepareTaskWorktree(root, job, signal, store))!;
  return { root, job, source, target, contents };
}

test('a reviewed retry copies uncommitted files into a fresh worktree and rejects altered worktree records', async t => {
  const { root, job, source, target, contents } = await scenario(t);
  const oldIndex = await readFile(join(source.gitDir, 'index'));
  for (const changed of [{ path: root }, { path: target.path }, { base: 'f'.repeat(40) }, { branch: target.branch }]) {
    await assert.rejects(restoreReviewedWork(root, { ...job, resumeWorktree: { ...source, ...changed } }, target, signal), /worktree_/);
  }
  await restoreReviewedWork(root, job, target, signal);
  assert.equal(await readFile(join(target.path, 'glossary.txt'), 'utf8'), contents);
  assert.equal(await readFile(join(source.path, 'glossary.txt'), 'utf8'), contents);
  assert.deepEqual(await readFile(join(source.gitDir, 'index')), oldIndex);
  await assert.rejects(readFile(join(root, 'glossary.txt')), { code: 'ENOENT' });
});

test('an unresolved retained merge blocks review and restore without touching either checkout', async t => {
  const { root, job, source, target } = await scenario(t);
  const options = { cwd: source.path, windowsHide: true, encoding: 'utf8' as const };
  const blob = execFileSync('git', ['rev-parse', 'HEAD:tracked.txt'], options).trim();
  const entries = [1, 2, 3].map(stage => '100644 ' + blob + ' ' + stage + '\ttracked.txt').join('\n');
  execFileSync('git', ['update-index', '--index-info'], { ...options,
    input: '0 ' + '0'.repeat(blob.length) + '\ttracked.txt\n' + entries + '\n' });
  job.review = { taskId: job.task.id, title: job.task.title, instructions: '', deviceId: 'dev', reason: 'Disconnected', worktree: source };
  const review = await reviewFailedTask('unused', root, job, signal);
  assert.equal(review.reviewDecision, 'blocked');
  assert.match(review.result, /未解决的合并项/);
  await assert.rejects(restoreReviewedWork(root, job, target, signal), /conflict_index_unresolved/);
  assert.equal(execFileSync('git', ['ls-files', '-u'], options).trim().split('\n').length, 3);
  await assert.rejects(readFile(join(target.path, 'glossary.txt')), { code: 'ENOENT' });
});

test('a recovered snapshot cannot overwrite different newly reconciled work', async t => {
  const { root, job, source, target, contents } = await scenario(t);
  target.integrated = true;
  await writeFile(join(target.path, 'glossary.txt'), 'fresh merge\n');
  await assert.rejects(restoreReviewedWork(root, job, target, signal), /retained_changes_differ/);
  assert.equal(await readFile(join(target.path, 'glossary.txt'), 'utf8'), 'fresh merge\n');
  assert.equal(await readFile(join(source.path, 'glossary.txt'), 'utf8'), contents);
  await writeFile(join(target.path, 'glossary.txt'), contents);
  await restoreReviewedWork(root, job, target, signal);
});

test('live AGY reviews a real retained diff after an old handoff failure and the approved retry publishes it', {
  skip: process.env.ANYWHERE_LIVE_AGY_REVIEW !== '1', timeout: 150_000,
}, async t => {
  const { root, job, source, target, contents } = await scenario(t);
  job.review = { taskId: 'task', title: job.task.title, instructions: job.task.instructions, deviceId: 'dev', worktree: source,
    reason: 'All glossary entries were written; only export failed because the old inline patch exceeded 16 KiB. No review of the retained files has been performed.' };
  const review = await reviewFailedTask('agy', root, job, signal);
  assert.equal(review.reviewDecision, 'retry', review.result);
  assert.match(review.result, /RETRY/);
  await restoreReviewedWork(root, job, target, signal);
  assert.equal(await readFile(join(target.path, 'glossary.txt'), 'utf8'), contents);
  const handoff = await worktreeHandoff(target, 'Checked glossary in the fresh checkout.', signal);
  assert.ok(handoff.worktreePatch && Buffer.byteLength(handoff.worktreePatch) > 16 * 1024);
  assert.equal(handoff.needsExport, undefined);
  t.diagnostic(review.result);
  const missing = await reviewFailedTask('agy', root, { ...job, review: {
    ...job.review, worktree: { ...source, path: join(root, 'missing-on-this-node') },
  } }, signal);
  assert.equal(missing.reviewDecision, 'blocked');
  assert.match(missing.result, /无法核对/);
  t.diagnostic(missing.result);
});
