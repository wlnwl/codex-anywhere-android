import { pairBotArk, refreshBotArk, type BotArkPairing } from './botark-pairing.js';
import { botArkMode, botArkNodes, botArkTurnTimeout, requestedBotArkNode } from './botark-native.js';
import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { LRUCache } from 'lru-cache';
import sirv from 'sirv';
import { WebSocket, WebSocketServer } from 'ws';
import { createConnectorAuthProof, normalizeAuthDeviceId } from '../shared/auth.js';
import { verifyDeviceAuthProof, type DeviceAuthProof } from '../shared/device-auth.js';
import { browserLinkContext } from '../shared/browser-link.js';
import {
  BROWSER_PAIRING_ID_PATTERN,
  DEVICE_KEY_AUTH_CONTEXT,
  createBrowserPairingProof,
} from '../shared/pairing-auth.js';
import {
  createProtocolOffer,
  requireCurrentProtocol,
  type CurrentProtocol,
} from '../shared/protocol-contract.js';
import { DeviceRegistry } from './device-registry.js';
import { TeamAccounts, type TeamSession } from './team-accounts.js';
import { CollaborationBoard } from './collaboration-board.js';
import { AgentChannels } from './agent-channels.js';
import { agentProviders, isBotArkProvider } from '../shared/agent-providers.js';
import type { DirectChannel } from '../shared/direct-chat.js';
import { DirectChats } from './direct-chats.js';
import { ApiTaskRunner } from './api-task-runner.js';
import { CollabFiles } from './collaboration-files.js';
import { ACTIVITY_INTERVAL_MS, DeviceActivity, deviceActivityPath } from './device-activity.js';
import { currentWebSocketSource, handleHttpRequest, normalizeUiLanguage } from './http.js';
import {
  MAX_FRAME_BYTES,
  createId,
  parseFrame,
  publicError,
  safeSend,
  secretMatches,
} from '../shared/protocol.js';

const moduleDir = resolve(fileURLToPath(new URL('.', import.meta.url)));
const defaultPublicDir = resolve(moduleDir, '../../dist');
const AUTH_FAILURE_LIMIT = 8;
const AUTH_FAILURE_WINDOW_MS = 5 * 60_000;
const AUTH_LOCK_MS = 15 * 60_000;
const AUTH_MAX_TRACKED_ADDRESSES = 4_096;
const AUTH_SESSION_MAX_AGE_MS = 60 * 60_000;

type JsonObject = Record<string, any>;
type AliveWebSocket = WebSocket & { isAlive?: boolean };
type AuthenticatedDevice = Pick<DeviceAuthProof, 'id' | 'publicKey'>;
type ReportedWorkspace = { projectId: string; workspace: string; head?: string; blocker?: string };
type WorkerSettings = {
  runtime: string; collaborationPermissionMode?: string; webSearch: boolean;
  publicationRead: boolean; publicationWrite: boolean; baselines: ReportedWorkspace[];
};
type SocketMeta =
  | { role: 'client'; id: string; device: AuthenticatedDevice; account: TeamSession | null; provisionalLabel?: string }
  | { role: 'connector'; deviceId: string; device: AuthenticatedDevice };
type BridgeServerOptions = {
  extensionOrigins?: string[];
  connectorToken?: unknown;
  publicDir?: string;
  uiLanguage?: unknown;
  trustProxy?: boolean;
  authFailureLimit?: number;
  authFailureWindowMs?: number;
  authLockMs?: number;
  authMaxEntries?: number;
  sessionMaxAgeMs?: number;
  heartbeatIntervalMs?: number;
  clock?: () => number;
  deviceRegistryPath?: string | null;
  deviceRegistry?: DeviceRegistry;
  requireAccount?: boolean;
  agentChannels?: AgentChannels;
};

type AuthLimiterOptions = {
  limit?: number;
  windowMs?: number;
  lockMs?: number;
  maxEntries?: number;
  clock?: () => number;
};
type AuthEntry = { failures: number; windowStartedAt: number; lockedUntil: number };

