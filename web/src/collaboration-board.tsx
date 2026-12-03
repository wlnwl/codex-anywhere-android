import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { CollabMember, CollabProject } from '../../src/shared/collaboration';
import { CollaborationRoom } from './collaboration-room';
import { publicationIssue } from './room-publication';
import { CollaborationFiles } from './collaboration-files';
import { AgentChannelsPanel, channelDisplayName, historicalChannel, type BotArkMode, type BotArkNodes, type Channel } from './agent-channels';
import { BotArkPanel } from './botark-panel';
import { isBotArkProvider } from '../../src/shared/agent-providers';
import { LocalAgentPanel, WorkerForm } from './local-agent-panel';
import { CollaborationPermissions, CollaborationPlanForm, CollaborationWebSearch, selectedWorkspaceEdits } from './collaboration-plan-form';
import { environmentDisplayName, type EnvironmentLabels } from './execution-environments';
import { CollaborationTasks, statusLabels } from './collaboration-tasks';
import { t } from './i18n';
import { BrandMark } from './brand-mark';

type Request = <T>(action: string, payload: Record<string, unknown>) => Promise<T>;
type Commit = (action: string, payload: Record<string, unknown>) => Promise<CollabProject | undefined>;
type Devices = { deviceIds: string[]; onlineIds: string[]; labels: EnvironmentLabels };
type CatalogEntry = { id: string; name: string; roomName?: string; aliases: string[]; runtime: string; collaborationPermissionMode?: string; webSearch?: boolean };
type BoardView = 'board' | 'local' | 'api' | 'botark';
type BoardProps = Devices & { view: BoardView; setView: (view: BoardView) => void; isOwner: boolean; request: Request; revision: number; relayOnline: boolean; onClose: () => void };

function errorLabel(err: unknown) {
  const code = err instanceof Error ? err.message : String(err);
  if (code === 'collab_workspace_absolute_required') return t('请输入执行设备上的绝对路径。', 'Enter an absolute path on the worker.');
  if (code === 'collab_member_busy') return t('设备正在执行任务。完成后可更改它的设置。', 'Wait for the current task to finish before changing this worker.');
  if (code === 'collab_project_busy') return t('项目有正在执行的任务。完成后可删除项目。', 'Wait for running tasks to finish before deleting the project.');
  if (code === 'collab_connector_not_approved') return t('此设备需要重新配对。', 'Pair this connector again.');
  if (code === 'collab_invalid_files') return t('每项任务最多可选 32 个共享文件。', 'Select up to 32 shared files per task.');
  if (code === 'collab_task_not_failed') return t('此任务已由其他控制端重新排队。', 'Another controller has already requeued this task.');
  if (code === 'collab_review_agent_required') return t('请选择项目中已启用、已获准的 Antigravity 连接器。', 'Choose an enabled, approved Antigravity connector in this project.');
  if (code === 'collab_review_busy') return t('当前复查结束后可更换复查节点。', 'Wait for the current review to finish before changing the reviewer.');
  if (code === 'collab_review_pending') return t('该任务正在等待复查结果，请查看原任务与复查记录。', 'Check the original task and its review before retrying.');
  if (code === 'collab_file_missing') return t('此任务的共享文件已被移除。', 'A shared file for this task was removed.');
  if (code === 'collab_approval_expired') return t('这次审批请求已失效，请查看任务的最新状态。', 'This approval request expired. Check the latest task status.');
  if (code === 'collab_approval_decided') return t('其他设备已经处理了这次审批。', 'Another device already decided this request.');
  if (code === 'collab_room_busy') return t('聊天室正在处理多条回复，请稍候再发送。', 'Several replies are still pending. Please send again shortly.');
  if (code === 'collab_room_invalid_targets' || code === 'collab_unknown_target') return t('邀请的 Agent 已变更，请重新选择。', 'Invited agents have changed. Select their names again.');
  if (code === 'collab_mention_ambiguous') return t('多个项目成员使用这个名称。请从 @ 候选列表选择具体成员。', 'Several project members use this name. Choose a member from the @ suggestions.');
  if (code === 'collab_mention_unknown' || code === 'collab_mention_invalid') return t('请从 @ 候选列表选择已启用的项目成员。', 'Choose an enabled project member from the @ suggestions.');
  if (code === 'collab_web_search_unavailable') return t('请选择支持联网搜索的 Agent。', 'Choose an agent that supports web search.');
  if (code.startsWith('collab_publication_') || code === 'git_baseline_missing' || code === 'workspace_unavailable') return publicationIssue(code);
  return code;
}

