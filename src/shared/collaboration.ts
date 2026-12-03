export type CollabFile = {
  id: string;
  name: string;
  text: string;
};

export type CollabMember = {
  deviceId: string;
  workspace: string;
  enabled: boolean;
};

export const COLLAB_ROOM_MAX_TEXT = 4000;
export const COLLAB_ROOM_MAX_TARGETS = 4;
export const COLLAB_ROOM_MAX_MESSAGES = 120;
export const COLLAB_ROOM_MAX_TURNS = 8;
export const COLLAB_ROOM_MAX_CALL_DEPTH = 2;

export type CollabRoomMessage = {
  id: string;
  authorId: string;
  authorName: string;
  text: string;
  targetDeviceIds: string[];
  explicitTargetDeviceIds?: string[];
  publicationId?: string;
  webSearch?: boolean;
  createdAt: number;
};

export type CollabStatus = 'queued' | 'running' | 'completed' | 'failed';
export type PublicationStep = {
  key: string; title: string; assigneeId: string; permission: 'read' | 'write'; paths: string[]; dependsOn: string[]; deliverable: string;
};
export type PublicationPlan = { steps: PublicationStep[]; reviewerId: string; baseline?: string };
export type PublicationAgent = { runtime?: string; online?: boolean; publicationRead?: boolean; publicationWrite?: boolean;
  publicationBaseline?: string; publicationBlocker?: string };
export type CollabPublication = {
  id: string; authorId: string; authorName: string; goal: string; constraints: string; acceptance: string; revision: number;
  status: 'planning' | 'blocked' | 'proposed' | 'executing' | 'completed'; createdAt: number; confirmedAt?: number;
  plannerTaskId?: string; plan?: PublicationPlan; blocker?: string; canReplan?: boolean;
  round?: number;
};
export type CollabReviewEvidence = { deviceId: string | null; reason: string; worktree?: CollabTask['worktree'] };

export type CollabTask = {
  id: string;
  title: string;
  instructions: string;
  targetDeviceId: string | null;
  dependsOnTaskId?: string | null;
  prerequisiteIds?: string[];
  workflowId?: string;
  scope?: string;
  expectedOutput?: string;
  workspaceEdits?: boolean;
  webSearch?: boolean;
  roomMessageId?: string;
  roomAgentName?: string;
  roomParentTaskId?: string;
  roomReturnForTaskId?: string;
  roomCallerName?: string;
  roomCallDepth?: number;
  publicationId?: string;
  publicationRole?: 'planner' | 'work' | 'review';
  publicationStepKey?: string;
  publicationRound?: number;
  allowedPaths?: string[];
  gitBaseline?: string;
  publicationTests?: { command: string; exitCode: number }[];
  reviewOfTaskId?: string;
  reviewEvidence?: CollabReviewEvidence;
  reviewDecision?: 'retry' | 'blocked';
  resumeAfterReviewId?: string;
  reviewResumeError?: string;
  worktreeMode?: 'auto' | 'required' | 'off';
  worktree?: { path: string; branch: string; base: string };
  integration?: true;
  worktreePatchScope?: 'integrated';
  worktreePatchHash?: string;
  storedWorktreePatch?: boolean;
  approval?: { id: string; summary: string; decision: 'allow' | 'deny' | null };
  fileIds: string[];
  status: CollabStatus;
  deviceId: string | null;
  result: string;
  createdAt: number;
  updatedAt: number;
};

export type CollabProject = {
  id: string;
  name: string;
  context: string;
  members: CollabMember[];
  roomMessages?: CollabRoomMessage[];
  publications?: CollabPublication[];
  reviewDeviceId?: string;
  tasks: CollabTask[];
  createdAt: number;
};

export type CollabAssignment = {
  projectId: string;
  projectName: string;
  context: string;
  workspace: string;
  task: CollabTask;
  claimId: string;
  largePatchesSupported?: boolean;
  allowConflictResolution?: true;
  previousResults: string[];
  review?: CollabReviewEvidence & { taskId: string; title: string; instructions: string; scope?: string; expectedOutput?: string; workflowId?: string };
  resumeWorktree?: CollabTask['worktree'];
  patches?: Array<{ taskId: string; base: string; content: string }>;
  files: CollabFile[];
};

export const COLLAB_PATCH_MAX_BYTES = 256 * 1024;
export const COLLAB_FILE_MAX_BYTES = 32 * 1024;
export const COLLAB_PROJECT_MAX_FILE_BYTES = 256 * 1024;
export const COLLAB_TASK_MAX_FILE_BYTES = 64 * 1024;
export const COLLAB_PROJECT_MAX_FILES = 32;

export function taskPrerequisites(task: CollabTask) {
  return task.prerequisiteIds ?? (task.dependsOnTaskId ? [task.dependsOnTaskId] : []);
}
