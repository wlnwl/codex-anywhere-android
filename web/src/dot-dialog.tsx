import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { makeId } from './app-utils';
import type { BridgeRequest } from './bridge-request-manager';
import { t } from './i18n';
import './dot-dialog.css';

const MAX_PROMPT_LENGTH = 8_000;
const POLL_INTERVAL_MS = 2_500;
const MAX_POLL_INTERVAL_MS = 15_000;
const MAX_VISIBLE_TASKS = 12;

type DotMessage = { id: string; kind: 'progress' | 'reply'; text: string };
type DotResult = { state: 'pending' | 'completed' | 'cancelled'; messages: DotMessage[] };
type DotTask = { requestId: string; text: string; result: DotResult; error?: string };
type DotDraft = { text: string; clientRequestId: string };

const terminalReadErrors = new Set(['dot_delivery_failed', 'dot_reply_expired', 'dot_request_not_found']);
const definiteSendErrors = new Set([
  'dot_disabled', 'dot_device_required', 'dot_invalid_text', 'dot_invalid_client_request_id',
  'dot_not_authorized', 'dot_no_subscription', 'dot_ambiguous_subscription', 'dot_idempotency_conflict',
  'dot_delivery_failed', 'secure_channel_not_ready',
]);

function codeFor(error: unknown) {
  return error instanceof Error ? error.message : '';
}

function errorLabel(code: string, phase: 'send' | 'read') {
  switch (code) {
    case 'dot_disabled': return t('当前连接器未启用 Dot。', 'Dot is not enabled on this connector.');
    case 'dot_not_authorized': return t('桥接服务拒绝了连接器的凭据。', 'The bridge rejected the connector credentials.');
    case 'dot_no_subscription': return t('请先让 Dot 订阅桥接任务。', 'Ask Dot to subscribe to bridge tasks first.');
    case 'dot_ambiguous_subscription': return t('这个通道有多个订阅，请只保留要接收任务的 Dot。', 'Multiple subscriptions use this channel. Keep the Dot that should receive these tasks.');
    case 'dot_delivery_failed': return t('桥接服务未能把任务交给 Dot。', 'The bridge could not deliver this task to Dot.');
    case 'dot_reply_expired': return t('等待 Dot 回复已超时。', 'The wait for a Dot reply has expired.');
    case 'dot_request_not_found': return t('桥接服务找不到这项任务。', 'The bridge could not find this task.');
    case 'dot_invalid_text': return t('请输入 1 到 8,000 个字符。', 'Enter between 1 and 8,000 characters.');
    case 'dot_device_required':
    case 'secure_channel_not_ready':
      return t('请等当前执行环境重新连接。', 'Wait for the current environment to reconnect.');
    case 'dot_idempotency_conflict':
    case 'dot_invalid_client_request_id':
      return t('无法使用这次请求的编号。请重新提交。', 'This request ID cannot be used. Submit again.');
    default:
      return phase === 'send'
        ? t('暂未确认送达。可用同一请求重试。', 'Delivery is unconfirmed. You can retry the same request.')
        : t('暂时无法查看任务进度，连接恢复后会继续查询。', 'Progress is unavailable. Checking will resume when the connection recovers.');
  }
}

function sameResult(current: DotResult, next: DotResult) {
  return current.state === next.state && current.messages.length === next.messages.length
    && current.messages.every((message, index) => {
      const other = next.messages[index];
      return message.id === other.id && message.kind === other.kind && message.text === other.text;
    });
}

