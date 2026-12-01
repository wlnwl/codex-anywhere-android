import { readFile } from 'node:fs/promises';
import { request } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';

const MAX_EXECUTION_SECONDS = 30;
const APPROVAL_AND_TRANSPORT_MS = 52_000;
const MAX_RESPONSE_BYTES = 128 * 1024;
const DEVICE_ID = /^[A-Za-z0-9._-]{1,128}$/;
const RESULT_UNKNOWN = 'Phone shell result unknown. Check the phone before sending the command again.';
const USAGE = [
  'Usage',
  '  node scripts/phone-shell.mjs --list',
  '  node scripts/phone-shell.mjs [--device ID] [--root] [--timeout SECONDS] -- "COMMAND"',
  '',
  'Pass the entire shell command as one argument. Timeout is 1–30 seconds.',
].join('\n');

class UsageError extends Error {}

function parseArguments(args) {
  const options = { list: false, root: false };
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (flag === '--help' || flag === '-h') return { help: true };
    if (flag === '--list') options.list = true;
    else if (flag === '--root') options.root = true;
    else if (flag === '--device') {
      const deviceId = args[++index];
      if (!DEVICE_ID.test(deviceId ?? '') || deviceId.startsWith('--') || options.deviceId) {
        throw new UsageError('Supply one phone ID after --device.');
      }
      options.deviceId = deviceId;
    } else if (flag === '--timeout') {
      const value = args[++index] ?? '';
      const seconds = Number(value);
      if (!/^\d+$/.test(value) || seconds < 1 || seconds > MAX_EXECUTION_SECONDS || options.timeoutMs) {
        throw new UsageError('Supply one timeout from 1 to 30 seconds.');
      }
      options.timeoutMs = seconds * 1000;
    } else if (flag === '--') {
      const command = args[index + 1];
      if (index + 2 !== args.length || !command?.trim()) {
        throw new UsageError('Pass a single nonempty shell command after --.');
      }
      options.command = command;
      break;
    } else {
      throw new UsageError('Unrecognized option. Use -- before the shell command.');
    }
  }
  if (options.list && (options.command || options.deviceId || options.root || options.timeoutMs)) {
    throw new UsageError('Use --list by itself.');
  }
  if (!options.list && !options.command) throw new UsageError('A shell command is required.');
  return options;
}

async function readEndpoint() {
  const candidates = [
    join(homedir(), '.aianywhere', 'phone-shell.json'),
    join(homedir(), '.aianywhere', 'antigravity', 'phone-shell.json'),
    join(homedir(), '.codex-anywhere', 'phone-shell.json'),
  ];
  let source;
  for (const endpointPath of candidates) {
    try {
      source = await readFile(endpointPath, 'utf8');
      break;
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw new Error('Could not read the Windows connector endpoint.');
    }
  }
  if (!source) throw new Error('Phone shell is unavailable. Check the Windows connector.');
  let endpoint;
  try {
    endpoint = JSON.parse(source.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('The Windows connector endpoint is invalid.');
  }
  if (endpoint?.version !== 1 || !Number.isInteger(endpoint.port) || endpoint.port < 1 || endpoint.port > 65535
      || typeof endpoint.token !== 'string' || !/^[A-Za-z0-9_-]{32,128}$/.test(endpoint.token)) {
    throw new Error('The Windows connector endpoint is invalid.');
  }
  return endpoint;
}

async function callConnector(endpoint, path, payload, timeoutMs) {
  const body = payload === undefined ? undefined : JSON.stringify(payload);
  const signal = AbortSignal.timeout(timeoutMs);
  let response;
  let result;
  try {
    response = await new Promise((resolve, reject) => {
      // Connect directly to the loopback listener without proxy or redirect handling.
      const req = request({
        hostname: '127.0.0.1',
        port: endpoint.port,
        path,
        method: body === undefined ? 'GET' : 'POST',
        agent: false,
        headers: {
          authorization: `Bearer ${endpoint.token}`,
          accept: 'application/json',
          ...(body === undefined ? {} : {
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(body),
          }),
        },
        signal,
      }, resolve);
      req.once('error', reject);
      req.end(body);
    });
    const chunks = [];
    let length = 0;
    for await (const chunk of response) {
      length += chunk.length;
      if (length > MAX_RESPONSE_BYTES) throw new Error('response too large');
      chunks.push(chunk);
    }
    result = JSON.parse(Buffer.concat(chunks, length).toString('utf8'));
  } catch (error) {
    if (error.code === 'ECONNREFUSED') throw new Error('Phone shell is unavailable. Check the Windows connector.');
    const failure = new Error(body === undefined ? 'Could not read the connected phones.' : RESULT_UNKNOWN);
    if (signal.aborted) failure.exitCode = 124;
    throw failure;
  }
  if (typeof result?.error === 'string' && /^[a-z][a-z0-9_]{0,95}$/.test(result.error)) {
    throw new Error(`Phone shell request failed (${result.error}).`);
  }
  if (response.statusCode !== 200 || !result || typeof result !== 'object') {
    throw new Error(body === undefined ? 'The Windows connector returned an invalid device list.'
      : RESULT_UNKNOWN);
  }
  return result;
}

async function main() {
  const { help, list, ...options } = parseArguments(process.argv.slice(2));
  if (help) {
    console.log(USAGE);
    return;
  }
  const endpoint = await readEndpoint();
  if (list) {
    const { devices } = await callConnector(endpoint, '/devices', undefined, 5_000);
    if (!Array.isArray(devices) || devices.some(device => !device || typeof device.deviceId !== 'string'
        || !DEVICE_ID.test(device.deviceId) || typeof device.label !== 'string')) {
      throw new Error('The Windows connector returned an invalid device list.');
    }
    if (devices.length === 0) console.log('No phones available.');
    for (const { deviceId, label } of devices) {
      console.log(`${deviceId}\t${label.replace(/[\p{Cc}\p{Cf}]/gu, ' ')}`);
    }
    return;
  }
  const deadline = (options.timeoutMs ?? MAX_EXECUTION_SECONDS * 1000) + APPROVAL_AND_TRANSPORT_MS;
  const result = await callConnector(endpoint, '/run', options, deadline);
  if (typeof result.output === 'string') process.stdout.write(result.output);
  if (result.truncated === true) console.error('Phone shell output was truncated.');
  if (result.status === 'completed' && Number.isInteger(result.exitCode)
      && result.exitCode >= 0 && result.exitCode <= 255) {
    process.exitCode = result.exitCode;
  } else if (['rejected', 'failed', 'cancelled'].includes(result.status)) {
    throw new Error(`Phone shell request ${result.status}.`);
  } else {
    throw new Error(RESULT_UNKNOWN);
  }
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  if (error instanceof UsageError) console.error(USAGE);
  process.exitCode = error.exitCode ?? (error instanceof UsageError ? 2 : 1);
}
