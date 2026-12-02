import { useEffect, useState } from 'react';
import type { CollabProject } from '../../src/shared/collaboration';
import { environmentDisplayName, type EnvironmentLabels } from './execution-environments';
import { t } from './i18n';

type Request = <T>(action: string, payload: Record<string, unknown>) => Promise<T>;
type PendingConnector = { requestId: string; id: string; routeDeviceId: string; label: string };

export function LocalAgentPanel({ isOwner, online, request, onApproved }: {
  isOwner: boolean; online: boolean; request: Request; onApproved: (route: string) => void;
}) {
  const [agent, setAgent] = useState('claude-code');
  const [copyStatus, setCopyStatus] = useState('');
  const [reload, setReload] = useState(0);
  const [pending, setPending] = useState<PendingConnector[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!isOwner || !online) return;
    let mounted = true;
    request<{pending: PendingConnector[]}>('connector.pending', {}).then(result => {
      if (mounted) { setPending(result.pending); setError(''); }
    }).catch(err => { if (mounted) setError(err.message); });
    return () => { mounted = false; };
  }, [isOwner, online, request, reload]);

  async function approve(row: PendingConnector) {
    setSaving(true); setError(''); setNotice('');
    try {
      await request('connector.approve', {requestId: row.requestId});
      setPending(list => list?.filter(item => item.requestId !== row.requestId) ?? []);
      setNotice(t(`已批准 ${row.label}。连接器重连后即可领取任务。`, `Approved ${row.label}. The worker can claim tasks when it reconnects.`));
      onApproved(row.routeDeviceId);
    } catch (err) {
      const code = err instanceof Error ? err.message : String(err);
      setError(code === 'connector_request_not_found' ? t('申请已过期或已处理，请刷新列表。', 'Request expired or already handled. Refresh the list.')
        : code === 'device_route_conflict' ? t('路由已被占用。请在新电脑上为连接器指定其他 DeviceId。', 'This route is in use. Set another DeviceId on the new computer.') : code);
    } finally { setSaving(false); }
  }

  const relayUrl = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';
  const setup = [
    'git clone https://github.com/wlnwl/codex-anywhere-android.git', 'cd codex-anywhere-android',
    'npm.cmd ci', 'npm.cmd run build:node',
    '$workspace = (Resolve-Path -LiteralPath (Read-Host "Project folder")).Path',
    '$token = Read-Host "Relay connector token" -AsSecureString',
    '.\\scripts\\install-connector.ps1 -Agent ' + agent + " -BridgeUrl '" + relayUrl.replace(/'/g, "''") + "' -AllowedRoots $workspace -CollaborationRoots $workspace -ConnectorToken $token",
  ].join('\n');
  return <>
    <section className="collab-section collab-fields"><h3>{t('在另一台电脑启动 Agent', 'Start the agent on another computer')}</h3>
      <label>{t('本地运行时', 'Local runtime')}<select value={agent} onChange={e => { setAgent(e.target.value); setCopyStatus(''); }}>
        <option value="claude-code">Claude Code</option><option value="codex">Codex</option><option value="antigravity">Antigravity (agy)</option>
      </select></label>
      <p className="collab-help">{t('在执行电脑上安装 Git、Node.js 22.12+，并登录所选 CLI。打开 PowerShell，运行下列命令，输入已有项目目录和管理员提供的连接器令牌。', 'On the worker, install Git and Node.js 22.12+ and sign in to the selected CLI. In PowerShell, run these commands, then enter an existing project folder and the connector token from your administrator.')}</p>
      <pre><code>{setup}</code></pre>
      <div className="collab-channel-actions"><button type="button" onClick={async () => {
        try { await navigator.clipboard.writeText(setup); setCopyStatus(t('已复制。', 'Copied.')); }
        catch { setCopyStatus(t('请选中上方命令并复制。', 'Select and copy the commands above.')); }
      }}>{t('复制安装命令', 'Copy setup commands')}</button>
        {copyStatus && <span role="status">{copyStatus}</span>}</div>
      <a href="https://github.com/wlnwl/codex-anywhere-android/blob/main/docs/deployment.zh-CN.md" target="_blank" rel="noreferrer">{t('Linux 节点及其他部署方式', 'Linux workers and other deployments')}</a>
    </section>
    {isOwner ? <section className="collab-section"><h3>{t('待批准的连接器', 'Pending connectors')}</h3>
      <button type="button" disabled={!online || saving} onClick={() => setReload(v => v+1)}>{t('刷新申请', 'Refresh requests')}</button>
      {pending?.length === 0 && <p className="collab-help">{t('暂无申请。新电脑启动连接器后刷新此列表。', 'No pending requests. Start the connector, then refresh this list.')}</p>}
      {Boolean(pending?.length) && <><p className="collab-help">{t('请与执行电脑上的 connector-fingerprint.txt 或连接器日志核对 SHA-256 指纹。', 'Match the SHA-256 fingerprint with connector-fingerprint.txt or the connector log on the worker.')}</p>
        <ul className="collab-members">{pending?.map(row => <li key={row.requestId}><div><strong>{row.label}</strong>
          <code>{row.routeDeviceId}</code><code>{row.id}</code></div>
          <button type="button" disabled={!online || saving} onClick={() => void approve(row)}>{t('批准连接', 'Approve connector')}</button></li>)}</ul></>}
      {notice && <p role="status">{notice}</p>}{error && <p role="alert" className="collab-error">{error}</p>}
    </section> : <p className="collab-help">{t('新设备首次接入需由团队管理员批准。', 'Ask a team owner to approve each new device.')}</p>}
  </>;
}

