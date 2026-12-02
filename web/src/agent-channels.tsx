import { useState, type FormEvent } from 'react';
import { t } from './i18n';

export type Channel = {
  id: string; name: string; provider: 'anthropic' | 'deepseek' | 'openai-compatible';
  model: string; baseUrl: string; enabled: boolean;
};
type Request = <T>(action: string, payload: Record<string, unknown>) => Promise<T>;
const providers = {
  anthropic: 'Claude · Anthropic', deepseek: 'DeepSeek', 'openai-compatible': 'OpenAI Compatible',
};

export function AgentChannelsPanel({ channels, request, online, refresh }: {
  channels: Channel[]; request: Request; online: boolean; refresh: () => void;
}) {
  const [editing, setEditing] = useState('');
  const [removing, setRemoving] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const current = channels.find(c => c.id === editing);
  const secure = window.location.protocol === 'https:' || window.isSecureContext;
  const disabled = !online || busy || !secure;

  async function act(action: string, payload: Record<string, unknown>) {
    if (disabled) return false;
    setBusy(true); setError(''); setMessage('');
    try {
      await request(action, payload);
      refresh();
      setMessage(action === 'agent.test' ? t('模型已返回测试响应。', 'The model answered the test request.')
        : action === 'agent.remove' ? t('通道已删除。', 'Channel removed.') : t('通道已保存。', 'Channel saved.'));
      return true;
    } catch (e) {
      const code = e instanceof Error ? e.message : String(e);
      setError(code === 'agent_channel_in_use' ? t('请先移出使用此通道的项目，并处理排队中的任务。', 'Remove this channel from its projects and resolve queued tasks first.')
        : code === 'agent_channel_busy' ? t('通道正在执行任务或测试。', 'The channel is running a task or test.') : code);
      return false;
    } finally { setBusy(false); }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const payload: Record<string, unknown> = { name: data.get('name'), provider: data.get('provider'), model: data.get('model'),
      enabled: data.has('enabled'), baseUrl: String(data.get('baseUrl') || '').trim() };
    if (current) payload.id = current.id;
    if (data.get('apiKey')) payload.apiKey = data.get('apiKey');
    if (await act('agent.save', payload)) { form.reset(); setEditing(''); }
  }

  return <details className="collab-section">
    <summary>{t('Agent 通道', 'Agent channels')} · {channels.length}</summary>
    {channels.length > 0 && <ul className="collab-members">{channels.map(c => <li key={c.id}>
      <div><strong>{c.name}</strong><span className="collab-meta">{providers[c.provider]} · {c.model} · {c.enabled ? t('已启用', 'Enabled') : t('已暂停', 'Paused')}</span></div>
      <div className="collab-channel-actions"><button type="button" disabled={disabled} onClick={() => { setEditing(c.id); setRemoving(''); }}>{t('编辑', 'Edit')}</button>
        <button type="button" disabled={disabled || !c.enabled} onClick={() => void act('agent.test', { id: c.id })}>{t('测试模型', 'Test model')}</button>
        <button type="button" disabled={disabled} onClick={() => setRemoving(c.id)}>{t('删除', 'Remove')}</button></div>
    </li>)}</ul>}
    {removing && <div className="collab-channel-actions"><span>{t('删除此通道和保存的密钥？', 'Delete this channel and its saved key?')}</span>
      <button type="button" disabled={disabled} onClick={async () => { if (await act('agent.remove', { id: removing })) { setRemoving(''); setEditing(''); } }}>{t('确认删除', 'Confirm removal')}</button>
      <button type="button" onClick={() => setRemoving('')}>{t('取消', 'Cancel')}</button></div>}
    <button type="button" disabled={disabled} onClick={() => { setEditing('new'); setRemoving(''); setError(''); setMessage(''); }}>{t('添加 Agent 通道', 'Add agent channel')}</button>
    {editing && <form className="collab-fields" key={editing} onSubmit={save}>
      <label>{t('通道名称', 'Channel name')}<input required name="name" maxLength={80} defaultValue={current?.name} /></label>
      <label>{t('服务商', 'Provider')}<select name="provider" defaultValue={current?.provider || 'anthropic'}>{Object.entries(providers).map(([id,label]) => <option key={id} value={id}>{label}</option>)}</select></label>
      <label>{t('模型 ID', 'Model ID')}<input required name="model" defaultValue={current?.model} autoComplete="off" /></label>
      <label>{t('API 基础地址（留空使用官方地址）', 'API base URL (optional for official providers)')}<input type="url" name="baseUrl" defaultValue={current?.baseUrl} placeholder="https://api.example.com/v1" /></label>
      <label>{current ? t('更换 API Key（留空保留）', 'Replace API key (leave blank to keep)') : 'API Key'}<input type="password" required={!current} name="apiKey" autoComplete="new-password" /></label>
      <label className="collab-check"><input type="checkbox" name="enabled" defaultChecked={current?.enabled ?? true} />{t('启用通道', 'Enable channel')}</label>
      <div className="collab-channel-actions"><button disabled={disabled}>{t('保存通道', 'Save channel')}</button><button type="button" onClick={() => setEditing('')}>{t('取消', 'Cancel')}</button></div>
    </form>}
    <p className="collab-help">{t('测试会调用一次模型，费用按供应商计费。自定义地址由中继主机通过 BRIDGE_AGENT_API_ORIGINS 授权。', 'Testing sends a model request billed by your provider. The relay operator can allow custom origins with BRIDGE_AGENT_API_ORIGINS.')}</p>
    {!secure && <p role="alert">{t('请使用 HTTPS 管理 API 密钥。', 'Use HTTPS to manage API keys.')}</p>}
    {message && <p role="status">{message}</p>}{error && <p className="collab-error" role="alert">{error}</p>}
  </details>;
}
