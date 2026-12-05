import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { defaultRoomResponders, isAutoRoomResponder, resolveRoomMentions, roomMentionDraft, type AgentMentionTarget } from '../../src/shared/agent-mentions';
import { COLLAB_ROOM_MAX_TARGETS, COLLAB_ROOM_MAX_TEXT, type CollabProject } from '../../src/shared/collaboration';
import { MessageMarkdown } from './message-markdown';
import { botArkReplyError } from './botark-reply-error';
import { PublicationCard, PublicationForm } from './room-publication';
import { dateLocale, t } from './i18n';

export type RoomAgent = AgentMentionTarget & { runtime: string; availability: string; online: boolean };

type RoomProps = {
  project: CollabProject;
  agents: RoomAgent[];
  busy: boolean;
  viewerId?: string;
  memberName?(id: string): string;
  loadPatch?(taskId: string): Promise<string>;
  commit(action: string, payload: Record<string, unknown>): Promise<CollabProject | undefined>;
  assign(text: string, deviceId?: string): void;
  configure(): void;
  connectPersonal?: () => void;
};

const timeFormat = new Intl.DateTimeFormat(dateLocale, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

function matchesQuery(agent: RoomAgent, query: string) {
  const normalized = query.normalize('NFKC').toLowerCase();
  return [agent.name, agent.id, ...agent.aliases].some(label => label.normalize('NFKC').toLowerCase().includes(normalized));
}

export function CollaborationRoom({ project, agents, busy, viewerId, memberName, loadPatch, commit, assign, configure, connectPersonal }: RoomProps) {
  const [text, setText] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [webSearch, setWebSearch] = useState(false);
  const [showPeople, setShowPeople] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const publishButton = useRef<HTMLButtonElement>(null);
  const [sending, setSending] = useState(false);
  const [draft, setDraft] = useState<ReturnType<typeof roomMentionDraft>>(null);
  const [activeChoice, setActiveChoice] = useState(0);
  const sent = useRef({ signature: '', id: '' });
  const input = useRef<HTMLTextAreaElement>(null);
  const timeline = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const composing = useRef(false);
  const hintId = useId();
  const listId = useId();
  const choices = draft ? agents.filter(agent => matchesQuery(agent, draft.query)) : [];
  const activeOption = choices[activeChoice] ?? choices[0];
  const messages = project.roomMessages || [];
  const replies = project.tasks.filter(task => task.roomMessageId);
  let mentions: string[] = [];
  let problem = '';
  try {
    mentions = resolveRoomMentions(text, agents);
  } catch (error) {
    const reason = error instanceof Error ? error.message : '';
    problem = reason === 'collab_mention_ambiguous'
      ? t('有多个成员符合这个名称。请用提及菜单选择具体成员。', 'Several members match this name. Choose one from the mention menu.')
      : reason === 'collab_mention_unknown'
        ? t('没有找到被提及的项目成员。请检查名称或从提及菜单中选择。', 'A mentioned member was not found. Check the name or use the mention menu.')
        : t('成员名称格式有误。请用 @[成员名] 或从提及菜单中选择。', 'Use @[member name] or choose from the mention menu.');
  }
  const invited = [...new Set([...selected, ...mentions])];
  const targets = agents.filter(agent => invited.includes(agent.id));
  const autoTargets = invited.length ? [] : defaultRoomResponders(agents, COLLAB_ROOM_MAX_TARGETS);
  if (invited.length > COLLAB_ROOM_MAX_TARGETS) problem = t(`一条消息最多邀请 ${COLLAB_ROOM_MAX_TARGETS} 个成员。`, `Invite up to ${COLLAB_ROOM_MAX_TARGETS} members per message.`);
  const searchAvailable = !problem && targets.length === invited.length && targets.length > 0 && targets.every(agent => agent.webSearch);
  const canSend = !busy && !sending && !!text.trim() && !problem && targets.length === invited.length;
  useEffect(() => {
    const pane = timeline.current;
    if (pane && pinned.current) pane.scrollTop = pane.scrollHeight;
  }, [project.roomMessages, project.tasks, project.publications]);

  async function send(event: FormEvent) {
    event.preventDefault();
    if (!canSend) return;
    const payload = { projectId: project.id, text, targetDeviceIds: invited, ...(webSearch && searchAvailable && { webSearch: true }) };
    const signature = JSON.stringify(payload);
    if (sent.current.signature !== signature) sent.current = { signature, id: crypto.randomUUID() };
    setSending(true);
    const result = await commit('collab.room.send', { ...payload, messageId: sent.current.id });
    setSending(false);
    if (result) {
      setText(''); setSelected([]); setWebSearch(false); setDraft(null); sent.current.signature = ''; pinned.current = true;
      if (timeline.current) timeline.current.scrollTop = timeline.current.scrollHeight;
      input.current?.focus();
    }
  }

  function toggleAgent(id: string) {
    setWebSearch(false);
    setSelected(values => values.includes(id) ? values.filter(value => value !== id) : [...values, id]);
  }

  function mentionAtCaret(field: HTMLTextAreaElement) {
    const start = field.selectionStart ?? field.value.length;
    const range = start === (field.selectionEnd ?? start) ? roomMentionDraft(field.value, start) : null;
    // Once prose follows a finished name, an explicit picker opens at the caret.
    if (range && /\s/u.test(range.query) && !agents.some(agent => matchesQuery(agent, range.query))) return null;
    return range;
  }

  function updateDraft(field: HTMLTextAreaElement) {
    setDraft(mentionAtCaret(field));
    setActiveChoice(0);
  }

  function openPicker() {
    const field = input.current;
    if (!field) return;
    const start = field.selectionStart ?? text.length;
    const end = field.selectionEnd ?? start;
    const partial = mentionAtCaret(field);
    field.focus();
    setDraft({ start: partial?.start ?? start, end, query: '' });
    setActiveChoice(0);
  }

  function insertMention(agent: RoomAgent) {
    const field = input.current;
    if (!field || !draft) return;
    const id = agent.id;
    let label = id;
    if (!/[\]\r\n]/.test(agent.name) && !agent.name.endsWith(' · ' + id.replace(/^api:/, '').slice(0, 8))) {
      try {
        if (resolveRoomMentions(`@[${agent.name}]`, agents)[0] === id) label = agent.name;
      } catch { /* Duplicate names require an exact route ID. */ }
    }
    const { start, end } = draft;
    const prefix = start && !/\s/.test(text[start - 1]) ? ' ' : '';
    const insertion = prefix + `@[${label}] `;
    const next = text.slice(0, start) + insertion + text.slice(end);
    if (next.length > COLLAB_ROOM_MAX_TEXT) return;
    setText(next); setDraft(null);
    field.focus();
    requestAnimationFrame(() => field.setSelectionRange(start + insertion.length, start + insertion.length));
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
        <div className="room-header-actions"><button type="button" ref={publishButton} disabled={publishing || busy || sending}
          aria-expanded={publishing} onClick={() => setPublishing(true)}>{t('发布任务', 'Publish task')}</button>
          <button type="button" className="room-show-people" aria-expanded={showPeople} onClick={() => setShowPeople(!showPeople)}>
            {t('参与 Agent', 'Agents')} · {agents.length}</button></div>
      </header>
      <div ref={timeline} className="room-history" role="log" aria-label={t('讨论记录', 'Conversation history')} aria-live="polite"
        onScroll={event => { const el = event.currentTarget; pinned.current = el.scrollHeight - el.clientHeight - el.scrollTop < 54; }}>
        {!messages.length && <div className="room-empty"><span aria-hidden="true">#</span>
          <h4>{t('开始项目讨论', 'Start the discussion')}</h4>
          <p>{t('发条消息给项目成员，或选择 Agent 邀请它们一起回答。', 'Message the team or invite an agent to reply.')}</p></div>}
        {messages.map(message => {
          const publication = message.publicationId && project.publications?.find(item => item.id === message.publicationId);
          if (publication) return <article key={message.id} className="room-thread"><PublicationCard projectId={project.id} publication={publication}
            tasks={project.tasks.filter(task => task.publicationId === publication.id)} viewerId={viewerId}
            name={memberName ?? (id => agents.find(agent => agent.id === id)?.name || id)} busy={busy} commit={commit} loadPatch={loadPatch} /></article>;
          return <article className="room-thread" key={message.id}>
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
                {reply.roomParentTaskId && <div className="room-invitation"><strong>{reply.roomReturnForTaskId
                  ? t(`${reply.roomCallerName || 'Agent'} 回传给 ${name}`, `${reply.roomCallerName || 'Agent'} returned this to ${name}`)
                  : t(`由 ${reply.roomCallerName || 'Agent'} 邀请`, `Invited by ${reply.roomCallerName || 'Agent'}`)}</strong>
                  <span>{reply.instructions}</span></div>}
                {reply.status === 'completed' ? <div className="progress-markdown"><MessageMarkdown text={reply.result} highlightCode /></div>
                  : reply.status === 'failed' ? <p className="collab-error">{t('回复失败', 'Reply failed')} · {botArkReplyError(reply.result, agent?.runtime) ?? reply.result}</p>
                  : <p className="room-reply-status">{approval ? t('等待批准', 'Awaiting approval') : reply.status === 'running' ? t('正在回复…', 'Replying…') : t('等待节点领取', 'Waiting for worker')}</p>}
                {approval && <div className="collab-result"><pre>{approval.summary}</pre><div className="collab-approval-actions">{(['allow','deny'] as const).map(decision =>
                  <button type="button" key={decision} disabled={busy} onClick={() => void commit('collab.decideApproval', { projectId: project.id, taskId: reply.id, approvalId: approval.id, decision })}>{decision === 'allow' ? t('允许一次', 'Allow once') : t('拒绝', 'Deny')}</button>)}</div></div>}
              </div>
            </div>;
          })}
        </article>;
        })}
      </div>
      {publishing ? <PublicationForm projectId={project.id} busy={busy} commit={commit} close={published => {
        setPublishing(false);
        if (published) pinned.current = true;
        requestAnimationFrame(() => {
          if (published && timeline.current) timeline.current.scrollTop = timeline.current.scrollHeight;
          publishButton.current?.focus({ preventScroll: true });
        });
      }} /> : <form className="room-composer" onSubmit={send}>
        {!!invited.length && <div className="room-targets" aria-label={t('本条消息邀请的成员', 'Members invited to this message')}>{invited.map(id => {
          const name = agents.find(agent => agent.id === id)?.name || id;
          return selected.includes(id) ? <button type="button" key={id} disabled={sending} onClick={() => toggleAgent(id)}
            aria-label={t('取消侧栏邀请 ', 'Remove roster invitation for ') + name}>@{name} ×</button>
            : <span key={id} title={t('正文中提及的成员', 'Mentioned in the message')}>@{name}</span>;
        })}</div>}
        {!invited.length && !!autoTargets.length && <div className="room-targets room-targets-auto" aria-label={t('默认直接回答的助手', 'Assistants replying without @')}>
          <span className="room-targets-label">{t('无需 @ 直接回答：', 'Direct reply without @:')}</span>
          {autoTargets.map(agent => <span key={agent.id} title={t('未 @ 其他成员时自动回复', 'Replies automatically unless you @ someone else')}>{agent.name}</span>)}
        </div>}
        {targets.some(agent => agent.id.startsWith('api:')) && <p className="collab-help">{t('本条消息和近期讨论将发给选中的模型 API。', 'This message and recent discussion will be sent to the selected model API.')}</p>}
        <div className="room-mention-field"><textarea ref={input} aria-label={t('群消息', 'Group message')} aria-invalid={!!problem} aria-describedby={problem ? hintId : undefined}
          aria-autocomplete="list" aria-controls={draft ? listId : undefined} aria-activedescendant={activeOption ? listId + '-' + activeOption.id : undefined}
          placeholder={autoTargets.length ? t('直接发送即可由 Muse / Dot 回答；输入 @成员名 可改邀其他成员…', 'Send to get replies from Muse / Dot directly, or @name to target others…') : t('发消息，输入 @成员名 邀请成员回复…', 'Message the project. Use @name to invite a member…')} rows={3}
          value={text} maxLength={COLLAB_ROOM_MAX_TEXT} readOnly={sending} onChange={event => {
            setText(event.currentTarget.value);
            if (!composing.current) updateDraft(event.currentTarget);
          }}
          onCompositionStart={() => { composing.current = true; setDraft(null); }}
          onCompositionEnd={event => { composing.current = false; updateDraft(event.currentTarget); }}
          onClick={event => updateDraft(event.currentTarget)} onBlur={() => setDraft(null)}
          onKeyUp={event => { if (!composing.current && ['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) updateDraft(event.currentTarget); }}
          onKeyDown={event => {
            if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
              event.preventDefault(); event.currentTarget.form?.requestSubmit(); return;
            }
            if (!draft) return;
            if (event.key === 'Escape') { event.preventDefault(); setDraft(null); return; }
            if (!activeOption) return;
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              const next = (choices.indexOf(activeOption) + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length;
              setActiveChoice(next);
              document.getElementById(listId + '-' + choices[next].id)?.scrollIntoView?.({ block: 'nearest' });
            } else if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
              event.preventDefault(); insertMention(activeOption);
            }
          }} />
          {draft && <div className="room-mention-list" id={listId} role="listbox" aria-label={t('可提及的项目成员', 'Project member suggestions')}>
            {choices.map(agent => <button key={agent.id} id={listId + '-' + agent.id} type="button" role="option" tabIndex={-1}
              aria-selected={agent.id === activeOption?.id} onMouseDown={event => event.preventDefault()} onClick={() => insertMention(agent)}>
              {agents.some(other => other.id !== agent.id && other.name === agent.name) ? agent.name + ' · ' + agent.id : agent.name}</button>)}
            {!choices.length && <span role="presentation">{t('没有匹配的成员', 'No matching members')}</span>}
          </div>}
        </div>
        {problem && <p className="collab-error" id={hintId} role="status">{problem}</p>}
        <div className="room-actions">
          <button className="room-mention" type="button" aria-haspopup="listbox" aria-expanded={!!draft} aria-controls={draft ? listId : undefined}
            disabled={sending || !agents.length} onMouseDown={event => event.preventDefault()} onClick={openPicker}>{t('@ 提及成员', '@ Mention member')}</button>
          <button type="button" disabled={sending} onClick={insertDiagram} title={t('插入可编辑的 Mermaid 流程图', 'Insert an editable Mermaid diagram')}>{t('插入图表', 'Insert diagram')}</button>
          <label className="room-search" title={!searchAvailable ? t('选择支持联网搜索的 Agent 后可启用', 'Select search-capable agents to enable') : undefined}>
            <input type="checkbox" checked={searchAvailable && webSearch} disabled={!searchAvailable || sending} onChange={e => setWebSearch(e.target.checked)} />{t('联网搜索', 'Web search')}</label>
          <button className="collab-primary room-send" disabled={!canSend}>{sending ? t('发送中…', 'Sending…') : t('发送', 'Send')} <span aria-hidden="true">↑</span></button>
        </div>
      </form>}
    </div>
    <aside className={'room-people' + (showPeople ? ' open' : '')} aria-label={t('参与 Agent', 'Room agents')}>
      <div className="room-people-title"><h3>{t('邀请 Agent', 'Invite agents')}</h3><span>{agents.length}</span></div>
      <p>{agents.some(isAutoRoomResponder) ? t('未指定成员时由 Muse 和 Dot 直接回答；其余成员需 @ 或在此点选。', 'Muse and Dot reply directly without @; click or @ other agents to invite them.') : t('选中的 Agent 会收到近期讨论，并在这里回复。', 'Selected agents receive the recent discussion and reply here.')}</p>
      <div className="room-roster">{agents.map(agent => <button type="button" key={agent.id} aria-pressed={selected.includes(agent.id)} title={agent.name}
        disabled={sending || (!invited.includes(agent.id) && invited.length >= COLLAB_ROOM_MAX_TARGETS)} onClick={() => toggleAgent(agent.id)}>
        <span className="room-avatar agent" aria-hidden="true">{[...agent.name][0]}</span>
        <span className="room-person"><strong>{agent.name}</strong><small><i className={agent.online ? 'online' : ''} />{agent.availability}{isAutoRoomResponder(agent) && t(' · 无需 @', ' · Direct')}{agent.webSearch && t(' · 可搜索', ' · Search')}</small></span>
        <span className="room-select-marker" aria-hidden="true">{selected.includes(agent.id) ? '✓' : '+'}</span></button>)}</div>
      {!agents.length && <button type="button" onClick={configure}>{t('配置项目 Agent', 'Configure project agents')}</button>}
      {connectPersonal && <button type="button" onClick={connectPersonal}>{t('连接 BotArk 助手', 'Connect a BotArk assistant')}</button>}
    </aside>
  </section>;
}
