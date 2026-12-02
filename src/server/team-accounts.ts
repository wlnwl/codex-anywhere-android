import { randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DEVICE_ID_PATTERN } from '../shared/device-auth.js';

export type TeamAccount = {
  id: string; username: string; role: 'owner' | 'member'; enabled: boolean; createdAt: number;
};
export type TeamDevice = { deviceId: string; label: string; accountId: string; boundAt: number };
export type TeamSession = {
  accountId: string; username: string; role: TeamAccount['role']; deviceId: string; bindingId: string;
};
type StoredAccount = TeamAccount & { salt: string; digest: string };
type Binding = TeamDevice & { bindingId: string };
type State = { version: 1; accounts: StoredAccount[]; devices: Binding[] };

function normalizeUsername(value: unknown) {
  const name = typeof value === 'string' ? value.trim().normalize('NFKC').toLowerCase() : '';
  if (!/^[\p{L}\p{N}._-]{3,48}$/u.test(name)) throw new Error('invalid_username');
  return name;
}

function passwordText(value: unknown) {
  if (typeof value !== 'string' || value.length > 512 || [...value].length < 12 || [...value].length > 256) {
    throw new Error('invalid_password');
  }
  return value;
}

function derive(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => scrypt(password, Buffer.from(salt, 'hex'), 32,
    { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 },
    (error, key) => error ? reject(error) : resolve(key)));
}

async function credentials(password: unknown) {
  const salt = randomBytes(16).toString('hex');
  const digest = (await derive(passwordText(password), salt)).toString('hex');
  return { salt, digest };
}

function publicAccount({ id, username, role, enabled, createdAt }: StoredAccount): TeamAccount {
  return { id, username, role, enabled, createdAt };
}

function binding(accountId: string, deviceId: string, value: unknown): Binding {
  if (!DEVICE_ID_PATTERN.test(deviceId)) throw new Error('invalid_device_id');
  const label = typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 80) : '';
  return { accountId, deviceId, label, boundAt: Date.now(), bindingId: randomUUID() };
}

export class TeamAccounts {
  private state: State = { version: 1, accounts: [], devices: [] };
  // Unknown and disabled accounts use the same asynchronous password work as valid accounts.
  private readonly dummySalt = randomBytes(16).toString('hex');
  private readonly dummyDigest = randomBytes(32);

  constructor(private readonly filePath: string | null) {
    this.readInitialState();
  }

  private readInitialState() {
    if (!this.filePath || !existsSync(this.filePath)) return;
    const value = JSON.parse(readFileSync(this.filePath, 'utf8')) as State;
    if (value.version !== 1 || !Array.isArray(value.accounts) || !Array.isArray(value.devices)
      || value.accounts.filter(account => account.role === 'owner' && account.enabled).length !== 1
      || value.accounts.some(account => !/^[0-9a-f]{32}$/.test(account.salt) || !/^[0-9a-f]{64}$/.test(account.digest))) {
      throw new Error('invalid_team_accounts_store');
    }
    this.state = value;
  }

  get configured() {
    // An operator can provision the initial owner offline before the relay's first login.
    if (!this.state.accounts.length) this.readInitialState();
    return this.state.accounts.length > 0;
  }