export function createBridgeServer(options: BridgeServerOptions = {}) {
  const extensionOrigins = options.extensionOrigins ?? (process.env.BRIDGE_EXTENSION_ORIGINS || '').split(',').map((value) => value.trim()).filter(Boolean);
  if (extensionOrigins.some((origin) => !/^chrome-extension:\/\/[a-p]{32}$/.test(origin))) throw new Error('invalid_extension_origin_allowlist');
  const connectorToken = String(options.connectorToken || process.env.BRIDGE_CONNECTOR_TOKEN || '');
  if (connectorToken.length < 32) throw new Error('BRIDGE_CONNECTOR_TOKEN must contain at least 32 characters');
  const publicDir = resolve(options.publicDir || defaultPublicDir);
  const staticHandler = sirv(publicDir, {
    dev: !existsSync(publicDir),
    etag: true,
    gzip: true,
    brotli: true,
    single: true,
    setHeaders(response, pathname) {
      const cacheableAsset = /\.[^/]+$/.test(pathname)
        && !pathname.endsWith('.html');
      response.setHeader('cache-control', cacheableAsset ? 'public, max-age=3600' : 'no-store');
    },
  });
  const uiLanguage = normalizeUiLanguage(options.uiLanguage ?? process.env.CODEX_UI_LANGUAGE);
  const configuredRegistryPath = options.deviceRegistryPath !== undefined
    ? options.deviceRegistryPath
    : process.env.BRIDGE_DEVICE_REGISTRY_FILE || (
      options.connectorToken ? null : resolve('data/devices.json')
    );
  const deviceRegistry = options.deviceRegistry || new DeviceRegistry(configuredRegistryPath);
  const registryPath = deviceRegistry.filePath;
  const accounts = (options.requireAccount ?? (process.env.BRIDGE_REQUIRE_ACCOUNT === '1'))
    ? new TeamAccounts(registryPath ? registryPath + '.team.json' : null) : null;
  const sharedFiles = new CollabFiles(registryPath ? registryPath + '.collab-files.json' : null);
  const board: CollaborationBoard = new CollaborationBoard(registryPath ? registryPath + '.collab.json' : null,
    (projectId, ids) => sharedFiles.resolve(projectId, ids), { agents: agentCatalog, identityForRoute: approvedIdentityForRoute });
  const channels = accounts ? options.agentChannels ?? new AgentChannels(registryPath ? registryPath + '.agents.json' : null) : null;
  const testingChannels = new Set<string>();
  const directChats: DirectChats | null = channels ? new DirectChats(registryPath ? registryPath + '.direct' : null,
    (id, text, requestId, signal) => channels.runDirect(id, text, requestId, signal), notifyDirect, () => apiWorkers?.wake()) : null;
  const apiWorkers: ApiTaskRunner | null = channels ? new ApiTaskRunner(board, channels, notifyCollaborators,
    id => testingChannels.has(id) || directChats?.busy(id) === true) : null;
  const botArkPairings = new WeakMap<AliveWebSocket, BotArkPairing>();
  const deviceActivity = new DeviceActivity(deviceActivityPath(deviceRegistry.filePath), () => deviceRegistry.listApproved(), options.clock);
  let activityTimer: ReturnType<typeof setInterval> | undefined;
  const connectors = new Map<string, AliveWebSocket>();
  const workerSettings = new WeakMap<AliveWebSocket, WorkerSettings>();
  const clients = new Map<string, AliveWebSocket>();
  const socketMeta = new WeakMap<AliveWebSocket, SocketMeta>();
  const activeClaim = new WeakMap<AliveWebSocket, string>();
  function agentCatalog(projectId?: string) {
    const native = deviceRegistry.listApproved().flatMap(device => {
      if (device.role !== 'connector' || !device.routeDeviceId) return [];
      const id = device.routeDeviceId;
      const socket = connectors.get(id);
      const settings = socket && workerSettings.get(socket);
      const report = projectId && settings?.baselines.find(row => row.projectId === projectId);
      const baseline = report && board.publicationWorkspaces(id, device.id).some(row => row.projectId === projectId && row.workspace === report.workspace) ? report : undefined;
      const name = device.label || id;
      const aliases = new Set(settings ? [settings.runtime] : []);
      if (settings?.runtime === 'antigravity') aliases.add('agy');
      if (name.includes(' · ')) aliases.add(name.split(' · ')[0]);
      return [{ id, name, aliases: [...aliases], runtime: settings?.runtime ?? '', webSearch: settings?.webSearch === true,
        online: !!socket, publicationRead: settings?.publicationRead === true, publicationWrite: settings?.publicationWrite === true,
        ...(baseline?.head && { publicationBaseline: baseline.head }), ...(baseline?.blocker && { publicationBlocker: baseline.blocker }),
        ...(settings?.collaborationPermissionMode ? { collaborationPermissionMode: settings.collaborationPermissionMode } : {}) }];
    });
    const nodeNames = botArkNodes();
    const channelLabels = (channels?.list() ?? []).map(channel => {
      const node = channel.botArkNode ?? (channel.botArkMode === 'cloud' ? 'cloud' : undefined);
      const label = node && nodeNames[node] ? channel.name + ' · ' + nodeNames[node] : channel.name;
      return { channel, label };
    });
    const remote = channelLabels.filter(({ channel }) => channel.enabled).map(({ channel: c, label }) => {
      const roomName = channelLabels.some(other => other.channel.id !== c.id && other.label === label)
        ? label + ' · ' + c.id.replace(/^api:/, '').slice(0, 8) : label;
      return { id: c.id, name: c.name, roomName, runtime: c.provider, webSearch: c.webSearch === true,
        online: true, publicationRead: true, publicationWrite: false,
        aliases: [...new Set([...agentProviders[c.provider].aliases, label, roomName])], ...(c.botArkNode && { botArkNode: c.botArkNode }) };
    });
    return [...native, ...remote];
  }
  function approvedIdentityForRoute(route: string) {
    if (route.startsWith('api:')) {
      const channel = channels?.get(route);
      return channel?.botArkMode && (!channel.enabled || channel.botArkMode !== botArkMode()) ? undefined : channel?.id;
    }
    return deviceRegistry.listApproved().find(entry => entry.role === 'connector' && entry.routeDeviceId === route)?.id;
  }
  function directChannels(): DirectChannel[] {
    const names = botArkNodes();
    return (channels?.list() ?? []).flatMap(channel => {
      if (!channel.enabled || !isBotArkProvider(channel.provider) || channel.botArkMode !== botArkMode() ||
          !board.publicationWorkspaces(channel.id, channel.id).length) return [];
      const node = channel.botArkNode ?? (channel.botArkMode === 'cloud' ? 'cloud' : undefined);
      if (node && !names[node]) return [];
      return [{ id: channel.id, name: channel.name, provider: channel.provider, botArkMode: channel.botArkMode,
        ...(node && { botArkNode: node, nodeName: names[node] }) }];
    });
  }
  function channelBusy(id: string) {
    return testingChannels.has(id) || directChats?.busy(id) === true || apiWorkers?.busy(id) === true;
  }
  function notifyDirect(accountId: string, channelId: string) {
    if (!directChannels().some(c => c.id === channelId)) return;
    for (const socket of clients.values()) {
      const meta = socketMeta.get(socket);
      if (meta?.role === 'client' && meta.account?.accountId === accountId && clientAuthorized(socket)) {
        safeSend(socket, { type: 'direct.changed', channelId });
      }
    }
  }
  function clientAuthorized(socket: AliveWebSocket) {
    const meta = socketMeta.get(socket);
    return meta?.role === 'client' && !meta.provisionalLabel && deviceRegistry.isApproved('client', meta.device)
      && (!accounts || (meta.account !== null && accounts.isCurrent(meta.account)));
  }
  function connectorApproved(socket: AliveWebSocket) {
    const meta = socketMeta.get(socket);
    return meta?.role === 'connector' && deviceRegistry.isApproved('connector', meta.device);
  }
  function publishPresence() {
    broadcastPresence(clients, connectors, deviceRegistry, clientAuthorized);
  }
  function closeInvalidClients() {
    for (const client of clients.values()) {
      const meta = socketMeta.get(client);
      if (meta?.role !== 'client') continue;
      if (!deviceRegistry.isApproved('client', meta.device)) client.close(4403, 'device approval revoked');
      else if (accounts && meta.account && !accounts.isCurrent(meta.account)) client.close(4005, 'account session expired');
    }
  }
  function notifyCollaborators() {
    for (const client of clients.values()) {
      if (clientAuthorized(client)) safeSend(client, { type: 'collab.changed' });
    }
  }
  const trustProxy = options.trustProxy ?? process.env.BRIDGE_TRUST_PROXY === '1';
  const sessionMaxAgeMs = positiveInteger(
    options.sessionMaxAgeMs ?? Number(process.env.BRIDGE_SESSION_MAX_AGE_MS),
    AUTH_SESSION_MAX_AGE_MS,
  );
  const heartbeatIntervalMs = positiveInteger(options.heartbeatIntervalMs, 30_000);
  const authLimiter = new AuthFailureLimiter({
    limit: options.authFailureLimit,
    windowMs: options.authFailureWindowMs,
    lockMs: options.authLockMs,
    maxEntries: options.authMaxEntries,
    clock: options.clock,
  });
  // Device authentication must not reset a password failure counter on reconnect.
  const passwordLimiter = new AuthFailureLimiter({ limit: options.authFailureLimit, clock: options.clock });
  const passwordChecks = new Set<string>();

  async function checkCredentials<T>(deviceId: string, address: string, verify: () => Promise<T>) {
    if (passwordLimiter.isBlocked(address) || passwordLimiter.isBlocked(deviceId)) throw new Error('team_auth_rate_limited');
    if (passwordChecks.has(deviceId) || passwordChecks.size >= 4) throw new Error('team_auth_busy');
    passwordChecks.add(deviceId);
    try {
      const result = await verify();
      passwordLimiter.recordSuccess(deviceId);
      return result;
    } catch (error) {
      if (error instanceof Error && error.message === 'invalid_credentials') {
        passwordLimiter.recordFailure(address);
        passwordLimiter.recordFailure(deviceId);
      }
      throw error;
    } finally {
      passwordChecks.delete(deviceId);
    }
  }

  async function teamRequest(meta: Extract<SocketMeta, { role: 'client' }>, action: string, payload: JsonObject, address: string) {
    if (!accounts) throw new Error('unsupported_relay_action');
    const id = meta.device.id;
    if (meta.provisionalLabel) {
      if (action !== 'team.login') throw new Error(action === 'team.bootstrap' ? 'account_forbidden' : 'account_login_required');
      const label = meta.provisionalLabel;
      await checkCredentials(id, address, async () => {
        if (!accounts.configured) throw new Error('invalid_credentials');
        const session = await accounts.login(payload.username, payload.password, id, label);
        try { deviceRegistry.approveAccountClient(meta.device, label); }
        catch (error) { accounts.logout(session); throw error; }
      });
      return { ok: true };
    }
    if (action === 'team.bootstrap' || action === 'team.login') {
      if (meta.account && accounts.isCurrent(meta.account)) throw new Error('account_already_signed_in');
      const device = deviceRegistry.listApproved().find(item => item.id === id && item.role === 'client');
      if (!device || (action === 'team.bootstrap' && (device.linkedFrom || device.accountEnrolled))) throw new Error('account_forbidden');
      const session = await checkCredentials(id, address, () => action === 'team.bootstrap'
        ? accounts.bootstrap(payload.username, payload.password, id, device.label)
        : accounts.login(payload.username, payload.password, id, device.label));
      if (!deviceRegistry.isApproved('client', meta.device)) {
        accounts.logout(session);
        throw new Error('device_not_approved');
      }
      return { ok: true };
    }
    const actor = meta.account;
    if (!actor || !accounts.isCurrent(actor)) throw new Error('account_login_required');
    switch (action) {
      case 'team.overview': return accounts.overview(actor);
      case 'team.logout': accounts.logout(actor); break;
      case 'team.createMember':
        await checkCredentials(id, address, () => accounts.createMember(actor, payload.username, payload.password));
        break;
      case 'team.setEnabled': accounts.setEnabled(actor, payload.accountId, payload.enabled); break;
      case 'team.changePassword':
        await checkCredentials(id, address, () => accounts.changePassword(actor, payload.currentPassword, payload.newPassword));
        break;
      case 'team.revokeDevice':
        accounts.revokeDevice(actor, payload.deviceId);
        deviceRegistry.remove('client', payload.deviceId);
        break;
      default: throw new Error('unsupported_relay_action');
    }
    return { ok: true };
  }

  const httpServer = createServer((request, response) => {
    handleHttpRequest({
      request, response, trustProxy, uiLanguage, staticHandler, extensionOrigins,
    });
  });
  const webSocketServer = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_FRAME_BYTES,
    perMessageDeflate: false,
  });

  httpServer.on('upgrade', (request, socket, head) => {
    let url;
    try {
      url = new URL(request.url || '/', 'http://localhost');
    } catch {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    if (request.method !== 'GET' || url.pathname !== '/ws' || !originAllowed(request, extensionOrigins)) {
      if (url.pathname === '/ws') socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    webSocketServer.handleUpgrade(request, socket, head, (webSocket) => {
      webSocketServer.emit('connection', webSocket, request);
    });
  });

  webSocketServer.on('connection', (rawSocket, request) => {
    const socket = rawSocket as AliveWebSocket;
    const clientAddress = getClientAddress(request, trustProxy);
    if (authLimiter.isBlocked(clientAddress)) {
      socket.close(4429, 'authentication temporarily locked');
      return;
    }
    const authTimer = setTimeout(() => socket.close(4001, 'authentication timeout'), 10_000);
    let sessionTimer: NodeJS.Timeout | undefined;
    authTimer.unref?.();
    const authChallenge = randomBytes(32).toString('hex');
    socket.isAlive = true;
    socket.on('pong', () => { socket.isAlive = true; deviceActivity.seen(socket); });

    socket.on('message', async (data) => {
      try {
        const message = parseFrame(data);
        const meta = socketMeta.get(socket);
        if (!meta) {
          if (authLimiter.isBlocked(clientAddress)) {
            socket.close(4429, 'authentication temporarily locked');
            return;
          }
          const authenticated = authenticateSocket({
            socket, message, connectorToken, authChallenge,
            connectors, clients, socketMeta, authTimer,
            authLimiter, clientAddress, deviceRegistry, accounts,
            extensionOrigin: extensionOrigins.includes(String(request.headers.origin)) ? String(request.headers.origin) : '',
          });
          if (authenticated) {
            const identity = socketMeta.get(socket)!;
            const provisional = identity.role === 'client' && !!identity.provisionalLabel;
            sessionTimer = setTimeout(() => socket.close(4005, 'authentication expired'),
              provisional ? Math.min(sessionMaxAgeMs, AUTH_FAILURE_WINDOW_MS) : sessionMaxAgeMs);
            sessionTimer.unref?.();
            if (!provisional) {
              deviceActivity.connected(socket, identity.role, identity.device.id);
              publishPresence();
            }
          }
          return;
        }
        deviceActivity.seen(socket);
        if (message.type === 'relay.request') {
          const requestId = String(message.requestId || '').slice(0, 128);
          try {
            const { action } = message;
            if (!(meta.role === 'client' && meta.provisionalLabel) && !deviceRegistry.isApproved(meta.role, meta.device)) {
              throw new Error('device_not_approved');
            }
            const payload = message.payload ?? {};
            let data: unknown;
            let changed = false;
            if (meta.role === 'connector') {
              if (connectors.get(meta.deviceId) !== socket) throw new Error('connector_replaced');
              if (action === 'collab.claim') {
                const mode = ['ask','auto','full'].includes(payload.collaborationPermissionMode) ? payload.collaborationPermissionMode : undefined;
                const previous = workerSettings.get(socket);
                const publicationRead = payload.publicationRead === true && ['codex', 'antigravity', 'claude-code'].includes(payload.runtimeName);
                const publicationWrite = publicationRead && payload.publicationWrite === true && payload.worktrees === true;
                const workspaces = publicationRead ? board.publicationWorkspaces(meta.deviceId, meta.device.id) : [];
                if (['codex', 'antigravity', 'claude-code'].includes(payload.runtimeName)) {
                  const reported: unknown[] = Array.isArray(payload.publicationBaselines) ? payload.publicationBaselines : [];
                  const registrations = new Map(workspaces.map(item => [item.projectId, item.workspace]));
                  const baselines: ReportedWorkspace[] = [];
                  for (const item of reported) {
                    if (!item || typeof item !== 'object') continue;
                    const { projectId, workspace, head, blocker } = item as ReportedWorkspace;
                    if (typeof workspace !== 'string' || registrations.get(projectId) !== workspace) continue;
                    if (typeof head === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head)) baselines.push({ projectId, workspace, head });
                    else if (blocker === 'git_baseline_missing' || blocker === 'workspace_unavailable') baselines.push({ projectId, workspace, blocker });
                  }
                  const settings = { runtime: payload.runtimeName, collaborationPermissionMode: mode, webSearch: payload.webSearch === true,
                    publicationRead, publicationWrite, baselines };
                  if (!isDeepStrictEqual(previous, settings)) { workerSettings.set(socket, settings); changed = true; }
                }
                const result = board.claim(meta.deviceId, meta.device.id, payload.worktrees === true, {
                  taskReview: payload.runtimeName === 'antigravity' && payload.taskReview === true,
                  largePatches: payload.largePatches === true, resumeWorktree: payload.resumeWorktree === true,
                  conflictResolution: payload.conflictResolution === true, webSearch: payload.webSearch === true, publicationRead, publicationWrite,
                });
                if (result.assignment) activeClaim.set(socket, result.assignment.claimId);
                if (result.assignment || result.changed) changed = true;
                data = { assignment: result.assignment, ...(publicationRead && { publicationWorkspaces: workspaces }) };
              } else if (action === 'collab.worktreeReady') {
                if (!activeClaim.has(socket) || activeClaim.get(socket) !== payload.claimId) throw new Error('collab_claim_mismatch');
                changed = board.recordWorktree(meta.deviceId, meta.device.id, payload);
                data = { ok: true };
              } else if (action === 'collab.pollApproval') {
                if (!activeClaim.has(socket) || activeClaim.get(socket) !== payload.claimId) throw new Error('collab_claim_mismatch');
                const result = board.pollApproval(meta.deviceId, meta.device.id, payload);
                data = { decision: result.decision };
                changed = result.changed;
              } else if (action === 'collab.finish') {
                data = board.finish(meta.deviceId, meta.device.id, payload);
                if (activeClaim.get(socket) === payload.claimId) activeClaim.delete(socket);
                changed = true;
              } else throw new Error('unsupported_relay_action');
            } else if (typeof action === 'string' && action.startsWith('team.')) {
              data = await teamRequest(meta, action, payload, clientAddress);
            } else if (!clientAuthorized(socket)) {
              throw new Error('account_login_required');
            } else if (action === 'direct.channels' || action === 'direct.history' || action === 'direct.send') {
              if (!directChats || !meta.account) throw new Error('account_login_required');
              const visible = directChannels();
              const actor = meta.account.accountId;
              if (action === 'direct.channels') data = { accountId: actor, channels: visible };
              else {
                const channel = visible.find(c => c.id === payload.channelId);
                if (!channel) throw new Error('direct_channel_unavailable');
                data = action === 'direct.history' ? directChats.history(actor, channel.id, payload.before) :
                  { turn: directChats.send(actor, channel.id, payload.clientMessageId, payload.text,
                    channelBusy(channel.id), botArkTurnTimeout(channel, 8 * 60_000)) };
              }
            } else if (action === 'device.rename') {
              if (accounts && meta.account?.role !== 'owner') throw new Error('account_forbidden');
              data = deviceRegistry.renameConnector(String(payload.deviceId || ''), payload.label);
            } else if (action === 'connector.pending' || action === 'connector.approve') {
              if (meta.account?.role !== 'owner') throw new Error('account_forbidden');
              if (action === 'connector.pending') {
                data = { pending: deviceRegistry.list().pending.filter(row => row.role === 'connector')
                  .map(({ requestId, id, routeDeviceId, label, requestedAt }) => ({ requestId, id, routeDeviceId, label, requestedAt })) };
              } else {
                const approved = deviceRegistry.approve(payload.requestId, 'connector');
                if (!approved) throw new Error('connector_request_not_found');
                data = { id: approved.id, routeDeviceId: approved.routeDeviceId, label: approved.label };
                changed = true;
              }
            } else if (action === 'collab.list') {
              data = { ...board.list(), viewerId: meta.account?.accountId ?? meta.device.id, agentCatalog: agentCatalog(), botArkMode: botArkMode(), botArkNodes: botArkNodes(), ...(channels ? { channels: channels.list(), canManageChannels: meta.account?.role === 'owner' } : {}) };
            } else if (typeof action === 'string' && action.startsWith('agent.')) {
              if (!channels || meta.account?.role !== 'owner') throw new Error('account_forbidden');
              const id = String(payload.id || '');
              if (channelBusy(id)) throw new Error('agent_channel_busy');
              if (action === 'agent.botark.pair') {
                if (botArkMode() === 'cloud') throw new Error('botark_cloud_pairing_unavailable');
                const pairing = await pairBotArk(payload.token, payload.fp);
                channels.saveDesktop(pairing);
                botArkPairings.set(socket, pairing);
                data = { bots: pairing.bots };
              } else if (action === 'agent.botark.refresh') {
                if (payload.node !== undefined || botArkMode() === 'cloud') {
                  data = await channels.nativeAssistants(requestedBotArkNode(payload.node));
                } else {
                  const pairing = channels.pairedDesktop();
                  if (!pairing) throw new Error('botark_pairing_required');
                  data = { bots: await refreshBotArk(pairing) };
                  botArkPairings.set(socket, pairing);
                }
              } else if (action === 'agent.botark.import') {
                const source = payload.node !== undefined || botArkMode() === 'cloud' ? requestedBotArkNode(payload.node) : botArkPairings.get(socket);
                if (!source || (typeof source !== 'string' && source.expires < Date.now())) throw new Error('botark_pairing_expired');
                const directory = typeof source === 'string' ? await channels.nativeAssistants(source) : { ready: true, bots: source.bots };
                if (!directory.ready) throw new Error('botark_cloud_not_ready');
                const bot = directory.bots.find(b => b.id === payload.botId && b.accountId === payload.accountId &&
                  (typeof source !== 'string' || b.platform === payload.platform));
                if (!bot) throw new Error('botark_unknown_bot');
                if (typeof source === 'string' && bot.status !== 'online') {
                  throw new Error(bot.status === 'busy' ? 'botark_native_busy' : 'botark_native_login_required');
                }
                data = { channel: channels.importBotArk(source, bot, channelBusy) };
                changed = true;
              } else if (action === 'agent.save') {
                data = { channel: channels.save(payload) };
                changed = true;
              } else if (action === 'agent.remove') {
                if (board.list().projects.some(p => p.members.some(m => m.deviceId === id)
                  || p.tasks.some(t => t.targetDeviceId === id && (t.status === 'queued' || t.status === 'running')))) {
                  throw new Error('agent_channel_in_use');
                }
                channels.remove(id);
                data = { ok: true };
                changed = true;
              } else if (action === 'agent.test') {
                if (testingChannels.size >= 4) throw new Error('agent_channel_busy');
                testingChannels.add(id);
                try { data = await channels.test(id, AbortSignal.timeout(45_000)); }
                finally { testingChannels.delete(id); apiWorkers?.wake(); }
              } else throw new Error('unsupported_relay_action');
            } else if (action === 'collab.taskPatch') {
              data = board.taskPatch(payload.projectId, payload.taskId);
            } else if (['collab.room.send', 'collab.publishTask', 'collab.confirmPublication', 'collab.replanPublication', 'collab.revisePublication'].includes(action)) {
              const author = meta.account ? { id: meta.account.accountId, name: meta.account.username } :
                { id: meta.device.id, name: deviceRegistry.listApproved().find(device => device.role === 'client' && device.id === meta.device.id)?.label || 'Web browser' };
              data = action === 'collab.room.send' ? board.sendRoomMessage(payload, author, agentCatalog(), approvedIdentityForRoute)
                : board.publication(action, payload, author);
              changed = true;
            } else if (action === 'collab.deleteProject') {
              const projectId = board.deleteProject(payload.projectId);
              // Once the board is committed, a failed file cleanup is safe to retry.
              try { sharedFiles.removeProject(projectId); }
              finally { notifyCollaborators(); }
              data = { ok: true };
            } else if (['collab.files.list', 'collab.files.add', 'collab.files.remove'].includes(action)) {
              if (!board.projectExists(payload.projectId)) throw new Error('collab_project_not_found');
              if (action === 'collab.files.remove' && board.fileInUse(payload.projectId, payload.fileId)) throw new Error('collab_file_in_use');
              data = sharedFiles.handle(action, payload);
              changed = action !== 'collab.files.list';
            } else if (['collab.createProject', 'collab.configureMember', 'collab.configureReview', 'collab.addTask', 'collab.addWorkflow', 'collab.addPlan', 'collab.retryTask', 'collab.decideApproval'].includes(action)) {
              if (action === 'collab.configureMember' && String(payload.deviceId).startsWith('api:') && meta.account?.role !== 'owner') {
                throw new Error('account_forbidden');
              }
              data = board.edit(action, payload, approvedIdentityForRoute,
                action === 'collab.addPlan' || action === 'collab.configureReview' || payload.webSearch === true ? agentCatalog() : [],
                meta.account?.accountId ?? meta.device.id);
              changed = true;
            } else throw new Error('unsupported_relay_action');
            safeSend(socket, { type: 'relay.response', requestId, ok: true, data });
            if (action === 'device.rename' || action === 'connector.approve') publishPresence();
            if (accounts && typeof action === 'string' && action.startsWith('team.') && action !== 'team.overview') closeInvalidClients();
            if (changed) {
              notifyCollaborators();
              apiWorkers?.wake();
            }
          } catch (error) {
            safeSend(socket, { type: 'relay.response', requestId, ok: false, error: publicError(error) });
          }
          return;
        }
        if (message.type === 'ping') {
          safeSend(socket, { type: 'pong', at: Date.now() });
          return;
        }
        if (meta.role === 'client') {
          if (!clientAuthorized(socket)) {
            safeSend(socket, { type: 'channel.error', error: 'account_login_required' });
            return;
          }
          routeClientMessage({ socket, meta, message, connectors, connectorApproved });
        } else {
          if (socket !== connectors.get(meta.deviceId) || !connectorApproved(socket)) return;
          routeConnectorMessage({ message, clients, meta, clientAuthorized });
        }
      } catch (error) {
        safeSend(socket, { type: 'error', error: publicError(error) });
      }
    });

    socket.on('close', () => {
      clearTimeout(authTimer);
      if (sessionTimer) clearTimeout(sessionTimer);
      deviceActivity.disconnected(socket);
      const meta = socketMeta.get(socket);
      if (!meta || (meta.role === 'client' && meta.provisionalLabel)) return;
      if (meta.role === 'client') {
        clients.delete(meta.id);
        for (const connector of connectors.values()) {
          safeSend(connector, { type: 'client.disconnected', clientId: meta.id });
        }
      }
      if (meta.role === 'connector' && connectors.get(meta.deviceId) === socket) {
        connectors.delete(meta.deviceId);
        notifyCollaborators();
      }
      const claimId = activeClaim.get(socket);
      if (claimId) {
        try {
          if (board.disconnected(claimId)) notifyCollaborators();
        } catch {
          console.error('Failed to save disconnected collaboration task; check the private registry directory.');
        }
      }
      publishPresence();
    });
    safeSend(socket, {
      type: 'auth.challenge', challenge: authChallenge, protocol: createProtocolOffer(),
      ...(accounts ? { teamAuth: { required: true, configured: accounts.configured, directLogin: true } } : {}),
    });
  });

  const heartbeat = setInterval(() => {
    for (const rawSocket of webSocketServer.clients) {
      const socket = rawSocket as AliveWebSocket;
      const meta = socketMeta.get(socket);
      if (meta && !(meta.role === 'client' && meta.provisionalLabel) && !deviceRegistry.isApproved(meta.role, meta.device)) {
        socket.close(4403, 'device approval revoked');
        continue;
      }
      if (socket.isAlive === false) {
        socket.terminate();
        continue;
      }
      socket.isAlive = false;
      socket.ping();
    }
    closeInvalidClients();
    publishPresence();
  }, heartbeatIntervalMs);
  heartbeat.unref?.();

  return {
    httpServer, webSocketServer, connectors, clients, deviceRegistry, deviceActivity,
    async listen(port = 3300, host = '127.0.0.1') {
      await new Promise<void>((resolveListen, reject) => {
        const onError = (error: Error) => reject(error);
        httpServer.once('error', onError);
        httpServer.listen(port, host, () => {
          httpServer.off('error', onError);
          resolveListen();
        });
      });
      deviceActivity.flush();
      apiWorkers?.wake();
      activityTimer = setInterval(() => deviceActivity.flush(), ACTIVITY_INTERVAL_MS);
      activityTimer.unref?.();
      return httpServer.address();
    },
    async close() {
      clearInterval(heartbeat);
      clearInterval(activityTimer);
      await Promise.all([apiWorkers?.close(), directChats?.close()]);
      deviceActivity.stop();
      for (const socket of webSocketServer.clients) socket.close(1001, 'server shutdown');
      await new Promise<void>((resolveClose) => httpServer.close(() => resolveClose()));
    },
  };
}


