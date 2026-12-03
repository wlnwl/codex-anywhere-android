import { useEffect, useState, type FormEvent } from 'react';
import type { CollabProject } from '../../src/shared/collaboration';
import { agentProviders, botArkProviders, isBotArkProvider, type BotArkPlatform } from '../../src/shared/agent-providers';
import { botArkNodeName, channelDisplayName, historicalChannel, type BotArkMode, type BotArkNode, type BotArkNodes, type Channel } from './agent-channels';
import { t } from './i18n';

type Bot = { id: string; accountId: string; name: string; accountName: string; platform: BotArkPlatform; status: string };
type Directory = { ready?: boolean; bots: Bot[] };
type Props = { project?: CollabProject; channels: Channel[]; mode: BotArkMode; nodes?: BotArkNodes; online: boolean; refresh(): void;
  request<T>(action: string, payload: Record<string, unknown>): Promise<T> };

const errors: Record<string, string> = {
  botark_pairing_required: t('请先用 BotArk 移动同步链接配对桌面。', 'Pair the desktop with its BotArk Mobile Sync link first.'),
  botark_invalid_pairing: t('请粘贴 BotArk 移动同步中的完整配对链接。', 'Paste the full link from BotArk Mobile Sync.'),
  botark_desktop_unreachable: t('中继无法连接 BotArk 桌面，请检查移动同步和中继到这台电脑的连接。', 'The relay cannot reach BotArk Desktop. Check Mobile Sync and the connection from the relay.'),
  botark_desktop_mismatch: t('配对链接与中继连接的 BotArk 桌面不匹配。', 'This link belongs to a different BotArk desktop.'),
  botark_pairing_expired: t('配对已过期，请从 BotArk 复制新链接。', 'Pairing expired. Copy a new link from BotArk.'),
  botark_cloud_unreachable: t('无法连接这台设备上的 BotArk。请检查 BotArk 是否正在运行。', 'Cannot reach BotArk on this device. Check that it is running.'),
  botark_cloud_not_ready: t('BotArk 正在准备账号目录，请稍后重新读取。', 'BotArk is preparing the account list. Try again shortly.'),
  botark_cloud_config_invalid: t('此设备的连接配置有误，请联系中继管理员。', 'Ask the relay administrator to check this device’s connection settings.'),
  botark_native_unauthorized: t('中继未通过此设备的 BotArk 身份认证。', 'The relay could not authenticate to BotArk on this device.'),
  botark_native_not_ready: t('账号目录尚未就绪，请稍后重新读取。', 'The account list is not ready yet. Try again shortly.'),
  botark_unknown_node: t('该设备未配置，请重新选择设备。', 'This device is not configured. Select another device.'),
  botark_node_unavailable: t('此设备暂不可用。', 'This device is unavailable.'),
  botark_native_login_required: t('请在此设备的 BotArk 中重新登录该账号。', 'Sign in to this account again in BotArk on this device.'),
  botark_native_busy: t('这个助手正在回复，请稍后再试。', 'This assistant is replying. Try again shortly.'),
  botark_native_account_changed: t('账号或会话已切换，请重新读取助手列表。', 'The account or chat changed. Reload the assistant list.'),
  botark_unknown_bot: t('助手的账号选择已变更，请重新读取列表。', 'The selected account changed. Refresh the assistant list.'),
};

const statusLabels: Record<string, string> = {
  online: t('在线', 'Online'), offline: t('离线', 'Offline'), busy: t('忙碌', 'Busy'),
  attention: t('账号需要处理', 'Account needs attention'), error: t('账号连接异常', 'Account connection error'),
};

function describeError(err: unknown) {
  const code = err instanceof Error ? err.message : String(err);
  return errors[code] || code;
}

