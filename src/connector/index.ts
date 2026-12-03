import { WebSocket } from 'ws';
import { BrowserSessionBroker } from '../browser-control/session-broker.js';
import { startBrowserEndpoint } from '../browser-control/local-endpoint.js';
import { AntigravityAcpServer, antigravitySessionStorePath } from './antigravity-acp.js';
import { CodexAppServer } from './codex-app-server.js';
import { CollaborationWorker } from './collaboration-worker.js';
import { CodexDesktopClient } from './codex-desktop.js';
import { readImageAttachment, saveImageAttachment, resolveNativeImageAttachment } from './attachments.js';
import { desktopSummary } from './desktop-controls.js';
import { DesktopNotifications, type DesktopTaskNotification } from './desktop-notifications.js';
import { FileUploadManager, UPLOAD_DIRECTORY } from './file-uploads.js';
import { loadConnectorConfig } from './config.js';
import { DownloadManager } from './file-downloads.js';
import { generatedImagesDirectory } from './generated-images.js';
import { readVisualization, visualizationsDirectory } from './visualizations.js';
import { acquireConnectorInstanceLock } from './instance-lock.js';
import { loadOrCreateConnectorDeviceIdentity } from './device-identity.js';
import { createRequestHandler } from './request-handler.js';
import { monitorConnectorSocket, scheduleReferencedRetry } from './reconnect.js';
import { AccountControls } from './account-controls.js';
import { DotBridge, loadDotBridge } from './dot-bridge.js';
import { DesktopRestarter } from './desktop-restart.js';
import { join } from 'node:path';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { ConnectorSecureChannels } from './secure-channels.js';
import { connectorSessionModelSettingsPath } from './session-model-settings.js';
import { ManagedSessions, connectorManagedSessionsPath } from './managed-sessions.js';
import { PhoneShell } from './phone-shell.js';
import { startPhoneShellEndpoint } from './phone-shell-endpoint.js';
import { createConnectorAuthProof } from '../shared/auth.js';
import { createDeviceAuthProof } from '../shared/device-auth.js';
import {
  requireCurrentProtocol,
} from '../shared/protocol-contract.js';
import {
  MAX_FRAME_BYTES, parseFrame, safeSend,
} from '../shared/protocol.js';

const {
  token,
  url,
  deviceId,
  deviceLabel,
  agent,
  collaborationAgent,
  claudeBin,
  mode,
  codexBin,
  antigravityBin,
  antigravityAppDataDir,
  stateDir,
  allowedRoots,
  collaborationRoots,
  networkAccess,
  allowFullAccess,
  defaultPermissionMode,
  collaborationPermissionMode,
  allowAnyFileDownload,
} = loadConnectorConfig();
let dot: DotBridge | undefined;
try { dot = loadDotBridge(); }
catch { console.error('Dot is disabled: check the Connector DOTS_BRIDGE settings.'); }
finally { delete process.env.DOTS_BRIDGE_API_KEY; }
const deviceIdentity = loadOrCreateConnectorDeviceIdentity(
  !process.env.BRIDGE_DEVICE_IDENTITY_FILE?.trim()
    && !process.env.BRIDGE_DEVICE_PRIVATE_KEY?.trim()
    && (process.env.BRIDGE_STATE_DIR?.trim() || agent === 'antigravity')
    ? { filePath: join(stateDir, `connector-${deviceId}-identity.json`) }
    : {},
);
// Agent and shell subprocesses have no use for the connector's signing credentials.
delete process.env.BRIDGE_CONNECTOR_TOKEN;
delete process.env.BRIDGE_DEVICE_PRIVATE_KEY;
const lockName = agent === 'antigravity' || collaborationAgent === 'claude-code'
  ? `AIAnywhereConnector-${process.env.USERNAME || 'current-user'}-${collaborationAgent}-${deviceId}`
  : undefined;
