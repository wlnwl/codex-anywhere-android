import { useMemo, useRef, useState, type FormEvent } from 'react';
import type { CollabProject } from '../../src/shared/collaboration';
import { parseCollaborationPlan } from '../../src/shared/collaboration-plan';
import type { AgentMentionTarget } from '../../src/shared/agent-mentions';
import { CollaborationFiles } from './collaboration-files';
import { t } from './i18n';
import { TaskMap } from './task-map';

type Props = {
  project: CollabProject;
  name(id: string): string;
  busy: boolean;
  commit(action: string, payload: Record<string, unknown>): Promise<CollabProject | undefined>;
  request<T>(action: string, payload: Record<string, unknown>): Promise<T>;
  revision: number;
  agents?: readonly (AgentMentionTarget & { webSearch?: boolean })[];
};

export function CollaborationPermissions({ disabled }: { disabled: boolean }) {
  return <label>{t('执行权限', 'Execution permissions')}<select name="workspaceEdits" defaultValue="node" disabled={disabled}>
    <option value="node">{t('使用节点默认权限', 'Use worker defaults')}</option>
    <option value="edit">{t('允许自动编辑', 'Allow automatic edits')}</option>
    <option value="ask">{t('请求批准', 'Ask for approval')}</option>
  </select></label>;
}

export function CollaborationWebSearch({ disabled }: { disabled: boolean }) {
  return <label className="collab-check"><input type="checkbox" name="webSearch" disabled={disabled} />
    {t('允许联网搜索', 'Allow web search')}</label>;
}

export function selectedWorkspaceEdits(data: FormData) {
  const preference = data.get('workspaceEdits');
  return preference === 'node' ? 'node' : preference === 'edit';
}

function previewPlan(text: string, agents: readonly AgentMentionTarget[]) {
  if (!text.trim()) return { steps: [], error: '' };
  try { return { steps: parseCollaborationPlan(text, agents), error: '' }; }
  catch (err) {
    const code = err instanceof Error ? err.message : '';
    const errors: Record<string, string> = {
      collab_plan_numbering: t('编号需从 1 开始连续递增，也可以每行直接写一项。', 'Number steps consecutively from 1, or leave numbers out.'),
      collab_plan_dependency: t('前置编号必须指向计划中的其他步骤，例如 [依赖: 1, 2]。', 'Use other step numbers for prerequisites, for example [after: 1, 2].'),
      collab_plan_cycle: t('步骤之间相互等待，请调整依赖编号。', 'Some steps depend on each other. Adjust their prerequisites.'),
      collab_mention_unknown: t('此项目未启用对应的 Agent。请更正标签，或移除标签后选择执行节点。', 'No enabled project agent matches this tag. Correct it or remove it and select a worker.'),
      collab_mention_ambiguous: t('多个节点匹配同一标签。请使用 #[完整设备 ID]，或移除标签后选择具体节点。', 'Several workers match this tag. Use #[full device ID] or remove the tag and select a worker.'),
      collab_mention_invalid: t('请在行首输入 #名称 或 #[包含空格的名称]，并在其后填写任务。', 'Start with #name or #[name with spaces], followed by the task.'),
      collab_plan_too_large: t('每份计划最多 16 步、16,384 个字符。', 'A plan can contain up to 16 steps and 16,384 characters.'),
    };
    return { steps: [], error: errors[code] ?? t('请为每一步填写 1 至 2,048 个字符。', 'Enter between 1 and 2,048 characters per step.') };
  }
}

