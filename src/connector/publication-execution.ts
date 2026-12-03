import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { CollabTask } from '../shared/collaboration.js';
import { gitCommit, publicationPath } from '../shared/publication-plan.js';
import { resolveAntigravityExecutable } from './antigravity-executable.js';
import { registeredGitBase } from './git-worktree.js';
import { boundedUtf8 } from './turn-diffs.js';
import { resolveAllowedWorkspace } from './workspace-policy.js';

export type PublicationWorkspace = { projectId: string; workspace: string };
type Baseline = { head: string } | { blocker: 'workspace_unavailable' | 'git_baseline_missing' };

export class PublicationBaselines {
  private cache = new Map<string, { checked: number; result: Baseline }>();
  async report(requested: PublicationWorkspace[], roots: string[], collaborationRoots: string[], signal: AbortSignal) {
    const active = new Set(requested.map(entry => entry.workspace));
    for (const key of this.cache.keys()) if (!active.has(key)) this.cache.delete(key);
    const rows = [];
    for (const entry of requested) {
      let cached = this.cache.get(entry.workspace);
      if (!cached || Date.now() - cached.checked >= 30_000) {
        let result: Baseline = { blocker: 'workspace_unavailable' };
        try {
          if (!isAbsolute(entry.workspace)) throw new Error('absolute_path_required');
          const cwd = resolveAllowedWorkspace(roots, resolveAllowedWorkspace(collaborationRoots, entry.workspace));
          if ((await stat(cwd)).isDirectory()) {
            result = { blocker: 'git_baseline_missing' };
            const checkout = await registeredGitBase(cwd, signal);
            if (checkout && gitCommit.test(checkout.initial)) result = { head: checkout.initial };
          }
        } catch { signal.throwIfAborted(); }
        cached = { checked: Date.now(), result };
        this.cache.set(entry.workspace, cached);
      }
      rows.push({ ...entry, ...cached.result });
    }
    return rows;
  }
}

export function publicationAccess(task: CollabTask, canWrite: boolean) {
  if (!task.publicationId && !task.publicationRole) return undefined;
  if (!task.publicationId || !['work','review','planner'].includes(task.publicationRole ?? '') || task.roomMessageId ||
      task.reviewOfTaskId || task.resumeAfterReviewId || task.webSearch) throw new Error('collab_publication_invalid_assignment');
  if (task.workspaceEdits === false && task.worktreeMode === 'off') return 'read';
  if (!canWrite || task.publicationRole !== 'work' || task.workspaceEdits !== true || task.worktreeMode !== 'required' ||
      !gitCommit.test(task.gitBaseline ?? '') || !task.allowedPaths?.length) throw new Error('collab_publication_invalid_assignment');
  for (const p of task.allowedPaths) if (publicationPath(p) !== p) throw new Error('collab_publication_invalid_path');
  return 'write';
}

// Report only a recognized command name and the runtime's integer exit status. Arguments may contain private values.
export function observedPublicationTest(raw: unknown, exitCode: unknown) {
  if (typeof raw !== 'string' || typeof exitCode !== 'number' || !Number.isSafeInteger(exitCode) || Math.abs(exitCode) > 2147483648) return;
  const wrapper = /^(?:(?:\/[\w/-]+\/)?(?:ba|z)?sh -lc|(?:"[^"\r\n]+[\\/](?:pwsh|powershell)\.exe"|(?:[\w:\\/-]+[\\/])?(?:pwsh|powershell)(?:\.exe)?)(?: -NoProfile)? -Command) (["'])([^"'\r\n]+)\1$/i;
  const command = wrapper.exec(raw)?.[2] ?? raw;
  const gradle = /^(?:\.[\\/])?gradlew(?:\.bat)? (?:(?::[\w-]+)*:)?(test(?:[A-Z][A-Za-z0-9]*UnitTest)?|connected(?:[A-Z][A-Za-z0-9]*)?AndroidTest)$/.exec(command.trim());
  if (gradle) return { command: 'gradlew ' + gradle[1], exitCode };
  const safe = /^(npm(?:\.cmd)? (?:test|run (?:test|typecheck|check)(?::(?:unit|integration|e2e|web|node|extension|test|docs))?)|(?:pnpm|yarn) (?:test|typecheck|check)|node --test|pytest|python(?:3)? -m pytest|go test|cargo test|dotnet test)(?: --)?(?: [\w./][\w./@:-]*)*$/i.exec(command.trim());
  if (safe) return { command: safe[1].toLowerCase().replace('npm.cmd', 'npm'), exitCode };
}