function authenticateSocket({
  socket, message, connectorToken, authChallenge,
  connectors, clients, socketMeta, authTimer, authLimiter, clientAddress, deviceRegistry, extensionOrigin, accounts,
}: {
  socket: AliveWebSocket;
  message: JsonObject;
  connectorToken: string;
  authChallenge: string;
  connectors: Map<string, AliveWebSocket>;
  clients: Map<string, AliveWebSocket>;
  socketMeta: WeakMap<AliveWebSocket, SocketMeta>;
  authTimer: NodeJS.Timeout;
  authLimiter: AuthFailureLimiter;
  clientAddress: string;
  deviceRegistry: DeviceRegistry;
  extensionOrigin: string;
  accounts: TeamAccounts | null;
}) {
  const authType = String(message.type || '');
  const role = message.role === 'connector' ? 'connector' : message.role === 'client' ? 'client' : '';
  const deviceId = normalizeAuthDeviceId(message.deviceId);
  let protocol: CurrentProtocol;
  try {
    protocol = requireCurrentProtocol(message.protocol);
  } catch {
    socket.close(4406, 'protocol version unsupported');
    return false;
  }
  const device = message.device && typeof message.device === 'object'
    ? message.device as DeviceAuthProof
    : null;
  if (!role) {
    socket.close(4406, 'device authentication required');
    return false;
  }
  let deviceAuthContext = '';
  let browserPairing: { id: string; verifier: string } | null = null;
  let authMode: 'connector-token' | 'device' | 'pairing' | 'linked';
  let sponsor: DeviceAuthProof | null = null;
  if (authType === 'auth.connector' && role === 'connector') {
    if (deviceId.startsWith('api:')) {
      socket.close(4406, 'reserved agent route');
      return false;
    }
    let expectedProof = '';
    try {
      expectedProof = createConnectorAuthProof(connectorToken, authChallenge, deviceId);
    } catch {
      expectedProof = '';
    }
    if (!secretMatches(message.proof, expectedProof)) {
      return rejectAuthentication(socket, authLimiter, clientAddress);
    }
    if (!device) {
      socket.close(4406, 'device authentication required');
      return false;
    }
    deviceAuthContext = String(message.proof || '');
    authMode = 'connector-token';
  } else if (!device) {
    socket.close(4406, 'device authentication required');
    return false;
  } else if (authType === 'auth.device' && role === 'client') {
    deviceAuthContext = DEVICE_KEY_AUTH_CONTEXT;
    authMode = 'device';
  } else if (authType === 'auth.link' && role === 'client') {
    sponsor = message.sponsor;
    let valid = false;
    try {
      valid = Boolean(sponsor && extensionOrigin && deviceRegistry.isApproved('client', sponsor)
        && (!accounts || accounts.session(sponsor.id))
        && verifyDeviceAuthProof(sponsor, { challenge: authChallenge, role: 'client',
          authProof: browserLinkContext(extensionOrigin, device) }));
    } catch { /* Invalid or differently scoped sponsor proof. */ }
    if (!valid) return rejectAuthentication(socket, authLimiter, clientAddress);
    deviceAuthContext = DEVICE_KEY_AUTH_CONTEXT;
    authMode = 'linked';
  } else if (authType === 'auth.enroll' && role === 'client') {
    const pairingId = String(message.pairingId || '');
    if (!BROWSER_PAIRING_ID_PATTERN.test(pairingId)) {
      return rejectAuthentication(socket, authLimiter, clientAddress);
    }
    const verifier = deviceRegistry.getBrowserPairingVerifier(pairingId);
    if (!verifier) return rejectAuthentication(socket, authLimiter, clientAddress);
    let expectedProof = '';
    try {
      expectedProof = createBrowserPairingProof({
        verifier,
        challenge: authChallenge,
        pairingId,
        deviceId: device.id,
        publicKey: device.publicKey,
      });
    } catch {
      expectedProof = '';
    }
    if (!secretMatches(message.proof, expectedProof)) {
      return rejectAuthentication(socket, authLimiter, clientAddress);
    }
    deviceAuthContext = String(message.proof || '');
    browserPairing = { id: pairingId, verifier };
    authMode = 'pairing';
  } else {
    socket.close(4406, 'authentication method unsupported');
    return false;
  }
  let deviceProofValid = false;
  try {
    deviceProofValid = verifyDeviceAuthProof(device, {
      challenge: authChallenge,
      role,
      routeDeviceId: deviceId,
      authProof: deviceAuthContext,
    });
  } catch {
    deviceProofValid = false;
  }
  if (!deviceProofValid) {
    return rejectAuthentication(socket, authLimiter, clientAddress, 4407, 'device authentication failed');
  }
  let provisionalLabel: string | undefined;
  if (sponsor) {
    if (!deviceRegistry.approveLinkedBrowser(device, sponsor)) return rejectAuthentication(socket, authLimiter, clientAddress);
  } else if (browserPairing) {
    const approved = deviceRegistry.approveBrowserPairing({
      pairingId: browserPairing.id,
      verifier: browserPairing.verifier,
      device,
      label: device.label,
    });
    if (!approved) return rejectAuthentication(socket, authLimiter, clientAddress);
  } else if (!deviceRegistry.isApproved(role, device)) {
    if (role === 'client' && authMode === 'device' && accounts) {
      provisionalLabel = (typeof device.label === 'string' ? device.label.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 80) : '') || 'Web browser';
    } else {
      if (authMode === 'connector-token') {
        deviceRegistry.requestPairing({ role, routeDeviceId: deviceId, device, address: clientAddress });
      }
      safeSend(socket, { type: 'auth.pairing', role, protocol });
      socket.close(4403, 'device approval required');
      return false;
    }
  }
  if (!provisionalLabel) authLimiter.recordSuccess(clientAddress);
  clearTimeout(authTimer);
  if (role === 'connector') {
    try { deviceRegistry.assertConnectorRoute(device, deviceId); }
    catch (error) {
      safeSend(socket, { type: 'error', error: publicError(error) });
      socket.close(4409, (error as Error).message);
      return false;
    }
    const previous = connectors.get(deviceId);
    const previousMeta = previous && socketMeta.get(previous);
    if (previousMeta && (previousMeta.device.id !== device.id || previousMeta.device.publicKey !== device.publicKey)) {
      socket.close(4409, 'device_route_conflict');
      return false;
    }
    if (previous && previous !== socket) previous.close(4004, 'connector replaced');
    connectors.set(deviceId, socket);
    socketMeta.set(socket, {
      role, deviceId, device: { id: device.id, publicKey: device.publicKey },
    });
    safeSend(socket, { type: 'auth.ok', role, deviceId, protocol, authMode, collaboration: true });
    return true;
  }
  const id = createId('client');
  const account = provisionalLabel ? null : accounts?.session(device.id) ?? null;
  const authorized = !accounts || account !== null;
  const configured = accounts?.configured;
  const canBootstrap = !!accounts && !configured && !provisionalLabel && deviceRegistry.listApproved()
    .some(entry => entry.role === 'client' && entry.id === device.id && !entry.linkedFrom && !entry.accountEnrolled);
  if (!provisionalLabel) clients.set(id, socket);
  socketMeta.set(socket, {
    role, id, device: { id: device.id, publicKey: device.publicKey }, account, provisionalLabel,
  });
  safeSend(socket, {
    type: 'auth.ok', role, clientId: id, collaboration: authorized,
    devices: authorized ? [...connectors.keys()].sort() : [],
    environments: authorized ? connectorInventory(deviceRegistry, connectors) : [],
    ...(accounts ? { teamAuth: { required: true, configured, directLogin: true, canBootstrap,
      account: account ? { id: account.accountId, username: account.username, role: account.role } : null } } : {}),
    protocol,
    authMode,
  });
  return true;
}

