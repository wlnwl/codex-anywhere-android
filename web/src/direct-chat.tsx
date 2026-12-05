import { Fragment, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { DIRECT_TEXT_LIMIT, type DirectChannel, type DirectHistory, type DirectTurn } from '../../src/shared/direct-chat';
import { directChannelSource, type DirectRequest } from './direct-channels';
import { botArkReplyError } from './botark-reply-error';
import { formatDate, makeId } from './app-utils';
import { MessageMarkdown } from './message-markdown';
import { SidebarIcon } from './ui-components';
import { t } from './i18n';

const errors: Record<string, string> = {
  direct_channel_unavailable: t('这个助手已停用或已移出项目。', 'This assistant was disabled or removed from the project.'),
  direct_delivery_unknown: t('未能确认助手是否收到消息。请先核对 BotArk 中的会话。', 'Delivery is uncertain. Check the conversation in BotArk.'),
  botark_native_busy: t('助手正在处理另一条消息，请稍后再试。', 'This assistant is busy with another message. Try again later.'),
  botark_native_login_required: t('请在助手所在设备上登录 BotArk 账号。', 'Sign in to the BotArk account on the assistant’s device.'),
  botark_cloud_unreachable: t('中继无法连接到助手所在设备。', 'The relay could not reach the assistant’s device.'),
  botark_native_turn_failed: t('助手未能完成本次回复。请在对应的 BotArk 会话查看状态。', 'The assistant could not finish its reply. Check its BotArk conversation.'),
};
function errorText(error: unknown) {
  const code = error instanceof Error ? error.message : String(error);
  return errors[code] ? errors[code] + ' (' + code + ')' : code;
}

function mergeTurns(current: DirectTurn[], incoming: DirectTurn[]) {
  const turns = new Map(current.map(turn => [turn.clientMessageId, turn]));
  for (const turn of incoming) {
    const previous = turns.get(turn.clientMessageId);
    if (!previous || turn.updatedAt > previous.updatedAt || (turn.updatedAt === previous.updatedAt && previous.status === 'pending')) {
      turns.set(turn.clientMessageId, turn);
    }
  }
  return [...turns.values()].sort((a, b) => a.createdAt - b.createdAt);
}

type Props = { channel?: DirectChannel; channelsLoaded: boolean; directoryError: string; online: boolean; revision: number;
  request: DirectRequest; onReloadDirectory(): void; openSidebar(): void };

export default function DirectChat({ channel, channelsLoaded, directoryError, onReloadDirectory, online, revision, request, openSidebar }: Props) {
  const id = channel?.id;
  const [history, setHistory] = useState<DirectHistory>();
  const [olderBusy, setOlderBusy] = useState(false);
  const [readError, setReadError] = useState('');
  const [sendError, setSendError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const outgoing = useRef<{ clientMessageId: string; text: string } | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const anchor = useRef<{ height: number; top: number } | null>(null);
  const pending = history?.turns.some(turn => turn.status === 'pending') ?? false;

  useEffect(() => {
    if (!id || !online) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = () => { timer = setTimeout(() => setRefresh(value => value + 1), 6000); };
    request<DirectHistory>('direct.history', { channelId: id }).then(page => {
      if (!live) return;
      setReadError('');
      if (page.turns.some(turn => turn.status === 'pending')) poll();
      setHistory(current => {
        // The newest page can move while another device is chatting. A gap is still reachable via “earlier”.
        if (!current || !page.turns.some(turn => current.turns.some(old => old.clientMessageId === turn.clientMessageId))) return page;
        return { turns: mergeTurns(current.turns, page.turns), hasMore: current.hasMore && page.hasMore };
      });
      if (outgoing.current && page.turns.some(turn => turn.clientMessageId === outgoing.current!.clientMessageId)) {
        const accepted = outgoing.current;
        setDraft(value => value === accepted.text ? '' : value);
        setSendError(''); outgoing.current = null;
      }
    }).catch(reason => {
      if (!live) return;
      if (reason instanceof Error && reason.message === 'direct_channel_unavailable') setHistory(undefined);
      else poll();
      setReadError(errorText(reason));
    });
    return () => { live = false; clearTimeout(timer); };
  }, [id, online, revision, refresh, request]);
  useLayoutEffect(() => {
    const element = log.current;
    if (!element) return;
    if (anchor.current) {
      element.scrollTop = anchor.current.top + element.scrollHeight - anchor.current.height;
      anchor.current = null;
    } else if (follow.current) element.scrollTop = element.scrollHeight;
  }, [history]);

  async function earlier() {
    const before = history?.turns[0]?.clientMessageId;
    if (!before || olderBusy || !online) return;
    setOlderBusy(true);
    try {
      const page = await request<DirectHistory>('direct.history', { channelId: id, before });
      if (log.current) anchor.current = { height: log.current.scrollHeight, top: log.current.scrollTop };
      setHistory(current => current && ({ hasMore: page.hasMore, turns: mergeTurns(page.turns, current.turns) }));
      setReadError('');
    } catch (reason) {
      if (reason instanceof Error && reason.message === 'direct_channel_unavailable') setHistory(undefined);
      setReadError(errorText(reason));
    } finally { setOlderBusy(false); }
  }

  async function send(event: FormEvent) {
    event.preventDefault();
    const text = draft;
    if (!id || !history || !online || !text.trim() || sending || pending) return;
    // If the acknowledgement was lost, an explicit retry of the same draft reuses its id.
    const submission = outgoing.current?.text === text ? outgoing.current : { text, clientMessageId: makeId() };
    outgoing.current = submission;
    follow.current = true;
    setSending(true); setSendError('');
    try {
      const { turn } = await request<{ turn: DirectTurn }>('direct.send', { channelId: id, ...submission });
      setHistory(current => current && ({ ...current, turns: mergeTurns(current.turns, [turn]) }));
      setRefresh(value => value + 1);
      setDraft(''); outgoing.current = null;
    } catch (reason) { setSendError(errorText(reason)); setRefresh(value => value + 1); }
    finally { setSending(false); }
  }

  const name = channel?.name || t('助手直聊', 'Assistant chat');
  return <section className="conversation direct-chat">
    <header className="topbar">
      <button type="button" className="icon-button mobile-only" onClick={openSidebar} aria-label={t('展开会话列表', 'Expand session list')}><SidebarIcon name="panel-open" /></button>
      <div className="conversation-heading"><div className="conversation-title"><strong>{name}</strong></div>
        {channel && <span className="direct-source">{directChannelSource(channel)} · {t('一对一直聊', 'Direct chat')}</span>}
      </div>
    </header>
    <div className="message-list" ref={log} onScroll={event => {
      const el = event.currentTarget;
      follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 64;
    }}>
      {!channel ? <p className="direct-note" role="status">{directoryError ? errorText(directoryError)
        : !online ? t('正在重新连接中继…', 'Reconnecting to the relay…') : channelsLoaded ? errors.direct_channel_unavailable : t('正在读取助手…', 'Loading assistants…')}
        {online && (directoryError || channelsLoaded) && <button onClick={onReloadDirectory}>{t('刷新助手', 'Refresh assistants')}</button>}</p> : <>
        {history?.hasMore && <button type="button" className="load-older" disabled={!online || olderBusy} onClick={() => void earlier()}>{t('查看更早的消息', 'Show earlier messages')}</button>}
        {readError && <p className="direct-note" role="alert">{readError} <button disabled={!online} onClick={() => setRefresh(v => v + 1)}>{t('重新读取', 'Reload history')}</button></p>}
        {!history && !readError && <p className="direct-note" role="status">{t('正在读取聊天记录…', 'Loading this conversation…')}</p>}
        {history?.turns.length === 0 && <p className="direct-note">{t('还没有消息。', 'No messages yet.')}</p>}
        <div role="log" aria-label={t('直聊记录', 'Direct chat history')} aria-live="polite" className="direct-turns">
          {history?.turns.map(turn => <Fragment key={turn.clientMessageId}>
            <div className="direct-user"><span className="direct-meta">{t('你', 'You')} · {formatDate(turn.createdAt)}</span><div className="message user">{turn.text}</div></div>
            <div className="direct-reply"><span className="direct-meta">{name}</span>
              {turn.status === 'completed' ? <div className="message assistant"><MessageMarkdown text={turn.reply || ''} /></div>
                : turn.status === 'pending' ? <span className="direct-pending">{t('已送达中继，等待助手回复…', 'Received by relay. Waiting for a reply…')}</span>
                  : <div className="message error">{t('本次回复失败', 'Reply failed')} · {botArkReplyError(turn.error ?? '', channel.provider)
                    ?? errorText(turn.error || t('未返回错误原因', 'No reason supplied'))}</div>}
            </div>
          </Fragment>)}
        </div>
      </>}
    </div>
    {channel && <footer className="composer-wrap">
      <p className="direct-account-note">{t('消息会发送到此助手的 BotArk 会话。', 'Messages are sent to this assistant’s BotArk conversation.')}</p>
      {sendError && <p role="alert" className="direct-note">{sendError}</p>}
      {!online && <p role="status" className="direct-note">{t('中继已断开，正在重连…', 'Relay disconnected. Reconnecting…')}</p>}
      <form className="composer" onSubmit={send}>
        <textarea aria-label={t('直聊消息', 'Direct message')} placeholder={t('发消息给', 'Message ') + name + '…'}
          rows={1} value={draft} maxLength={DIRECT_TEXT_LIMIT} disabled={sending} onChange={e => setDraft(e.currentTarget.value)}
          onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault(); event.currentTarget.form?.requestSubmit();
          } }} />
        <button type="submit" className="send-button" disabled={!online || !history || !draft.trim() || sending || pending}
          aria-label={t('发送', 'Send')}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 5 16 7-16 7 3-7-3-7Zm3 7h13" /></svg></button>
      </form>
    </footer>}
  </section>;
}