export function WorkerForm({ project, deviceIds, onlineIds, labels, busy, commit, selected, onSelect }: {
  project: CollabProject; deviceIds: string[]; onlineIds: string[]; labels: EnvironmentLabels; busy: boolean;
  commit: (action: string, payload: Record<string, unknown>) => Promise<CollabProject | undefined>;
  selected: string; onSelect: (id: string) => void;
}) {
  const worker = deviceIds.includes(selected) ? selected : deviceIds[0];
  const member = project.members.find(item => item.deviceId === worker);
  const [saved, setSaved] = useState('');
  if (!worker) return <p className="collab-help">{t('批准本地连接器后，设备会出现在这里。', 'Approved local connectors will appear here.')}</p>;
  return <>
    <label>{t('设备', 'Device')}<select aria-label={t('设备', 'Device')} value={worker} disabled={busy} onChange={event => {onSelect(event.target.value); setSaved('');}}>
      {deviceIds.map(id => <option key={id} value={id}>{environmentDisplayName(id, labels)} · {onlineIds.includes(id) ? t('在线', 'Online') : t('离线', 'Offline')}</option>)}
    </select></label>
    <form className="collab-fields" key={JSON.stringify([project.id, worker, member?.workspace, member?.enabled])}
      onSubmit={async event => { event.preventDefault(); const data = new FormData(event.currentTarget);
        setSaved('');
        if (await commit('collab.configureMember', { projectId: project.id, deviceId: worker, workspace: String(data.get('workspace') ?? '').trim(), enabled: data.has('enabled') })) setSaved(worker);
      }}>
      <label>{t('设备上的工作目录', 'Workspace on this device')}<input name="workspace" required pattern=".*\S.*" maxLength={4096}
        defaultValue={member?.workspace ?? ''} disabled={busy} placeholder={t('连接器允许访问的本机绝对路径', 'Allowed absolute path on the worker')} /></label>
      <label className="collab-check"><input type="checkbox" name="enabled" defaultChecked={member?.enabled ?? true} disabled={busy} />
        {t('空闲时自动领取下一项任务', 'Claim the next task when idle')}</label>
      <button disabled={busy}>{member ? t('保存设备设置', 'Save worker settings') : t(`加入「${project.name}」`, `Join “${project.name}”`)}</button>
    </form>
    {saved === worker && member && <p role="status">{t(`已保存到「${project.name}」。`, `Saved to “${project.name}”.`)}</p>}
  </>;
}