function rejectAuthentication(
  socket: AliveWebSocket,
  authLimiter: AuthFailureLimiter,
  clientAddress: string,
  code = 4003,
  reason = 'authentication failed',
) {
  const locked = authLimiter.recordFailure(clientAddress);
  socket.close(locked ? 4429 : code, locked ? 'authentication temporarily locked' : reason);
  return false;
}

function routeClientMessage({ socket, meta, message, connectors, connectorApproved }: {
  socket: AliveWebSocket;
  meta: Extract<SocketMeta, { role: 'client' }>;
  message: JsonObject;
  connectors: Map<string, AliveWebSocket>;
  connectorApproved: (socket: AliveWebSocket) => boolean;
}) {
  const deviceId = String(message.deviceId || 'personal-pc');
  const connector = connectors.get(deviceId);
  if (isSecureClientFrame(message.type)) {
    if (!connector || !connectorApproved(connector)) {
      safeSend(socket, { type: 'channel.error', error: 'connector_offline', deviceId });
      return;
    }
    if (message.type === 'channel.offer') {
      const initiator = message.offer?.initiator;
      if (initiator?.id !== meta.device.id || initiator?.publicKey !== meta.device.publicKey) {
        safeSend(socket, { type: 'channel.error', error: 'secure_channel_identity_mismatch', deviceId });
        return;
      }
      safeSend(connector, { type: message.type, clientId: meta.id, offer: message.offer });
      return;
    }
    if (message.type === 'channel.confirm') {
      safeSend(connector, {
        type: message.type, clientId: meta.id,
        channelId: message.channelId, signature: message.signature,
      });
      return;
    }
    safeSend(connector, { type: message.type, clientId: meta.id, envelope: message.envelope });
    return;
  }
  safeSend(socket, { type: 'error', requestId: message.requestId, error: 'secure_channel_required' });
}