export function CollaborationPlanForm({ project, name, busy, commit, request, revision, agents = [] }: Props) {
  const [planText, setPlanText] = useState('');
  const [targets, setTargets] = useState<Record<string, string>>({});
  const [integrator, setIntegrator] = useState('');
  const [integrate, setIntegrate] = useState(true);
  const [fileIds, setFileIds] = useState<string[]>([]);
  const lastSubmission = useRef({ signature: '', id: '' });
  const { steps, error } = useMemo(() => previewPlan(planText,
    agents.filter(agent => project.members.some(member => member.enabled && member.deviceId === agent.id))),
    [planText, agents, project.members]);
  const workers = project.members.filter(member => member.enabled);
  const native = workers.filter(member => !member.deviceId.startsWith('api:'));
  // A reordered or replaced step needs a fresh route choice, especially for external API channels.
  const keys = steps.map(step => JSON.stringify([step.number, step.scope, step.after]));
  const stepTargets = steps.map((step, index) => step.target || targets[keys[index]] || null);
  const staleTarget = stepTargets.some(id => id && !workers.some(member => member.deviceId === id));
  const withIntegration = integrate && steps.length > 1;

  const supportsSearch = (id: string | null) => id ? agents.some(agent => agent.id === id && agent.webSearch)
    : native.some(member => agents.some(agent => agent.id === member.deviceId && agent.webSearch));
  const canSearch = stepTargets.every(supportsSearch) && (!withIntegration || supportsSearch(integrator || null));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || error || !steps.length || staleTarget) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const payload = {
      projectId: project.id, title: String(data.get('title') || '').trim(), instructions: String(data.get('instructions') || '').trim(),
      planText: planText.trim(), stepTargets, expectedOutput: String(data.get('expectedOutput') || '').trim(),
      fileIds, ...(data.get('webSearch') === 'on' && { webSearch: true }), worktreeMode: String(data.get('worktreeMode')), workspaceEdits: selectedWorkspaceEdits(data),
      integrate: withIntegration, targetDeviceId: withIntegration ? String(data.get('integrator') || '') : null,
    };
    const signature = JSON.stringify(payload);
    if (signature !== lastSubmission.current.signature) lastSubmission.current = { signature, id: crypto.randomUUID() };
    const projectWithPlan = await commit('collab.addPlan', { ...payload, workflowId: lastSubmission.current.id });
    if (projectWithPlan) {
      form.reset(); setPlanText(''); setTargets({}); setIntegrate(true); setIntegrator(''); setFileIds([]);
      lastSubmission.current.signature = '';
    }
  }

  return <form className="collab-fields" onSubmit={submit}>
    <label>{t('计划标题', 'Plan title')}<input name="title" maxLength={160} required pattern=".*\S.*" disabled={busy} /></label>
    <label>{t('任务步骤', 'Steps')}<textarea rows={4} maxLength={16384} required disabled={busy}
      value={planText} onChange={event => setPlanText(event.target.value)}
      placeholder={t('1. 修改 src/login.ts\n2. 更新 docs/login.md\n3. 验证登录 [依赖: 1, 2]', '1. Update src/login.ts\n2. Edit docs/login.md\n3. Verify sign-in [after: 1, 2]')} /></label>
    <p className="collab-help">{t('每行一步，可在行首用 #Agent 或 #[通道名称] 指派节点。提交前检查根据文件、先后顺序和验收步骤识别的依赖。', 'Enter one step per line. Start with #agent or #[channel name] to assign a worker, then review the inferred dependencies.')}</p>
    {error && <p role="alert" className="collab-error">{error}</p>}
    <TaskMap nodes={steps.map((step, index) => ({ id: String(step.number), title: step.scope,
      owner: stepTargets[index] ? name(stepTargets[index]!) : t('自动分配', 'Auto-assign'), after: step.after.map(String) }))} />
    {steps.length > 0 && <ol className="collab-fields">{steps.map((step, index) => {
      const key = keys[index];
      const target = stepTargets[index];
      return <li key={key}>
        <strong>{step.scope}</strong>
        <div className="collab-meta">{step.after.length ? t('等待步骤 ', 'Wait for steps ') + step.after.join(', ') : t('可直接领取', 'Ready to claim')}</div>
        <label>{t('执行 Agent', 'Assigned agent')}<select value={target ?? ''} disabled={busy || !!step.target}
          onChange={event => setTargets({ ...targets, [key]: event.target.value })}>
          <option value="">{t('自动 · 空闲本地节点', 'Auto · idle native worker')}</option>
          {target && !workers.some(member => member.deviceId === target) && <option value={target} disabled>{name(target)} · {t('不可用', 'Unavailable')}</option>}
          {workers.map(member => <option key={member.deviceId} value={member.deviceId}>{name(member.deviceId)}</option>)}
        </select></label>
      </li>;
    })}</ol>}
    {staleTarget && <p role="alert" className="collab-error">{t('所选节点已停用，请重新选择。', 'A selected worker is unavailable. Choose another worker.')}</p>}
    {stepTargets.some(id => id?.startsWith('api:')) && <p className="collab-help">{t('指定的 API 服务将收到该步骤、项目上下文、所选共享文件和前置步骤结果。', 'The selected API provider receives the assigned step, project context, selected files and prerequisite results.')}</p>}
    <label>{t('共同说明（可选）', 'Shared instructions (optional)')}<textarea name="instructions" rows={2} maxLength={16384} disabled={busy} /></label>
    <label>{t('验收标准（可选）', 'Acceptance criteria (optional)')}<input name="expectedOutput" maxLength={2048} disabled={busy} /></label>
    <label>{t('Git worktree', 'Git worktree')}<select name="worktreeMode" defaultValue="auto" disabled={busy}>
      <option value="auto">{t('自动 · Git 仓库中隔离每步', 'Auto · isolate each step in Git repositories')}</option>
      <option value="required">{t('必须使用 worktree', 'Require a worktree')}</option>
      <option value="off">{t('使用项目原工作目录', 'Use the original project directory')}</option>
    </select></label>
    <CollaborationPermissions disabled={busy} />
    <CollaborationWebSearch disabled={busy || !canSearch} />
    {!canSearch && <p className="collab-help">{t('联网搜索需要每个执行节点都支持搜索。', 'Web search requires a search-capable worker for every step.')}</p>}
    {steps.length > 1 && <label className="collab-check"><input type="checkbox" checked={integrate} disabled={busy}
      onChange={event => setIntegrate(event.target.checked)} />{t('全部步骤完成后集成并验证结果', 'Integrate and verify after all steps finish')}</label>}
    {withIntegration && <label>{t('集成 Agent', 'Integration agent')}<select name="integrator" value={integrator} onChange={event => setIntegrator(event.target.value)} disabled={busy}>
      <option value="">{t('自动 · 空闲本地节点', 'Auto · idle native worker')}</option>
      {native.map(member => <option value={member.deviceId} key={member.deviceId}>{name(member.deviceId)}</option>)}
    </select></label>}
    {steps.length > 0 && !native.length && (withIntegration || stepTargets.includes(null)) &&
      <p className="collab-help">{t('启用一个本地执行节点后，它就能领取等待中的本地任务。', 'Enable a native worker to claim queued local tasks.')}</p>}
    <CollaborationFiles projectId={project.id} selected={fileIds} onSelect={setFileIds} request={request} revision={revision} />
    <button className="collab-primary" disabled={busy || !steps.length || staleTarget}>{t('提交计划', 'Queue plan')}</button>
  </form>;
}
