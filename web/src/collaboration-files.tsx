import { useEffect, useRef, useState } from 'react';
import {
  COLLAB_FILE_MAX_BYTES, COLLAB_TASK_MAX_FILE_BYTES, type CollabFile,
} from '../../src/shared/collaboration';
import { t } from './i18n';
import './collaboration-files.css';

type Props = {
  projectId: string;
  request: (action: string, payload: Record<string, unknown>) => Promise<any>;
  selected: string[];
  onSelect: (ids: string[]) => void;
  revision?: number;
  language?: string;
};

function describeError(error: unknown) {
  const code = error instanceof Error ? error.message : '';
  switch (code) {
    case 'collab_file_too_large': return t('每个共享文件最多 32 KiB。', 'Each shared file can be up to 32 KiB.');
    case 'collab_file_text_required': return t('请选择 UTF-8 文本、源代码或补丁。', 'Choose a UTF-8 text, source or patch file.');
    case 'collab_file_project_full': return t('项目最多共享 32 个文件，总计 256 KiB。', 'A project can share up to 32 files totalling 256 KiB.');
    case 'collab_file_name_exists': return t('项目中已有同名文件。可以用新文件名分享另一个版本。', 'This name is already in use. Use a new name for another version.');
    case 'collab_file_name_invalid': return t('请使用不含路径分隔符的有效文件名。', 'Choose a valid filename without a path.');
    case 'collab_file_in_use': return t('排队或运行中的任务正在使用这个文件。', 'A queued or running task is using this file.');
    default: return t('共享文件操作失败', 'Shared file operation failed') + (code ? ' · ' + code : '');
  }
}

function download(file: CollabFile) {
  const url = URL.createObjectURL(new Blob([file.text], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function CollaborationFiles({ projectId, request, selected, onSelect, revision }: Props) {
  const [files, setFiles] = useState<CollabFile[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmId, setConfirmId] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  const readSequence = useRef(0);
  const latest = useRef({ selected, onSelect, request });
  latest.current = { selected, onSelect, request };

  function applyList(next: CollabFile[]) {
    setFiles(next);
    const picked = latest.current.selected.filter(id => next.some(file => file.id === id));
    if (picked.length !== latest.current.selected.length) latest.current.onSelect(picked);
  }

  useEffect(() => {
    const seq = ++readSequence.current;
    let active = true;
    latest.current.request('collab.files.list', { projectId }).then(({ files: next }) => {
      if (active && seq === readSequence.current) applyList(next);
    }).catch(reason => {
      if (active && seq === readSequence.current) setError(describeError(reason));
    });
    return () => { active = false; };
  }, [projectId, revision]);

  async function change(action: 'add' | 'remove', file: File | string) {
    setBusy(true);
    setError('');
    try {
      let payload: Record<string, unknown>;
      if (typeof file === 'string') payload = { projectId, fileId: file };
      else {
        if (file.size > COLLAB_FILE_MAX_BYTES) throw new Error('collab_file_too_large');
        const bytes = await file.arrayBuffer();
        let text: string;
        try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
        catch { throw new Error('collab_file_text_required'); }
        payload = { projectId, name: file.name, text };
      }
      const { files: next } = await request('collab.files.' + action, payload);
      ++readSequence.current;
      applyList(next);
      setConfirmId('');
    } catch (reason) { setError(describeError(reason)); }
    finally { setBusy(false); }
  }

  function toggle(id: string) {
    const next = selected.includes(id) ? selected.filter(value => value !== id) : [...selected, id];
    const bytes = files.filter(file => next.includes(file.id))
      .reduce((total, file) => total + new TextEncoder().encode(file.text).length, 0);
    if (bytes > COLLAB_TASK_MAX_FILE_BYTES) {
      setError(t('每项任务可附加最多 64 KiB 的文件。', 'A task can include up to 64 KiB of files.'));
      return;
    }
    setError('');
    onSelect(next);
  }

  return <div className="collab-files">
    <div className="collab-files-heading">
      <strong>{t('共享文件', 'Shared files')}</strong>
      <button type="button" disabled={busy} onClick={() => picker.current?.click()}>{t('上传文本或补丁', 'Upload text or patch')}</button>
      <input hidden type="file" ref={picker} onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (file) void change('add', file);
      }} />
    </div>
    <small>{t('项目成员可以下载共享文件。勾选文件即可随任务交给 Agent。', 'Paired clients can download these files. Select files to include with this task.')}</small>
    {files.map(file => <div key={file.id} className="collab-file-row">
      <label><input type="checkbox" checked={selected.includes(file.id)} onChange={() => toggle(file.id)} />{file.name}</label>
      <button type="button" onClick={() => download(file)} aria-label={t('下载 ', 'Download ') + file.name}>{t('下载', 'Download')}</button>
      <button type="button" disabled={busy} onClick={() => confirmId === file.id ? void change('remove', file.id) : setConfirmId(file.id)}
        aria-label={(confirmId === file.id ? t('确认移除 ', 'Confirm removal of ') : t('移除 ', 'Remove ')) + file.name}>
        {confirmId === file.id ? t('确认移除', 'Confirm removal') : t('移除', 'Remove')}
      </button>
      {confirmId === file.id && <button type="button" onClick={() => setConfirmId('')}>{t('取消', 'Cancel')}</button>}
    </div>)}
    {error && <small role="alert">{error}</small>}
  </div>;
}
