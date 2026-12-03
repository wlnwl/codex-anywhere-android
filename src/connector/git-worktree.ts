import { isUtf8 } from 'node:buffer';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, mkdtemp, realpath, rm, rmdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { COLLAB_PATCH_MAX_BYTES, type CollabAssignment } from '../shared/collaboration.js';

const run = promisify(execFile);
const inlineBudget = 16 * 1024;
export type TaskWorktree = { path: string; branch: string; base: string; gitDir: string; inheritedTree?: string; integrated?: boolean };
type GitError = Error & { code?: string | number; stderr?: Buffer; stdout?: Buffer };
type GitOptions = { maxBuffer?: number; index?: string; input?: string | Buffer };

// Housekeeping must use this checkout even if the connector was launched from a Git hook.
export function git(cwd: string, args: string[], signal: AbortSignal, options: GitOptions = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_')));
  Object.assign(env, { LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' });
  if (options.index) env.GIT_INDEX_FILE = options.index;
  const command = run('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], {
    cwd, env, signal, encoding: 'buffer', windowsHide: true, maxBuffer: options.maxBuffer ?? 1024 * 1024,
  });
  if (options.input !== undefined) {
    // execFile reports Git's exit status, including a rejection before it consumes stdin.
    command.child.stdin?.on('error', () => {});
    command.child.stdin?.end(options.input);
  }
  return command;
}

export function key(...ids: string[]) {
  return createHash('sha256').update(JSON.stringify(ids)).digest('hex').slice(0, 24);
}

export async function registeredGitBase(cwd: string, signal: AbortSignal, optional = false) {
  let root: string;
  try {
    const { stdout } = await git(cwd, ['rev-parse', '--show-toplevel'], signal);
    root = await realpath(stdout.toString().trimEnd());
  } catch (error) {
    const reason = error as GitError;
    signal.throwIfAborted();
    if (optional && reason.stderr?.toString().startsWith('fatal: not a git repository (or any')) return null;
    if (reason.code === 'ENOENT') throw new Error('collab_git_unavailable');
    throw new Error('collab_git_worktree_required');
  }
  if (relative(root, await realpath(cwd))) throw new Error('collab_git_project_must_be_repository_root');

  // A copied .git pointer must not turn an unrelated repository into an allowed project.
  const registered = (await git(root, ['worktree', 'list', '--porcelain', '-z'], signal)).stdout.toString().split('\0');
  if (!registered.some(field => field.startsWith('worktree ') && !relative(root, field.slice(9)))) {
    throw new Error('collab_git_workspace_not_registered');
  }
  const initial = (await git(root, ['rev-parse', '--verify', 'HEAD^{commit}'], signal).catch(() => {
    throw new Error('collab_git_committed_base_required');
  })).stdout.toString().trim();
  return { root, initial };
}

export async function prepareTaskWorktree(cwd: string, assignment: CollabAssignment, signal: AbortSignal,
  store = join(process.env.BRIDGE_STATE_DIR || join(homedir(), '.aianywhere'), 'worktrees')): Promise<TaskWorktree | null> {
  const mode = assignment.task.worktreeMode;
  if (!mode || mode === 'off') return null;
  if (mode !== 'auto' && mode !== 'required') throw new Error('collab_invalid_worktree_mode');
  const checkout = await registeredGitBase(cwd, signal, mode === 'auto');
  if (!checkout) return null;
  const { root, initial } = checkout;
  const expected = assignment.task.publicationId ? assignment.task.gitBaseline : undefined;
  if (expected && initial !== expected) throw new Error('collab_publication_baseline_mismatch');
  const baseRef = 'refs/aianywhere/bases/' + key(assignment.projectId, assignment.task.workflowId ?? assignment.task.id);
  // The first connector to claim a task pins the local workflow base; parallel claims read the winner.
  try { await git(root, ['update-ref', baseRef, initial, ''], signal); }
  catch { signal.throwIfAborted(); }
  const base = (await git(root, ['rev-parse', '--verify', baseRef + '^{commit}'], signal)).stdout.toString().trim();
  if (expected && base !== expected) throw new Error('collab_publication_baseline_mismatch');

  await mkdir(store, { recursive: true, mode: 0o700 });
  if (!(await lstat(store)).isDirectory()) throw new Error('collab_git_worktree_store_invalid');
  const directory = await realpath(store);
  const rel = relative(root, directory);
  if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)) throw new Error('collab_git_store_inside_project');
  const id = key(assignment.projectId, assignment.task.id, assignment.claimId);
  const branch = 'aianywhere/task-' + id;
  const path = await mkdtemp(join(directory, id + '-'));
  // No --force or branch reset: earlier attempts and user-created branches remain recoverable.
  await git(root, ['worktree', 'add', '-b', branch, path, base], signal);
  const gitDir = (await git(path, ['rev-parse', '--absolute-git-dir'], signal)).stdout.toString().trimEnd();
  return { path, base, branch, gitDir };
}

