import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, posix, win32 } from 'node:path';
import { COLLAB_PROJECT_MAX_FILES, taskPrerequisites, type CollabAssignment, type CollabFile, type CollabProject, type CollabTask } from '../shared/collaboration.js';
import { MAX_FRAME_BYTES } from '../shared/protocol.js';

const RESULT_BYTES = 32 * 1024;
const RESULT_TRUNCATED = '[…truncated…]\n';
const LOST_WORKER = 'Connector disconnected before reporting a result. Check the local run before retrying.';
const RELAY_RESTARTED = 'Relay restarted before receiving a result. Check the local run before retrying.';

type Claim = { claimId: string; deviceIdentity: string };
type BoardState = {
  version: 1;
  projects: CollabProject[];
  // Bind membership to the approved key, even if an operator later reuses its route name.
  bindings: Record<string, Record<string, string>>;
  claims: Record<string, Claim>;
};
type Payload = Record<string, unknown>;
type ResolveFiles = (projectId: string, ids: string[]) => CollabFile[];

function textField(value: unknown, limit: number, optional = false) {
  if (optional && value == null) return '';
  if (typeof value !== 'string' || (!optional && !value.trim()) || value.length > limit) {
    throw new Error('collab_invalid_text');
  }
  return value.trim();
}

function boundedResult(value: unknown) {
  if (typeof value !== 'string') throw new Error('collab_invalid_result');
  if (Buffer.byteLength(JSON.stringify(value)) <= RESULT_BYTES) return value;
  // Preserve the final answer when a worker returns an entire transcript.
  let left = 0, right = value.length;
  while (left < right) {
    const mid = Math.floor((left + right) / 2);
    if (Buffer.byteLength(JSON.stringify(RESULT_TRUNCATED + value.slice(mid))) <= RESULT_BYTES) right = mid;
    else left = mid + 1;
  }
  if (left && /[\uDC00-\uDFFF]/.test(value[left] || '')) left++;
  return RESULT_TRUNCATED + value.slice(left);
}

function getProject(state: BoardState, id: unknown) {
  const project = state.projects.find(item => item.id === id);
  if (!project) throw new Error('collab_project_not_found');
  return project;
}

function getTask(project: CollabProject, id: unknown) {
  const task = project.tasks.find(item => item.id === id);
  if (!task) throw new Error('collab_task_not_found');
  return task;
}

function failTask(task: CollabTask, reason: string) {
  delete task.approval;
  task.status = 'failed';
  task.result = reason;
  task.updatedAt = Date.now();
}

function previousResults(project: CollabProject, current: CollabTask) {
  const dependencies = taskPrerequisites(current);
  if (current.workflowId) {
    // Each result is bounded on receipt. Preserve every worker's complete handoff and patch.
    return dependencies.map(id => {
      const previous = getTask(project, id);
      return [previous.title, previous.scope, previous.result].filter(Boolean).join('\n');
    });
  }
  const dependency = dependencies[0];
  let remaining = RESULT_BYTES;
  const results: string[] = [];
  const completed = project.tasks.filter(item => item.status === 'completed' && (item.result || item.id === dependency))
    .sort((a, b) => Number(b.id === dependency) - Number(a.id === dependency) || b.updatedAt - a.updatedAt);
  for (const task of completed) {
    if (remaining <= 0) break;
    // A transcript can contain code points encoded as four bytes. Keep the
    // selected excerpts small enough to leave space for project files as well.
    const text = task.title + '\n' + task.result;
    const result = task.id === dependency ? text : text.slice(0, Math.min(8192, remaining / 4));
    if (!result) break;
    results.push(result);
    remaining -= Buffer.byteLength(result);
  }
  return results.reverse();
}

export class CollaborationBoard {
  private state: BoardState = { version: 1, projects: [], bindings: {}, claims: {} };

  constructor(readonly path: string | null, private resolveFiles: ResolveFiles) {
    if (!path || !existsSync(path)) return;
    const saved = JSON.parse(readFileSync(path, 'utf8')) as BoardState;
    if (saved.version !== 1 || !Array.isArray(saved.projects) || !saved.bindings || !saved.claims) {
      throw new Error('collab_invalid_store');
    }
    this.state = saved;
    let recovered = false;
    for (const project of saved.projects) for (const task of project.tasks) {
      if (task.status !== 'running') continue;
      failTask(task, RELAY_RESTARTED);
      delete saved.claims[task.id];
      recovered = true;
    }
    if (recovered) this.commit(saved);
  }

  projectExists(id: unknown) {
    return this.state.projects.some(item => item.id === id);
  }

  deleteProject(id: unknown) {
    const projectId = textField(id, 128);
    const project = this.state.projects.find(item => item.id === projectId);
    if (!project) return projectId; // Retrying a committed deletion can still clean up its files.
    if (project.tasks.some(task => task.status === 'running')) throw new Error('collab_project_busy');
    const state = structuredClone(this.state);
    state.projects = state.projects.filter(item => item.id !== projectId);
    delete state.bindings[projectId];
    for (const task of project.tasks) delete state.claims[task.id];
    this.commit(state);
    return projectId;
  }

