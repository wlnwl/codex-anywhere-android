import { useState, type FormEvent } from 'react';
import type { CollabProject } from '../../src/shared/collaboration';
import { isBotArkProvider } from '../../src/shared/agent-providers';
import type { Channel } from './agent-channels';
import { t } from './i18n';

type Bot = { id: string; accountId: string; name: string; accountName: string; platform: 'meta-muse' | 'dot'; status: string };
type Props = { project?: CollabProject; channels: Channel[]; online: boolean; refresh(): void;
  request<T>(action: string, payload: Record<string, unknown>): Promise<T> };

const errors: Record<string, string> = {
  botark_pairing_required: t('请先用 BotArk 移动同步链接配对桌面。', 'Pair the desktop with its BotArk Mobile Sync link first.'),
  botark_invalid_pairing: t('请粘贴 BotArk 移动同步中的完整配对链接。', 'Paste the full link from BotArk Mobile Sync.'),
  botark_desktop_unreachable: t('中继无法连接 BotArk 桌面，请检查移动同步和中继到这台电脑的连接。', 'The relay cannot reach BotArk Desktop. Check Mobile Sync and the connection from the relay.'),
  botark_desktop_mismatch: t('配对链接与中继连接的 BotArk 桌面不匹配。', 'This link belongs to a different BotArk desktop.'),
  botark_pairing_expired: t('配对已过期，请从 BotArk 复制新链接。', 'Pairing expired. Copy a new link from BotArk.'),
};

export function BotArkPanel({ project, channels, online, refresh, request }: Props) {
  const [bots, setBots] = useState<Bot[]>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const secure = window.location.protocol === 'https:' || window.isSecureContext;
  const disabled = busy || !online || !secure;
  const connected = channels.filter(c => isBotArkProvider(c.provider));
  async function perform(work: () => Promise<void>) {
    setBusy(true); setError(''); setNotice('');
    try { await work(); }
    catch (err) { const code = err instanceof Error ? err.message : String(err); setError(errors[code] || code); }
    finally { setBusy(false); }
  }
  function discover(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    void perform(async () => {
      setBots(undefined);
      let link: URL;
      try { link = new URL(String(new FormData(form).get('pairUri')).trim()); }
      catch { throw new Error('botark_invalid_pairing'); }
      if (link.protocol !== 'botark:' || link.hostname !== 'pair') throw new Error('botark_invalid_pairing');
      const { bots: found } = await request<{ bots: Bot[] }>('agent.botark.pair', {
        token: link.searchParams.get('token'), fp: link.searchParams.get('fp'),
      });
      form.reset(); setBots(found);
    });
  }
  async function join(channelId: string, destination: CollabProject) {
    await request('collab.configureMember', { projectId: destination.id, deviceId: channelId, workspace: '', enabled: true });
    setNotice(t('已加入项目「' + destination.name + '」。', 'Added to ' + destination.name + '.'));
    refresh();
  }
  return <section className="collab-section">
    <h3>Meta Muse / ChatGPT Dot</h3>
    {!secure && <p role="alert">{t('请通过 HTTPS 或本机回环地址连接个人助手。', 'Open the workspace over HTTPS or localhost to link personal assistants.')}</p>}
    <p className="collab-help">{t('先在 BotArk 桌面登录要使用的个人助手，再从「移动同步」复制配对链接。选择账号后，就能在项目里邀请它回复或给它分配任务。', 'Sign in to your assistant in BotArk Desktop, then copy its Mobile Sync pairing link. Select an account to invite it to a room or assign tasks.')}</p>
    <p className="collab-help">{t('任务使用助手当前的桌面会话。回复期间请保持该助手的账号和会话不变。', 'Tasks use the assistant’s active desktop chat. Keep its account and chat selected until the reply arrives.')}</p>
    <form className="collab-fields" onSubmit={discover}>
      <label>{t('BotArk 配对链接', 'BotArk pairing link')}<input type="password" name="pairUri" autoComplete="off"
        placeholder="botark://pair?…" required disabled={disabled} /></label>
      <button disabled={disabled}>{t('读取桌面助手', 'Find desktop assistants')}</button>
    </form>
    {bots?.length === 0 && <p role="status">{t('已配对，桌面暂未返回助手。完成助手登录并返回 BotArk 主窗口后，刷新列表。', 'Desktop paired. Finish signing in to the assistant, return to the main BotArk window and refresh.')}</p>}
    <button type="button" disabled={disabled} onClick={() => void perform(async () => {
      const result = await request<{ bots: Bot[] }>('agent.botark.refresh', {}); setBots(result.bots);
    })}>{t('刷新助手列表', 'Refresh assistants')}</button>
    {bots && bots.length > 0 && <ul className="collab-members">{bots.map(bot => <li key={bot.id}>
      <div><strong>{bot.name}</strong><span className="collab-meta">{[bot.platform === 'dot' ? 'ChatGPT Dot' : 'Meta Muse', bot.accountName, bot.status].filter(Boolean).join(' · ')}</span></div>
      <button disabled={disabled} onClick={() => void perform(async () => {
        const { channel } = await request<{ channel: Channel }>('agent.botark.import', { botId: bot.id, accountId: bot.accountId });
        if (project) await join(channel.id, project);
        else { setNotice(t('助手已保存。', 'Assistant saved.')); refresh(); }
      })}>{project ? t('加入「' + project.name + '」', 'Add to ' + project.name) : t('保存助手', 'Save assistant')}</button>
    </li>)}</ul>}
    {connected.length > 0 && <><h4>{t('已保存的助手', 'Saved assistants')}</h4>
      <ul className="collab-members">{connected.map(channel => <li key={channel.id}><div><strong>{channel.name}</strong>
        <span className="collab-meta">{channel.provider === 'botark-dot' ? 'ChatGPT Dot' : 'Meta Muse'}</span></div>
        {project && (project.members.some(m => m.enabled && m.deviceId === channel.id) ? <span>{t('已加入项目', 'Project member')}</span>
          : <button disabled={disabled} onClick={() => void perform(() => join(channel.id, project))}>{t('加入项目', 'Add to project')}</button>)}
      </li>)}</ul></>}
    {notice && <p role="status">{notice}</p>}{error && <p className="collab-error" role="alert">{error}</p>}
  </section>;
}