const instanceLock = await acquireConnectorInstanceLock(lockName);
if (!instanceLock) {
  console.log(`${agent === 'antigravity' ? 'AI Anywhere (Antigravity)' : 'AI Anywhere'} connector is already running.`);
  process.exit(0);
}
const connectorLock = instanceLock;
if (process.platform === 'win32') {
  // The Windows launcher is hidden. Publish only the locally derived public-key fingerprint.
  const path = join(stateDir, 'connector-fingerprint.txt');
  const temp = path + '.' + process.pid + '.tmp';
  try {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    writeFileSync(temp, deviceIdentity.id + '\n', { mode: 0o600, flag: 'wx' });
    renameSync(temp, path);
  } catch {
    console.error('Could not save the public connector fingerprint to ' + path);
  }
}
const antigravity = agent === 'antigravity'
  ? new AntigravityAcpServer({
    bin: antigravityBin,
    appDataDir: antigravityAppDataDir,
    allowedRoots,
    networkAccess,
    allowFullAccess,
    modelSettingsPath: connectorSessionModelSettingsPath(deviceId, process.env, stateDir),
    sessionStorePath: antigravitySessionStorePath(deviceId, stateDir),
  })
  : null;
const codexServer = antigravity
  ? null
  : new CodexAppServer({
    releaseRuntimeAfterTurn: mode === 'desktop',
    bin: codexBin,
    allowedRoots,
    networkAccess,
    allowFullAccess,
    modelSettingsPath: connectorSessionModelSettingsPath(deviceId, process.env, stateDir),
    ...(mode === 'desktop' ? { managedSessions: new ManagedSessions(connectorManagedSessionsPath(deviceId)) } : {}),
  });
const codex = antigravity || codexServer!;
const desktop = agent === 'codex' && mode === 'desktop' ? new CodexDesktopClient() : null;
// Desktop turn runtimes are released between turns. Device-code login needs an
// independent runtime so a chat refresh or completed turn cannot cancel OAuth.
const accountCodex = codexServer
  ? (mode === 'desktop' ? new CodexAppServer({ bin: codexBin, allowedRoots }) : codexServer)
  : null;
const accounts = accountCodex ? new AccountControls({
  async request(method, params) {
    await accountCodex.ensureStarted();
    return accountCodex.rpcRaw(method, params, 45_000);
  },
  onNotification(listener) {
    accountCodex.on('account-notification', listener);
    return () => { accountCodex.off('account-notification', listener); };
  },
}, {
  desktop: mode === 'desktop',
  restarter: new DesktopRestarter(),
  stateFile: join(stateDir, 'account-desktop-restart.json'),
  isBusy: () => codex.activeTurns.size > 0,
  onAccountChanged() {
    codex.modelCatalogCache = null;
    if (mode === 'desktop' && !codex.activeTurns.size) return codex.close();
  },
}) : undefined;
const downloads = new DownloadManager({
  allowedRoots: [...allowedRoots, generatedImagesDirectory(), visualizationsDirectory(), UPLOAD_DIRECTORY],
  allowAnyFileDownload,
});
// Opt in per environment; no MCP listener or configuration change on stable installs.
const browser = process.env.BRIDGE_BROWSER_ENDPOINT_FILE
  ? new BrowserSessionBroker(deviceId, (frame) => secureChannels.sendEvent(frame)) : undefined;
const browserEndpoint = browser
  ? await startBrowserEndpoint(browser, process.env.BRIDGE_BROWSER_ENDPOINT_FILE!) : undefined;
const phoneShell = (mode === 'desktop' || (process.platform === 'win32' && agent === 'antigravity')) ? new PhoneShell(
  ({ clientId, channelId }) => secureChannels.hasChannel(clientId, channelId),
  ({ clientId, channelId }, event, payload) => secureChannels.sendEvent({ type: 'event', event, clientId, payload }, channelId),
) : undefined;
const phoneShellEndpoint = phoneShell
  ? await startPhoneShellEndpoint(phoneShell, join(stateDir, 'phone-shell.json')).catch(() => {
    console.error('Could not start the local Android shell endpoint.');
    return undefined;
  }) : undefined;
