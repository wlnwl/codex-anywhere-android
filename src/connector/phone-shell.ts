import { randomUUID } from 'node:crypto';

type Peer = { clientId: string; deviceId: string; channelId: string };
type Phone = Peer & { label: string };
type Result = {
  status: 'completed' | 'rejected' | 'failed';
  exitCode?: number;
  output?: string;
  truncated?: boolean;
};
type Pending = { requestId: string; finish(error: Error | null, result?: Result): void };

const APPROVAL_MS = 45_000;
const MAX_EXECUTION_MS = 30_000;
const MAX_COMMAND_BYTES = 8_192;
const MAX_OUTPUT_BYTES = 32_768;

function sameChannel(a: Peer, b: Peer) {
  return a.deviceId === b.deviceId && a.channelId === b.channelId && a.clientId === b.clientId;
}

export class PhoneShell {
  private readonly phones = new Map<string, Phone>();
  private readonly pending = new Map<string, Pending>();

  constructor(
    private readonly isConnected: (peer: Peer) => boolean,
    private readonly send: (peer: Peer, event: string, payload: object) => boolean,
  ) {}

  dispatch(action: string, payload: Record<string, unknown>, peer: Peer) {
    const phone = this.phones.get(peer.deviceId);
    if (action === 'phone.shell.enable') {
      if (phone && !sameChannel(phone, peer)) this.revoke(phone);
      const label = typeof payload.label === 'string' ? payload.label.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 64) : '';
      this.phones.set(peer.deviceId, { ...peer, label: label || 'Android' });
      return { enabled: true };
    }
    if (!phone || !sameChannel(phone, peer)) throw new Error('phone_shell_not_enabled');
    if (action === 'phone.shell.disable') {
      this.revoke(phone);
      return { enabled: false };
    }
    if (action !== 'phone.shell.result') throw new Error('unsupported_action');
    const pending = this.pending.get(peer.deviceId);
    if (!pending || pending.requestId !== payload.requestId) throw new Error('phone_shell_request_expired');
    const { status, exitCode, output, truncated } = payload;
    if (status !== 'completed' && status !== 'rejected' && status !== 'failed') throw new Error('phone_shell_invalid_result');
    if (status === 'completed' && (typeof exitCode !== 'number' || !Number.isInteger(exitCode) || exitCode < 0 || exitCode > 255)) {
      throw new Error('phone_shell_invalid_result');
    }
    pending.finish(null, {
      status,
      ...(status === 'completed' ? { exitCode: exitCode as number } : {}),
      ...(typeof output === 'string' ? { output: Buffer.from(output).subarray(0, MAX_OUTPUT_BYTES).toString('utf8') } : {}),
      ...(truncated === true || (typeof output === 'string' && Buffer.byteLength(output) > MAX_OUTPUT_BYTES) ? { truncated: true } : {}),
    });
    return { accepted: true };
  }

  list() {
    for (const phone of this.phones.values()) if (!this.isConnected(phone)) this.revoke(phone);
    return [...this.phones.values()].map(({ deviceId, label }) => ({ deviceId, label }));
  }

  run(input: Record<string, unknown>, signal: AbortSignal): Promise<Result> {
    const { command, root = false, deviceId, timeoutMs = MAX_EXECUTION_MS } = input;
    if (typeof command !== 'string' || !command.trim() || command.includes('\0') || Buffer.byteLength(command) > MAX_COMMAND_BYTES
      || typeof root !== 'boolean' || typeof timeoutMs !== 'number' || !Number.isInteger(timeoutMs)
      || timeoutMs < 1_000 || timeoutMs > MAX_EXECUTION_MS || (deviceId !== undefined && typeof deviceId !== 'string')) {
      throw new Error('phone_shell_invalid_request');
    }
    const available = this.list();
    if (deviceId === undefined && available.length > 1) throw new Error('phone_shell_select_device');
    const phone = this.phones.get((deviceId as string | undefined) ?? available[0]?.deviceId ?? '');
    if (!phone) throw new Error('phone_shell_unavailable');
    if (this.pending.has(phone.deviceId)) throw new Error('phone_shell_busy');
    if (signal.aborted) throw new Error('phone_shell_cancelled');

    const requestId = randomUUID();
    return new Promise<Result>((resolve, reject) => {
      const finish = (error: Error | null, result?: Result) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        this.pending.delete(phone.deviceId);
        if (error) {
          this.send(phone, 'phone.shell.cancel', { requestId });
          reject(error);
        } else {
          resolve(result!);
        }
      };
      const cancel = () => finish(new Error('phone_shell_cancelled'));
      const timer = setTimeout(() => finish(new Error('phone_shell_timeout')), APPROVAL_MS + timeoutMs + 3_000);
      timer.unref?.();
      signal.addEventListener('abort', cancel, { once: true });
      this.pending.set(phone.deviceId, { requestId, finish });
      if (!this.send(phone, 'phone.shell.request', { requestId, command, root, timeoutMs, approvalMs: APPROVAL_MS })) {
        finish(new Error('phone_shell_unavailable'));
      }
    });
  }

  clear() {
    for (const phone of this.phones.values()) this.revoke(phone);
  }

  private revoke(phone: Phone) {
    this.phones.delete(phone.deviceId);
    this.pending.get(phone.deviceId)?.finish(new Error('phone_shell_unavailable'));
  }
}
