import { randomUUID } from 'node:crypto';
import type { AgentMentionTarget } from '../shared/agent-mentions.js';
import type { CollabProject, CollabPublication, CollabTask, PublicationAgent } from '../shared/collaboration.js';
import { parsePublicationPlan, publicationMemberIssue, publicationPlannerBlocker } from '../shared/publication-plan.js';

export type PubMember = AgentMentionTarget & PublicationAgent;
export type PublicationSources = Record<string, { identity: string; workspace: string; name?: string }>;
const checkReview =
  'Independently compare each delivery and the actual patches/test receipts with the acceptance criteria. Return JSON only, for example {"decision":"pass","evidence":"specific observed findings"}. Use changes_requested when acceptance is unmet. Write evidence in the publisher’s requested language, defaulting to the language of the goal.';

function taskFor(
  publication: CollabPublication,
  role: NonNullable<CollabTask['publicationRole']>,
  targetDeviceId: string,
  instructions: string
): CollabTask {
  const now = Date.now();
  return {
    id: randomUUID(),
    publicationId: publication.id,
    publicationRole: role,
    title: publication.goal.slice(0, 160),
    instructions,
    workflowId: 'publication:' + publication.id,
    targetDeviceId,
    workspaceEdits: false,
    worktreeMode: 'off',
    fileIds: [],
    status: 'queued',
    deviceId: null,
    result: '',
    createdAt: now,
    updatedAt: now
  };
}

export function planPublication(project: CollabProject, pub: CollabPublication, members: PubMember[]) {
  const ready = members.filter((m) => !publicationMemberIssue(m, false));
  const planner =
    ready.find((m) => !m.id.startsWith('api:') && m.runtime === 'codex') ??
    ready.find((m) => !m.id.startsWith('api:')) ??
    ready[0];
  if (!planner) {
    pub.status = 'blocked';
    pub.blocker = 'collab_publication_no_planner';
    return;
  }
  const roster = members.map((member) => {
    const readBlocker = publicationMemberIssue(member, false);
    const writeBlocker = publicationMemberIssue(member, true);
    return {
      id: member.id, name: member.roomName ?? member.name, runtime: member.runtime,
      read: !readBlocker, write: !writeBlocker, readBlocker, writeBlocker,
      ...(member.publicationBaseline && { baseline: member.publicationBaseline })
    };
  });
  const prompt = [
    'Plan only. A local planner may inspect its assigned repository with read-only searches and file reads. Do not make changes, install packages, run tests, or implement the plan.',
    'An API planner has no local checkout. Use only supplied material. If essential context or known file paths are missing, return {"blocker":"what is needed"} instead of inventing them.',
    'Meet the published goal and acceptance criteria as written. If a code change is required and no qualified writer can perform it, return a concrete blocker explaining what is missing. A report or documentation alone cannot fulfill an implementation request.',
    'Write titles, deliverables and blocker explanations in the publisher’s requested language, defaulting to the language of the goal. Keep JSON keys, IDs and permission values exactly as specified.',
    'Return one JSON object with steps and reviewerId.',
    'Each of 1–8 steps has key, title, assigneeId, permission ("read" or "write"), paths (repo-relative files/directories, no globs), dependsOn (step keys), deliverable.',
    'Select the minimum necessary permissions. Assign one independent reviewer outside all work steps, preferring eligible AGY. Write steps require actual matching Git baselines. Do not invent members or paths.',
    JSON.stringify({ goal: pub.goal, constraints: pub.constraints, acceptance: pub.acceptance, members: roster })
  ].join('\n');
  const task = taskFor(pub, 'planner', planner.id, prompt);
  project.tasks.push(task);
  pub.plannerTaskId = task.id;
  pub.status = 'planning';
  delete pub.blocker;
}

export function frozenSources(project: CollabProject, ids: string[], bindings: Record<string, string>, members: PubMember[] = []): PublicationSources {
  return Object.fromEntries(ids.map((id) => {
    const member = members.find(m => m.id === id);
    return [id, { identity: bindings['route:' + id], workspace: project.members.find(m => m.deviceId === id)!.workspace,
      ...(member && { name: member.roomName ?? member.name }) }];
  }));
}

export function publicationRouteIssue(
  project: CollabProject,
  members: PubMember[],
  sources: PublicationSources | undefined,
  bindings: Record<string, string>,
  target: string,
  write: boolean,
  baseline?: string
) {
  const member = members.find((m) => m.id === target);
  const issue = publicationMemberIssue(member, write);
  if (issue) return issue;
  const expected = sources?.[target];
  if (
    !expected ||
    expected.identity !== bindings['route:' + target] ||
    expected.workspace !== project.members.find((m) => m.deviceId === target)?.workspace
  )
    return 'collab_publication_binding_changed';
  if (write && member!.publicationBaseline?.toLowerCase() !== baseline) return 'collab_publication_baseline_mismatch';
}

export function proposePublication(pub: CollabPublication, result: string, members: PubMember[]) {
  if (publicationPlannerBlocker(result)) {
    pub.status = 'blocked';
    pub.blocker = 'collab_publication_planner_needs_context';
    return;
  }
  try {
    pub.plan = parsePublicationPlan(result, members);
    pub.status = 'proposed';
    delete pub.blocker;
  } catch (e) {
    pub.status = 'blocked';
    pub.blocker = e instanceof Error ? e.message : 'collab_publication_invalid_plan';
  }
}

export function executePublication(project: CollabProject, pub: CollabPublication, previousReview?: CollabTask) {
  const plan = pub.plan!,
    ids = new Map<string, string>();
  pub.round = previousReview ? (pub.round ?? 1) + 1 : 1;
  const brief = JSON.stringify({
    goal: pub.goal,
    constraints: pub.constraints,
    acceptance: pub.acceptance,
    ...(previousReview && { previousReview: previousReview.result.slice(0, 4000) })
  });
  for (const step of plan.steps) {
    const task = taskFor(pub, 'work', step.assigneeId, brief + '\n' + step.title + '\nDeliver: ' + step.deliverable);
    task.title = step.title;
    task.publicationStepKey = step.key;
    task.publicationRound = pub.round;
    task.expectedOutput = step.deliverable;
    task.scope = step.paths.join('\n');
    task.prerequisiteIds = step.dependsOn.map((k) => ids.get(k)!);
    if (step.permission === 'write') {
      task.allowedPaths = step.paths;
      task.gitBaseline = plan.baseline;
      task.workspaceEdits = true;
      task.worktreeMode = 'required';
    }
    ids.set(step.key, task.id);
    project.tasks.push(task);
  }
  const review = taskFor(pub, 'review', plan.reviewerId, checkReview + '\n' + brief);
  review.title = 'Review · ' + pub.goal.slice(0, 145);
  review.prerequisiteIds = [...ids.values()];
  review.publicationRound = pub.round;
  project.tasks.push(review);
  pub.status = 'executing';
  pub.confirmedAt ??= Date.now();
  delete pub.blocker;
}