const desktopNotifications = desktop ? new DesktopNotifications({
  allowed: threadId => codex.canOwnSession(threadId),
  current: ({ clientId, channelId }): boolean => secureChannels.hasChannel(clientId, channelId),
  async follow(threadId) {
    const { id: owner } = await desktop.userInput.owner(threadId, false, 2_000);
    const state = await desktop.userInput.state.read(threadId, owner, 5_000);
    return { owner, state };
  },
  send: ({ clientId, channelId }, payload: DesktopTaskNotification): void => {
    secureChannels.sendEvent({ type: 'event', event: 'task.notification', clientId, payload }, channelId);
  },
}) : null;
const handleRequest = createRequestHandler({
  accounts,
  dot,
  onSessionStatuses: snapshot => secureChannels.broadcastEvent({ type: 'event', event: 'sessions.status', payload: snapshot }),
  watchDesktopNotifications: desktopNotifications?.watch.bind(desktopNotifications),
  browser,
  phoneShell: phoneShellEndpoint ? phoneShell : undefined,
  codex: codex as any,
  desktop,
  fileUploads: new FileUploadManager(),
  attachments: {
    save: saveImageAttachment,
    nativeInput: resolveNativeImageAttachment,
    read: (payload) => readImageAttachment(payload),
  },
  visualizations: { read: readVisualization },
  downloads,
  deviceId,
  deviceLabel,
  agent,
  allowedRoots,
  agentStatus: antigravity ? () => antigravity.getStatusInfo() : undefined,
  mode,
  networkAccess,
  allowFullAccess,
  defaultPermissionMode,
  collaborationPermissionMode: collaborationAgent === 'claude-code' ? undefined : collaborationPermissionMode,
});
const secureChannels = new ConnectorSecureChannels({
  identity: deviceIdentity,
  deviceId,
  send: (frame) => safeSend(socket, frame),
  handleRequest,
});

let socket: WebSocket | undefined;
let reconnectAttempt = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let stopped = false;
let collaboration: CollaborationWorker | undefined;
let collaborationRun: Promise<void> | undefined;
codex.on('turn-event', (message) => {
  const frame = { type: 'event', ...message };
  secureChannels.sendEvent(frame);
});
// Project only operational state; raw Desktop snapshots can contain private context.
const desktopUpdates = new Map<string, NodeJS.Timeout>();
const desktopSummaries = new Map<string, ReturnType<typeof desktopSummary>>();
const desktopPending = new Map<string, { state: Record<string, any>; owner: string }>();
desktop?.userInput.state.on('notification-state', (threadId: string, state: Record<string, any>, owner: string) => {
  desktopNotifications?.observe(threadId, state, owner);
});
desktop?.userInput.state.on('changed', (threadId: string, state: Record<string, any>, owner: string) => {
  desktopPending.set(threadId, { state, owner });
  if (desktopUpdates.has(threadId)) return;
  const timer = setTimeout(() => {
    desktopUpdates.delete(threadId);
    const latest = desktopPending.get(threadId);
    desktopPending.delete(threadId);
    if (!latest) return;
    const summary = desktopSummary(latest.state, latest.owner);
    if (JSON.stringify(summary) === JSON.stringify(desktopSummaries.get(threadId))) return;
    desktopSummaries.set(threadId, summary);
    secureChannels.broadcastEvent({ type: 'event', event: 'desktop.state', payload: summary });
  }, 100);
  timer.unref(); desktopUpdates.set(threadId, timer);
});
desktop?.userInput.state.on('invalidated', (threadId: string) => {
  desktopNotifications?.invalidate(threadId);
  clearTimeout(desktopUpdates.get(threadId)); desktopUpdates.delete(threadId);
  desktopSummaries.delete(threadId);
  desktopPending.delete(threadId);
  secureChannels.broadcastEvent({ type: 'event', event: 'desktop.state', payload: { threadId, status: 'unknown', canStop: false, turnId: null } });
});

