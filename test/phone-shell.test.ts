import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PhoneShell } from '../src/connector/phone-shell.js';
import { startPhoneShellEndpoint } from '../src/connector/phone-shell-endpoint.js';

const peer = { clientId: 'android', deviceId: 'paired-phone', channelId: 'secure-channel' };
const other = { ...peer, channelId: 'different-channel' };

test('the local shell endpoint requires bearer auth and dispatches to the registered phone only', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'codex-phone-shell-'));
  let sent: (payload: { requestId: string; command: string; root: boolean }) => void = () => {};
  const outgoing = new Promise<{ requestId: string; command: string; root: boolean }>(resolve => { sent = resolve; });
  const shell = new PhoneShell(() => true, (_, event, payload) => {
    if (event === 'phone.shell.request') sent(payload as Awaited<typeof outgoing>);
    return true;
  });
  const path = join(dir, 'phone-shell.json');
  const endpoint = await startPhoneShellEndpoint(shell, path);
  try {
    const { port, token } = JSON.parse(await readFile(path, 'utf8'));
    const url = `http://127.0.0.1:${port}`;
    const headers = { authorization: `Bearer ${token}` };
    assert.equal((await fetch(url + '/devices')).status, 403);
    assert.equal((await fetch(url + '/devices', { headers: { ...headers, origin: 'https://example.com' } })).status, 403);
    assert.deepEqual(await (await fetch(url + '/devices', { headers })).json(), { devices: [] });
    shell.dispatch('phone.shell.enable', { label: 'My phone' }, peer);
    const response = fetch(url + '/run', {
      method: 'POST', headers, body: JSON.stringify({ command: 'id -u', root: true }),
    });
    const request = await outgoing;
    assert.equal(request.command, 'id -u');
    assert.equal(request.root, true);
    const result = { requestId: request.requestId, status: 'completed', exitCode: 0, output: '0\n' };
    assert.throws(() => shell.dispatch('phone.shell.result', result, other), /phone_shell_not_enabled/);
    assert.throws(() => shell.dispatch('phone.shell.result', { ...result, requestId: 'stale' }, peer), /phone_shell_request_expired/);
    shell.dispatch('phone.shell.result', result, peer);
    assert.deepEqual(await (await response).json(), { status: 'completed', exitCode: 0, output: '0\n' });
    assert.throws(() => shell.dispatch('phone.shell.result', result, peer), /phone_shell_request_expired/);
  } finally {
    await endpoint.close();
    await rm(dir, { recursive: true });
  }
});

test('cancelling or replacing the authorized channel invalidates the pending shell command', async () => {
  const events: string[] = [];
  const shell = new PhoneShell(() => true, (_, event) => { events.push(event); return true; });
  shell.dispatch('phone.shell.enable', {}, peer);
  const stop = new AbortController();
  const first = shell.run({ command: 'id' }, stop.signal);
  assert.throws(() => shell.run({ command: 'id' }, stop.signal), /phone_shell_busy/);
  stop.abort();
  await assert.rejects(first, /phone_shell_cancelled/);
  const second = shell.run({ command: 'id' }, new AbortController().signal);
  shell.dispatch('phone.shell.enable', {}, other);
  await assert.rejects(second, /phone_shell_unavailable/);
  assert.deepEqual(events, ['phone.shell.request', 'phone.shell.cancel', 'phone.shell.request', 'phone.shell.cancel']);
});