const run = promisify(execFile);
export function publicationEnvironment() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('BRIDGE_')));
}

export function publicationAgyArgs(cwd: string, paths: string[]) {
  const settings = { toolPermission: 'request-review', allowNonWorkspaceAccess: false, permissions: {
    allow: paths.map(path => 'write_file(' + resolve(cwd, path) + ')'),
    ask: [], deny: ['command(*)', 'unsandboxed(*)', 'read_url(*)', 'download_url(*)', 'execute_url(*)', 'mcp(*)',
      ...(!paths.length ? ['write_file(*)'] : [])],
  } };
  const schema = { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false };
  return ['--sandbox', '--disable-slash-commands', ...(paths.length ? ['--mode', 'accept-edits'] : []),
    '--settings', JSON.stringify(settings), '--input-format', 'stream-json', '--output-format', 'stream-json', '--json-schema', JSON.stringify(schema)];
}

export function agyPublicationFailure(detail: unknown) {
  if (typeof detail === 'string') {
    const lines = detail.trim().split(/\r?\n/).slice(-8);
    if (lines.some(line => /^(?:error:\s*)?(?:unauthenticated|authentication required|not logged in|HTTP 401(?: Unauthorized)?)[.!]?$/i.test(line.trim()))) {
      return 'collab_agy_publication_login_required';
    }
    if (lines.some(line => /^(?:error:\s*)?(?:unexpected EOF|EOF|ECONNRESET|ETIMEDOUT)[.!]?$/i.test(line.trim()) ||
        /(?:transport|connection|upstream|request|rpc|Post "https?:\/\/)[^\n]{0,500}(?:unexpected EOF|: EOF|connection reset by peer|i\/o timeout)\s*$/i.test(line))) {
      return 'collab_agy_publication_network_error';
    }
  }
  return 'collab_agy_publication_process_failed';
}

export async function runPublicationAgy(bin: string, cwd: string, prompt: string, paths: string[], signal: AbortSignal) {
  const command = run(await resolveAntigravityExecutable(bin), publicationAgyArgs(cwd, paths),
    { cwd, signal, env: publicationEnvironment(), encoding: 'utf8', windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
  command.child.stdin?.on('error', () => {});
  command.child.stdin?.end(JSON.stringify({ event: 'user', message: { content: prompt +
    '\nPut your complete response in the text field. When the task requests JSON, put that JSON document in text.' } }) + '\n');
  const { stdout } = await command.catch(error => {
    signal.throwIfAborted();
    throw new Error(agyPublicationFailure(error.stderr));
  });
  let answer;
  try { answer = stdout.trim().split(/\r?\n/).map(line => JSON.parse(line)).find(event => event.event === 'result')?.result; }
  catch { throw new Error('collab_agy_publication_invalid_response'); }
  if (answer?.status && answer.status !== 'SUCCESS') throw new Error(agyPublicationFailure(answer.error?.message ?? answer.error));
  if (answer?.status !== 'SUCCESS' || typeof answer.structured_output?.text !== 'string') throw new Error('collab_agy_publication_invalid_response');
  const bounded = boundedUtf8(answer.structured_output.text, 8192);
  return bounded.text + (bounded.truncated ? '\n… [truncated]' : '');
}
