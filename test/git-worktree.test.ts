import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test, { type TestContext } from 'node:test';
import { applyPrerequisitePatches, prepareTaskWorktree, worktreeHandoff } from '../src/connector/git-worktree.js';
import { CollaborationWorker } from '../src/connector/collaboration-worker.js';
import { PublicationBaselines } from '../src/connector/publication-execution.js';
import type { CollabAssignment } from '../src/shared/collaboration.js';
import type { BridgeFrame } from '../src/shared/protocol.js';

const signal = new AbortController().signal;
function command(cwd: string, ...args: string[]) {
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8', windowsHide: true }).trim();
}
async function fixture(t: TestContext) {
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'ai-worktrees-')));
  t.after(() => rm(temp, { recursive: true, force: true, maxRetries: 3 }));
  const root = join(temp, 'project'), store = join(temp, 'store');
  await mkdir(root);
  command(root, 'init', '--quiet');
  command(root, 'config', 'core.autocrlf', 'false');
  command(root, 'config', 'user.name', 'Fixture');
  command(root, 'config', 'user.email', 'fixture@example.test');
  command(root, 'config', 'commit.gpgsign', 'false');
  await writeFile(join(root, 'tracked.txt'), 'initial\n');
  await writeFile(join(root, '.gitignore'), '*.ignored\n');
  command(root, 'add', '.'); command(root, 'commit', '--quiet', '-m', 'base');
  return { root, store, temp };
}
function assignment(id: string, mode: 'auto' | 'required' | 'off' = 'auto'): CollabAssignment {
  return { projectId: 'project', projectName: 'Example', workspace: '', files: [], context: '', previousResults: [],
    claimId: 'claim-' + id, task: { id, workflowId: 'workflow', title: id, instructions: '', targetDeviceId: null,
      fileIds: [], status: 'running', worktreeMode: mode, deviceId: 'dev', result: '', createdAt: 0, updatedAt: 0 } };
}

test('publication preflight reports approved registered Git roots and captures the actual HEAD without creating refs', async t => {
  const { root, temp, store } = await fixture(t);
  const empty = join(root, 'empty');
  await mkdir(empty);
  const requested = [root, root, empty, temp].map((workspace, i) => ({ projectId: String(i), workspace }));
  const rows = await new PublicationBaselines().report(requested, [root], [root], signal);
  const head = command(root, 'rev-parse', 'HEAD');
  assert.deepEqual(rows.map(r => 'head' in r ? r.head : r.blocker), [head, head, 'git_baseline_missing', 'workspace_unavailable']);
  assert.equal(command(root, 'for-each-ref', 'refs/aianywhere'), '');
  const job = assignment('p', 'required');
  Object.assign(job.task, { publicationId: 'p', gitBaseline: 'a'.repeat(40) });
  await assert.rejects(prepareTaskWorktree(root, job, signal, store), /collab_publication_baseline_mismatch/);
  assert.equal(command(root, 'for-each-ref', 'refs/aianywhere'), '');
});

test('publication scope checks new, deleted, committed and renamed paths using the same Git snapshot as the handoff', async t => {
  const { root, store } = await fixture(t);
  const tree = await prepareTaskWorktree(root, assignment('scope'), signal, store);
  assert.ok(tree);
  await mkdir(join(tree.path, 'src'));
  await writeFile(join(tree.path, 'src', 'a.ts'), 'const value = 1;\n');
  assert.match((await worktreeHandoff(tree, '', signal, ['src'])).result, /const value = 1/);
  await writeFile(join(tree.path, 'src-other'), 'out of scope');
  await assert.rejects(worktreeHandoff(tree, '', signal, ['src']), /collab_publication_path_out_of_scope/);
  await rm(join(tree.path, 'src-other'));
  command(tree.path, 'mv', 'tracked.txt', 'src/renamed.txt');
  command(tree.path, 'commit', '-qm', 'rename into allowed directory');
  await assert.rejects(worktreeHandoff(tree, '', signal, ['src']), /collab_publication_path_out_of_scope/);
  assert.ok((await worktreeHandoff(tree, '', signal, ['src', 'tracked.txt'])).worktreePatchHash);
  assert.equal(command(root, 'status', '--porcelain'), '');
});