export default function CollaborationBoard({ request, revision, relayOnline, deviceIds, onlineIds, labels, onClose, view, setView, isOwner }: BoardProps) {
  const [projects, setProjects] = useState<CollabProject[] | null>(null);
  const [viewerId, setViewerId] = useState<string>();
  const [channels, setChannels] = useState<Channel[]>([]);
  const [botArkMode, setBotArkMode] = useState<BotArkMode>('desktop');
  const [botArkNodes, setBotArkNodes] = useState<BotArkNodes>();
  const [catalog, setCatalog] = useState<CatalogEntry[]>([]);
  const [canManageChannels, setCanManageChannels] = useState(false);
  const [selectedId, setSelectedId] = useState(() => new URLSearchParams(window.location?.search).get('project') || '');
  const [selectedWorker, setSelectedWorker] = useState('');
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const busy = saving || !relayOnline;
  const [readError, setReadError] = useState('');
  const [writeError, setWriteError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const mutating = useRef(false);
  const project = selectedId ? projects?.find(item => item.id === selectedId) : projects?.[0];
  const missingProject = Boolean(selectedId && projects !== null && !project);

  function selectProject(id: string) {
    setSelectedId(id);
    const url = new URL(window.location.href);
    if (id) url.searchParams.set('project', id);
    else url.searchParams.delete('project');
    window.history.replaceState(window.history.state, '', url);
  }

  useEffect(() => {
    if (!selectedId && project && window.location?.href) selectProject(project.id);
  }, [selectedId, project?.id]);

  useEffect(() => {
    if (!relayOnline) return;
    let current = true;
    request<{ projects: CollabProject[]; viewerId?: string; agentCatalog?: CatalogEntry[]; channels?: Channel[]; botArkMode?: BotArkMode; botArkNodes?: BotArkNodes; canManageChannels?: boolean }>('collab.list', {}).then(response => {
      if (current) {
        setProjects(response.projects); setViewerId(response.viewerId); setChannels(response.channels ?? []);
        setBotArkMode(response.botArkMode ?? 'desktop');
        setBotArkNodes(response.botArkNodes);
        setCatalog(response.agentCatalog ?? []);
        setCanManageChannels(response.canManageChannels === true); setReadError('');
      }
    }).catch(error => { if (current) setReadError(errorLabel(error)); });
    return () => { current = false; };
  }, [request, revision, refresh, relayOnline]);

  const commit: Commit = async (action, payload) => {
    if (mutating.current || !relayOnline) return;
    mutating.current = true;
    setSaving(true);
    setWriteError('');
    try {
      if (action === 'collab.deleteProject') {
        await request(action, payload);
        setProjects(previous => previous?.filter(item => item.id !== payload.projectId) ?? []);
        selectProject('');
        return;
      }
      const { project: updated } = await request<{ project: CollabProject }>(action, payload);
      setProjects(previous => {
        const list = previous ?? [];
        return list.some(item => item.id === updated.id)
          ? list.map(item => item.id === updated.id ? updated : item) : [...list, updated];
      });
      return updated;
    } catch (error) {
      setWriteError(errorLabel(error));
    } finally {
      setSaving(false);
      mutating.current = false;
    }
  };

  async function createProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const name = String(data.get('name') ?? '').trim();
    if (!name) return;
    const created = await commit('collab.createProject', { name, context: String(data.get('context') ?? '').trim() });
    if (created) { selectProject(created.id); setCreating(false); }
  }

  return <main className="collab-board workspace-page" aria-labelledby="collab-title">
    <header className="collab-head"><div className="workspace-head-inner">
      <div className="workspace-brand"><BrandMark className="workspace-brand-mark" size={29} />
        <span>AI Anywhere</span><span className="workspace-head-divider" aria-hidden="true">/</span>
        <h1 id="collab-title">{view === 'board' ? t('协作工作台', 'Team workspace') : t('连接其他 Agent', 'Connect another agent')}</h1></div>
      <a className="workspace-back" href="/" onClick={event => {
        if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) { event.preventDefault(); onClose(); }
      }}>{t('返回直聊', 'Direct chat')} <span aria-hidden="true">↗</span></a>
    </div></header>
    <div className="collab-body">
      {!relayOnline && <p role="status">{t('正在重新连接中继…', 'Reconnecting to the relay…')}</p>}
      {readError && <div role="alert" className="collab-error">{readError} <button type="button" disabled={!relayOnline} onClick={() => setRefresh(value => value + 1)}>{t('重新加载', 'Reload')}</button></div>}
      {writeError && <p role="alert" className="collab-error">{writeError}</p>}
      {projects === null && !readError && <p role="status">{t('正在读取项目…', 'Loading projects…')}</p>}
      {projects !== null && <>
        {view !== 'board' && <nav className="collab-connect-nav" aria-label={t('Agent 接入方式', 'Agent connection type')}>
          <button type="button" aria-pressed={view === 'local'} onClick={() => setView('local')}>{t('本地 Agent', 'Local agent')}</button>
          {canManageChannels && <button type="button" aria-pressed={view === 'api'} onClick={() => setView('api')}>{t('模型 API', 'Model API')}</button>}
          {canManageChannels && <button type="button" aria-pressed={view === 'botark'} onClick={() => setView('botark')}>{botArkMode === 'cloud' ? 'Muse / Dot / Cue' : 'Muse / Dot'}</button>}
          <button type="button" onClick={() => setView('board')}>{t('返回协作工作台', 'Back to team workspace')}</button>
        </nav>}
        {projects.length > 0 && <div className="collab-project-nav">
          <label>{t('共享项目', 'Shared project')}
            <select aria-label={t('共享项目', 'Shared project')} value={project?.id || ''} disabled={busy} onChange={event => { selectProject(event.target.value); setCreating(false); setWriteError(''); }}>
              {missingProject && <option value="" disabled>{t('选择项目', 'Choose a project')}</option>}
              {projects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          <button type="button" disabled={busy} onClick={() => { setCreating(value => !value); setWriteError(''); }}>{creating ? t('取消', 'Cancel') : t('新建项目', 'New project')}</button>
        </div>}
        {view === 'api' && canManageChannels && <AgentChannelsPanel key={view + (creating ? 'new-project' : project?.id ?? '')}
          channels={channels} botArkMode={botArkMode} botArkNodes={botArkNodes} project={creating ? undefined : project} initialOpen={view === 'api'}
          request={request} online={relayOnline} refresh={() => setRefresh(value => value + 1)} />}
        {view === 'botark' && (canManageChannels ? <BotArkPanel key={botArkMode} mode={botArkMode} nodes={botArkNodes} project={creating ? undefined : project} channels={channels} request={request} online={relayOnline}
          refresh={() => setRefresh(v => v + 1)} /> : <p>{t('请由团队管理员连接个人助手。', 'A team owner can connect personal assistants.')}</p>)}
        {view === 'local' && <LocalAgentPanel request={request} isOwner={isOwner} online={relayOnline}
          onApproved={id => {setSelectedWorker(id); setRefresh(value => value + 1);}} />}
        {missingProject && !creating ? <section className="collab-section" role="status">
          <h3>{t('项目不可用', 'Project unavailable')}</h3>
          <p>{projects.length ? t('此链接的项目已移除或无法访问。请在上方选择要打开的项目。', 'This project was removed or is unavailable. Choose a project above.')
            : t('当前没有可用的共享项目。', 'There are no available shared projects.')}</p>
          {!projects.length && <button type="button" disabled={busy} onClick={() => setCreating(true)}>{t('新建项目', 'New project')}</button>}
        </section> : creating || !project
          ? <form className="collab-section collab-fields" onSubmit={createProject}>
            <h3>{t('新建共享项目', 'Create a shared project')}</h3>
            <label>{t('项目名称', 'Project name')}<input name="name" maxLength={120} required pattern=".*\S.*" disabled={busy} /></label>
            <label>{t('项目上下文（可选）', 'Project context (optional)')}<textarea name="context" rows={3} maxLength={16000} disabled={busy}
              placeholder={t('目标、仓库地址、分支或开发约定', 'Goals, repository URL, branch, or project conventions')} /></label>
            <button className="collab-primary" disabled={busy}>{t('创建项目', 'Create project')}</button>
          </form>
          : view === 'local' ? <section className="collab-section collab-fields"><h3>{t('将设备加入项目', 'Add the worker to a project')}</h3>
              <WorkerForm project={project} deviceIds={catalog.filter(c => !c.id.startsWith('api:')).map(c => c.id)}
                onlineIds={onlineIds} labels={{...labels, ...Object.fromEntries(catalog.map(c => [c.id, c.name]))}}
                busy={busy} commit={commit} selected={selectedWorker} onSelect={setSelectedWorker} />
            </section>
          : view === 'board' && <ProjectWorkspace key={project.id} project={project} viewerId={viewerId} deviceIds={deviceIds} onlineIds={onlineIds}
              labels={labels} busy={busy} commit={commit} request={request} revision={revision}
              channels={channels} botArkMode={botArkMode} botArkNodes={botArkNodes} catalog={catalog} canManageChannels={canManageChannels} connectAgent={() => setView('local')} connectPersonal={() => setView('botark')} refresh={() => setRefresh(value => value + 1)} />}
      </>}
    </div>
  </main>;
}

