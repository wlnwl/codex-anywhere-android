import { useEffect, useRef, useState, type FormEvent } from 'react';
import { COLLAB_ROOM_MAX_TARGETS, COLLAB_ROOM_MAX_TEXT, type CollabProject } from '../../src/shared/collaboration';
import { MessageMarkdown } from './message-markdown';
import { dateLocale, t } from './i18n';

export type RoomAgent = { id: string; name: string; runtime: string; availability: string; online: boolean; webSearch?: boolean };

type RoomProps = {
  project: CollabProject;
  agents: RoomAgent[];
  busy: boolean;
  commit(action: string, payload: Record<string, unknown>): Promise<CollabProject | undefined>;
  assign(text: string, deviceId?: string): void;
  configure(): void;
  connectPersonal?: () => void;
};

const timeFormat = new Intl.DateTimeFormat(dateLocale, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export function CollaborationRoom({ project, agents, busy, commit, assign, configure, connectPersonal }: RoomProps) {
  const [text, setText] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [webSearch, setWebSearch] = useState(false);
  const [showPeople, setShowPeople] = useState(false);
  const [sending, setSending] = useState(false);
  const sent = useRef({ signature: '', id: '' });
  const input = useRef<HTMLTextAreaElement>(null);
  const timeline = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const messages = project.roomMessages || [];
  const replies = project.tasks.filter(task => task.roomMessageId);
  const targets = agents.filter(agent => selected.includes(agent.id));
  const searchAvailable = targets.length > 0 && targets.every(agent => agent.webSearch);
  const canSend = !busy && !sending && !!text.trim() && targets.length === selected.length;
  useEffect(() => {
    const pane = timeline.current;
    if (pane && pinned.current) pane.scrollTop = pane.scrollHeight;
  }, [project.roomMessages, project.tasks]);

  async function send(event: FormEvent) {
    event.preventDefault();
    if (!canSend) return;
    const payload = { projectId: project.id, text: text.trim(), targetDeviceIds: selected, ...(webSearch && searchAvailable && { webSearch: true }) };
    const signature = JSON.stringify(payload);
    if (sent.current.signature !== signature) sent.current = { signature, id: crypto.randomUUID() };
    setSending(true);
    const result = await commit('collab.room.send', { ...payload, messageId: sent.current.id });
    setSending(false);
    if (result) {
      setText(''); setSelected([]); setWebSearch(false); sent.current.signature = ''; pinned.current = true;
      if (timeline.current) timeline.current.scrollTop = timeline.current.scrollHeight;
      input.current?.focus();
    }
  }

  function toggleAgent(id: string) {
    setWebSearch(false);
    setSelected(values => values.includes(id) ? values.filter(value => value !== id) : [...values, id]);
  }

  function insertDiagram() {
    const field = input.current;
    if (!field) return;
    const sample = '\n```mermaid\nflowchart LR\n  A[' + t('分配任务', 'Assign') + '] --> B[' + t('实现', 'Implement') + '] --> C[' + t('复查', 'Review') + ']\n```\n';
    const start = field.selectionStart, end = field.selectionEnd;
    const next = text.slice(0, start) + sample + text.slice(end);
    if (next.length > COLLAB_ROOM_MAX_TEXT) return;
    setText(next); field.focus();
    requestAnimationFrame(() => field.setSelectionRange(start + sample.length, start + sample.length));
  }

  return <section className="project-room" aria-label={t('项目聊天室', 'Project chat room')}>
    <div className="room-conversation">
      <header className="room-heading"><div><span className="room-hash" aria-hidden="true">#</span>
        <h3>{t('共同聊天室', 'Shared chat')}</h3></div>
        <button type="button" className="room-show-people" aria-expanded={showPeople} onClick={() => setShowPeople(!showPeople)}>
          {t('参与 Agent', 'Agents')} · {agents.length}</button>
      </header>
      <div ref={timeline} className="room-history" role="log" aria-label={t('讨论记录', 'Conversation history')} aria-live="polite"
        onScroll={event => { const el = event.currentTarget; pinned.current = el.scrollHeight - el.clientHeight - el.scrollTop < 54; }}>
        {!messages.length && <div className="room-empty"><span aria-hidden="true">#</span>
          <h4>{t('开始项目讨论', 'Start the discussion')}</h4>
          <p>{t('发条消息给项目成员，或选择 Agent 邀请它们一起回答。', 'Message the team or invite an agent to reply.')}</p></div>}
        {messages.map(message => <article className="room-thread" key={message.id}>
          <div className="room-post">
            <span className="room-avatar human" aria-hidden="true">{[...message.authorName][0]}</span>
            <div className="room-post-body"><div className="room-byline"><strong>{message.authorName}</strong>
              <time dateTime={new Date(message.createdAt).toISOString()}>{timeFormat.format(message.createdAt)}</time>
              <button type="button" className="room-assign" onClick={() => assign(message.text)}>{t('分配为任务', 'Create task')}</button></div>
              <div className="progress-markdown"><MessageMarkdown text={message.text} highlightCode /></div>
            </div>
          </div>
          {replies.filter(reply => reply.roomMessageId === message.id).map(reply => {
            const agent = agents.find(item => item.id === reply.targetDeviceId);
            const name = agent?.name || reply.roomAgentName || reply.targetDeviceId || 'Agent';
            const approval = reply.status === 'running' && reply.approval?.decision === null ? reply.approval : undefined;
            return <div key={reply.id} className="room-post room-response">
              <span className="room-avatar agent" aria-hidden="true">{[...name][0]}</span>
              <div className="room-post-body"><div className="room-byline"><strong>{name}</strong>
                <span className="room-role">Agent</span>
                <time dateTime={new Date(reply.updatedAt).toISOString()}>{timeFormat.format(reply.updatedAt)}</time>
                {reply.status === 'completed' && reply.result && <button type="button" className="room-assign" onClick={() => assign(reply.result, reply.targetDeviceId ?? undefined)}>{t('分配为任务', 'Create task')}</button>}</div>
                {reply.status === 'completed' ? <div className="progress-markdown"><MessageMarkdown text={reply.result} highlightCode /></div>
                  : reply.status === 'failed' ? <p className="collab-error">{t('回复失败', 'Reply failed')} · {reply.result}</p>
                  : <p className="room-reply-status">{approval ? t('等待批准', 'Awaiting approval') : reply.status === 'running' ? t('正在回复…', 'Replying…') : t('等待节点领取', 'Waiting for worker')}</p>}
                {approval && <div className="collab-result"><pre>{approval.summary}</pre><div className="collab-approval-actions">{(['allow','deny'] as const).map(decision =>
                  <button type="button" key={decision} disabled={busy} onClick={() => void commit('collab.decideApproval', { projectId: project.id, taskId: reply.id, approvalId: approval.id, decision })}>{decision === 'allow' ? t('允许一次', 'Allow once') : t('拒绝', 'Deny')}</button>)}</div></div>}
              </div>
            </div>;
          })}
        </article>)}
      </div>
      <form className="room-composer" onSubmit={send}>
        {!!selected.length && <div className="room-targets">{selected.map(id => <button type="button" key={id} disabled={sending} onClick={() => toggleAgent(id)}
          aria-label={t('移除 ', 'Remove ') + (agents.find(agent => agent.id === id)?.name || id)}>@{agents.find(agent => agent.id === id)?.name || id} ×</button>)}</div>}
        {targets.some(agent => agent.id.startsWith('api:')) && <p className="collab-help">{t('本条消息和近期讨论将发给选中的模型 API。', 'This message and recent discussion will be sent to the selected model API.')}</p>}
        <textarea ref={input} aria-label={t('群消息', 'Group message')} placeholder={t('给项目成员发消息…', 'Message this project…')} rows={3}
          value={text} maxLength={COLLAB_ROOM_MAX_TEXT} readOnly={sending} onChange={event => setText(event.target.value)}
          onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.form?.requestSubmit(); }} />
        <div className="room-actions">
          <button type="button" disabled={sending} onClick={insertDiagram} title={t('插入可编辑的 Mermaid 流程图', 'Insert an editable Mermaid diagram')}>{t('插入图表', 'Insert diagram')}</button>
          <label className="room-search" title={!searchAvailable ? t('选择支持联网搜索的 Agent 后可启用', 'Select search-capable agents to enable') : undefined}>
            <input type="checkbox" checked={searchAvailable && webSearch} disabled={!searchAvailable || sending} onChange={e => setWebSearch(e.target.checked)} />{t('联网搜索', 'Web search')}</label>
          <button className="collab-primary room-send" disabled={!canSend}>{sending ? t('发送中…', 'Sending…') : t('发送', 'Send')} <span aria-hidden="true">↑</span></button>
        </div>
      </form>
    </div>
    <aside className={'room-people' + (showPeople ? ' open' : '')} aria-label={t('参与 Agent', 'Room agents')}>
      <div className="room-people-title"><h3>{t('邀请 Agent', 'Invite agents')}</h3><span>{agents.length}</span></div>
      <p>{t('选中的 Agent 会收到近期讨论，并在这里回复。', 'Selected agents receive the recent discussion and reply here.')}</p>
      <div className="room-roster">{agents.map(agent => <button type="button" key={agent.id} aria-pressed={selected.includes(agent.id)} title={agent.name}
        disabled={sending || (!selected.includes(agent.id) && selected.length >= COLLAB_ROOM_MAX_TARGETS)} onClick={() => toggleAgent(agent.id)}>
        <span className="room-avatar agent" aria-hidden="true">{[...agent.name][0]}</span>
        <span className="room-person"><strong>{agent.name}</strong><small><i className={agent.online ? 'online' : ''} />{agent.availability}{agent.webSearch && t(' · 可搜索', ' · Search')}</small></span>
        <span className="room-select-marker" aria-hidden="true">{selected.includes(agent.id) ? '✓' : '+'}</span></button>)}</div>
      {!agents.length && <button type="button" onClick={configure}>{t('配置项目 Agent', 'Configure project agents')}</button>}
      {connectPersonal && <button type="button" onClick={connectPersonal}>{t('连接 Muse / Dot', 'Connect Muse / Dot')}</button>}
    </aside>
  </section>;
}