test('concurrent tasks pin one workflow base and retries preserve all previous worktrees', async t => {
  const { root, store } = await fixture(t);
  await writeFile(join(root, 'tracked.txt'), 'private working change\n');
  const first = assignment('one');
  const [a, b] = await Promise.all([first, assignment('two')].map(item => prepareTaskWorktree(root, item, signal, store)));
  assert.ok(a && b);
  assert.equal(a.base, b.base);
  assert.equal(a.base, command(root, 'rev-parse', 'HEAD'));
  assert.notEqual(a.branch, b.branch); assert.notEqual(a.path, b.path);
  assert.equal(await readFile(join(a.path, 'tracked.txt'), 'utf8'), 'initial\n');
  await writeFile(join(a.path, 'tracked.txt'), 'in first checkout\n');
  assert.equal(await readFile(join(b.path, 'tracked.txt'), 'utf8'), 'initial\n');
  assert.equal(await readFile(join(root, 'tracked.txt'), 'utf8'), 'private working change\n');
  command(root, 'commit', '-qam', 'change user HEAD');
  const retry = await prepareTaskWorktree(root, { ...first, claimId: 'new-claim' }, signal, store);
  assert.ok(retry); assert.equal(retry.base, a.base); assert.notEqual(retry.path, a.path);
  assert.equal(await readFile(join(a.path, 'tracked.txt'), 'utf8'), 'in first checkout\n');
});

