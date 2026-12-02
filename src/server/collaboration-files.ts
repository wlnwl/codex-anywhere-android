import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  COLLAB_FILE_MAX_BYTES, COLLAB_PROJECT_MAX_FILE_BYTES, COLLAB_PROJECT_MAX_FILES,
  COLLAB_TASK_MAX_FILE_BYTES, type CollabFile,
} from '../shared/collaboration.js';

export class CollabFiles {
  private projects: Record<string, CollabFile[]>;

  constructor(private readonly filePath: string | null) {
    const stored = filePath && existsSync(filePath) ? JSON.parse(readFileSync(filePath, 'utf8')) : null;
    if (stored && (stored.version !== 1 || !stored.projects || typeof stored.projects !== 'object')) {
      throw new Error('collab_file_store_invalid');
    }
    this.projects = Object.assign(Object.create(null), stored?.projects);
  }

  // The relay authenticates the caller and checks that the project exists before dispatch.
  handle(action: string, payload: Record<string, unknown>) {
    const projectId = String(payload.projectId);
    const current = this.projects[projectId] || [];
    if (action === 'collab.files.list') return { files: current };
    let files: CollabFile[];
    if (action === 'collab.files.add') {
      const name = typeof payload.name === 'string' ? payload.name.trim() : '';
      const text = payload.text;
      if (!name || name.length > 160 || /[\\/<>:"|?*\u0000-\u001f\u007f]/u.test(name) || /^\.{1,2}$/.test(name)) {
        throw new Error('collab_file_name_invalid');
      }
      if (typeof text !== 'string' || text.includes('\u0000')) throw new Error('collab_file_text_required');
      const size = Buffer.byteLength(text);
      if (size > COLLAB_FILE_MAX_BYTES) throw new Error('collab_file_too_large');
      if (current.length >= COLLAB_PROJECT_MAX_FILES ||
          current.reduce((total, file) => total + Buffer.byteLength(file.text), size) > COLLAB_PROJECT_MAX_FILE_BYTES) {
        throw new Error('collab_file_project_full');
      }
      if (current.some(file => file.name === name)) throw new Error('collab_file_name_exists');
      files = [...current, { id: randomUUID(), name, text }];
    } else if (action === 'collab.files.remove') {
      files = current.filter(file => file.id !== payload.fileId);
      if (files.length === current.length) throw new Error('collab_file_missing');
    } else {
      throw new Error('unsupported_relay_action');
    }
    this.save({ ...this.projects, [projectId]: files });
    return { files };
  }

  removeProject(projectId: string) {
    if (!Object.hasOwn(this.projects, projectId)) return;
    const next = { ...this.projects };
    delete next[projectId];
    this.save(next);
  }

  private save(next: Record<string, CollabFile[]>) {
    if (this.filePath) {
      mkdirSync(dirname(this.filePath), { recursive: true });
      const temporary = this.filePath + '.tmp';
      writeFileSync(temporary, JSON.stringify({ version: 1, projects: next }), { mode: 0o600 });
      renameSync(temporary, this.filePath);
    }
    this.projects = next;
  }

  resolve(projectId: string, fileIds: string[]) {
    if (!Array.isArray(fileIds) || fileIds.length > COLLAB_PROJECT_MAX_FILES ||
        new Set(fileIds).size !== fileIds.length) throw new Error('collab_file_selection_invalid');
    const available = this.projects[projectId] || [];
    const selected = fileIds.map(id => {
      const file = available.find(entry => entry.id === id);
      if (!file) throw new Error('collab_file_missing');
      return file;
    });
    if (selected.reduce((sum, file) => sum + Buffer.byteLength(file.text), 0) > COLLAB_TASK_MAX_FILE_BYTES) {
      throw new Error('collab_task_files_too_large');
    }
    return selected;
  }
}