  fileInUse(projectId: unknown, fileId: unknown) {
    return getProject(this.state, projectId).tasks.some(task =>
      (task.status === 'running' || task.status === 'queued') && task.fileIds.some(id => id === fileId));
  }

  list() { return { projects: this.state.projects }; }

  edit(action: string, payload: Payload, identityForRoute: (route: string) => string | undefined) {
    const state = structuredClone(this.state);
    if (action === 'collab.createProject') {
      const project: CollabProject = { id: randomUUID(), name: textField(payload.name, 120),
        context: textField(payload.context, 16_384, true), members: [], tasks: [], createdAt: Date.now() };
      state.projects.push(project);
      state.bindings[project.id] = {};
      this.commit(state);
      return { project };
    }
    const project = getProject(state, payload.projectId);
    if (action === 'collab.configureMember') {
      const deviceId = textField(payload.deviceId, 128);
      if (typeof payload.enabled !== 'boolean') throw new Error('collab_invalid_member');
      const workspace = textField(payload.workspace, 4096, !payload.enabled);
      const remove = !workspace && !payload.enabled;
      if (!remove && !posix.isAbsolute(workspace) && !win32.isAbsolute(workspace)) throw new Error('collab_workspace_absolute_required');
      if (project.tasks.some(task => task.status === 'running' && task.deviceId === deviceId)) throw new Error('collab_member_busy');
      const existing = project.members.findIndex(member => member.deviceId === deviceId);
      if (existing >= 0) project.members.splice(existing, 1);
      const identity = remove ? undefined : identityForRoute(deviceId);
      if (remove) {
        delete state.bindings[project.id]['route:' + deviceId];
      } else {
        if (!identity) throw new Error('collab_connector_not_approved');
        state.bindings[project.id]['route:' + deviceId] = identity;
        project.members.push({ deviceId, workspace, enabled: payload.enabled });
      }
    } else if (action === 'collab.addTask' || action === 'collab.addWorkflow') {
      const targetDeviceId = payload.targetDeviceId == null || payload.targetDeviceId === ''
        ? null : textField(payload.targetDeviceId, 128);
      if (targetDeviceId && !project.members.some(member => member.deviceId === targetDeviceId)) throw new Error('collab_unknown_target');
      const dependsOnTaskId = payload.dependsOnTaskId == null || payload.dependsOnTaskId === ''
        ? null : getTask(project, payload.dependsOnTaskId).id;
      const ids = payload.fileIds ?? [];
      if (!Array.isArray(ids) || ids.length > COLLAB_PROJECT_MAX_FILES || ids.some(id => typeof id !== 'string' || id.length > 128)) throw new Error('collab_invalid_files');
      const fileIds: string[] = ids;
      this.resolveFiles(project.id, fileIds);
      const now = Date.now();
      const task: CollabTask = { id: randomUUID(), title: textField(payload.title, 160),
        instructions: textField(payload.instructions, 16_384, true), targetDeviceId, dependsOnTaskId, fileIds,
        status: 'queued', deviceId: null, result: '', createdAt: now, updatedAt: now };
      if (action === 'collab.addWorkflow') {
        const workflowId = textField(payload.workflowId, 64);
        if (!/^[0-9a-f-]{36}$/i.test(workflowId)) throw new Error('collab_invalid_workflow');
        if (project.tasks.some(item => item.workflowId === workflowId)) return {project};
        const parts = payload.parts;
        if (!Array.isArray(parts) || parts.length < 2 || parts.length > 8 || !targetDeviceId) throw new Error('collab_invalid_workflow');
        const expectedOutput = textField(payload.expectedOutput, 2048);
        task.workspaceEdits = payload.workspaceEdits === true;
        const seen = new Set<string>();
        const contributors = parts.map((part): CollabTask => {
          const device = textField(part?.deviceId, 128);
          if (seen.has(device) || !project.members.some(member => member.deviceId === device)) throw new Error('collab_distinct_workers_required');
          seen.add(device);
          return { ...task, id: randomUUID(), workflowId, expectedOutput, scope: textField(part.scope, 2048),
            targetDeviceId: device, title: task.title + ' · ' + (seen.size) };
        });
        project.tasks.push(...contributors, { ...task, workflowId, expectedOutput, title: task.title + ' · ' + '集成 / Integration',
          scope: 'Integrate all contributor changes in this workspace. Use the handoffs and patches, resolve overlaps, run the acceptance checks and report outstanding conflicts.',
          prerequisiteIds: contributors.map(item => item.id) });
      } else project.tasks.push(task);
    } else if (action === 'collab.decideApproval') {
      const task = getTask(project, payload.taskId);
      const approval = task.approval;
      if (task.status !== 'running' || !approval || approval.id !== payload.approvalId) throw new Error('collab_approval_expired');
      if (payload.decision !== 'allow' && payload.decision !== 'deny') throw new Error('collab_invalid_decision');
      if (approval.decision && approval.decision !== payload.decision) throw new Error('collab_approval_decided');
      approval.decision = payload.decision;
      task.updatedAt = Date.now();
    } else if (action === 'collab.retryTask') {
      const task = getTask(project, payload.taskId);
      if (task.status !== 'failed') throw new Error('collab_task_not_failed');
      this.resolveFiles(project.id, task.fileIds);
      task.status = 'queued';
      task.deviceId = null;
      task.result = '';
      task.updatedAt = Date.now();
      delete state.claims[task.id];
    } else throw new Error('unsupported_relay_action');
    this.commit(state);
    return { project };
  }