test('cross-checkout patch includes committed, unstaged, new text and binary files while preserving the actual index', async t => {
  const { root, store } = await fixture(t);
  const source = await prepareTaskWorktree(root, assignment('one'), signal, store);
  const dest = await prepareTaskWorktree(root, assignment('two'), signal, store);
  assert.ok(source && dest);
  await writeFile(join(source.path, 'made.txt'), 'committed change\n');
  command(source.path, 'add', 'made.txt'); command(source.path, 'commit', '-qm', 'contribution');
  await writeFile(join(source.path, 'tracked.txt'), 'updated\n');
  await writeFile(join(source.path, 'new.txt'), 'new text\n');
  await writeFile(join(source.path, 'new.bin'), Buffer.from([0, 130, 68, 3]));
  await writeFile(join(source.path, 'private.ignored'), 'unrelated');
  const originalIndex = await readFile(join(source.gitDir, 'index'));
  const { result, worktreePatchHash } = await worktreeHandoff(source, 'A handoff', signal);
  assert.ok(result.includes(source.path) && result.includes(source.base) && result.includes(source.branch));
  assert.ok(!result.includes('private.ignored'));
  const match = result.match(/`{3}diff\n([\s\S]*)`{3}$/); assert.ok(match);
  assert.equal(worktreePatchHash, createHash('sha256').update(match[1]).digest('hex'));
  await applyPrerequisitePatches(dest, [{ taskId: 'one', base: source.base, content: match[1] }], signal);
  assert.deepEqual(await readFile(join(dest.path, 'new.bin')), Buffer.from([0, 130, 68, 3]));
  assert.equal(await readFile(join(dest.path, 'new.txt'), 'utf8'), 'new text\n');
  assert.equal(await readFile(join(dest.path, 'made.txt'), 'utf8'), 'committed change\n');
  assert.equal(await readFile(join(dest.path, 'tracked.txt'), 'utf8'), 'updated\n');
  assert.deepEqual(await readFile(join(source.gitDir, 'index')), originalIndex);
  await writeFile(join(source.path, 'big.txt'), 'x'.repeat(30 * 1024));
  const large = await worktreeHandoff(source, 'Large result', signal);
  assert.doesNotMatch(large.result, /`{3}diff/);
  assert.ok(large.worktreePatch);
  assert.equal(large.worktreePatchHash, createHash('sha256').update(large.worktreePatch).digest('hex'));
  const receiver = await prepareTaskWorktree(root, assignment('receiver'), signal, store);
  assert.ok(receiver);
  await applyPrerequisitePatches(receiver, [{ taskId: 'one', base: source.base, content: large.worktreePatch }], signal);
  assert.equal(await readFile(join(receiver.path, 'big.txt'), 'utf8'), 'x'.repeat(30 * 1024));
});

test('successive native tasks publish only incremental edits, including reversal of an inherited edit', async t => {
  const { root, store } = await fixture(t);
  const [a, b, c] = await Promise.all(['a', 'b', 'c'].map(id => prepareTaskWorktree(root, assignment(id), signal, store)));
  assert.ok(a && b && c);
  const file = 'tracked.txt';
  await writeFile(join(a.path, file), 'edited by A\n');
  const first = (await worktreeHandoff(a, 'a', signal)).result.match(/`{3}diff\n([\s\S]*)`{3}$/)![1];
  const patchA = { taskId: 'a', base: a.base, content: first };
  await applyPrerequisitePatches(b, [patchA, patchA, { ...patchA, taskId: 'equivalent' }], signal);
  assert.equal(await readFile(join(b.path, file), 'utf8'), 'edited by A\n');
  assert.equal((await worktreeHandoff(b, 'review', signal)).worktreePatchHash, undefined);
  await writeFile(join(b.path, file), 'initial\n');
  const deltaB = await worktreeHandoff(b, 'b', signal);
  assert.ok(deltaB.worktreePatchHash);
  const patchB = { taskId: 'b', base: b.base, content: deltaB.result.match(/`{3}diff\n([\s\S]*)`{3}$/)![1] };
  assert.match(patchB.content, /-edited by A\n\+initial\n/);
  await applyPrerequisitePatches(c, [patchA, patchB], signal);
  assert.equal(await readFile(join(c.path, file), 'utf8'), 'initial\n');
  assert.equal((await worktreeHandoff(c, 'review', signal)).worktreePatchHash, undefined);
  assert.equal(command(root, 'status', '--porcelain'), '');
});

test('conflicting files, mismatched baselines and paths outside the checkout are rejected', async t => {
  const { root, store, temp } = await fixture(t);
  const [a, b, dest] = await Promise.all(['a', 'b', 'd'].map(id => prepareTaskWorktree(root, assignment(id), signal, store)));
  assert.ok(a && b && dest);
  await writeFile(join(a.path, 'tracked.txt'), 'change one\n');
  await writeFile(join(b.path, 'tracked.txt'), 'change two\n');
  const [patchA, patchB] = await Promise.all([a, b].map(async tree => ({ taskId: tree.branch, base: tree.base,
    content: (await worktreeHandoff(tree, 'done', signal)).result.match(/`{3}diff\n([\s\S]*)`{3}$/)![1] })));
  await assert.rejects(applyPrerequisitePatches(dest, [patchA, { ...patchB, base: '0'.repeat(40) }], signal), /dependency_base_mismatch/);
  assert.equal(await readFile(join(dest.path, 'tracked.txt'), 'utf8'), 'initial\n');
  await assert.rejects(applyPrerequisitePatches(dest, [patchA, patchB], signal), /dependency_patch_conflict/);
  assert.equal(await readFile(join(dest.path, 'tracked.txt'), 'utf8'), 'change one\n');
  const gitPointer = await readFile(join(dest.path, '.git'), 'utf8');
  for (const name of ['../../outside', '.git/config']) {
    const content = 'diff --git a/' + name + ' b/' + name + '\nnew file mode 100644\n--- /dev/null\n+++ b/' + name + '\n@@ -0,0 +1 @@\n+outside\n';
    await assert.rejects(applyPrerequisitePatches(dest, [{ taskId: 'confined', base: dest.base, content }], signal), /dependency_patch_conflict/);
  }
  await assert.rejects(readFile(join(temp, 'outside')), { code: 'ENOENT' });
  assert.equal(await readFile(join(dest.path, '.git'), 'utf8'), gitPointer);
  assert.equal(await readFile(join(root, 'tracked.txt'), 'utf8'), 'initial\n');
});

test('auto detects non-Git projects, required needs Git and discovery never broadens a subdirectory or copied .git pointer', async t => {
  const { root, store, temp } = await fixture(t);
  assert.equal(await prepareTaskWorktree(temp, assignment('plain'), signal, store), null);
  await assert.rejects(prepareTaskWorktree(temp, assignment('plain', 'required'), signal, store), /git_worktree_required/);
  assert.equal(await prepareTaskWorktree(root, assignment('off', 'off'), signal, store), null);
  const subdir = join(root, 'sub'); await mkdir(subdir);
  await assert.rejects(prepareTaskWorktree(subdir, assignment('sub'), signal, store), /must_be_repository_root/);
  const copy = join(temp, 'copied'); await mkdir(copy);
  await writeFile(join(copy, '.git'), 'gitdir: ' + join(root, '.git').replaceAll('\\', '/') + '\n');
  await assert.rejects(prepareTaskWorktree(copy, assignment('copy'), signal, store), /workspace_not_registered/);
  await writeFile(join(copy, '.git'), 'gitdir: ../missing\n');
  await assert.rejects(prepareTaskWorktree(copy, assignment('broken'), signal, store), /git_worktree_required/);
});

async function runJob(job: CollabAssignment, root: string, store: string, edit: (path: string, prompt: string) => Promise<void>) {
  job.workspace = root;
  job.task.workspaceEdits ??= true;
  let report: BridgeFrame | undefined;
  let accepted: BridgeFrame | undefined;
  const worker = new CollaborationWorker({ allowedRoots: [root], collaborationRoots: [root], worktreeStore: store,
    isBusy: () => false,
    createRuntime(cwd) {
      assert.notEqual(cwd, root);
      assert.equal(accepted?.path, cwd);
      return new class extends EventEmitter {
        async ensureStarted() {}
        async startTurn(opts: BridgeFrame) {
          assert.equal(opts.cwd, cwd);
          assert.equal(opts.permissionMode, job.task.workspaceEdits ? 'auto' : 'ask');
          await edit(cwd, opts.text);
          this.emit('turn-event', { event: 'turn.final', requestId: opts.requestId, payload: { text: 'done' } });
          this.emit('turn-event', { event: 'turn.ended', requestId: opts.requestId, payload: { reason: 'completed' } });
          return { threadId: 'fixture' };
        }
        async readTurnDiff(): Promise<never> { throw new Error('expected Git patch from worktree'); }
        async respondApproval(approvalId: unknown, approved: boolean) { return { approvalId: String(approvalId), approved }; }
        async stopTurn() { return { stopped: true }; }
        async close() {}
      }();
    },
    send(frame) {
      if (frame.action === 'collab.claim') {
        assert.equal(frame.payload.worktrees, true);
        assert.equal(frame.payload.conflictResolution, true);
      }
      if (frame.action === 'collab.finish') report = frame.payload;
      queueMicrotask(() => {
        if (frame.action === 'collab.worktreeReady') {
          assert.equal(accepted, undefined);
          assert.equal(frame.payload.claimId, job.claimId);
          assert.equal(frame.payload.gitDir, undefined);
          accepted = frame.payload;
        }
        worker.accept({ type: 'relay.response', requestId: frame.requestId, ok: true,
          data: frame.action === 'collab.claim' ? { assignment: job } : { ok: true } });
        if (report) worker.close();
      });
      return true;
    },
  });
  await worker.run();
  assert.ok(report);
  return report;
}

test('the worker advertises worktrees, consumes verified prerequisites before startup and publishes its incremental handoff', async t => {
  const { root, store } = await fixture(t);
  const job = assignment('implement');
  const prerequisite = await prepareTaskWorktree(root, assignment('prepare'), signal, store);
  assert.ok(prerequisite);
  await writeFile(join(prerequisite.path, 'tracked.txt'), 'upstream\n');
  const handoff = (await worktreeHandoff(prerequisite, 'prepare', signal)).result;
  job.patches = [{ taskId: 'prepare', base: prerequisite.base, content: handoff.match(/`{3}diff\n([\s\S]*)`{3}$/)![1] }];
  job.previousResults = ['API handoff\n```diff\ndiff --git a/untrusted b/untrusted\nnew file mode 100644\n--- /dev/null\n+++ b/untrusted\n@@ -0,0 +1 @@\n+should not apply\n```'];
  const report = await runJob(job, root, store, async cwd => {
    assert.equal(await readFile(join(cwd, 'tracked.txt'), 'utf8'), 'upstream\n');
    await assert.rejects(readFile(join(cwd, 'untrusted')), { code: 'ENOENT' });
    await writeFile(join(cwd, 'new.txt'), 'implemented here\n');
  });
  assert.equal(report.status, 'completed');
  assert.match(report.result, /Git worktree: [^\n]+\nBranch: aianywhere\/task-/);
  assert.match(report.result, /diff --git a\/new.txt b\/new.txt/);
  const patch = report.result.match(/`{3}diff\n([\s\S]*)`{3}$/)[1];
  assert.doesNotMatch(patch, /tracked.txt/);
  assert.equal(report.worktreePatchHash, createHash('sha256').update(patch).digest('hex'));
  assert.equal(command(root, 'status', '--porcelain'), '');
});

test('oversized patches retain the native checkout and block completion; non-Git assignments reject native prerequisites', async t => {
  const { root, store, temp } = await fixture(t);
  const large = 'content'.repeat(45000);
  const report = await runJob(assignment('large'), root, store, cwd => writeFile(join(cwd, 'large.txt'), large));
  assert.equal(report.status, 'failed');
  assert.equal(report.worktreePatchHash, undefined);
  assert.match(report.result, /Export it from the retained worktree/);
  const path = report.result.match(/Git worktree: ([^\n]+)/)[1];
  assert.equal(await readFile(join(path, 'large.txt'), 'utf8'), large);
  const nonGit = assignment('review');
  nonGit.patches = [{ taskId: 'upstream', base: command(root, 'rev-parse', 'HEAD'), content: '' }];
  const blocked = await runJob(nonGit, temp, store, async () => { throw new Error('unexpected_runtime'); });
  assert.equal(blocked.status, 'failed');
  assert.equal(blocked.result, 'collab_dependency_requires_git_worktree');
});

test('a writable integrator resolves each three-way merge before later prerequisites and publishes its full snapshot', async t => {
  const { root, store } = await fixture(t);
  const patches: NonNullable<CollabAssignment['patches']> = [];
  for (const id of ['ours', 'theirs', 'last']) {
    const source = await prepareTaskWorktree(root, assignment(id), signal, store);
    assert.ok(source);
    await writeFile(join(source.path, id === 'last' ? 'last.txt' : 'tracked.txt'), id + '\n');
    const handoff = await worktreeHandoff(source, id, signal);
    patches.push({ taskId: id, base: source.base, content: handoff.result.match(/`{3}diff\n([\s\S]*)`{3}$/)![1] });
  }
  for (const scenario of ['ok', 'unresolved', 'markers', 'markers-at-finish', 'read-only', 'ordinary']) {
    const job = assignment(scenario);
    job.allowConflictResolution = scenario === 'ordinary' ? undefined : true;
    job.task.workspaceEdits = scenario !== 'read-only';
    job.patches = patches;
    let turns = 0;
    const report = await runJob(job, root, store, async (cwd, prompt) => {
      turns++;
      if (turns === 1) {
        assert.match(prompt, /"paths":\["tracked.txt"\]/);
        assert.equal(command(cwd, 'ls-files', '-u').split('\n').length, 3);
        if (scenario === 'unresolved') return;
        if (scenario !== 'markers') await writeFile(join(cwd, 'tracked.txt'), 'ours and theirs\n');
        command(cwd, 'add', '--', 'tracked.txt');
      } else {
        assert.equal(await readFile(join(cwd, 'last.txt'), 'utf8'), 'last\n');
        if (scenario === 'markers-at-finish') await writeFile(join(cwd, 'new.txt'), '<<<<<<< unresolved\n');
      }
    });
    if (scenario === 'ok') {
      assert.equal(turns, 2);
      assert.equal(report.status, 'completed');
      assert.equal(report.worktreePatchScope, 'integrated');
      assert.match(report.result, /-initial\n\+ours and theirs/);
      assert.match(report.result, /diff --git a\/last.txt/);
    } else {
      assert.equal(report.status, 'failed');
      assert.equal(report.worktreePatchScope, undefined);
      if (scenario === 'ordinary' || scenario === 'read-only') {
        assert.equal(turns, 0);
        assert.match(report.result, /collab_dependency_patch_conflict/);
      } else assert.match(report.result, /collab_conflict_(?:index_unresolved|markers_remain)/);
    }
  }
  assert.equal(command(root, 'status', '--porcelain'), '');
});