export function BotArkPanel(props: Props) {
  const [selection, setSelection] = useState<BotArkNode>();
  const { mode, nodes } = props;
  const node = selection && nodes?.[selection] ? selection : nodes?.windows ? 'windows' : 'cloud';
  return <section className="collab-section">
    <h3>{mode === 'cloud' ? 'Meta Muse / ChatGPT Dot / Cue' : 'Meta Muse / ChatGPT Dot'}</h3>
    {mode === 'cloud' && nodes && <label className="collab-fields">{t('助手所在设备', 'Assistant device')}
      <select value={node} onChange={e => setSelection(e.target.value as BotArkNode)}>
        {(['windows', 'cloud'] as const).filter(id => nodes[id]).map(id => <option key={id} value={id}>
          {id === 'windows' ? t('Windows 本机', 'Windows PC') : t('云端', 'Cloud')} · {nodes[id]}
        </option>)}
      </select>
    </label>}
    <BotArkDirectory key={mode + node} {...props} node={node} />
  </section>;
}

function BotArkDirectory({ project, channels, mode, nodes, node, online, refresh, request }: Props & { node: BotArkNode }) {
  const native = mode === 'cloud';
  const windows = node === 'windows';
  const [directory, setDirectory] = useState<Directory>();
  const [readVersion, setReadVersion] = useState(0);
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const secure = window.location.protocol === 'https:' || window.isSecureContext;
  const disabled = busy || reading || !online || !secure;
  const connected = channels.filter(c => isBotArkProvider(c.provider));
  const bots = directory?.bots;
  useEffect(() => {
    if (!native || !online || !secure) return;
    let current = true;
    setReading(true); setDirectory(undefined); setError('');
    request<Directory>('agent.botark.refresh', { node }).then(result => {
      if (current) setDirectory(result);
    }).catch(err => { if (current) setError(describeError(err)); })
      .finally(() => { if (current) setReading(false); });
    return () => { current = false; };
  }, [native, node, online, secure, readVersion, request]);
  async function perform(work: () => Promise<void>) {
    setBusy(true); setError(''); setNotice('');
    try { await work(); }
    catch (err) { setError(describeError(err)); }
    finally { setBusy(false); }
  }
  function discover(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    void perform(async () => {
      setDirectory(undefined);
      let link: URL;
      try { link = new URL(String(new FormData(form).get('pairUri')).trim()); }
      catch { throw new Error('botark_invalid_pairing'); }
      if (link.protocol !== 'botark:' || link.hostname !== 'pair') throw new Error('botark_invalid_pairing');
      const { bots: found } = await request<{ bots: Bot[] }>('agent.botark.pair', {
        token: link.searchParams.get('token'), fp: link.searchParams.get('fp'),
      });
      form.reset(); setDirectory({ bots: found });
    });
  }
  async function join(channelId: string, destination: CollabProject) {
    await request('collab.configureMember', { projectId: destination.id, deviceId: channelId, workspace: '', enabled: true });
    setNotice(t('已加入项目「' + destination.name + '」。', 'Added to ' + destination.name + '.'));
    refresh();
  }
  return <>
    {!secure && <p role="alert">{t('请通过 HTTPS 或本机回环地址连接个人助手。', 'Open the workspace over HTTPS or localhost to link personal assistants.')}</p>}
    {native ? <>
      <p className="collab-help">{windows
        ? t('选择这台电脑上已登录的助手。执行任务时请保持电脑和 BotArk 运行。', 'Choose an assistant signed in on this PC. Keep the PC and BotArk running while it works.')
        : t('在云端 BotArk 登录助手，再选择要加入项目的账号。电脑关机后，云端助手仍可运行。', 'Sign in to the assistant in cloud BotArk and select its account. Cloud assistants can keep working when your PC is off.')} {t('Dot 使用该设备上选中的会话。', 'Dot uses the chat selected on this device.')}</p>
      <button type="button" disabled={disabled} onClick={() => setReadVersion(v => v + 1)}>{reading ? t('正在读取助手…', 'Loading assistants…') : windows ? t('读取本机助手', 'Load PC assistants') : t('读取云端助手', 'Load cloud assistants')}</button>
      {directory?.ready === false && <p role="status">{errors.botark_cloud_not_ready}</p>}
      {directory?.ready && !bots?.length && <p role="status">{botArkNodeName(node, nodes)} · {t('账号目录已就绪，尚无可用助手。请在该设备的 BotArk 添加助手并登录，然后重新读取。', 'The account list is ready and has no assistants. Add an assistant and sign in on this device, then reload.')}</p>}
    </> : <>
    <p className="collab-help">{t('先在 BotArk 桌面登录要使用的个人助手，再从「移动同步」复制配对链接。选择账号后，就能在项目里邀请它回复或给它分配任务。', 'Sign in to your assistant in BotArk Desktop, then copy its Mobile Sync pairing link. Select an account to invite it to a room or assign tasks.')}</p>
    <p className="collab-help">{t('任务使用助手当前的桌面会话。回复期间请保持该助手的账号和会话不变。', 'Tasks use the assistant’s active desktop chat. Keep its account and chat selected until the reply arrives.')}</p>
    <form className="collab-fields" onSubmit={discover}>
      <label>{t('BotArk 配对链接', 'BotArk pairing link')}<input type="password" name="pairUri" autoComplete="off"
        placeholder="botark://pair?…" required disabled={disabled} /></label>
      <button disabled={disabled}>{t('读取桌面助手', 'Find desktop assistants')}</button>
    </form>
    {bots?.length === 0 && <p role="status">{t('已配对，桌面暂未返回助手。完成助手登录并返回 BotArk 主窗口后，刷新列表。', 'Desktop paired. Finish signing in to the assistant, return to the main BotArk window and refresh.')}</p>}
    <button type="button" disabled={disabled} onClick={() => void perform(async () => {
      setDirectory(await request<Directory>('agent.botark.refresh', {}));
    })}>{t('刷新助手列表', 'Refresh assistants')}</button>
    </>}
    {(!native || directory?.ready) && bots && bots.length > 0 && <ul className="collab-members">{bots.map(bot => <li key={JSON.stringify([bot.platform, bot.id, bot.accountId])}>
      <div><strong>{bot.name}</strong><span className="collab-meta">{[agentProviders[botArkProviders[bot.platform]].label, bot.accountName, statusLabels[bot.status] ?? bot.status].filter(Boolean).join(' · ')}</span></div>
      <button disabled={disabled || (native && bot.status !== 'online')} onClick={() => void perform(async () => {
        const { channel } = await request<{ channel: Channel }>('agent.botark.import', { botId: bot.id, accountId: bot.accountId, ...(native && { platform: bot.platform, node }) });
        if (project) await join(channel.id, project);
        else { setNotice(t('助手已保存。', 'Assistant saved.')); refresh(); }
      })}>{project ? t('加入「' + project.name + '」', 'Add to ' + project.name) : t('保存助手', 'Save assistant')}</button>
    </li>)}</ul>}
    {connected.length > 0 && <><h4>{t('已保存的助手', 'Saved assistants')}</h4>
      <ul className="collab-members">{connected.map(channel => <li key={channel.id}><div><strong>{channelDisplayName(channel, nodes)}</strong>
        <span className="collab-meta">{agentProviders[channel.provider].label}</span></div>
        {historicalChannel(channel, mode) ? <span>{t('历史通道 · 当前模式不可用', 'Historical channel · unavailable in this mode')}</span>
          : project && (project.members.some(m => m.enabled && m.deviceId === channel.id) ? <span>{t('已加入项目', 'Project member')}</span>
          : !native && <button disabled={disabled || !channel.enabled} onClick={() => void perform(() => join(channel.id, project))}>{t('加入项目', 'Add to project')}</button>)}
      </li>)}</ul></>}
    {notice && <p role="status">{notice}</p>}{error && <p className="collab-error" role="alert">{error}</p>}
  </>;
}
