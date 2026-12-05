import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, win32 } from 'node:path';
import { COLLAB_PATCH_MAX_BYTES, COLLAB_PROJECT_MAX_FILES, COLLAB_ROOM_MAX_CALL_DEPTH, COLLAB_ROOM_MAX_MESSAGES, COLLAB_ROOM_MAX_TURNS, COLLAB_ROOM_MAX_TARGETS, COLLAB_ROOM_MAX_TEXT, taskPrerequisites, type CollabAssignment, type CollabFile, type CollabProject, type CollabTask } from '../shared/collaboration.js';
import { parseCollaborationPlan } from '../shared/collaboration-plan.js';
import type { CollabPublication } from '../shared/collaboration.js';
import { parsePublicationReview, publicationMemberIssue, publicationPathsOverlap } from '../shared/publication-plan.js';
import { executePublication, frozenSources, planPublication, proposePublication, publicationRouteIssue, type PubMember, type PublicationSources } from './task-publications.js';
import { defaultRoomResponders, resolveRoomMentions, roomAgentCalls, type AgentMentionTarget } from '../shared/agent-mentions.js';
import { MAX_FRAME_BYTES } from '../shared/protocol.js';
import { replaceFileSync } from './replace-file.js';

const RESULT_BYTES = 32 * 1024;
const ROOM_BYTES = 1024 * 1024;
const RESULT_TRUNCATED = '[…truncated…]\n';
const LOST_WORKER = 'Connector disconnected before reporting a result. Check the local run before retrying.';
const RELAY_RESTARTED = 'Relay restarted before receiving a result. Check the local run before retrying.';

const planIntegration = 'Integrate the completed steps using their handoffs and patches, verify the acceptance criteria and report remaining conflicts.';
const workflowIntegration = 'Integrate all contributor changes in this workspace. Use the handoffs and patches, resolve overlaps, run the acceptance checks and report outstanding conflicts.';

type Claim = { claimId: string; deviceIdentity: string; allowConflictResolution?: true };
type BoardState = {
  version: 1;
  projects: CollabProject[];
  // Bind membership to the approved key, even if an operator later reuses its route name.
  bindings: Record<string, Record<string, string>>;
  claims: Record<string, Claim>;
  publicationSources?: Record<string, PublicationSources>;
};
type Payload = Record<string, unknown>;
type ResolveFiles = (projectId: string, ids: string[]) => CollabFile[];
type RoomDirectory = { agents: (projectId?: string) => readonly PubMember[]; identityForRoute: (id: string) => string | undefined };

function roomMembers<T extends AgentMentionTarget>(project: CollabProject, bindings: Record<string, string>, agents: readonly T[],
  identityForRoute: RoomDirectory['identityForRoute']) {
  return agents.filter(agent => project.members.some(member => member.enabled && member.deviceId === agent.id) &&
    !!bindings['route:' + agent.id] && bindings['route:' + agent.id] === identityForRoute(agent.id));
}

function roomTask(messageId: string, callerName: string, agent: AgentMentionTarget, instructions: string, webSearch: boolean): CollabTask {
  const now = Date.now();
  return { id: randomUUID(), roomMessageId: messageId, roomAgentName: agent.roomName ?? agent.name, ...(webSearch && { webSearch }),
    title: 'Group chat · ' + callerName, instructions, targetDeviceId: agent.id, worktreeMode: 'off',
    workspaceEdits: false, status: 'queued', deviceId: null, fileIds: [], result: '', createdAt: now, updatedAt: now };
}

function roomSize(project: CollabProject, replies: CollabTask[]) {
  return Buffer.byteLength(JSON.stringify(project.roomMessages ?? [])) + Buffer.byteLength(JSON.stringify(replies)) +
    replies.filter(task => task.status === 'queued' || task.status === 'running').length * RESULT_BYTES;
}

function publicationConflict(project: CollabProject, candidate: CollabTask) {
  const mayWrite = (task: CollabTask) =>
    !task.roomMessageId && !task.reviewOfTaskId && !task.targetDeviceId?.startsWith('api:') && task.workspaceEdits !== false;
  return project.tasks.some((active) => {
    if (active.status !== 'running' || !(active.publicationId || candidate.publicationId)) return false;
    if (active.publicationId && candidate.publicationId) {
      if (
        active.publicationId === candidate.publicationId ||
        active.publicationRole !== 'work' ||
        candidate.publicationRole !== 'work' ||
        (!active.workspaceEdits && !candidate.workspaceEdits)
      )
        return false;
      return publicationPathsOverlap(
        active.allowedPaths ?? active.scope?.split('\n') ?? [],
        candidate.allowedPaths ?? candidate.scope?.split('\n') ?? []
      );
    }
    return mayWrite(active) && mayWrite(candidate);
  });
}

function textField(value: unknown, limit: number, optional = false) {
  if (optional && value == null) return '';
  if (typeof value !== 'string' || (!optional && !value.trim()) || value.length > limit) {
    throw new Error('collab_invalid_text');
  }
  return value.trim();
}

