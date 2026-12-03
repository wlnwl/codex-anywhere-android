import { useEffect, useRef, useState, type FormEvent } from 'react';
import { dateLocale, t } from './i18n';
import { AppearanceToggle } from './appearance-toggle';
import { BrandMark } from './brand-mark';
import './team-account.css';

export type TeamSession = { id: string; username: string; role: 'owner' | 'member' };
export type TeamAuth = { required: true; configured: boolean; account: TeamSession | null; directLogin?: boolean; canBootstrap?: boolean };
type Member = TeamSession & { enabled: boolean; createdAt: number };
type Device = { deviceId: string; label: string; accountId: string; boundAt: number };
type Overview = { accounts: Member[]; devices: Device[] };
type Request = <T>(action: string, payload: Record<string, unknown>) => Promise<T>;
type Confirm = { kind: 'disable' | 'revoke'; id: string; label: string };

function secureAccountTransport() {
  return window.isSecureContext && (location.protocol === 'https:' || (location.protocol === 'http:' &&
    (location.hostname === 'localhost' || location.hostname.endsWith('.localhost') ||
      location.hostname === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(location.hostname))));
}

const teamAccess = t('团队成员可使用此中继的所有执行设备，并查看共享项目、任务和文件。',
  'Team members can use every worker on this relay and view shared projects, tasks and files.');
const passwordHint = t('密码长度为 12 到 256 个字符。', 'Use a password between 12 and 256 characters.');
const usernameHint = t('用户名为 3 到 48 个字符，可用字母、数字、点、下划线和连字符。',
  'Use 3–48 letters, numbers, dots, underscores or hyphens for the username.');

function friendlyError(error: unknown) {
  switch (error instanceof Error ? error.message : '') {
    case 'invalid_credentials': case 'authentication_failed':
      return t('用户名或密码不正确，或账号已停用。', 'Check the username and password, or ask the owner to enable the account.');
    case 'team_auth_rate_limited': return t('尝试次数过多，请稍后再试。', 'Too many attempts. Try again later.');
    case 'invalid_username': return usernameHint;
    case 'invalid_password': return passwordHint;
    case 'username_unavailable': return t('此用户名已被使用。', 'This username is already in use.');
    case 'device_bound_to_another_account': return t('设备已绑定其他账号，请先注销该账号。', 'Sign out of the account currently bound to this device.');
    case 'account_forbidden': return t('此操作需要相应的团队账号权限。', 'This action requires team account permission.');
    case 'team_already_configured': case 'owner_already_configured':
      return t('团队管理员已建立，请刷新页面后登录。', 'The owner has already been created. Refresh to sign in.');
    default: return t('操作未完成，请刷新页面核对状态后重试。', 'The operation did not finish. Refresh to check the current state.');
  }
}

function UsernameInput({ creating }: { creating: boolean }) {
  return <label>{t('用户名', 'Username')}
    <input name="username" required minLength={3} maxLength={48} autoCapitalize="none" spellCheck={false}
      autoComplete={creating ? 'off' : 'username'} />
  </label>;
}
function PasswordInput({ creating, current = false }: { creating: boolean; current?: boolean }) {
  return <label>{current ? t('当前密码', 'Current password') : creating ? t('新密码', 'New password') : t('密码', 'Password')}
    <input type="password" name={current ? 'currentPassword' : 'password'} required minLength={creating ? 12 : undefined}
      maxLength={256} autoComplete={creating ? 'new-password' : 'current-password'} />
  </label>;
}

export function TeamLogin({ configured, canBootstrap, request, online, onSignedIn }: {
  configured: boolean; canBootstrap: boolean; request: Request; online: boolean; onSignedIn: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const secure = secureAccountTransport();
  const awaitingOwner = !configured && !canBootstrap;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!online || busy || !secure || awaitingOwner) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    setBusy(true);
    setError('');
    try {
      await request(configured ? 'team.login' : 'team.bootstrap', { username: data.get('username'), password: data.get('password') });
      form.reset();
      onSignedIn();
      setBusy(false);
    } catch (reason) { setError(friendlyError(reason)); setBusy(false); }
  }
  return <main className="login-shell">
    <div className="login-appearance"><AppearanceToggle /></div>
    <section className="login-card team-login-card">
      <BrandMark />
      <h1>{awaitingOwner ? t('等待管理员初始化', 'Waiting for owner setup')
        : configured ? t('登录 AI Anywhere', 'Sign in to AI Anywhere') : t('建立团队管理员', 'Create the team owner')}</h1>
      <p className="login-copy">{awaitingOwner
        ? t('请让服务器管理员建立首个团队账号，然后刷新页面登录。', 'Ask your server administrator to create the first team account, then refresh to sign in.')
        : configured ? t('使用团队账号和密码登录。此浏览器会记住你的登录状态。', 'Enter your team username and password. This browser will remember your sign-in.')
        : t('此设备已配对。为团队创建第一个账号，用于管理成员和设备。', 'This device is paired. Create the first account to manage team members and devices.')}</p>
      {awaitingOwner && <p><code>./scripts/relay.sh init-owner admin</code></p>}
      <p className="login-copy">{teamAccess}</p>
      {awaitingOwner ? <button type="button" className="pair-device-button" onClick={() => window.location.reload()}>
        {t('刷新登录页', 'Refresh sign-in page')}</button> : <form onSubmit={submit} className="team-fields">
        <UsernameInput creating={!configured} />
        <PasswordInput creating={!configured} />
        {!configured && <small>{usernameHint} {passwordHint}</small>}
        <button type="submit" className="pair-device-button" disabled={busy || !online || !secure}>
          {configured ? t('登录', 'Sign in') : t('创建管理员账号', 'Create owner account')}
        </button>
      </form>}
      {(!secure || !online || error) && <p role="alert" className="team-message">
        {!secure ? t('请通过 HTTPS 地址登录。', 'Open the HTTPS address to sign in.')
          : !online ? t('正在重新连接中继…', 'Reconnecting to relay…') : error}
      </p>}
    </section>
  </main>;
}