function routeConnectorMessage({ message, clients, meta, clientAuthorized }: {
  message: JsonObject;
  clients: Map<string, AliveWebSocket>;
  meta: Extract<SocketMeta, { role: 'connector' }>;
  clientAuthorized: (socket: AliveWebSocket) => boolean;
}) {
  if (isSecureConnectorFrame(message.type)) {
    const clientId = String(message.clientId || '');
    const client = clients.get(clientId);
    if (!client || !clientAuthorized(client)) return;
    if (message.type === 'channel.accept') {
      const responder = message.accept?.transcript?.responder;
      if (responder?.id !== meta.device.id || responder?.publicKey !== meta.device.publicKey) return;
      safeSend(client, { type: message.type, accept: message.accept, deviceId: meta.deviceId });
      return;
    }
    if (message.type === 'channel.ready' || message.type === 'channel.error') {
      safeSend(client, {
        type: message.type, channelId: message.channelId,
        error: message.error, deviceId: meta.deviceId,
      });
      return;
    }
    safeSend(client, { type: message.type, envelope: message.envelope, deviceId: meta.deviceId });
    return;
  }
}

function isSecureClientFrame(type: unknown) {
  return type === 'channel.offer' || type === 'channel.confirm' || type === 'secure';
}

function isSecureConnectorFrame(type: unknown) {
  return type === 'channel.accept' || type === 'channel.ready'
    || type === 'channel.error' || type === 'secure';
}