export function DotDialog({ open, online, request, onClose }: {
  open: boolean;
  online: boolean;
  request: BridgeRequest;
  onClose: () => void;
}) {
  const titleId = useId();
  const draftId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const scrollToBottom = useRef(true);
  const sending = useRef<AbortController | null>(null);
  const [draft, setDraft] = useState('');
  const [tasks, setTasks] = useState<DotTask[]>([]);
  const [retry, setRetry] = useState<DotDraft | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [sendError, setSendError] = useState('');
  const [readError, setReadError] = useState('');
  const latest = tasks.at(-1);
  const pending = latest?.result.state === 'pending' && !latest.error ? latest.requestId : null;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, [open]);

  useEffect(() => () => sending.current?.abort(), []);

  useEffect(() => {
    if (!open || !online || !pending) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = POLL_INTERVAL_MS;
    const update = (result: DotResult) => {
      setTasks(current => current.map(task => task.requestId === pending && !sameResult(task.result, result)
        ? { ...task, result } : task));
    };
    const poll = async () => {
      try {
        const result = await request<DotResult>('dot.read', { requestId: pending }, { signal: controller.signal, timeoutMs: 15_000 });
        if (controller.signal.aborted) return;
        setReadError('');
        update(result);
        if (result.state !== 'pending') return;
        delay = POLL_INTERVAL_MS;
      } catch (error) {
        if (controller.signal.aborted) return;
        const code = codeFor(error);
        if (terminalReadErrors.has(code)) {
          setReadError('');
          setTasks(current => current.map(task => task.requestId === pending ? { ...task, error: errorLabel(code, 'read') } : task));
          return;
        }
        setReadError(errorLabel(code, 'read'));
        delay = Math.min(delay * 2, MAX_POLL_INTERVAL_MS);
      }
      timer = setTimeout(() => void poll(), delay);
    };
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [open, online, pending, request]);

  useEffect(() => {
    const transcript = transcriptRef.current;
    if (open && scrollToBottom.current && transcript) transcript.scrollTop = transcript.scrollHeight;
  }, [open, tasks]);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const text = draft.trim();
    if (!open || !online || !text || text.length > MAX_PROMPT_LENGTH || pending || sending.current) return;
    const submission = retry ?? { text, clientRequestId: makeId() };
    const controller = new AbortController();
    sending.current = controller;
    setSubmitting(true);
    setSendError('');
    setReadError('');
    try {
      const receipt = await request<{ requestId: string }>('dot.send', submission, { signal: controller.signal, timeoutMs: 20_000 });
      if (controller.signal.aborted) return;
      scrollToBottom.current = true;
      setTasks(current => current.some(task => task.requestId === receipt.requestId)
        ? current
        : [...current.slice(-(MAX_VISIBLE_TASKS - 1)), { requestId: receipt.requestId, text: submission.text,
            result: { state: 'pending', messages: [] } }]);
      setRetry(null);
      setDraft('');
    } catch (error) {
      if (controller.signal.aborted) return;
      const code = codeFor(error);
      setRetry(current => definiteSendErrors.has(code) ? current : submission);
      if (code === 'dot_idempotency_conflict' || code === 'dot_invalid_client_request_id'
        || code === 'dot_delivery_failed') setRetry(null);
      setSendError(errorLabel(code, 'send'));
    } finally {
      if (sending.current === controller) sending.current = null;
      if (!controller.signal.aborted) setSubmitting(false);
    }
  };

  const status = submitting
    ? t('正在提交给 Dot…', 'Submitting to Dot…')
    : pending
      ? online ? t('等待 Dot 回复…', 'Waiting for Dot…') : t('当前环境离线，连接恢复后会继续查看进度。', 'This environment is offline. Progress checks will resume when it reconnects.')
      : online ? '' : t('当前执行环境离线。', 'Current environment offline.');

  return (
    <dialog ref={dialogRef} className="new-session-dialog dot-dialog" aria-labelledby={titleId}
      onCancel={event => { event.preventDefault(); onClose(); }}>
      <header className="new-session-dialog-head dot-dialog-head">
        <div>
          <h2 id={titleId}>Dot</h2>
          <p>{t('把任务发给你已连接的 ChatGPT Dot。', 'Send a task to your connected ChatGPT Dot.')}</p>
        </div>
        <button type="button" onClick={onClose} aria-label={t('关闭 Dot', 'Close Dot')}>×</button>
      </header>
      <div className="new-session-dialog-body dot-dialog-transcript" ref={transcriptRef} role="log"
        aria-label={t('Dot 任务和回复', 'Dot tasks and replies')}
        onScroll={event => {
          const pane = event.currentTarget;
          scrollToBottom.current = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 48;
        }}>
        {tasks.map(task => <article key={task.requestId} className="dot-task">
          <div className="dot-task-message dot-task-prompt">
            <strong>{t('你', 'You')}</strong>
            <p>{task.text}</p>
          </div>
          {task.result.messages.map(message => <div key={message.id} className="dot-task-message">
            <strong>{message.kind === 'progress' ? t('Dot 进度', 'Dot progress') : t('Dot 回复', 'Dot reply')}</strong>
            <p>{message.text}</p>
          </div>)}
          {task.error && <p className="new-session-error" role="alert">{task.error}</p>}
          {task.result.state === 'cancelled' && <p className="dot-dialog-status">{t('Dot 已取消这项任务。', 'Dot cancelled this task.')}</p>}
        </article>)}
      </div>
      <form className="dot-dialog-form" onSubmit={event => void onSubmit(event)}>
        {status && <p className="dot-dialog-status" role="status">{status}</p>}
        {readError && <p className="new-session-error" role="status">{readError}</p>}
        {sendError && <p className="new-session-error" role="alert">{sendError}</p>}
        <label htmlFor={draftId}>{t('任务内容', 'Task')}</label>
        <textarea id={draftId} rows={3} value={draft} maxLength={MAX_PROMPT_LENGTH}
          readOnly={Boolean(retry) || submitting}
          onChange={event => { setDraft(event.target.value); setSendError(''); }}
          placeholder={t('想请 Dot 做什么？', 'What should Dot do?')}
          onKeyDown={event => {
            if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }} />
        <div className="new-session-dialog-actions dot-dialog-actions">
          {retry && <button type="button" disabled={submitting} onClick={() => {
            setRetry(null);
            setDraft('');
            setSendError(t('已清空输入。之前的任务仍可能送达。', 'The input was cleared. The earlier task may still be delivered.'));
          }}>{t('清空输入', 'Clear input')}</button>}
          <button type="submit" className="primary-action" disabled={!online || !draft.trim() || submitting || Boolean(pending)}>
            {retry ? t('重试同一请求', 'Retry same request') : t('发送给 Dot', 'Send to Dot')}
          </button>
        </div>
      </form>
    </dialog>
  );
}