  private save(next: State, first = false) {
    if (this.filePath) {
      mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 });
      const temp = this.filePath + '.' + randomUUID() + '.tmp';
      try {
        writeFileSync(temp, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
        if (first) {
          // A competing first setup cannot replace the completed owner file.
          try { linkSync(temp, this.filePath); }
          catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('team_already_configured');
            throw error;
          }
        } else renameSync(temp, this.filePath);
      } finally { rmSync(temp, { force: true }); }
    }
    this.state = next;
  }

  session(deviceId: string): TeamSession | null {
    const device = this.state.devices.find(item => item.deviceId === deviceId);
    const account = device && this.state.accounts.find(item => item.id === device.accountId && item.enabled);
    return account && device ? { accountId: account.id, username: account.username, role: account.role,
      deviceId, bindingId: device.bindingId } : null;
  }

  isCurrent(actor: TeamSession | null | undefined): boolean {
    if (!actor) return false;
    const current = this.session(actor.deviceId);
    return !!current && current.bindingId === actor.bindingId && current.accountId === actor.accountId && current.role === actor.role;
  }

  private requireActor(actor: TeamSession, owner = false) {
    if (!this.isCurrent(actor)) throw new Error('account_session_revoked');
    if (owner && actor.role !== 'owner') throw new Error('account_forbidden');
  }

  private async firstOwner(name: unknown, password: unknown, device?: { id: string; label?: unknown }) {
    if (this.configured) throw new Error('team_already_configured');
    const username = normalizeUsername(name);
    const secret = await credentials(password);
    if (this.configured) throw new Error('team_already_configured');
    const account: StoredAccount = { id: randomUUID(), username, role: 'owner', enabled: true, createdAt: Date.now(), ...secret };
    this.save({ version: 1, accounts: [account], devices: device ? [binding(account.id, device.id, device.label)] : [] }, true);
    return publicAccount(account);
  }

  createOwner(username: unknown, password: unknown) {
    return this.firstOwner(username, password);
  }

  async bootstrap(username: unknown, password: unknown, deviceId: string, label?: unknown) {
    await this.firstOwner(username, password, { id: deviceId, label });
    return this.session(deviceId)!;
  }

  async login(value: unknown, password: unknown, deviceId: string, label?: unknown) {
    let username: string, input: string;
    try { username = normalizeUsername(value); input = passwordText(password); }
    catch { throw new Error('invalid_credentials'); }
    const account = this.state.accounts.find(item => item.username === username && item.enabled);
    const key = await derive(input, account?.salt || this.dummySalt);
    const matches = timingSafeEqual(key, account ? Buffer.from(account.digest, 'hex') : this.dummyDigest);
    if (!matches || !account || !this.state.accounts.includes(account)) throw new Error('invalid_credentials');
    const previous = this.state.devices.find(device => device.deviceId === deviceId);
    if (previous && previous.accountId !== account.id) throw new Error('device_bound_to_another_account');
    const device = binding(account.id, deviceId, label);
    this.save({ ...this.state, devices: [...this.state.devices.filter(item => item.deviceId !== deviceId), device] });
    return this.session(deviceId)!;
  }

  async createMember(actor: TeamSession, value: unknown, password: unknown) {
    this.requireActor(actor, true);
    const username = normalizeUsername(value);
    const secret = await credentials(password);
    this.requireActor(actor, true);
    if (this.state.accounts.some(item => item.username === username)) throw new Error('username_unavailable');
    const account: StoredAccount = { id: randomUUID(), username, role: 'member', enabled: true, createdAt: Date.now(), ...secret };
    this.save({ ...this.state, accounts: [...this.state.accounts, account] });
    return publicAccount(account);
  }

  setEnabled(actor: TeamSession, accountId: string, enabled: boolean) {
    this.requireActor(actor, true);
    if (typeof enabled !== 'boolean') throw new Error('invalid_account_status');
    const account = this.state.accounts.find(item => item.id === accountId);
    if (!account) throw new Error('account_not_found');
    if (account.role === 'owner') throw new Error('account_forbidden');
    if (account.enabled === enabled) return publicAccount(account);
    const changed = { ...account, enabled };
    this.save({ ...this.state, accounts: this.state.accounts.map(item => item === account ? changed : item),
      devices: this.state.devices.filter(device => enabled || device.accountId !== accountId) });
    return publicAccount(changed);
  }

  overview(actor: TeamSession) {
    this.requireActor(actor);
    const visible = (accountId: string) => actor.role === 'owner' || accountId === actor.accountId;
    return {
      accounts: this.state.accounts.filter(item => visible(item.id)).map(publicAccount),
      devices: this.state.devices.filter(item => visible(item.accountId))
        .map(({ deviceId, label, accountId, boundAt }): TeamDevice => ({ deviceId, label, accountId, boundAt })),
    };
  }

  revokeDevice(actor: TeamSession, deviceId: string) {
    this.requireActor(actor);
    const device = this.state.devices.find(item => item.deviceId === deviceId);
    if (!device) throw new Error('account_device_not_found');
    if (actor.role !== 'owner' && device.accountId !== actor.accountId) throw new Error('account_forbidden');
    this.save({ ...this.state, devices: this.state.devices.filter(item => item !== device) });
  }

  logout(actor: TeamSession) {
    this.revokeDevice(actor, actor.deviceId);
  }

  async changePassword(actor: TeamSession, currentPassword: unknown, newPassword: unknown) {
    this.requireActor(actor);
    const original = this.state.accounts.find(item => item.id === actor.accountId)!;
    let current: string;
    try { current = passwordText(currentPassword); } catch { throw new Error('invalid_credentials'); }
    const key = await derive(current, original.salt);
    if (!timingSafeEqual(key, Buffer.from(original.digest, 'hex'))) throw new Error('invalid_credentials');
    const secret = await credentials(newPassword);
    this.requireActor(actor);
    if (!this.state.accounts.includes(original)) throw new Error('invalid_credentials');
    this.save({ ...this.state,
      accounts: this.state.accounts.map(a => a === original ? { ...a, ...secret } : a),
      devices: this.state.devices.filter(d => d.accountId !== original.id || d.deviceId === actor.deviceId),
    });
  }
}
