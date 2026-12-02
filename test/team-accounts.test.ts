import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { TeamAccounts } from '../src/server/team-accounts.js';

const desktop = 'a'.repeat(64), phone = 'b'.repeat(64), tablet = 'c'.repeat(64);
const pass = 'a test-only password';

test('only one first owner is persisted and an existing relay sees CLI bootstrap', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'anywhere-team-accounts-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'accounts.json');
  const a = new TeamAccounts(path), b = new TeamAccounts(path), relay = new TeamAccounts(path);
  const results = await Promise.allSettled([a.createOwner('OwnerFirst', pass), b.createOwner('OwnerNext', pass)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(relay.configured, true);
  const result = results.find(result => result.status === 'fulfilled')!;
  const session = await relay.login(result.value.username.toUpperCase(), pass, desktop);
  assert.ok(new TeamAccounts(path).isCurrent(session));
  assert.ok(!readFileSync(path, 'utf8').includes(pass));
  assert.deepEqual(Object.keys(relay.overview(session).accounts[0]).sort(), ['createdAt', 'enabled', 'id', 'role', 'username']);
  await assert.rejects(relay.bootstrap('new-owner', pass, phone), /team_already_configured/);
});

test('member permissions, account disable, device revocation and subsequent login fence stale sockets', async () => {
  const team = new TeamAccounts(null);
  const owner = await team.bootstrap('USER01', pass, desktop, 'Laptop');
  const account = await team.createMember(owner, '成员A', pass);
  await assert.rejects(team.createMember(owner, '成员a', pass), /username_unavailable/);
  const member = await team.login('成员Ａ', pass, phone);
  assert.equal(member.username, '成员a');
  await assert.rejects(team.login('user01', pass, phone), /device_bound_to_another_account/);
  await assert.rejects(team.createMember(member, 'extras', pass), /account_forbidden/);
  assert.equal(team.overview(member).accounts.length, 1);
  assert.throws(() => team.revokeDevice(member, desktop), /account_forbidden/);
  assert.throws(() => team.setEnabled(owner, owner.accountId, false), /account_forbidden/);
  team.revokeDevice(owner, phone);
  const fresh = await team.login('成员a', pass, phone);
  assert.notEqual(member.bindingId, fresh.bindingId);
  assert.throws(() => team.logout(member), /account_session_revoked/);
  const pending = team.login('成员a', pass, tablet);
  team.setEnabled(owner, account.id, false);
  await assert.rejects(pending, /invalid_credentials/);
  assert.equal(team.session(phone), null);
  team.setEnabled(owner, account.id, true);
  assert.equal(team.isCurrent(fresh), false);
});

test('password change keeps the calling device and invalidates other bindings and the old password', async () => {
  const team = new TeamAccounts(null);
  const owner = await team.bootstrap('owner', pass, desktop);
  const other = await team.login('owner', pass, tablet);
  await assert.rejects(team.changePassword(owner, 'wrong password', 'other password!'), /invalid_credentials/);
  assert.equal(team.isCurrent(other), true);
  await team.changePassword(owner, pass, 'new test secret pass');
  assert.equal(team.isCurrent(owner), true);
  assert.equal(team.isCurrent(other), false);
  await assert.rejects(team.login('owner', pass, tablet), /invalid_credentials/);
  assert.ok(await team.login('owner', 'new test secret pass', tablet));
});