  claim(deviceId: string, deviceIdentity: string): { assignment: CollabAssignment | null } {
    let selected: { project: CollabProject; task: CollabTask; workspace: string } | undefined;
    for (const project of this.state.projects) {
      if (project.tasks.some(task => task.status === 'running' && task.deviceId === deviceId)) return { assignment: null };
      if (this.state.bindings[project.id]['route:' + deviceId] !== deviceIdentity) continue;
      const member = project.members.find(entry => entry.deviceId === deviceId && entry.enabled);
      if (!member) continue;
      for (const task of project.tasks) {
        if (task.status !== 'queued' || (task.targetDeviceId && task.targetDeviceId !== deviceId)) continue;
        if (taskPrerequisites(task).some(id => !project.tasks.some(item => item.id === id && item.status === 'completed'))) continue;
        if (!selected || task.createdAt < selected.task.createdAt) selected = { project, task, workspace: member.workspace };
      }
    }
    if (!selected) return { assignment: null };
    const files = this.resolveFiles(selected.project.id, selected.task.fileIds);
    const state = structuredClone(this.state);
    const project = getProject(state, selected.project.id);
    const task = getTask(project, selected.task.id);
    const claimId = randomUUID();
    state.claims[task.id] = { claimId, deviceIdentity };
    task.status = 'running';
    task.deviceId = deviceId;
    task.updatedAt = Date.now();
    this.commit(state);
    return { assignment: { projectId: project.id, projectName: project.name, workspace: selected.workspace,
      context: project.context, task, claimId, files, previousResults: previousResults(project, task) } };
  }

  pollApproval(deviceId: string, deviceIdentity: string, payload: Payload) {
    const task = getTask(getProject(this.state, payload.projectId), payload.taskId);
    const claim = this.state.claims[task.id];
    if (task.status !== 'running' || !claim || claim.claimId !== payload.claimId ||
        claim.deviceIdentity !== deviceIdentity || task.deviceId !== deviceId) throw new Error('collab_claim_mismatch');
    const id = textField(payload.approvalId, 64);
    const summary = textField(payload.summary, 4096);
    if (task.approval?.id === id) {
      if (task.approval.summary !== summary) throw new Error('collab_approval_mismatch');
      return { decision: task.approval.decision, changed: false };
    }
    if (task.approval?.decision === null) throw new Error('collab_approval_pending');
    const state = structuredClone(this.state);
    const current = getTask(getProject(state, payload.projectId), task.id);
    current.approval = { id, summary, decision: null };
    current.updatedAt = Date.now();
    this.commit(state);
    return { decision: null, changed: true };
  }

  finish(deviceId: string, deviceIdentity: string, payload: Payload) {
    const existing = getTask(getProject(this.state, payload.projectId), payload.taskId);
    const claim = this.state.claims[existing.id];
    if (!claim || claim.claimId !== payload.claimId || claim.deviceIdentity !== deviceIdentity || existing.deviceId !== deviceId) {
      throw new Error('collab_claim_mismatch');
    }
    const status = payload.status;
    if (status !== 'completed' && status !== 'failed') throw new Error('collab_invalid_status');
    const result = boundedResult(payload.result);
    if (existing.status === status && existing.result === result) return { ok: true };
    if (existing.status !== 'running') throw new Error('collab_task_not_running');
    const state = structuredClone(this.state);
    const task = getTask(getProject(state, payload.projectId), payload.taskId);
    task.status = status;
    delete task.approval;
    task.result = result;
    task.updatedAt = Date.now();
    this.commit(state);
    return { ok: true };
  }

  disconnected(claimId: string) {
    for (const project of this.state.projects) {
      const existing = project.tasks.find(task => task.status === 'running' && this.state.claims[task.id]?.claimId === claimId);
      if (!existing) continue;
      const state = structuredClone(this.state);
      const task = getTask(getProject(state, project.id), existing.id);
      failTask(task, LOST_WORKER);
      delete state.claims[task.id];
      this.commit(state);
      return true;
    }
    return false;
  }

  private commit(state: BoardState) {
    // Reserve room for terminal results so a full board remains finishable.
    const pending = state.projects.reduce((sum, p) => sum + p.tasks.filter(task =>
      task.status === 'queued' || task.status === 'running').length, 0);
    if (Buffer.byteLength(JSON.stringify(state.projects)) + pending * (RESULT_BYTES + 1024) > MAX_FRAME_BYTES * 0.9) {
      throw new Error('collab_board_full');
    }
    if (this.path) {
      mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
      const tmp = this.path + '.' + process.pid + '.tmp';
      writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
      renameSync(tmp, this.path);
    }
    this.state = state;
  }
}