function ProjectWorkspace({ project, viewerId, deviceIds, onlineIds, labels, busy, commit, request, revision, channels, botArkMode, botArkNodes, catalog, canManageChannels, refresh, connectAgent, connectPersonal }: Devices & {
  project: CollabProject; viewerId?: string; busy: boolean; commit: Commit; request: Request; revision: number;
  channels: Channel[]; botArkMode: BotArkMode; botArkNodes?: BotArkNodes; catalog: CatalogEntry[]; canManageChannels: boolean; refresh: () => void; connectAgent: () => void; connectPersonal: () => void;
}) {
  const [tab, setTab] = useState<'room' | 'tasks' | 'settings'>('room');
  const [taskDraft, setTaskDraft] = useState<{ text: string; target?: string }>();
  const titleField = useRef<HTMLInputElement>(null);
  const [fileIds, setFileIds] = useState<string[]>([]);
  const [taskMode, setTaskMode] = useState('plan');
  const parallel = taskMode === 'parallel';
  const [targetId, setTargetId] = useState('');
  const [contributors, setContributors] = useState<string[]>([]);
  const lastSubmission = useRef({ signature: '', id: '' });
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [selectedWorker, setSelectedWorker] = useState('');
  const availableMembers = project.members.filter(member => {
    const channel = channels.find(c => c.id === member.deviceId);
    return !channel || (channel.enabled && !historicalChannel(channel, botArkMode));
  });
  const enabledMembers = availableMembers.filter(item => item.enabled);
  const searchAgents = catalog.filter(agent => agent.webSearch && enabledMembers.some(member => member.deviceId === agent.id));
  const canSearch = (targetId ? searchAgents.some(agent => agent.id === targetId) : searchAgents.some(agent => !agent.id.startsWith('api:'))) &&
    (!parallel || (contributors.length >= 2 && contributors.every(id => searchAgents.some(agent => agent.id === id))));
  const reviewers = catalog.filter(agent => !agent.id.startsWith('api:') && agent.runtime === 'antigravity' &&
    enabledMembers.some(member => member.deviceId === agent.id));
  const name = (id: string) => {
    const entry = catalog.find(agent => agent.id === id);
    if (entry?.roomName) return entry.roomName;
    const channel = channels.find(c => c.id === id);
    if (!channel) return entry?.name || environmentDisplayName(id, labels);
    const display = channelDisplayName(channel, botArkNodes);
    return channels.some(c => c.id !== id && channelDisplayName(c, botArkNodes) === display)
      ? display + ' · ' + id.replace(/^api:/, '').slice(0, 8) : display;
  };
  const availability = (id: string) => {
    const channel = channels.find(c => c.id === id);
    if (!channel) return onlineIds.includes(id) ? t('在线', 'Online') : t('离线', 'Offline');
    if (historicalChannel(channel, botArkMode)) return t('历史通道 · 当前模式不可用', 'Historical channel · unavailable in this mode');
    if (!channel.enabled) return t('通道已暂停', 'Channel paused');
    if (isBotArkProvider(channel.provider)) return t('已绑定 BotArk 账号', 'BotArk account linked');
    return channel.provider === 'dot' ? t('已配置事件桥', 'Event bridge configured') : t('API 已启用', 'API enabled');
  };
  const tasks = project.tasks.filter(task => !task.roomMessageId && !task.publicationId).sort((a, b) => b.createdAt - a.createdAt);
  const loadPatch = async (taskId: string) => (await request<{content: string}>('collab.taskPatch', { projectId: project.id, taskId })).content;

  async function submitTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const title = String(data.get('title') ?? '').trim();
    const instructions = String(data.get('instructions') ?? '').trim();
    if (!title) return;
    const target = String(data.get('target') ?? '');
    const dependency = String(data.get('dependency') ?? '');
    const payload = { projectId: project.id, title, instructions, targetDeviceId: target, fileIds, worktreeMode: data.get('worktreeMode'),
      workspaceEdits: selectedWorkspaceEdits(data), ...(data.get('webSearch') === 'on' && { webSearch: true }) };
    let updated;
    if (parallel) {
      const parts = availableMembers.filter(member => contributors.includes(member.deviceId)).map(member => ({
        deviceId: member.deviceId, scope: String(data.get('scope-' + member.deviceId) || '').trim(),
      }));
      const workflow = { ...payload, parts, expectedOutput: String(data.get('expectedOutput') || '').trim() };
      const signature = JSON.stringify(workflow);
      if (lastSubmission.current.signature !== signature) lastSubmission.current = { signature, id: crypto.randomUUID() };
      updated = await commit('collab.addWorkflow', { ...workflow, workflowId: lastSubmission.current.id });
    } else updated = await commit('collab.addTask', { ...payload, dependsOnTaskId: dependency });
    if (updated) { form.reset(); setTaskDraft(undefined); setTargetId(parallel ? enabledMembers[0]?.deviceId || '' : ''); setFileIds([]); lastSubmission.current.signature = ''; }
  }

  function toggleMember(item: CollabMember) {
    return commit('collab.configureMember', { projectId: project.id, deviceId: item.deviceId, workspace: item.workspace, enabled: !item.enabled });
  }

  function assignMessage(text: string, target?: string) {
    setTaskDraft({ text, target });
    setTargetId(target && enabledMembers.some(member => member.deviceId === target) ? target : '');
    setTaskMode('simple');
    setTab('tasks');
  }
  useEffect(() => {
    if (tab === 'tasks' && taskDraft) titleField.current?.focus();
  }, [taskDraft, tab]);

  return <>
    <nav className="workspace-tabs" aria-label={t('项目视图', 'Project views')}>
      {([['room', t('聊天室', 'Chat room')], ['tasks', t('任务', 'Tasks')], ['settings', t('项目设置', 'Project settings')]] as const)
        .map(([value, label]) => <button key={value} type="button" aria-current={tab === value ? 'page' : undefined} onClick={() => setTab(value)}>
          {label}{value === 'tasks' && <span>{tasks.length}</span>}</button>)}
    </nav>
    <div hidden={tab !== 'room'}><CollaborationRoom project={project} viewerId={viewerId} memberName={name} loadPatch={loadPatch} busy={busy} commit={commit} assign={assignMessage}
      configure={() => setTab('settings')} connectPersonal={canManageChannels ? connectPersonal : undefined}
      agents={catalog.filter(agent => enabledMembers.some(member => member.deviceId === agent.id)).map(agent => ({
        ...agent, name: name(agent.id), aliases: [...agent.aliases, agent.name], availability: availability(agent.id), online: onlineIds.includes(agent.id),
      }))} /></div>
    <section hidden={tab !== 'tasks'} aria-label={t('任务', 'Tasks')}>
    <CollaborationTasks tasks={tasks} name={name} busy={busy}
      loadPatch={loadPatch}
      onDecision={(taskId, approvalId, decision) => void commit('collab.decideApproval', { projectId: project.id, taskId, approvalId, decision })}
      onRetry={taskId => void commit('collab.retryTask', { projectId: project.id, taskId })} />
    <section className="collab-section">
      <h3>{t('新任务', 'New task')}</h3>
      <label>{t('调度方式', 'Scheduling')}<select value={taskMode} disabled={busy} onChange={e => {
        setTaskMode(e.target.value); setTargetId(e.target.value === 'parallel' ? enabledMembers[0]?.deviceId || '' : ''); setContributors(enabledMembers.filter(m => !m.deviceId.startsWith('api:')).slice(0, 2).map(m => m.deviceId));
      }}>
        <option value="plan">{t('自动识别任务与依赖', 'Detect tasks and dependencies')}</option>
        <option value="simple">{t('单项任务', 'Single task')}</option>
        <option value="parallel">{t('手动并行分工', 'Assign parallel contributors')}</option>
      </select></label>
      {project.members.some(m => m.deviceId.startsWith('api:')) && <p className="collab-help">{t('指派给 API Agent 时，中继会将项目上下文、所选文件和交接结果发送给对应服务商。', 'Assigning an API agent sends project context, selected files and handoffs to its provider.')}</p>}
      {taskMode === 'plan' ? <CollaborationPlanForm project={{ ...project, members: availableMembers }} agents={catalog.filter(c => enabledMembers.some(m => m.deviceId === c.id))}
        name={name} busy={busy} commit={commit} request={request} revision={revision} /> : <form key={taskDraft ? JSON.stringify(taskDraft) : taskMode} className="collab-fields" onSubmit={submitTask}>
        <label>{t('标题', 'Title')}<input ref={titleField} defaultValue={taskDraft?.text.split(/\r?\n/)[0].slice(0, 160)} name="title" required pattern=".*\S.*" maxLength={160} disabled={busy} /></label>
        <label>{t('任务说明（可选）', 'Instructions (optional)')}<textarea defaultValue={taskDraft?.text.slice(0, 16000)} name="instructions" rows={3} maxLength={16000} disabled={busy}
          placeholder={t('让 Agent 完成什么？如何验证结果？', 'What should the agent do, and how can it verify the result?')} /></label>
        <label>Git worktree<select name="worktreeMode" defaultValue="auto" disabled={busy}>
          <option value="auto">{t('自动 · 在 Git 仓库中隔离', 'Auto · isolate in Git repositories')}</option>
          <option value="required">{t('必须使用 worktree', 'Require a worktree')}</option>
          <option value="off">{t('使用项目原工作目录', 'Use the original project directory')}</option>
        </select></label>
        {parallel && <>
          <p className="collab-help">{t('选择 2 至 8 个连接器，为每项分工写明负责的文件或模块。全部完成后，集成 Agent 会收到每份结果和可用补丁。', 'Select 2–8 workers and assign files or modules to each. The integrator receives their results and available patches after all contributors finish.')}</p>
          {availableMembers.map(member => <div key={member.deviceId}>
            <label className="collab-check"><input type="checkbox" checked={contributors.includes(member.deviceId)}
              disabled={busy || (!contributors.includes(member.deviceId) && contributors.length >= 8)}
              onChange={event => setContributors(event.target.checked ? [...contributors, member.deviceId] : contributors.filter(id => id !== member.deviceId))} />{name(member.deviceId)}</label>
            {contributors.includes(member.deviceId) && <label>{t('负责范围', 'Assigned work')}<textarea required name={'scope-' + member.deviceId} maxLength={2048} rows={2} /></label>}
          </div>)}
          <label>{t('共同验收标准', 'Acceptance criteria')}<textarea required name="expectedOutput" maxLength={2048} rows={2} /></label>
        </>}
        <CollaborationPermissions disabled={busy} />
        <CollaborationWebSearch key={String(canSearch)} disabled={busy || !canSearch} />
        <label>{parallel ? t('负责集成和验证', 'Integrate and verify') : t('分配给', 'Assign to')}<select key={String(parallel)} name="target" disabled={busy} required={parallel} value={targetId} onChange={event => setTargetId(event.target.value)}>
          {!parallel && <option value="">{t('下一个空闲的参与设备', 'Next available worker')}</option>}
          {availableMembers.map(item => <option key={item.deviceId} value={item.deviceId}>
            {name(item.deviceId)} · {availability(item.deviceId)}{!item.enabled && t(' · 已暂停', ' · Paused')}
          </option>)}
        </select></label>
        {!parallel && tasks.length > 0 && <label>{t('等待任务', 'Wait for task')}<select aria-label={t('等待任务', 'Wait for task')} name="dependency" defaultValue="" disabled={busy}>
          <option value="">{t('无前置任务', 'No prerequisite')}</option>
          {tasks.filter(task => !task.reviewOfTaskId).map(task => <option key={task.id} value={task.id}>{task.title} · {statusLabels[task.status]}</option>)}
        </select></label>}
        <CollaborationFiles key={project.id} projectId={project.id} request={request} revision={revision}
          selected={fileIds} onSelect={setFileIds} language={t('zh-CN', 'en')} />
        {!enabledMembers.length && <p className="collab-help">{t('任务可以先排队。启用设备的自动领取后即可开始执行。', 'You can queue tasks now. Enable auto-claim on a worker to start execution.')}</p>}
        <button className="collab-primary" disabled={busy || (targetId !== '' && !availableMembers.some(item => item.deviceId === targetId)) || (parallel && availableMembers.filter(item => contributors.includes(item.deviceId)).length < 2)}>
          {parallel ? t('启动并行开发与集成', 'Queue contributors and integration') : t('加入任务队列', 'Queue task')}</button>
      </form>}
    </section>
    </section>
    <section hidden={tab !== 'settings'} aria-label={t('项目设置', 'Project settings')}>
    {project.context && <details className="collab-section collab-context"><summary>{t('项目上下文', 'Project context')}</summary><pre>{project.context}</pre></details>}
    <section className="collab-section">
      <h3>{t('执行设备', 'Workers')}</h3>
      <button type="button" className="collab-add-agent" onClick={connectAgent}>{t('连接其他 Agent', 'Connect another agent')}</button>
      <label>{t('失败任务复查节点', 'Reviewer for failed tasks')}
        <select value={project.reviewDeviceId || ''} disabled={busy || (!reviewers.length && !project.reviewDeviceId) ||
          tasks.some(task => task.reviewOfTaskId && task.status === 'running')}
          onChange={event => void commit('collab.configureReview', { projectId: project.id, reviewDeviceId: event.target.value || null })}>
          <option value="">{t('手动检查', 'Review manually')}</option>
          {project.reviewDeviceId && !reviewers.some(agent => agent.id === project.reviewDeviceId) &&
            <option value={project.reviewDeviceId}>{name(project.reviewDeviceId)} · {availability(project.reviewDeviceId)}</option>}
          {reviewers.map(agent => <option key={agent.id} value={agent.id}>{agent.name} · {agent.id}</option>)}
        </select>
      </label>
      <p className="collab-help">{reviewers.length || project.reviewDeviceId
        ? t('启用后，AGY 会检查本项目已有和后续的失败任务。确认可继续时，原任务会自动重试一次。', 'AGY reviews current and future failed tasks in this project. A retry verdict queues the original task once.')
        : t('启用项目中的 Antigravity 节点后，可将失败任务交给它复查。', 'Enable an Antigravity worker in this project to review failed tasks.')}</p>
      {project.members.length > 0 && <ul className="collab-members">{project.members.map(item =>
        <li key={item.deviceId}><div>
          <strong>{name(item.deviceId)}</strong>
          {catalog.find(c => c.id === item.deviceId)?.runtime && <span className="collab-meta">{catalog.find(c => c.id === item.deviceId)?.runtime}</span>}
          {catalog.find(c => c.id === item.deviceId)?.collaborationPermissionMode === 'full' && <span className="collab-meta">
            {catalog.find(c => c.id === item.deviceId)?.runtime === 'antigravity' ? 'Turbo' : t('完全访问权限', 'Full access')}
          </span>}
          <span className="collab-meta">{availability(item.deviceId)} · {item.deviceId.startsWith('api:') ? t('按指派领取', 'Assigned tasks') : item.enabled ? t('自动领取', 'Auto-claim on') : t('已暂停', 'Paused')}</span>
          <code>{item.workspace}</code>
        </div>{(!item.deviceId.startsWith('api:') || canManageChannels) && <button type="button" disabled={busy} onClick={() => void toggleMember(item)}>
          {item.deviceId.startsWith('api:') ? t('移出项目', 'Remove from project') : item.enabled ? t('暂停领取', 'Pause') : t('恢复领取', 'Resume')}</button>}</li>)}</ul>}
      <details className="collab-settings" open={!project.members.length || undefined} key={project.members.length ? 'members' : 'empty'}>
        <summary>{t('配置执行设备', 'Configure a worker')}</summary>
        <WorkerForm project={project} deviceIds={deviceIds} onlineIds={onlineIds} labels={labels} busy={busy}
          commit={commit} selected={selectedWorker} onSelect={setSelectedWorker} />
      </details>
    </section>
    {canManageChannels && <AgentChannelsPanel channels={channels} botArkMode={botArkMode} botArkNodes={botArkNodes} project={project} request={request} online={!busy} refresh={refresh} />}
    <div className="collab-delete">
      {confirmDelete ? <>
        <p>{t(`删除“${project.name}”将永久清除该项目的 ${tasks.length} 项任务、聊天室记录、执行结果、共享文件和设备配置。`,
          `Deleting “${project.name}” permanently removes its ${tasks.length} tasks, room history, results, shared files, and worker settings.`)}</p>
        <button type="button" onClick={() => setConfirmDelete(false)}>{t('取消', 'Cancel')}</button>
        <button type="button" disabled={busy || project.tasks.some(task => task.status === 'running')}
          onClick={() => void commit('collab.deleteProject', { projectId: project.id })}>{t('确认删除项目', 'Confirm project deletion')}</button>
      </> : <button type="button" disabled={busy || project.tasks.some(task => task.status === 'running')}
        onClick={() => setConfirmDelete(true)}>{t('删除项目', 'Delete project')}</button>}
    </div>
    </section>
  </>;
}