async function unmergedFiles(tree: TaskWorktree, signal: AbortSignal) {
  const result = await git(tree.path, ['--git-dir', tree.gitDir, '--work-tree', tree.path,
    'diff', '--name-only', '--diff-filter=U', '-z'], signal);
  return result.stdout.toString().split('\0').filter(Boolean);
}

async function checkConflictMarkers(tree: TaskWorktree, signal: AbortSignal, index?: string) {
  try {
    await git(tree.path, ['--git-dir', tree.gitDir, '--work-tree', tree.path, 'diff', '--no-color', '--check', tree.base, '--', '.'],
      signal, { index });
  } catch (error) {
    signal.throwIfAborted();
    const failure = error as GitError;
    if (failure.stdout?.includes('leftover conflict marker')) throw new Error('collab_conflict_markers_remain');
    if (failure.code !== 2) throw error; // Other --check warnings, e.g. whitespace, do not change merge status.
  }
}

export async function applyPrerequisitePatches(tree: TaskWorktree, patches: NonNullable<CollabAssignment['patches']>, signal: AbortSignal,
  resolveConflict?: (taskId: string, paths: string[]) => Promise<void>) {
  const unique = new Map<string, string>();
  for (const { taskId, base, content } of patches) {
    if (base !== tree.base) throw new Error('collab_dependency_base_mismatch: ' + taskId);
    if (!content.startsWith('diff --git ') || Buffer.byteLength(content) > COLLAB_PATCH_MAX_BYTES
      || (unique.has(taskId) && unique.get(taskId) !== content)) throw new Error('collab_invalid_dependency_patch: ' + taskId);
    unique.set(taskId, content);
  }
  const repo = ['--git-dir', tree.gitDir, '--work-tree', tree.path];
  // --index checks both the private index and checkout and enforces Git's path protections.
  const apply = [...repo, 'apply', '--index', '--whitespace=nowarn'];
  for (const [taskId, input] of unique) {
    try {
      await git(tree.path, [...apply, '--check', '-'], signal, { input });
    } catch {
      signal.throwIfAborted();
      try { await git(tree.path, [...apply, '--reverse', '--check', '-'], signal, { input }); }
      catch {
        signal.throwIfAborted();
        if (!resolveConflict) throw new Error('collab_dependency_patch_conflict: ' + taskId);
        tree.integrated = true;
        delete tree.inheritedTree;
        try { await git(tree.path, [...apply, '--3way', '-'], signal, { input }); }
        catch (error) {
          signal.throwIfAborted();
          const files = await unmergedFiles(tree, signal);
          const failure = error as GitError;
          if (failure.code !== 1 || !files.length || /^error: /m.test(failure.stderr?.toString() ?? '')) {
            throw new Error('collab_dependency_patch_conflict: ' + taskId);
          }
          await resolveConflict(taskId, files);
          if ((await unmergedFiles(tree, signal)).length) throw new Error('collab_conflict_index_unresolved');
          await checkConflictMarkers(tree, signal);
        }
      }
      continue;
    }
    await git(tree.path, [...apply, '-'], signal, { input });
  }
  // Cleanly replayed dependencies become the baseline for a delta. A three-way resolution needs a full snapshot.
  if (!tree.integrated) tree.inheritedTree = (await git(tree.path, [...repo, 'write-tree'], signal)).stdout.toString().trim();
}