function connect() {
  if (stopped) return;
  const current = new WebSocket(url, {
    maxPayload: MAX_FRAME_BYTES, perMessageDeflate: false, handshakeTimeout: 15_000,
  });
  socket = current;
  monitorConnectorSocket(current, {
    onTimeout: () => console.log('Connector relay connection became stale; reconnecting.'),
  });
  current.on('message', async (data) => {
    if (socket !== current || stopped) return;
    let message;
    try { message = parseFrame(data); } catch { return; }
    if (message.type === 'auth.challenge') {
      try {
        const protocol = requireCurrentProtocol(message.protocol);
        const proof = createConnectorAuthProof(token, String(message.challenge || ''), deviceId);
        const device = createDeviceAuthProof(deviceIdentity, {
          challenge: String(message.challenge || ''),
          role: 'connector',
          routeDeviceId: deviceId,
          authProof: proof,
        }, deviceLabel);
        safeSend(current, {
          type: 'auth.connector', role: 'connector', proof, deviceId, device, protocol,
        });
      } catch {
        current.close(4003, 'invalid authentication challenge');
      }
      return;
    }
    if (message.type === 'auth.pairing') {
      console.log('Connector approval required. Compare this SHA-256 fingerprint in AI Anywhere: ' + deviceIdentity.id);
      return;
    }
    if (message.type === 'auth.ok') {
      reconnectAttempt = 0;
      if (message.collaboration === true && collaborationRoots.length && !collaboration) {
        const worker = new CollaborationWorker({
          allowedRoots, collaborationRoots,
          runtimeName: collaborationAgent,
          antigravityBin,
          collaborationPermissionMode: collaborationAgent === 'claude-code' ? undefined : collaborationPermissionMode,
          publicationWrite: collaborationPermissionMode !== 'ask',
          claudeBin: collaborationAgent === 'claude-code' ? claudeBin : undefined,
          isBusy: () => codex.activeTurns.size > 0,
          send: frame => safeSend(current, frame),
          createRuntime: (cwd, permissionMode, webSearch, readOnly, publication) => agent === 'antigravity'
            ? new AntigravityAcpServer({
              bin: antigravityBin, appDataDir: antigravityAppDataDir, runtimeCwd: cwd,
              allowedRoots: [cwd], sandbox: permissionMode !== 'full', allowFullAccess: permissionMode === 'full',
              skipPermissions: permissionMode === 'full', webSearch,
            })
            : new CodexAppServer({ bin: codexBin, runtimeCwd: cwd, allowedRoots: [cwd], webSearch, readOnly, publication, allowFullAccess: permissionMode === 'full' }),
        });
        collaboration = worker;
        // Finish releasing a disconnected worker before polling with its replacement.
        collaborationRun = Promise.resolve(collaborationRun).then(() => worker.run()).catch(() => {
          if (!stopped && current.readyState === WebSocket.OPEN) current.close(1011, 'collaboration relay unavailable');
        });
      }
      return;
    }
    if (message.type === 'relay.response') { collaboration?.accept(message); return; }
    if (await secureChannels.handle(message)) return;
  });
  current.on('close', (code, reason) => {
    if (socket !== current) return;
    collaboration?.close();
    collaboration = undefined;
    if (code === 4409) console.error(`Connector route rejected (${deviceId}): ${reason.toString()}. Use a unique device ID and approve its registration.`);
    socket = undefined;
    scheduleReconnect();
  });
  current.on('error', () => { current.terminate(); });
}

function scheduleReconnect() {
  if (stopped || reconnectTimer) return;
  browser?.clear();
  phoneShell?.clear();
  desktopNotifications?.clear();
  secureChannels.clear();
  const delay = Math.min(30_000, 1_000 * (2 ** reconnectAttempt)) + Math.floor(Math.random() * 500);
  reconnectAttempt += 1;
  reconnectTimer = scheduleReferencedRetry(() => {
    reconnectTimer = undefined;
    connect();
  }, delay);
}

async function shutdown() {
  stopped = true;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  collaboration?.close();
  await collaborationRun;
  await browserEndpoint?.close();
  await phoneShellEndpoint?.close();
  desktopNotifications?.clear();
  secureChannels.clear();
  socket?.close(1000, 'connector shutdown');
  desktop?.close();
  accounts?.close();
  if (accountCodex && accountCodex !== codex) await accountCodex.close();
  await downloads.closeAll();
  await codex.close();
  await connectorLock.close();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
console.log(`Connecting ${deviceLabel} (${deviceId}, ${agent}/${mode}) to ${new URL(url).origin}`);
connect();
