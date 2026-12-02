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

export type CollabStatus = 'queued' | 'running' | 'completed' | 'failed';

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
  worktreeMode?: 'auto' | 'required' | 'off';
  worktree?: { path: string; branch: string; base: string };
  worktreePatchHash?: string;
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
  previousResults: string[];
  patches?: Array<{ taskId: string; base: string; content: string }>;
  files: CollabFile[];
};

export const COLLAB_FILE_MAX_BYTES = 32 * 1024;
export const COLLAB_PROJECT_MAX_FILE_BYTES = 256 * 1024;
export const COLLAB_TASK_MAX_FILE_BYTES = 64 * 1024;
export const COLLAB_PROJECT_MAX_FILES = 32;

export function taskPrerequisites(task: CollabTask) {
  return task.prerequisiteIds ?? (task.dependsOnTaskId ? [task.dependsOnTaskId] : []);
}
