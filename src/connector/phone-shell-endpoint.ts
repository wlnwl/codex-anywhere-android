import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { secretMatches } from '../shared/protocol.js';
import type { PhoneShell } from './phone-shell.js';

const MAX_REQUEST_BYTES = 50_000;

async function readInput(request: IncomingMessage): Promise<Record<string, unknown>> {
  let bytes = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    const data = Buffer.from(chunk);
    bytes += data.length;
    if (bytes > MAX_REQUEST_BYTES) throw new Error('phone_shell_invalid_request');
    chunks.push(data);
  }
  const input: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('phone_shell_invalid_request');
  return input as Record<string, unknown>;
}

export async function startPhoneShellEndpoint(shell: PhoneShell, path: string) {
  const token = randomBytes(32).toString('hex');
  const server = createServer(async (request, response) => {
    response.setHeader('content-type', 'application/json');
    response.setHeader('cache-control', 'no-store');
    if (request.headers.origin !== undefined || !secretMatches(request.headers.authorization, `Bearer ${token}`)) {
      response.writeHead(403).end('{"error":"phone_shell_denied"}');
      return;
    }
    if (request.method === 'GET' && request.url === '/devices') {
      response.end(JSON.stringify({ devices: shell.list() }));
      return;
    }
    if (request.method !== 'POST' || request.url !== '/run') {
      response.writeHead(404).end('{"error":"phone_shell_invalid_request"}');
      return;
    }
    const controller = new AbortController();
    response.once('close', () => controller.abort());
    try {
      const input = await readInput(request);
      const result = await shell.run(input, controller.signal);
      if (!response.destroyed) response.end(JSON.stringify(result));
    } catch (error) {
      const code = error instanceof Error && /^phone_shell_[a-z_]+$/.test(error.message)
        ? error.message : 'phone_shell_invalid_request';
      if (!response.destroyed) response.writeHead(code === 'phone_shell_invalid_request' ? 400 : 409)
        .end(JSON.stringify({ error: code }));
    }
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 5_000;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const temporary = `${path}.${token.slice(0, 16)}.tmp`;
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('phone_shell_unavailable');
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(temporary, JSON.stringify({ version: 1, port: address.port, token }), { mode: 0o600, flag: 'wx' });
    await rename(temporary, path);
  } catch (error) {
    server.close();
    await unlink(temporary).catch(() => {});
    throw error;
  }
  return {
    async close() {
      shell.clear();
      await new Promise<void>(resolve => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      try { if (JSON.parse(await readFile(path, 'utf8')).token === token) await unlink(path); }
      catch { /* Already removed or replaced. */ }
    },
  };
}