export function TeamSettings({ account, currentDevice, request, onClose }: {
  account: TeamSession; currentDevice: string; request: Request; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [view, setView] = useState<Overview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const owner = account.role === 'owner';
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  useEffect(() => {
    let live = true;
    request<Overview>('team.overview', {}).then(value => { if (live) setView(value); })
      .catch(reason => { if (live) setError(friendlyError(reason)); });
    return () => { live = false; };
  }, [request]);
  async function mutate(action: string, payload: Record<string, unknown>, message = '', form?: HTMLFormElement) {
    if (busy || !secureAccountTransport()) return;
    setBusy(true); setError(''); setNotice('');
    try {
      await request(action, payload);
      form?.reset();
      if (action === 'team.logout' || (action === 'team.revokeDevice' && payload.deviceId === currentDevice)) {
        window.location.reload();
        return;
      }
      setView(await request<Overview>('team.overview', {}));
      setConfirm(null); setNotice(message);
    } catch (reason) { setError(friendlyError(reason)); }
    finally { setBusy(false); }
  }
  return <dialog ref={dialog} className="team-dialog" aria-labelledby="team-dialog-title" onCancel={onClose}>
    <header><h2 id="team-dialog-title">{t('团队账号', 'Team account')}</h2>
      <button type="button" onClick={onClose}>{t('关闭', 'Close')}</button></header>
    <div className="team-scroll">
      <section>
        <div className="team-row"><strong>{account.username}</strong>
          <span>{owner ? t('管理员', 'Owner') : t('成员', 'Member')}</span>
          <button type="button" disabled={busy} onClick={() => void mutate('team.logout', {})}>{t('退出此设备', 'Sign out here')}</button>
        </div>
        <details><summary>{t('修改密码', 'Change password')}</summary>
          <form className="team-fields" onSubmit={e => {
            e.preventDefault();
            const form = e.currentTarget, data = new FormData(form);
            void mutate('team.changePassword', {currentPassword: data.get('currentPassword'), newPassword: data.get('password')},
              t('密码已修改。', 'Password changed.'), form);
          }}>
            <PasswordInput creating={false} current /><PasswordInput creating />
            <small>{passwordHint} {t('其他设备需要重新登录。', 'Other devices will need to sign in again.')}</small>
            <button disabled={busy}>{t('保存新密码', 'Save new password')}</button>
          </form>
        </details>
      </section>
      {owner && <section><h3>{t('团队成员', 'Team members')}</h3>
        {view?.accounts.map(member => <div className="team-row" key={member.id}>
          <span>{member.username}</span>
          <small>{member.role === 'owner' ? t('管理员', 'Owner') : member.enabled ? t('已启用', 'Enabled') : t('已停用', 'Disabled')}</small>
          {member.role !== 'owner' && <button type="button" disabled={busy} onClick={() => member.enabled
            ? setConfirm({kind:'disable',id:member.id,label:member.username})
            : void mutate('team.setEnabled',{accountId:member.id,enabled:true})}>
            {member.enabled ? t('停用', 'Disable') : t('启用', 'Enable')}</button>}
        </div>)}
        <details><summary>{t('添加成员', 'Add member')}</summary>
          <form className="team-fields" onSubmit={e => {
            e.preventDefault();
            const form = e.currentTarget, data = new FormData(form);
            void mutate('team.createMember', {username: data.get('username'), password: data.get('password')},
              t('成员账号已建立。', 'Member account created.'), form);
          }}>
            <p>{teamAccess}</p><UsernameInput creating /><PasswordInput creating />
            <small>{usernameHint} {passwordHint}</small>
            <button disabled={busy}>{t('创建成员账号', 'Create member account')}</button>
          </form>
        </details>
      </section>}
      <section><h3>{t('已登录设备', 'Signed-in devices')}</h3>
        {!view && !error && <p>{t('读取中…', 'Loading…')}</p>}
        {view?.devices.map(device => <div className="team-row" key={device.deviceId}>
          <div><strong>{device.label || device.deviceId.slice(0,12)}</strong>
            <small>{view.accounts.find(member => member.id === device.accountId)?.username} · {device.deviceId.slice(0,8)}
              {device.deviceId === currentDevice && ' · ' + t('当前设备', 'This device')}
              {' · '}{new Date(device.boundAt).toLocaleDateString(dateLocale)}</small></div>
          <button type="button" disabled={busy} onClick={() => setConfirm({kind:'revoke',id:device.deviceId,label:device.label || device.deviceId.slice(0,12)})}>
            {t('撤销设备', 'Revoke device')}</button></div>)}
      </section>
      {confirm && <section className="team-confirm" role="group">
        <p>{confirm.kind === 'disable' ? t(`停用「${confirm.label}」并注销该成员的所有设备？`, `Disable ${confirm.label} and sign out all its devices?`)
          : t(`撤销「${confirm.label}」的登录授权？该设备将退出团队账号。`, `Revoke access for ${confirm.label}? This device will be signed out of the team account.`)}</p>
        <button type="button" disabled={busy} onClick={() => void (confirm.kind === 'disable'
          ? mutate('team.setEnabled',{accountId:confirm.id,enabled:false})
          : mutate('team.revokeDevice',{deviceId:confirm.id}))}>{t('确认', 'Confirm')}</button>
        <button type="button" disabled={busy} onClick={() => setConfirm(null)}>{t('取消', 'Cancel')}</button>
      </section>}
      {error && <p role="alert" className="team-message">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </div>
  </dialog>;
}
