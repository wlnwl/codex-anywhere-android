import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CollabFiles } from '../src/server/collaboration-files.js';
import { COLLAB_FILE_MAX_BYTES } from '../src/shared/collaboration.js';

test('devices see the same exact UTF-8 source after restart, scoped to its project', t => {
  const dir = mkdtempSync(join(tmpdir(), 'anywhere-collab-files-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'files.json');
  const payload = { projectId: 'first', name: 'hello.ts', text: '\ufeff// 你好\r\n' };
  const first = new CollabFiles(path);
  const [file] = first.handle('collab.files.add', payload).files;
  assert.equal(file.text, payload.text);
  const second = new CollabFiles(path);
  assert.deepEqual(second.resolve('first', [file.id]), [file]);
  assert.throws(() => second.resolve('other', [file.id]), /missing/);
  assert.throws(() => second.handle('collab.files.add', payload), /name_exists/);
  assert.throws(() => second.handle('collab.files.add', { ...payload, name: '../hello.ts' }), /name_invalid/);
  second.removeProject('first');
  assert.equal(new CollabFiles(path).handle('collab.files.list', payload).files.length, 0);
});

test('shared files have byte budgets for individual files and task attachments', () => {
  const files = new CollabFiles(null);
  const add = (name: string, text: string) => files.handle('collab.files.add', { projectId: 'p', name, text }).files;
  assert.throws(() => add('binary', 'a\u0000b'), /text_required/);
  assert.throws(() => add('big', '好'.repeat(COLLAB_FILE_MAX_BYTES / 2)), /too_large/);
  const text = 'x'.repeat(COLLAB_FILE_MAX_BYTES);
  add('a', text);
  add('b', text);
  const ids = add('c', 'x').map(file => file.id);
  assert.equal(files.resolve('p', ids.slice(0, 2)).length, 2);
  assert.throws(() => files.resolve('p', ids), /too_large/);
  assert.throws(() => files.resolve('p', [ids[0], ids[0]]), /invalid/);
});