function broadcastPresence(
  clients: Map<string, AliveWebSocket>,
  connectors: Map<string, AliveWebSocket>,
  registry: DeviceRegistry,
  clientAuthorized: (socket: AliveWebSocket) => boolean,
) {
  const payload = {
    type: 'presence',
    devices: [...connectors.keys()].sort(),
    environments: connectorInventory(registry, connectors),
  };
  for (const socket of clients.values()) if (clientAuthorized(socket)) safeSend(socket, payload);
}

function connectorInventory(registry: DeviceRegistry, connectors: Map<string, AliveWebSocket>) {
  const inventory = new Map<string, { id: string; label: string; online: boolean }>();
  for (const entry of registry.listApproved()) {
    if (entry.role !== 'connector' || !entry.routeDeviceId || inventory.has(entry.routeDeviceId)) continue;
    inventory.set(entry.routeDeviceId, { id: entry.routeDeviceId, label: entry.label, online: connectors.has(entry.routeDeviceId) });
  }
  return [...inventory.values()].sort((a, b) => a.id.localeCompare(b.id));
}


class AuthFailureLimiter {
  limit: number;
  windowMs: number;
  lockMs: number;
  clock: () => number;
  entries: LRUCache<string, AuthEntry>;

  constructor(options: AuthLimiterOptions = {}) {
    this.limit = positiveInteger(options.limit, AUTH_FAILURE_LIMIT);
    this.windowMs = positiveInteger(options.windowMs, AUTH_FAILURE_WINDOW_MS);
    this.lockMs = positiveInteger(options.lockMs, AUTH_LOCK_MS);
    this.clock = options.clock || (() => Date.now());
    this.entries = new LRUCache({
      max: positiveInteger(options.maxEntries, AUTH_MAX_TRACKED_ADDRESSES),
    });
  }