function wantsWebSearch(value: unknown) {
  if (value !== undefined && typeof value !== 'boolean') throw new Error('collab_invalid_web_search');
  return value === true;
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

function enqueueReview(project: CollabProject, source: CollabTask) {
  if (!project.reviewDeviceId || source.status !== 'failed' || source.reviewOfTaskId || source.roomMessageId || source.publicationId ||
      project.tasks.some(task => task.reviewOfTaskId === source.id)) return;
  const now = Date.now();
  project.tasks.push({ id: randomUUID(), title: '复查 / Review · ' + source.title,
    instructions: 'Inspect the failed attempt and determine whether the source task can safely resume.',
    targetDeviceId: project.reviewDeviceId, reviewOfTaskId: source.id, workspaceEdits: false, worktreeMode: 'off',
    reviewEvidence: { deviceId: source.deviceId, reason: source.result, ...(source.worktree && { worktree: source.worktree }) },
    fileIds: [], status: 'queued', deviceId: null, result: '', createdAt: now, updatedAt: now });
}

function setReviewer(project: CollabProject, id?: string) {
  if (id !== project.reviewDeviceId && project.tasks.some(task => task.reviewOfTaskId && task.status === 'running')) {
    throw new Error('collab_review_busy');
  }
  if (id) {
    project.reviewDeviceId = id;
    for (const task of project.tasks) {
      if (task.reviewOfTaskId && task.status === 'queued') task.targetDeviceId = id;
      enqueueReview(project, task);
    }
  } else {
    delete project.reviewDeviceId;
    project.tasks = project.tasks.filter(task => !(task.reviewOfTaskId && task.status === 'queued'));
  }
}

function requeue(task: CollabTask) {
  task.status = 'queued';
  delete task.worktree;
  delete task.worktreePatchHash;
  delete task.worktreePatchScope;
  delete task.storedWorktreePatch;
  delete task.publicationTests;
  delete task.resumeAfterReviewId;
  task.deviceId = null;
  task.result = '';
  task.updatedAt = Date.now();
}

function handoffPatch(task: CollabTask, result: string, hash: string) {
  if (!task.worktree || !/^[a-f0-9]{64}$/.test(hash)) return;
  const { path, branch, base } = task.worktree;
  const header = '\n\nGit worktree: ' + path + '\nBranch: ' + branch + '\nBase: ' + base + '\n\n```diff\n';
  const offset = result.lastIndexOf(header);
  if (offset < 0 || !result.endsWith('```')) return;
  const content = result.slice(offset + header.length, -3);
  if (content.startsWith('diff --git ') && Buffer.byteLength(content) <= 16 * 1024 &&
      createHash('sha256').update(content).digest('hex') === hash) return content;
}

function isIntegration(project: CollabProject, task: CollabTask) {
  if (task.integration) return true;
  // Boards created before the explicit role have the server-generated title, scope and same-workflow prerequisites.
  return !!task.workflowId && task.title.endsWith(' · 集成 / Integration') &&
    (task.scope === planIntegration || task.scope === workflowIntegration) && (task.prerequisiteIds?.length ?? 0) >= 2 &&
    task.prerequisiteIds!.every(id => project.tasks.some(parent => parent.id === id && parent.workflowId === task.workflowId));
}

function prerequisitePatchTasks(project: CollabProject, current: CollabTask) {
  const ordered: CollabTask[] = [];
  const visited = new Set<string>();
  const tasks = new Map(project.tasks.map(task => [task.id, task]));
  function visit(id: string) {
    if (visited.has(id)) return;
    visited.add(id);
    const task = tasks.get(id);
    if (task?.status !== 'completed') return;
    taskPrerequisites(task).forEach(visit);
    ordered.push(task);
  }
  taskPrerequisites(current).forEach(visit);

  // A resolved integration publishes its whole tree relative to the base, including deliberate reversions.
  const covered = new Set<string>();
  function cover(id: string) {
    if (covered.has(id)) return;
    covered.add(id);
    const parent = tasks.get(id);
    if (parent) taskPrerequisites(parent).forEach(cover);
  }
  const snapshots = ordered.filter(task => task.worktreePatchScope === 'integrated');
  for (const snapshot of snapshots) taskPrerequisites(snapshot).forEach(cover);
  return [...snapshots, ...ordered.filter(task => task.worktreePatchScope !== 'integrated')].filter(
    (task): task is CollabTask & { worktree: NonNullable<CollabTask['worktree']>; worktreePatchHash: string } =>
      !covered.has(task.id) && !!task.worktree && !!task.worktreePatchHash);
}

function previousResults(project: CollabProject, current: CollabTask, materializesPatches: boolean) {
  if (current.roomMessageId) {
    const messages = project.roomMessages ?? [];
    const index = messages.findIndex(message => message.id === current.roomMessageId);
    if (index < 0) throw new Error('collab_room_message_missing');
    const prior = messages.slice(0, index);
    const priorIds = new Set(prior.map(message => message.id));
    const history = [
      ...prior.map(message => ({ at: message.createdAt, author: message.authorName, text: message.text })),
      ...project.tasks.filter(task => task.roomMessageId && priorIds.has(task.roomMessageId) &&
        task.status === 'completed' && task.updatedAt <= messages[index].createdAt)
        .map(task => ({ at: task.updatedAt, author: task.roomAgentName, text: task.result })),
    ];
    return history.sort((a, b) => a.at - b.at).slice(-20).map(item =>
      JSON.stringify({ author: item.author, text: item.text.slice(0, 4000) }));
  }
  const dependencies = taskPrerequisites(current);
  if (current.workflowId || current.targetDeviceId?.startsWith('api:')) {
    // Each result is bounded on receipt. Preserve every worker's complete handoff and patch.
    return dependencies.map(id => {
      const previous = getTask(project, id);
      const result = materializesPatches && previous.worktreePatchHash && !previous.storedWorktreePatch ? previous.result.slice(0, previous.result.lastIndexOf('\n\n```diff\n')) : previous.result;
      return [previous.title, previous.scope, result].filter(Boolean).join('\n');
    });
  }
  const dependency = dependencies[0];
  let remaining = RESULT_BYTES;
  const results: string[] = [];
  const completed = project.tasks.filter(item => item.status === 'completed' && !item.roomMessageId && (!item.reviewOfTaskId || item.id === dependency) && (item.result || item.id === dependency))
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
  private transientPatches = new Map<string, string>();
  private state: BoardState = { version: 1, projects: [], bindings: {}, claims: {} };

  constructor(readonly path: string | null, private resolveFiles: ResolveFiles, private roomDirectory?: RoomDirectory) {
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
      enqueueReview(project, task);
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
    for (const pub of project.publications ?? []) if (state.publicationSources) delete state.publicationSources[project.id+'/'+pub.id];
    for (const task of project.tasks) delete state.claims[task.id];
    this.commit(state);
    for (const task of project.tasks) {
      if (this.path && task.storedWorktreePatch) rmSync(join(this.path + '.patches', task.id), { force: true });
      this.transientPatches.delete(task.id);
    }
    return projectId;
  }

  fileInUse(projectId: unknown, fileId: unknown) {
    const project = getProject(this.state, projectId);
    return project.tasks.some(task => (task.status === 'running' || task.status === 'queued') &&
      (task.reviewOfTaskId ? getTask(project, task.reviewOfTaskId) : task).fileIds.some(id => id === fileId));
  }

  publicationWorkspaces(deviceId: string, identity: string) {
    return this.state.projects.flatMap((project) => {
      const member = project.members.find((m) => m.deviceId === deviceId && m.enabled);
      return member && this.state.bindings[project.id]['route:' + deviceId] === identity
        ? [{ projectId: project.id, workspace: member.workspace }]
        : [];
    });
  }

  private publicationMembers(project: CollabProject) {
    return this.roomDirectory
      ? roomMembers(
          project,
          this.state.bindings[project.id],
          this.roomDirectory.agents(project.id),
          this.roomDirectory.identityForRoute
        )
      : [];
  }

  refreshPublications() {
    let state: BoardState | undefined;
    for (const project of this.state.projects) {
      const waiting = project.publications?.filter(
        (p) => p.status === 'blocked' && p.blocker === 'collab_publication_no_planner' && !p.plannerTaskId
      );
      if (!waiting?.length) continue;
      const members = this.publicationMembers(project);
      if (!members.some((m) => !publicationMemberIssue(m, false))) continue;
      state ??= structuredClone(this.state);
      const updated = getProject(state, project.id);
      for (const item of waiting) {
        const pub = updated.publications!.find((p) => p.id === item.id)!;
        planPublication(updated, pub, members);
        const planner = getTask(updated, pub.plannerTaskId);
        (state.publicationSources ??= {})[project.id + '/' + pub.id] = frozenSources(
          project,
          [planner.targetDeviceId!],
          state.bindings[project.id]
        );
      }
    }
    if (!state) return false;
    try {
      this.commit(state);
    } catch (e) {
      if (e instanceof Error && e.message === 'collab_board_full') return false;
      throw e;
    }
    return true;
  }

  private publicationIssue(project: CollabProject, task: CollabTask, members: PubMember[]) {
    return publicationRouteIssue(
      project,
      members,
      this.state.publicationSources?.[project.id + '/' + task.publicationId],
      this.state.bindings[project.id],
      task.targetDeviceId!,
      task.workspaceEdits === true,
      task.gitBaseline
    );
  }

  private publicationView(project: CollabProject, pub: CollabPublication, members: PubMember[]): CollabPublication {
    if (pub.status === 'planning') {
      const task = project.tasks.find((t) => t.id === pub.plannerTaskId);
      const blocker =
        !task || task.status === 'failed'
          ? 'collab_publication_planner_failed'
          : this.publicationIssue(project, task, members);
      return { ...pub, ...(blocker && { blocker }), canReplan: !!blocker && task?.status !== 'running' };
    }
    if (pub.status === 'executing') {
      const work = project.tasks.filter(
        (t) =>
          t.publicationId === pub.id && t.publicationRole !== 'planner' && (t.publicationRound ?? 1) === (pub.round ?? 1)
      );
      const failed = work.find((t) => t.status === 'failed');
      const blocker = failed
        ? failed.publicationRole === 'review'
          ? 'collab_publication_review_failed'
          : 'collab_publication_task_failed'
        : work
            .filter((t) => t.status === 'queued')
            .map((t) => this.publicationIssue(project, t, members) || (publicationConflict(project,t) ? 'collab_publication_scope_busy' : undefined))
            .find(Boolean);
      return { ...pub, ...(blocker && { blocker }), canReplan: false };
    }
    if (pub.status === 'proposed' && pub.plan) {
      const blocker = this.proposalIssue(project, pub, members);
      return { ...pub, ...(blocker && { blocker }), canReplan: true };
    }
    return { ...pub, canReplan: !pub.confirmedAt && (pub.status === 'blocked' || pub.status === 'proposed') };
  }

  private proposalIssue(project: CollabProject, pub: CollabPublication, members: PubMember[]) {
    const plan = pub.plan!;
    const targets = [...plan.steps, { assigneeId: plan.reviewerId, permission: 'read' }];
    const sources = this.state.publicationSources?.[project.id + '/' + pub.id];
    for (const target of targets) {
      const issue = publicationRouteIssue(
        project,
        members,
        sources,
        this.state.bindings[project.id],
        target.assigneeId,
        target.permission === 'write',
        plan.baseline
      );
      if (issue) return issue;
      const member = members.find(m => m.id === target.assigneeId)!;
      const proposedName = sources?.[target.assigneeId]?.name;
      if (!pub.confirmedAt && proposedName && proposedName !== (member.roomName ?? member.name)) return 'collab_publication_binding_changed';
    }
  }

  list() {
    return {
      projects: this.state.projects.map((project) => {
        if (!project.publications?.length) return project;
        const members = this.publicationMembers(project);
        return { ...project, publications: project.publications.map((pub) => this.publicationView(project, pub, members)) };
      })
    };
  }

  publication(action: string, payload: Payload, author: { id: string; name: string }) {
    const state = structuredClone(this.state),
      project = getProject(state, payload.projectId);
    const publications = (project.publications ??= []),
      members = this.publicationMembers(project);
    const bindings = state.bindings[project.id];
    const publishing = action === 'collab.publishTask';
    const id = textField(publishing ? payload.messageId : payload.publicationId, 36);
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) throw new Error('collab_room_invalid_id');
    let pub = publications.find((p) => p.id === id);
    if (pub && pub.authorId !== author.id) throw new Error('collab_publication_author_required');
    if (publishing) {
      const goal = textField(payload.goal, 4000),
        constraints = textField(payload.constraints, 2000, true),
        acceptance = textField(payload.acceptance, 2000);
      if (pub) {
        if (pub.goal !== goal || pub.constraints !== constraints || pub.acceptance !== acceptance)
          throw new Error('collab_room_message_conflict');
        return { project };
      }
      const messages = (project.roomMessages ??= []);
      if (messages.some((m) => m.id === id)) throw new Error('collab_room_message_conflict');
      pub = {
        id,
        authorId: author.id,
        authorName: author.name,
        goal,
        constraints,
        acceptance,
        status: 'planning',
        revision: 1,
        createdAt: Date.now()
      };
      publications.push(pub);
      messages.push({
        id,
        publicationId: id,
        authorId: author.id,
        authorName: author.name,
        text: goal,
        targetDeviceIds: [],
        createdAt: pub.createdAt
      });
      this.trimRoom(state, project, id);
    } else {
      if (!pub) throw new Error('collab_publication_not_found');
      if (payload.revision !== pub.revision) throw new Error('collab_publication_stale');
      if (action === 'collab.confirmPublication' || action === 'collab.revisePublication') {
        let previousReview: CollabTask | undefined;
        if (action === 'collab.revisePublication') {
          previousReview = project.tasks.find(
            (t) => t.id === payload.reviewTaskId && t.publicationId === pub!.id && t.publicationRole === 'review'
          );
          if (!previousReview || !pub.confirmedAt || previousReview.status !== 'failed' || !pub.plan)
            throw new Error('collab_publication_not_ready');
          if ((previousReview.publicationRound ?? 1) !== (pub.round ?? 1)) throw new Error('collab_publication_stale');
        } else {
          if (pub.confirmedAt) return { project };
          if (pub.status !== 'proposed' || !pub.plan) throw new Error('collab_publication_not_ready');
        }
        const issue = this.proposalIssue(project, pub, members);
        if (issue) throw new Error(issue);
        executePublication(project, pub, previousReview);
        this.commit(state);
        return { project };
      }
      if (action !== 'collab.replanPublication' || !this.publicationView(project, pub, members).canReplan)
        throw new Error('collab_publication_not_replannable');
      const prior = project.tasks.find((t) => t.id === pub!.plannerTaskId);
      if (prior?.status === 'queued') failTask(prior, 'Superseded by a new planning attempt.');
      pub.revision++;
      delete pub.plan;
      delete pub.plannerTaskId;
    }
    planPublication(project, pub, members);
    const planner = project.tasks.find((t) => t.id === pub!.plannerTaskId);
    (state.publicationSources ??= {})[project.id + '/' + pub.id] = frozenSources(
      project,
      planner ? [planner.targetDeviceId!] : [],
      bindings
    );
    this.commit(state);
    return { project };
  }

  taskPatch(projectId: unknown, taskId: unknown) {
    const task = getTask(getProject(this.state, projectId), taskId);
    const hash = task.worktreePatchHash;
    if (task.status !== 'completed' || !task.worktree || !hash) throw new Error('collab_task_patch_unpublished');
    let content: string | undefined;
    if (task.storedWorktreePatch) {
      try { content = this.path ? readFileSync(join(this.path + '.patches', task.id), 'utf8') : this.transientPatches.get(task.id); }
      catch { throw new Error('collab_saved_patch_unavailable'); }
      if (!content || createHash('sha256').update(content).digest('hex') !== hash) throw new Error('collab_saved_patch_unavailable');
    } else {
      content = handoffPatch(task, task.result, hash);
      if (!content) throw new Error('collab_saved_patch_unavailable');
    }
    return { content };
  }

  private roomPeers(state: BoardState, project: CollabProject, source: CollabTask) {
    if (!this.roomDirectory || !source.roomMessageId || source.roomReturnForTaskId) return;
    const turns = project.tasks.filter(task => task.roomMessageId === source.roomMessageId);
    const remaining = COLLAB_ROOM_MAX_TURNS - turns.length;
    if (remaining <= 0) return;
    const members = roomMembers(project, state.bindings[project.id], this.roomDirectory.agents(), this.roomDirectory.identityForRoute);
    if (!members.some(agent => agent.id === source.deviceId)) return;
    const participants = new Set(turns.map(task => task.targetDeviceId));
    const parent = turns.find(task => task.id === source.roomParentTaskId);
    const callerId = parent?.targetDeviceId && state.bindings[project.id]['route:' + parent.targetDeviceId] === state.claims[parent.id]?.deviceIdentity &&
      !turns.some(t => t.roomReturnForTaskId === parent.id) ? parent.targetDeviceId : null;
    const eligible = members.filter(agent => (!source.webSearch || agent.webSearch) && (agent.id === callerId ||
      ((source.roomCallDepth ?? 0) < COLLAB_ROOM_MAX_CALL_DEPTH && !participants.has(agent.id))));
    return { members, eligible, callerId, remaining };
  }

  sendRoomMessage(payload: Payload, author: { id: string; name: string }, agents: readonly AgentMentionTarget[],
    identityForRoute: (id: string) => string | undefined) {
    const state = structuredClone(this.state);
    const project = getProject(state, payload.projectId);
    const messages = project.roomMessages ??= [];
    const id = textField(payload.messageId, 36);
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) throw new Error('collab_room_invalid_id');
    // Markdown indentation determines whether an @ is a request or a code example.
    const text = payload.text;
    if (typeof text !== 'string' || !text.trim() || text.length > COLLAB_ROOM_MAX_TEXT) throw new Error('collab_invalid_text');
    const targets = payload.targetDeviceIds ?? [];
    if (!Array.isArray(targets) || targets.length > COLLAB_ROOM_MAX_TARGETS || new Set(targets).size !== targets.length ||
        targets.some(id => typeof id !== 'string' || !id || id.length > 128)) throw new Error('collab_room_invalid_targets');
    const webSearch = wantsWebSearch(payload.webSearch);
    const existing = messages.find(message => message.id === id);
    if (existing) {
      if (existing.publicationId) throw new Error('collab_room_message_conflict');
      if (existing.authorId !== author.id || existing.text !== (existing.explicitTargetDeviceIds ? text : text.trim()) || Boolean(existing.webSearch) !== webSearch ||
          JSON.stringify(existing.explicitTargetDeviceIds ?? existing.targetDeviceIds) !== JSON.stringify(targets)) {
        throw new Error('collab_room_message_conflict');
      }
      return { project };
    }
    const members = roomMembers(project, state.bindings[project.id], agents, identityForRoute);
    const explicitIds = [...new Set([...targets, ...resolveRoomMentions(text, members)])];
    if (explicitIds.length > COLLAB_ROOM_MAX_TARGETS) throw new Error('collab_room_invalid_targets');
    const explicit = explicitIds.map(target => {
      const agent = members.find(item => item.id === target);
      if (!agent) throw new Error('collab_unknown_target');
      return agent;
    });
    if (webSearch && (!explicit.length || explicit.some(agent => !agent.webSearch))) throw new Error('collab_web_search_unavailable');
    const invited = explicit.length || webSearch ? explicit : defaultRoomResponders(members, COLLAB_ROOM_MAX_TARGETS);
    const ids = invited.map(agent => agent.id);
    const createdAt = Date.now();
    messages.push({ id, authorId: author.id, authorName: author.name, text, createdAt, targetDeviceIds: ids,
      explicitTargetDeviceIds: targets, ...(webSearch && { webSearch }) });
    for (const agent of invited) {
      project.tasks.push(roomTask(id, author.name, agent, text, webSearch));
    }

    this.trimRoom(state,project,id);
    this.commit(state);
    return { project };
  }

  private trimRoom(state: BoardState, project: CollabProject, id:string) {
    const messages=project.roomMessages!;
    const replies = project.tasks.filter(task => task.roomMessageId);
    let roomBytes = roomSize(project, replies);
    const active = new Set(replies.filter(task => task.status === 'queued' || task.status === 'running').map(task => task.roomMessageId));
    for (const pub of project.publications ?? []) if(pub.status!=='completed') active.add(pub.id);
    while (messages.length > COLLAB_ROOM_MAX_MESSAGES || roomBytes > ROOM_BYTES) {
      const index = messages.findIndex(message => message.id !== id && !active.has(message.id));
      if (index < 0) throw new Error('collab_room_busy');
      const [oldest] = messages.splice(index, 1);
      const oldTasks = replies.filter(task => task.roomMessageId === oldest.id);
      roomBytes -= Buffer.byteLength(JSON.stringify(oldest)) + oldTasks.reduce((n, task) => n + Buffer.byteLength(JSON.stringify(task)), 0);
      for (const task of oldTasks) delete state.claims[task.id];
      project.tasks = project.tasks.filter(task => task.roomMessageId !== oldest.id);
    }
  }

  edit(action: string, payload: Payload, identityForRoute: (route: string) => string | undefined, agents: readonly (AgentMentionTarget & {runtime?: string})[] = [], authenticatedActorId?: string) {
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
    if (action === 'collab.configureReview') {
      const id = payload.reviewDeviceId === null ? undefined : textField(payload.reviewDeviceId, 128);
      if (id && (id.startsWith('api:') || !project.members.some(member => member.deviceId === id && member.enabled) ||
          !state.bindings[project.id]['route:' + id] || identityForRoute(id) !== state.bindings[project.id]['route:' + id] ||
          !agents.some(agent => agent.id === id && agent.runtime === 'antigravity'))) throw new Error('collab_review_agent_required');
      setReviewer(project, id);
    } else if (action === 'collab.configureMember') {
      const deviceId = textField(payload.deviceId, 128);
      if (typeof payload.enabled !== 'boolean') throw new Error('collab_invalid_member');
      const api = deviceId.startsWith('api:');
      const workspace = api ? '' : textField(payload.workspace, 4096, !payload.enabled);
      const remove = !workspace && !payload.enabled;
      if (!remove && !api && !posix.isAbsolute(workspace) && !win32.isAbsolute(workspace)) throw new Error('collab_workspace_absolute_required');
      if (project.tasks.some(task => task.status === 'running' && task.deviceId === deviceId)) throw new Error('collab_member_busy');
      const existing = project.members.findIndex(member => member.deviceId === deviceId);
      if (existing >= 0) project.members.splice(existing, 1);
      const identity = remove ? undefined : identityForRoute(deviceId);
      if (deviceId === project.reviewDeviceId && (!payload.enabled || state.bindings[project.id]['route:' + deviceId] !== identity)) setReviewer(project);
      if (remove) {
        delete state.bindings[project.id]['route:' + deviceId];
      } else {
        if (!identity) throw new Error('collab_connector_not_approved');
        state.bindings[project.id]['route:' + deviceId] = identity;
        project.members.push({ deviceId, workspace, enabled: payload.enabled });
        for (const task of project.tasks) {
          if (task.status === 'queued' && task.targetDeviceId === deviceId && task.roomReturnForTaskId &&
              state.claims[task.roomReturnForTaskId]?.deviceIdentity !== identity) {
            failTask(task, 'The original caller is no longer bound to this project route.');
          }
        }
      }
    } else if (action === 'collab.addTask' || action === 'collab.addWorkflow' || action === 'collab.addPlan') {
      const webSearch = wantsWebSearch(payload.webSearch);
      const firstTask = project.tasks.length;
      let workflowId: string | undefined;
      if (action !== 'collab.addTask') {
        workflowId = textField(payload.workflowId, 64);
        if (!/^[0-9a-f-]{36}$/i.test(workflowId)) throw new Error('collab_invalid_workflow');
        if (project.tasks.some(item => item.workflowId === workflowId)) return { project };
      }
      const targetDeviceId = payload.targetDeviceId == null || payload.targetDeviceId === ''
        ? null : textField(payload.targetDeviceId, 128);
      if (targetDeviceId && !project.members.some(member => member.deviceId === targetDeviceId)) throw new Error('collab_unknown_target');
      const dependsOnTaskId = payload.dependsOnTaskId == null || payload.dependsOnTaskId === ''
        ? null : getTask(project, payload.dependsOnTaskId).id;
      if (dependsOnTaskId && getTask(project, dependsOnTaskId).roomMessageId) throw new Error('collab_invalid_dependency');
      const ids = payload.fileIds ?? [];
      if (!Array.isArray(ids) || ids.length > COLLAB_PROJECT_MAX_FILES || ids.some(id => typeof id !== 'string' || id.length > 128)) throw new Error('collab_invalid_files');
      const fileIds: string[] = ids;
      this.resolveFiles(project.id, fileIds);
      const now = Date.now();
      const task: CollabTask = { id: randomUUID(), ...(webSearch && { webSearch }), title: textField(payload.title, 160),
        instructions: textField(payload.instructions, 16_384, true), targetDeviceId, dependsOnTaskId, fileIds,
        status: 'queued', deviceId: null, result: '', createdAt: now, updatedAt: now };
      const mode = payload.worktreeMode ?? (action === 'collab.addPlan' ? 'auto' : undefined);
      if (mode !== undefined && mode !== 'auto' && mode !== 'required' && mode !== 'off') throw new Error('collab_invalid_worktree_mode');
      if (mode !== undefined) task.worktreeMode = targetDeviceId?.startsWith('api:') ? 'off' : mode;
      if (action === 'collab.addPlan') {
        const eligible = agents.filter(agent => project.members.some(member => member.deviceId === agent.id && member.enabled));
        const steps = parseCollaborationPlan(textField(payload.planText, 16_384), eligible);
        const stepTargets = payload.stepTargets;
        if (stepTargets !== undefined && (!Array.isArray(stepTargets) || stepTargets.length !== steps.length ||
          stepTargets.some(id => id !== null && !project.members.some(member => member.deviceId === id)))) {
          throw new Error('collab_unknown_target');
        }
        if (payload.integrate !== undefined && typeof payload.integrate !== 'boolean') throw new Error('collab_invalid_workflow');
        const integrate = steps.length > 1 && payload.integrate !== false;
        const expectedOutput = textField(payload.expectedOutput, 2048, true);
        const workspaceEdits = payload.workspaceEdits === 'node' ? undefined : payload.workspaceEdits === true;
        if (integrate && workspaceEdits && targetDeviceId?.startsWith('api:')) throw new Error('collab_native_integrator_required');
        const taskIds = steps.map(() => randomUUID());
        for (const step of steps) {
          const selection: string | null = stepTargets?.[step.number - 1] ?? null;
          if (step.target && selection && step.target !== selection) throw new Error('collab_mention_target_mismatch');
          const target = step.target ?? selection;
          const prerequisites: string[] = step.after.map(number => taskIds[number - 1]);
          if (dependsOnTaskId && !prerequisites.length) prerequisites.push(dependsOnTaskId);
          project.tasks.push({ ...task, id: taskIds[step.number - 1], workflowId, targetDeviceId: target,
            title: task.title + ' · ' + step.number, scope: step.scope, expectedOutput,
            workspaceEdits: target?.startsWith('api:') ? false : workspaceEdits, worktreeMode: target?.startsWith('api:') ? 'off' : mode,
            prerequisiteIds: prerequisites });
        }
        if (integrate) project.tasks.push({ ...task, workflowId, integration: true, workspaceEdits, worktreeMode: targetDeviceId?.startsWith('api:') ? 'off' : mode,
          expectedOutput, prerequisiteIds: taskIds, title: task.title + ' · 集成 / Integration',
          scope: planIntegration });
      } else if (action === 'collab.addWorkflow') {
        const parts = payload.parts;
        if (!Array.isArray(parts) || parts.length < 2 || parts.length > 8 || !targetDeviceId) throw new Error('collab_invalid_workflow');
        const expectedOutput = textField(payload.expectedOutput, 2048);
        task.workspaceEdits = payload.workspaceEdits === 'node' ? undefined : payload.workspaceEdits === true;
        if (task.workspaceEdits && targetDeviceId.startsWith('api:')) throw new Error('collab_native_integrator_required');
        const seen = new Set<string>();
        const contributors = parts.map((part): CollabTask => {
          const device = textField(part?.deviceId, 128);
          if (seen.has(device) || !project.members.some(member => member.deviceId === device)) throw new Error('collab_distinct_workers_required');
          seen.add(device);
          return { ...task, id: randomUUID(), workflowId, expectedOutput, scope: textField(part.scope, 2048),
            worktreeMode: device.startsWith('api:') ? 'off' : mode,
            targetDeviceId: device, title: task.title + ' · ' + (seen.size) };
        });
        project.tasks.push(...contributors, { ...task, workflowId, integration: true, expectedOutput, title: task.title + ' · ' + '集成 / Integration',
          scope: workflowIntegration,
          prerequisiteIds: contributors.map(item => item.id) });
      } else {
        if (payload.workspaceEdits !== undefined) {
          if (payload.workspaceEdits !== 'node' && typeof payload.workspaceEdits !== 'boolean') throw new Error('collab_invalid_permissions');
          task.workspaceEdits = targetDeviceId?.startsWith('api:') ? false : payload.workspaceEdits === 'node' ? undefined : payload.workspaceEdits;
        }
        project.tasks.push(task);
      }
      if (project.tasks.slice(firstTask).some(added => added.targetDeviceId?.startsWith('api:') && !identityForRoute(added.targetDeviceId))) {
        throw new Error('collab_unknown_target');
      }
      if (webSearch) {
        const capable = agents.filter(agent => agent.webSearch && project.members.some(member => member.enabled && member.deviceId === agent.id));
        for (const added of project.tasks.slice(firstTask)) {
          if (!capable.some(agent => added.targetDeviceId ? added.targetDeviceId === agent.id : !agent.id.startsWith('api:'))) {
            throw new Error('collab_web_search_unavailable');
          }
        }
      }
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
      if(task.publicationId && project.publications?.find(p=>p.id===task.publicationId)?.authorId!==authenticatedActorId) throw new Error('collab_publication_author_required');
      if(task.publicationRole==='planner') throw new Error('collab_publication_replan_required');
      if(task.publicationId && (task.publicationRound??1)!==(project.publications?.find(p=>p.id===task.publicationId)?.round??1)) throw new Error('collab_publication_stale');
      if (task.targetDeviceId?.startsWith('api:') && !identityForRoute(task.targetDeviceId)) throw new Error('collab_unknown_target');
      if (task.roomReturnForTaskId && task.targetDeviceId &&
          identityForRoute(task.targetDeviceId) !== state.claims[task.roomReturnForTaskId]?.deviceIdentity) throw new Error('collab_unknown_target');
      if (task.reviewOfTaskId || project.tasks.some(review => review.reviewOfTaskId === task.id &&
          (review.status === 'queued' || review.status === 'running'))) throw new Error('collab_review_pending');
      this.resolveFiles(project.id, task.fileIds);
      requeue(task);
      delete state.claims[task.id];
    } else throw new Error('unsupported_relay_action');
    this.commit(state);
    return { project };
  }

  claim(deviceId: string, deviceIdentity: string, supportsWorktrees = true, capabilities: { taskReview?: boolean; largePatches?: boolean; resumeWorktree?: boolean; conflictResolution?: boolean; webSearch?: boolean; publicationRead?: boolean; publicationWrite?: boolean } = {}): { assignment: CollabAssignment | null; changed?: boolean } {
    const refreshed = this.refreshPublications();
    const { taskReview: canReview, largePatches: supportsLargePatches = true, resumeWorktree: supportsResume = true } = capabilities;
    let selected: { project: CollabProject; task: CollabTask; workspace: string } | undefined;
    for (const project of this.state.projects) {
      if (project.tasks.some(task => task.status === 'running' && task.deviceId === deviceId)) return { assignment: null, ...(refreshed && { changed:true }) };
      if (this.state.bindings[project.id]['route:' + deviceId] !== deviceIdentity) continue;
      const member = project.members.find(entry => entry.deviceId === deviceId && entry.enabled);
      if (!member) continue;
      let pubMembers: PubMember[] | undefined;
      for (const task of project.tasks) {
        if (task.status !== 'queued' || (task.targetDeviceId && task.targetDeviceId !== deviceId)) continue;
        if (task.roomReturnForTaskId && this.state.claims[task.roomReturnForTaskId]?.deviceIdentity !== deviceIdentity) continue;
        if (task.webSearch && !capabilities.webSearch) continue;
        if(task.publicationId && (!capabilities.publicationRead || (task.workspaceEdits && !capabilities.publicationWrite) ||
          this.publicationIssue(project,task,pubMembers ??= this.publicationMembers(project)))) continue;
        if(project.publications?.length && publicationConflict(project,task)) continue;
        if (task.reviewOfTaskId && (!canReview || project.reviewDeviceId !== deviceId)) continue;
        if (task.resumeAfterReviewId) {
          const evidence = getTask(project, task.resumeAfterReviewId).reviewEvidence;
          if (evidence?.worktree && (!supportsResume || evidence.deviceId !== deviceId)) continue;
        }
        if (deviceId.startsWith('api:') && !task.targetDeviceId) continue;
        if (!supportsWorktrees && (task.worktreeMode === 'auto' || task.worktreeMode === 'required')) continue;
        if (taskPrerequisites(task).some(id => !project.tasks.some(item => item.id === id && item.status === 'completed'))) continue;
        if (!supportsLargePatches && (task.worktreeMode === 'auto' || task.worktreeMode === 'required') &&
            prerequisitePatchTasks(project, task).some(t => t.storedWorktreePatch)) continue;
        if (!selected || task.createdAt < selected.task.createdAt) selected = { project, task, workspace: member.workspace };
      }
    }
    if (!selected) return { assignment: null, ...(refreshed && { changed:true }) };
    let files: CollabFile[];
    if (selected.task.reviewOfTaskId) {
      try { files = this.resolveFiles(selected.project.id, getTask(selected.project, selected.task.reviewOfTaskId).fileIds); }
      catch (error) {
        if (!(error instanceof Error) || error.message !== 'collab_file_missing') throw error;
        files = [];
      }
    } else files = this.resolveFiles(selected.project.id, selected.task.fileIds);
    const state = structuredClone(this.state);
    const project = getProject(state, selected.project.id);
    const task = getTask(project, selected.task.id);
    const claimId = randomUUID();
    const materializesPatches = !deviceId.startsWith('api:') && (task.worktreeMode === 'auto' || task.worktreeMode === 'required');
    const allowConflictResolution = !task.publicationId && !!capabilities.conflictResolution && materializesPatches && task.workspaceEdits !== false && isIntegration(project, task);
    state.claims[task.id] = { claimId, deviceIdentity, ...(allowConflictResolution && { allowConflictResolution: true }) };
    task.status = 'running';
    task.deviceId = deviceId;
    task.updatedAt = Date.now();
    let patches: NonNullable<CollabAssignment['patches']> = [];
    if (materializesPatches || task.publicationRole==='review' || (task.publicationRole==='work' && task.workspaceEdits===false)) {
      try {
        patches = prerequisitePatchTasks(project, task).map(parent => ({
          taskId: parent.id, base: parent.worktree.base, ...this.taskPatch(project.id, parent.id),
        }));
      } catch {
        failTask(task, 'collab_saved_patch_unavailable');
        delete state.claims[task.id];
        enqueueReview(project, task);
        this.commit(state);
        return { assignment: null, changed: true };
      }
    }
    const source = task.reviewOfTaskId ? getTask(project, task.reviewOfTaskId) : undefined;
    const review = source && task.reviewEvidence ? { taskId: source.id, title: source.title, instructions: source.instructions,
      scope: source.scope, expectedOutput: source.expectedOutput, workflowId: source.workflowId, ...task.reviewEvidence } : undefined;
    const reviewed = task.resumeAfterReviewId ? getTask(project, task.resumeAfterReviewId) : undefined;
    const previous = review ? [] : previousResults(project, task, materializesPatches);
    if (task.publicationId) {
      if (task.publicationRole === 'work' && (task.publicationRound ?? 1) > 1) {
        const previousStep = project.tasks.find(
          (t) =>
            t.publicationId === task.publicationId &&
            t.publicationStepKey === task.publicationStepKey &&
            (t.publicationRound ?? 1) === task.publicationRound! - 1
        );
        if (previousStep)
          previous.push(
            JSON.stringify({
              priorDelivery: previousStep.result.slice(0, 16000),
              priorPatchHash: previousStep.worktreePatchHash,
              priorGitBase: previousStep.worktree?.base,
              observedTests: previousStep.publicationTests ?? []
            })
          );
      }
      for (const id of taskPrerequisites(task)) {
        const source = getTask(project, id);
        previous.push(
          JSON.stringify({
            step: source.publicationStepKey ?? source.title,
            deliverable: source.expectedOutput,
            baseline: source.worktree?.base,
            patch: source.worktreePatchHash,
            observedTests: source.publicationTests ?? []
          })
        );
      }
    }

    if (task.roomMessageId) {
      if (task.roomParentTaskId) {
        const message = project.roomMessages!.find(item => item.id === task.roomMessageId)!;
        const parent = getTask(project, task.roomParentTaskId);
        previous.push(JSON.stringify({ author: message.authorName, text: message.text }),
          task.roomReturnForTaskId
            ? JSON.stringify({ yourRequest: parent.instructions, replyFrom: task.roomCallerName, text: parent.result })
            : JSON.stringify({ author: task.roomCallerName, text: parent.result.slice(0, COLLAB_ROOM_MAX_TEXT) }));
        if (task.roomReturnForTaskId) previous.push('Room routing: Your teammate has returned a result. Respond in this discussion; this is the final handoff.');
      }
      const peers = this.roomPeers(state, project, task);
      if (peers?.eligible.length) {
        let roster = 'Room routing: Start a new line with the exact mention and a concrete request.';
        const ordered = [...peers.eligible].sort((a, b) => Number(b.id === peers.callerId) - Number(a.id === peers.callerId));
        for (const agent of ordered) {
          const name = agent.roomName ?? agent.name;
          const readable = '@[' + name + ']';
          const mention = !/[\r\n\]]/.test(name) && roomAgentCalls(readable + ' check', peers.members)[0]?.target === agent.id
            ? readable : '@[' + agent.id + '] (' + JSON.stringify(name) + ')';
          const line = agent.id === peers.callerId
            ? 'Return to your direct caller once by placing their mention and your result/request on a new line: ' + mention
            : 'Ask teammate: ' + mention;
          if (roster.length + line.length + 1 > 2000) break;
          roster += '\n' + line;
        }
        previous.push(roster);
      }
    }
    if (reviewed) previous.push(JSON.stringify({ failedAttempt: reviewed.reviewEvidence, reviewerHandoff: reviewed.result }));
    const resumeWorktree = reviewed?.reviewEvidence?.deviceId === deviceId ? reviewed.reviewEvidence.worktree : undefined;
    const assignment: CollabAssignment = { projectId: project.id, projectName: project.name, workspace: selected.workspace, ...(supportsLargePatches && { largePatchesSupported: true }),
      ...(allowConflictResolution && { allowConflictResolution: true }), context: project.context, task, claimId, files, ...(patches.length ? { patches } : {}),
      ...(review && { review }), ...(resumeWorktree && { resumeWorktree }), previousResults: previous };
    if (Buffer.byteLength(JSON.stringify(assignment)) + 256 > MAX_FRAME_BYTES) {
      failTask(task, 'collab_dependency_patches_too_large');
      delete state.claims[task.id];
      enqueueReview(project, task);
      this.commit(state);
      return { assignment: null, changed: true };
    }
    this.commit(state);
    return { assignment };
  }

  private runningClaim(deviceId: string, deviceIdentity: string, payload: Payload) {
    const task = getTask(getProject(this.state, payload.projectId), payload.taskId);
    const claim = this.state.claims[task.id];
    if (task.status !== 'running' || !claim || claim.claimId !== payload.claimId ||
        claim.deviceIdentity !== deviceIdentity || task.deviceId !== deviceId) throw new Error('collab_claim_mismatch');
    return task;
  }

  recordWorktree(deviceId: string, deviceIdentity: string, payload: Payload) {
    const task = this.runningClaim(deviceId, deviceIdentity, payload);
    const path = textField(payload.path, 4096);
    const branch = textField(payload.branch, 255);
    const base = textField(payload.base, 64);
    if ((!posix.isAbsolute(path) && !win32.isAbsolute(path)) || /[\x00-\x1f\x7f]/.test(path + branch)
        || !/^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(base)) throw new Error('collab_invalid_worktree');
    if(task.publicationId && (!task.workspaceEdits || task.gitBaseline!==base.toLowerCase())) throw new Error('collab_publication_baseline_mismatch');
    if (task.worktree) {
      if (task.worktree.path !== path || task.worktree.branch !== branch || task.worktree.base !== base) {
        throw new Error('collab_worktree_mismatch');
      }
      return false;
    }
    const state = structuredClone(this.state);
    const current = getTask(getProject(state, payload.projectId), task.id);
    current.worktree = { path, branch, base };
    current.updatedAt = Date.now();
    this.commit(state);
    return true;
  }

  pollApproval(deviceId: string, deviceIdentity: string, payload: Payload) {
    const task = this.runningClaim(deviceId, deviceIdentity, payload);
    if (task.publicationId) throw new Error('collab_publication_approval_forbidden');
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
    let status = payload.status;
    if (status !== 'completed' && status !== 'failed') throw new Error('collab_invalid_status');
    let result = boundedResult(payload.result);
    let tests: CollabTask['publicationTests'];
    if (payload.publicationTests !== undefined) {
      if (
        !existing.publicationId ||
        deviceId.startsWith('api:') ||
        !Array.isArray(payload.publicationTests) ||
        payload.publicationTests.length > 16
      ) {
        throw new Error('collab_publication_invalid_tests');
      }
      tests = payload.publicationTests.map((row) => {
        if (
          !row ||
          typeof row.command !== 'string' ||
          !row.command.trim() ||
          row.command.length > 512 ||
          /[\x00-\x1f\x7f]/.test(row.command) ||
          !Number.isSafeInteger(row.exitCode) ||
          Math.abs(row.exitCode) > 2147483648
        )
          throw new Error('collab_publication_invalid_tests');
        return { command: row.command, exitCode: row.exitCode };
      });
    }

    const decision = payload.reviewDecision;
    if (existing.reviewOfTaskId && status === 'completed' ? decision !== 'retry' && decision !== 'blocked' : decision !== undefined) {
      throw new Error('collab_invalid_review_decision');
    }
    const scope = payload.worktreePatchScope;
    if (scope !== undefined && (scope !== 'integrated' || !claim.allowConflictResolution || !existing.worktree || status !== 'completed')) {
      throw new Error('collab_invalid_worktree_patch_scope');
    }
    const hash = payload.worktreePatchHash;
    const detached = payload.worktreePatch;
    if (detached !== undefined && (typeof detached !== 'string' || !existing.worktree || !detached.startsWith('diff --git ') ||
        Buffer.byteLength(detached) > COLLAB_PATCH_MAX_BYTES || typeof hash !== 'string' ||
        createHash('sha256').update(detached).digest('hex') !== hash)) throw new Error('collab_invalid_worktree_patch');
    if (hash !== undefined && (status !== 'completed' || deviceId.startsWith('api:') ||
        typeof hash !== 'string' || (detached === undefined && !handoffPatch(existing, result, hash)))) throw new Error('collab_invalid_worktree_patch');
    if (existing.publicationId && status === 'completed') {
      if (existing.workspaceEdits && (!existing.worktree || !hash || existing.worktree.base !== existing.gitBaseline)) {
        status = 'failed';
        result = 'collab_publication_patch_required';
      } else if (existing.publicationRole === 'review' && parsePublicationReview(result)?.decision !== 'pass') {
        status = 'failed';
        result = result || 'collab_publication_review_failed';
      } else if (!result.trim()) {
        status = 'failed';
        result = 'collab_publication_deliverable_required';
      }
    }

    if (existing.status === status && existing.result === result && existing.worktreePatchHash === hash && existing.reviewDecision === decision && existing.worktreePatchScope === scope &&
        JSON.stringify(existing.publicationTests)===JSON.stringify(tests)) return { ok: true };
    if (existing.status !== 'running') throw new Error('collab_task_not_running');
    const state = structuredClone(this.state);
    const project = getProject(state, payload.projectId);
    const task = getTask(project, payload.taskId);
    task.status = status as CollabTask['status'];
    delete task.approval;
    task.result = result;
    if(tests) task.publicationTests=tests;
    if (scope === 'integrated') task.worktreePatchScope = scope;
    if (typeof hash === 'string') task.worktreePatchHash = hash;
    if (typeof detached === 'string') {
      if (this.path) {
        const dir = this.path + '.patches';
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        const filename = join(dir, task.id);
        writeFileSync(filename + '.tmp', detached, { mode: 0o600 });
        replaceFileSync(filename + '.tmp', filename);
      } else this.transientPatches.set(task.id, detached);
      task.storedWorktreePatch = true;
    }
    task.updatedAt = Date.now();
    if (task.publicationId) {
      const pub = project.publications!.find((p) => p.id === task.publicationId)!;
      if (task.publicationRole === 'planner' && task.id === pub.plannerTaskId) {
        if (status === 'completed') {
          const members = this.publicationMembers(project);
          proposePublication(pub, result, members);
          if (pub.plan) {
            const ids = [...new Set([...pub.plan.steps.map((step) => step.assigneeId), pub.plan.reviewerId])];
            (state.publicationSources ??= {})[project.id + '/' + pub.id] = frozenSources(
              project,
              ids,
              state.bindings[project.id],
              members
            );
          }
        } else {
          pub.status = 'blocked';
          pub.blocker = 'collab_publication_planner_failed';
        }
      } else if (task.publicationRole === 'review' && status === 'completed') {
        pub.status = 'completed';
        delete pub.blocker;
      }
    }

    if (task.reviewOfTaskId && (decision === 'retry' || decision === 'blocked')) {
      task.reviewDecision = decision;
      const source = getTask(project, task.reviewOfTaskId);
      if (decision === 'retry' && source.status === 'failed') {
        try { this.resolveFiles(project.id, source.fileIds); }
        catch (error) {
          if (!(error instanceof Error) || error.message !== 'collab_file_missing') throw error;
          task.reviewResumeError = error.message;
        }
        if (!task.reviewResumeError) {
          requeue(source);
          source.resumeAfterReviewId = task.id;
          delete state.claims[source.id];
        }
      }
    }
    if (status === 'failed') enqueueReview(project, task);
    if (task.roomMessageId && status === 'completed' && result === payload.result && result.includes('@')) {
      const peers = this.roomPeers(state, project, task);
      if (peers?.eligible.length) {
        const replies = project.tasks.filter(row => row.roomMessageId);
        let available = Math.min(ROOM_BYTES - roomSize(project, replies), MAX_FRAME_BYTES * 0.9 - this.boardSize(state));
        const targets = new Map(peers.eligible.map(agent => [agent.id, agent]));
        let remaining = peers.remaining;
        for (const { target, request } of roomAgentCalls(result, peers.members)) {
          const peer = targets.get(target);
          if (!peer || request.length > COLLAB_ROOM_MAX_TEXT) continue;
          const child = roomTask(task.roomMessageId, task.roomAgentName!, peer, request, !!task.webSearch);
          child.roomParentTaskId = task.id;
          child.roomCallerName = task.roomAgentName;
          if (target === peers.callerId) {
            child.roomReturnForTaskId = task.roomParentTaskId;
            child.roomCallDepth = task.roomCallDepth;
          } else child.roomCallDepth = (task.roomCallDepth ?? 0) + 1;
          // A full queue must still accept the speaker's original answer.
          const bytes = Buffer.byteLength(JSON.stringify(child)) + 1 + RESULT_BYTES + 1024;
          if (bytes > available) continue;
          project.tasks.push(child);
          targets.delete(target);
          available -= bytes;
          if (--remaining === 0) break;
        }
      }
    }
    this.commit(state);
    return { ok: true };
  }

  disconnected(claimId: string) {
    for (const project of this.state.projects) {
      const existing = project.tasks.find(task => task.status === 'running' && this.state.claims[task.id]?.claimId === claimId);
      if (!existing) continue;
      const state = structuredClone(this.state);
      const updated = getProject(state, project.id);
      const task = getTask(updated, existing.id);
      failTask(task, LOST_WORKER);
      enqueueReview(updated, task);
      delete state.claims[task.id];
      this.commit(state);
      return true;
    }
    return false;
  }

  private boardSize(state: BoardState) {
    // Reserve room for terminal results so a full board remains finishable.
    let reserve = 0;
    for (const project of state.projects) {
      const reviewed = new Set(project.tasks.map(task => task.reviewOfTaskId).filter(Boolean));
      for (const task of project.tasks) {
        if (task.status !== 'queued' && task.status !== 'running') continue;
        reserve += RESULT_BYTES + 1024;
        // A review can save the failure, its verdict and a new result from the original worker.
        if (task.reviewOfTaskId) reserve += RESULT_BYTES + 1024;
        else if (project.reviewDeviceId && !task.roomMessageId && !task.publicationId && !reviewed.has(task.id)) reserve += 3 * (RESULT_BYTES + 1024) + 8192;
        if(task.publicationRole==='planner') reserve+=RESULT_BYTES;
        if(task.publicationId) reserve+=10*1024;
      }
    }
    return Buffer.byteLength(JSON.stringify(state.projects)) + reserve;
  }

  private commit(state: BoardState) {
    if (this.boardSize(state) > MAX_FRAME_BYTES * 0.9) {
      throw new Error('collab_board_full');
    }
    if (this.path) {
      mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
      const tmp = this.path + '.' + process.pid + '.tmp';
      writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
      replaceFileSync(tmp, this.path);
    }
    this.state = state;
  }
}