export async function captureWorktreePatch(tree: TaskWorktree, baseline: string, signal: AbortSignal, requireResolved = tree.integrated,
  allowedPaths?: string[]) {
  // Start with the actual staging state and mark untracked, non-ignored files as intent-to-add
  // in a private index. The worker's real index and user-created commits stay untouched.
  if (relative(tree.path, await realpath(tree.path))) throw new Error('collab_git_worktree_moved');
  if (requireResolved && (await unmergedFiles(tree, signal)).length) throw new Error('collab_conflict_index_unresolved');
  const repository = ['--git-dir', tree.gitDir, '--work-tree', tree.path];
  const temp = await mkdtemp(join(tree.gitDir, 'ai-index-'));
  const index = join(temp, 'index');
  try {
    await copyFile(join(tree.gitDir, 'index'), index);
    await git(tree.path, [...repository, 'add', ...(allowedPaths ? [] : ['--intent-to-add']), '--all', '--', '.'], signal, { index });
    const snapshot = allowedPaths ? ['--cached', '--ignore-submodules=none'] : [];
    if (allowedPaths) {
      const { stdout } = await git(tree.path, [...repository, 'diff', ...snapshot, '--name-only', '--no-renames', '-z', baseline, '--', '.'], signal, { index });
      if (!isUtf8(stdout) || stdout.toString('utf8').split('\0').some(path => path &&
        !allowedPaths.some(allowed => path === allowed || path.startsWith(allowed + '/')))) {
        throw new Error('collab_publication_path_out_of_scope');
      }
    }
    if (requireResolved) await checkConflictMarkers(tree, signal, index);
    return (await git(tree.path, [...repository, 'diff', ...snapshot, '--no-color', '--binary', '--no-ext-diff', '--no-textconv',
      '--src-prefix=a/', '--dst-prefix=b/', baseline, '--', '.'], signal, { index, maxBuffer: COLLAB_PATCH_MAX_BYTES })).stdout;
  } finally {
    await rm(index, { force: true });
    await rm(index + '.lock', { force: true });
    await rmdir(temp);
  }
}

export async function worktreeHandoff(tree: TaskWorktree, result: string, signal: AbortSignal, allowedPaths?: string[]): Promise<{
  result: string; worktreePatchHash?: string; worktreePatch?: string; needsExport?: boolean;
}> {
  const summary = result + '\n\nGit worktree: ' + tree.path + '\nBranch: ' + tree.branch + '\nBase: ' + tree.base;
  try {
    const patch = await captureWorktreePatch(tree, tree.inheritedTree ?? tree.base, signal, tree.integrated, allowedPaths);
    if (!patch.length) return { result: summary };
    if (isUtf8(patch)) {
      const content = patch.toString('utf8');
      const hash = createHash('sha256').update(patch).digest('hex');
      const inline = summary + '\n\n```diff\n' + content + '```';
      if (patch.length <= inlineBudget && Buffer.byteLength(JSON.stringify(inline)) <= 32 * 1024) {
        return { result: inline, worktreePatchHash: hash };
      }
      return { result: summary + '\nA verified Git patch is available to downstream native workers (' + patch.length + ' bytes).',
        worktreePatchHash: hash, worktreePatch: content };
    }
  } catch (error) {
    signal.throwIfAborted();
    if ((error as GitError).code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw error;
  }
  return { needsExport: true, result: summary + '\nThe complete patch exceeds the sharing limit or contains non-UTF-8 text. Export it from the retained worktree before integrating.' };
}