  isBlocked(address: string) {
    const entry = this.entries.get(address);
    if (!entry) return false;
    const now = this.clock();
    if (entry.lockedUntil > now) return true;
    if (entry.lockedUntil || now - entry.windowStartedAt >= this.windowMs) this.entries.delete(address);
    return false;
  }

  recordFailure(address: string) {
    const now = this.clock();
    let entry = this.entries.get(address);
    if (!entry || entry.lockedUntil || now - entry.windowStartedAt >= this.windowMs) {
      entry = { failures: 0, windowStartedAt: now, lockedUntil: 0 };
      this.entries.set(address, entry);
    }
    entry.failures += 1;
    if (entry.failures >= this.limit) entry.lockedUntil = now + this.lockMs;
    this.entries.set(address, entry);
    return entry.lockedUntil > now;
  }

  recordSuccess(address: string) {
    this.entries.delete(address);
  }
}

function getClientAddress(request: IncomingMessage, trustProxy: boolean) {
  if (trustProxy) {
    const forwarded = String(request.headers['x-real-ip'] || '').trim();
    if (isIP(forwarded)) return forwarded;
  }
  return String(request.socket.remoteAddress || 'unknown').replace(/^::ffff:/, '');
}

function originAllowed(request: IncomingMessage, extensionOrigins: readonly string[] = []) {
  const origin = String(request.headers.origin || '').trim();
  if (!origin) return true;
  if (/^chrome-extension:\/\/[a-p]{32}$/.test(origin)) return extensionOrigins.includes(origin);
  try {
    const originUrl = new URL(origin);
    const host = String(request.headers.host || '').trim().toLocaleLowerCase();
    return (originUrl.protocol === 'https:' || originUrl.protocol === 'http:')
      && originUrl.host.toLocaleLowerCase() === host;
  } catch {
    return false;
  }
}

function positiveInteger(value: unknown, fallback: number) {
  return Number.isSafeInteger(value) && Number(value) > 0 ? Number(value) : fallback;
}

export const internals = {
  AuthFailureLimiter, currentWebSocketSource, getClientAddress, originAllowed,
};
