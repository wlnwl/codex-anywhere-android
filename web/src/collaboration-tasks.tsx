import type { CollabTask } from '../../src/shared/collaboration';
import { dateLocale, t } from './i18n';

export const statusLabels = {
  queued: t('排队中', 'Queued'),
  running: t('执行中', 'Running'),
  completed: t('已完成', 'Completed'),
  failed: t('需检查', 'Needs review'),
} satisfies Record<CollabTask['status'], string>;

export function CollaborationTasks({ tasks, name, busy, onRetry, onDecision }: {
  tasks: CollabTask[];
  name: (deviceId: string) => string;
  busy: boolean;
  onRetry: (taskId: string) => void;
  onDecision: (taskId: string, approvalId: string, decision: 'allow' | 'deny') => void;
}) {
  const groups = new Map<string, CollabTask[]>();
  const byId = new Map(tasks.map(task => [task.id, task]));
  for (const task of tasks) {
    const key = task.workflowId || task.id;
    const group = groups.get(key);
    if (group) group.push(task);
    else groups.set(key, [task]);
  }
  function row(task: CollabTask) {
    const dependency = task.dependsOnTaskId ? byId.get(task.dependsOnTaskId) : undefined;
    const assigned = task.deviceId ?? task.targetDeviceId;
    const approval = task.status === 'running' ? task.approval : undefined;
    const awaiting = approval?.decision === null;
    return <li key={task.id}>
        <details>
          <summary><span className={'collab-status ' + task.status}>{awaiting ? t('等待批准', 'Awaiting approval') : statusLabels[task.status]}</span><strong>{task.title}</strong>
            <span className="collab-summary-meta">{assigned ? name(assigned) : t('等待空闲设备', 'Awaiting a worker')}
              {dependency && task.status === 'queued' && dependency.status !== 'completed' &&
                <> · {t('等待 ', 'Waiting for ')}{dependency.title}（{statusLabels[dependency.status]}）</>}
              {task.status === 'queued' && task.prerequisiteIds?.some(id => byId.get(id)?.status !== 'completed') &&
                <> · {t('等待前置步骤', 'Waiting for prerequisites')}</>}
            </span></summary>
          <p className="collab-meta"><time dateTime={new Date(task.updatedAt).toISOString()}>{new Date(task.updatedAt).toLocaleString(dateLocale)}</time>
            {dependency && <> · {t('前置任务', 'Prerequisite')} · {dependency.title}</>}</p>
          {task.instructions && <pre>{task.instructions}</pre>}
          {task.scope && <p>{t('分工', 'Assigned work')} · {task.scope}</p>}
          {task.expectedOutput && <p>{t('验收标准', 'Acceptance criteria')} · {task.expectedOutput}</p>}
          {Boolean(task.prerequisiteIds?.length) && <ul>{task.prerequisiteIds!.map(id => {
            const part = byId.get(id);
            return part && <li key={id}>{part.title} · {statusLabels[part.status]}</li>;
          })}</ul>}
          {task.worktree && <dl className="collab-worktree">
            <dt>Git worktree</dt><dd><code>{task.worktree.path}</code></dd>
            <dt>{t('分支', 'Branch')}</dt><dd><code>{task.worktree.branch}</code></dd>
            <dt>{t('基线提交', 'Base commit')}</dt><dd><code>{task.worktree.base}</code></dd>
          </dl>}
          {task.result && <div className="collab-result"><h4>{t('执行结果', 'Result')}</h4><pre>{task.result}</pre></div>}
          {task.status === 'failed' && <>
            <p className="collab-help">{t('请先检查执行设备上的改动，确认可以再次运行。', 'Check the changes on the worker before running the task again.')}</p>
            <button type="button" disabled={busy} onClick={() => onRetry(task.id)}>
              {t('已检查，重新排队', 'Reviewed · Queue again')}</button>
          </>}
        </details>
        {approval && <div className="collab-result" role="group" aria-label={t('操作审批', 'Operation approval')}>
          <h4>{awaiting ? t('请求执行的操作', 'Requested operation') : approval.decision === 'allow'
            ? t('已允许一次', 'Allowed once') : t('已拒绝', 'Denied')}</h4>
          <pre>{approval.summary}</pre>
          {awaiting && <div className="collab-approval-actions">
            <button type="button" disabled={busy} onClick={() => onDecision(task.id, approval.id, 'allow')}>{t('允许一次', 'Allow once')}</button>
            <button type="button" disabled={busy} onClick={() => onDecision(task.id, approval.id, 'deny')}>{t('拒绝', 'Deny')}</button>
          </div>}
        </div>}
      </li>;
  }
  return <section className="collab-section">
      <h3>{t('任务与结果', 'Tasks and results')} <span className="collab-count">{tasks.length}</span></h3>
      {!tasks.length && <p className="collab-help">{t('还没有任务。', 'No tasks yet.')}</p>}
      <ol className="collab-tasks">{[...groups].map(([id, children]) => {
        if (!children[0].workflowId) return row(children[0]);
        const done = children.filter(child => child.status === 'completed').length;
        const title = children[0].title.replace(/ · (?:\d+|集成 \/ Integration)$/, '');
        return <li key={id} className="collab-workflow"><details open={done < children.length}>
          <summary><strong>{title}</strong> <span className="collab-meta">{done}/{children.length} {t('已完成', 'completed')}</span></summary>
          <ol>{children.map(row)}</ol></details></li>;
      })}</ol>
    </section>;
}
