import { execFile, spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { resolveAntigravityExecutable } from './antigravity-executable.js';
import { readBoundedFile } from './bounded-file.js';
import { loadSessionModelSettings, saveSessionModelSettings } from './session-model-settings.js';
import type { RolloutModelSettings } from './rollout-tail.js';
import { createTurnDiffDocument, type TurnDiffDocument } from './turn-diffs.js';
import { isAllowedWorkspace, resolveAllowedWorkspace } from './workspace-policy.js';
import { normalizeContextUsage, type ContextUsage } from '../shared/context-compaction.js';
import { normalizePermissionMode, PERMISSION_MODES, type PermissionMode } from '../shared/permission-mode.js';
import { publicError } from '../shared/protocol.js';
import { normalizeSessionName } from '../shared/session-name.js';
import { summarizePlanSteps, summarizeUnifiedDiff } from '../shared/turn-progress.js';

const RPC_TIMEOUT_MS = 30_000;
const PROMPT_TIMEOUT_MS = 30 * 60_000;
const SUMMARY_LIMIT = 4_000;
const DEFAULT_HISTORY_PAGE_SIZE = 6;
const MAX_HISTORY_PAGE_SIZE = 10;
const MAX_LIVE_PAGE_SIZE = 2;
const MAX_CACHED_TURN_DIFFS = 12;
const MAX_STORED_SESSIONS = 100;
const MAX_STORED_TURNS_PER_SESSION = 30;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const PACKAGE_VERSION = String((JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as { version?: unknown }).version || '0.0.0');

type JsonObject = Record<string, any>;

export type AntigravityAcpOptions = {
  bin?: string;
  runtimeCwd?: string;
  allowedRoots?: string[];
  networkAccess?: boolean;
  webSearch?: boolean;
  allowFullAccess?: boolean;
  modelSettingsPath?: string;
  sessionStorePath?: string;
  appDataDir?: string;
  agentName?: string;
  sandbox?: boolean;
  /** Used only by a dedicated, single-assignment ACP process. */
  skipPermissions?: boolean;
  spawnFn?: typeof spawn;
  execFileFn?: typeof execFile;
};

type PendingRpc = {
  method: string;
  resolve: (value: any) => void;
  reject: (reason: Error) => void;
  timer: NodeJS.Timeout | null;
};

type SessionMetadata = {
  cwd: string;
  title: string;
  updatedAt: string | null;
};

export type AntigravityModelOption = {
  model: string;
  displayName: string;
  description: string;
  supportedReasoningEfforts: Array<{ reasoningEffort: string; description: string }>;
  defaultReasoningEffort: string;
  serviceTiers: Array<{ id: string; name: string; description: string }>;
  defaultServiceTier: string | null;
  isDefault: boolean;
};

type AntigravityModelConfig = RolloutModelSettings & {
  fastMode: boolean;
  models: AntigravityModelOption[];
};

type PendingAcpApproval = {
  id: string | number;
  sessionId: string;
  kind: string;
  summary: string;
  allowOptionId: string;
  rejectOptionId: string;
  params: JsonObject;
};

type ActiveTurnContext = {
  clientId?: string;
  requestId?: string;
  threadId: string;
  turnId: string;
  cwd: string;
  state: string;
  cancelRequested?: boolean;
  itemId: string;
  assistantText: string;
  toolRecords: Map<string, AcpToolRecord>;
  diffChunks: string[];
  startedAt: number;
};

type AcpToolRecord = {
  id: string;
  name: string;
  kind: string;
  title: string;
  status: string;
  diff?: string;
};

type StoredTurnItem = JsonObject;
type StoredTurn = {
  id: string;
  status: string;
  startedAt: number | null;
  completedAt: number | null;
  items: StoredTurnItem[];
};

type LoadCapture = {
  sessionId: string;
  updates: JsonObject[];
};

type PersistedState = {
  version: number;
  titles: Record<string, string>;
  permissionModes: Record<string, PermissionMode>;
  turns: Record<string, StoredTurn[]>;
  contextUsage: Record<string, ContextUsage>;
};

const EFFORT_LABELS: Record<string, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra',
  max: 'Max',
};

const MIME_BY_EXT = new Map<string, string>([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
]);

export function antigravitySessionStorePath(
  deviceId: string,
  stateDir = join(homedir(), '.aianywhere', 'antigravity'),
) {
  const safeDeviceId = String(deviceId || 'connector').replace(/[^a-z0-9._-]/gi, '-').slice(0, 80);
  return join(resolve(stateDir), `antigravity-state-${safeDeviceId}.json`);
}

export function normalizeAcpCwd(value: unknown, platform: NodeJS.Platform = process.platform): string {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (platform === 'win32') {
    const stripped = raw.replace(/^\/+([A-Za-z]:[\\/])/, '$1');
    return resolve(stripped);
  }
  return resolve(raw);
}

/**
 * Antigravity ACP connector backend implementing the CodexGateway contract over
 * `agy acp` stdio JSON-RPC.
 */
export class AntigravityAcpServer extends EventEmitter {
  bin: string;
  runtimeCwd: string;
  allowedRoots: string[];
  networkAccess: boolean;
  private readonly webSearch: boolean;
  allowFullAccess: boolean;
  appDataDir: string;
  agentName: string;
  sandbox: boolean;
  private readonly skipPermissions: boolean;
  child: ChildProcessWithoutNullStreams | null = null;
  readyPromise: Promise<void> | null = null;
  private ready = false;
  nextId = 0;
  pending = new Map<number, PendingRpc>();
  approvals = new Map<string, PendingAcpApproval>();
  activeTurns = new Map<string | symbol, ActiveTurnContext>();
  sessionMetadata = new Map<string, SessionMetadata>();
  sessionModelSettings: Map<string, RolloutModelSettings>;
  sessionPermissionModes = new Map<string, PermissionMode>();
  modelCatalogCache: { expiresAt: number; models: AntigravityModelOption[] } | null = null;
  turnDiffs = new Map<string, TurnDiffDocument>();

  private readonly spawnFn: typeof spawn;
  private readonly execFileFn: typeof execFile;
  private readonly modelSettingsPath: string | null;
  private readonly sessionStorePath: string | null;
  private readonly loadedSessions = new Set<string>();
  private readonly sessionLoadReads = new Map<string, Promise<void>>();
  private readonly sessionListReads = new Map<string, Promise<any[]>>();
  private readonly sessionConfigState = new Map<string, { model: string; reasoningEffort: string; mode: string }>();
  private readonly sessionTitles = new Map<string, string>();
  private readonly sessionTurns = new Map<string, StoredTurn[]>();
  private readonly sessionContextUsage = new Map<string, ContextUsage>();
  private readonly loadCaptures = new Map<string, LoadCapture>();
  private modelCatalogRead: Promise<AntigravityModelOption[]> | null = null;
  private tierInfo: { id?: string; name?: string } | null = null;
  private agentInfo: { name?: string; version?: string } | null = null;
  private turnCounter = 0;

  constructor(options: AntigravityAcpOptions = {}) {
    super();
    this.bin = options.bin || 'agy';
    this.runtimeCwd = resolve(options.runtimeCwd || process.cwd());
    const configuredRoots = Array.isArray(options.allowedRoots)
      ? options.allowedRoots.map((root) => String(root).trim()).filter(Boolean).map((root) => resolve(root))
      : [];
    this.allowedRoots = configuredRoots.length ? [...new Set(configuredRoots)] : [this.runtimeCwd];
    this.networkAccess = Boolean(options.networkAccess);
    this.webSearch = options.webSearch === true;
    this.allowFullAccess = Boolean(options.allowFullAccess);
    this.appDataDir = String(options.appDataDir || '').trim();
    this.agentName = String(options.agentName || '').trim();
    this.sandbox = Boolean(options.sandbox);
    this.skipPermissions = this.allowFullAccess && options.skipPermissions === true;
    this.spawnFn = options.spawnFn || spawn;
    this.execFileFn = options.execFileFn || execFile;
    this.modelSettingsPath = options.modelSettingsPath ? resolve(options.modelSettingsPath) : null;
    this.sessionStorePath = options.sessionStorePath ? resolve(options.sessionStorePath) : null;
    this.sessionModelSettings = loadSessionModelSettings(this.modelSettingsPath);
    this.loadPersistedState();
  }

  getStatusInfo() {
    return {
      agentInfo: this.agentInfo,
      tier: this.tierInfo,
    };
  }

  async ensureStarted(): Promise<void> {
    if (this.child && !this.child.killed && this.readyPromise) return this.readyPromise;
    if (this.readyPromise) return this.readyPromise;

    this.readyPromise = (async () => {
      const executable = await resolveAntigravityExecutable(this.bin);
      const args = ['acp', '--disable-telemetry'];
      if (this.appDataDir) args.push('--app-data-dir', this.appDataDir);
      if (this.agentName) args.push('--agent', this.agentName);
      if (this.sandbox) args.push('--sandbox');
      if (this.skipPermissions) args.push('--dangerously-skip-permissions');

      const child = this.spawnFn(executable, args, {
        cwd: this.allowedRoots[0] || this.runtimeCwd,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      this.child = child;
      this.ready = false;
      this.loadedSessions.clear();

      const rl = createInterface({ input: child.stdout });
      rl.on('line', (line) => this.handleLine(line));
      child.stderr.on('data', (chunk) => {
        const message = String(chunk || '').trim();
        if (message) this.emit('diagnostic', message.slice(0, 500));
      });
      child.on('error', (error) => this.handleExit(error, child));
      child.on('close', (code, signal) => {
        this.handleExit(new Error(`Antigravity ACP closed (${signal || code || 0})`), child);
      });

      const init = await this.rpcRaw('initialize', {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: {
          name: 'aianywhere',
          version: PACKAGE_VERSION,
        },
      }, RPC_TIMEOUT_MS, true);

      if (init?.agentInfo && typeof init.agentInfo === 'object') {
        this.agentInfo = {
          name: String(init.agentInfo.name || 'Antigravity ACP Server'),
          version: String(init.agentInfo.version || ''),
        };
      }
      this.ready = true;
    })();

    try {
      await this.readyPromise;
    } catch (error) {
      this.readyPromise = null;
      throw error;
    }
  }

  async listSessions(options: { cwd?: string } = {}) {
    const cwd = options.cwd ? resolveAllowedWorkspace(this.allowedRoots, options.cwd) : '';
    const pending = this.sessionListReads.get(cwd);
    if (pending) return pending;
    const reading = this.readSessionList(cwd).finally(() => {
      if (this.sessionListReads.get(cwd) === reading) this.sessionListReads.delete(cwd);
    });
    this.sessionListReads.set(cwd, reading);
    return reading;
  }

  private async readSessionList(filterCwd: string) {
    await this.ensureStarted();
    const result = await this.rpcRaw('session/list', filterCwd ? { cwd: filterCwd } : {});
    const rawSessions: JsonObject[] = Array.isArray(result?.sessions) ? result.sessions : [];
    const seen = new Set<string>();
    const sessions = rawSessions.map((entry: JsonObject) => {
      const id = String(entry.sessionId || entry.id || '').trim();
      if (!id) return null;
      seen.add(id);
      const cwd = normalizeAcpCwd(entry.cwd || filterCwd || this.allowedRoots[0] || this.runtimeCwd);
      const customTitle = this.sessionTitles.get(id);
      const title = customTitle || String(entry.title || '').trim() || id;
      const updatedAt = entry.updatedAt || null;
      this.sessionMetadata.set(id, { cwd, title, updatedAt });
      const active = this.getActiveTurn(id);
      const status = active ? 'inProgress' : 'idle';
      return {
        id,
        title,
        preview: '',
        cwd,
        updatedAt,
        status,
        canAcceptDirectInput: true,
        canStartNewSession: Boolean(cwd) && isAllowedWorkspace(this.allowedRoots, cwd),
      };
    }).filter((item): item is NonNullable<typeof item> => Boolean(item));

    if (filterCwd) {
      const target = filterCwd.toLowerCase();
      return sessions.filter((session) => session.cwd.toLowerCase() === target);
    }
    return sessions;
  }

  async readSession(threadId: string) {
    const resolvedThreadId = String(threadId || '').trim();
    if (!resolvedThreadId) throw new Error('thread_id_required');
    const history = await this.listSessionTurns(resolvedThreadId);
    const meta = this.sessionMetadata.get(resolvedThreadId);
    const cwd = meta?.cwd ? resolveAllowedWorkspace(this.allowedRoots, meta.cwd) : this.allowedRoots[0];
    return {
      id: resolvedThreadId,
      title: this.sessionTitles.get(resolvedThreadId) || meta?.title || resolvedThreadId,
      cwd,
      turns: history.turns,
      nextCursor: history.nextCursor,
    };
  }

  async listSessionTurns(threadId: unknown, options: {
    mode?: string;
    limit?: unknown;
    cursor?: unknown;
    questionIds?: unknown;
  } = {}) {
    const resolvedThreadId = String(threadId || '').trim();
    if (!resolvedThreadId) throw new Error('thread_id_required');

    if (!this.loadedSessions.has(resolvedThreadId) && !this.getActiveTurn(resolvedThreadId)) {
      const cached = this.sessionTurns.get(resolvedThreadId);
      if (!cached || !cached.length) {
        await this.ensureSessionLoaded(resolvedThreadId);
      }
    }

    const mode = options.mode === 'live' ? 'live' : 'conversation';
    const maxLimit = mode === 'live' ? MAX_LIVE_PAGE_SIZE : MAX_HISTORY_PAGE_SIZE;
    const defaultLimit = mode === 'live' ? MAX_LIVE_PAGE_SIZE : DEFAULT_HISTORY_PAGE_SIZE;
    const parsedLimit = Number.parseInt(String(options.limit || defaultLimit), 10);
    const limit = Math.min(maxLimit, Math.max(1, Number.isFinite(parsedLimit) ? parsedLimit : defaultLimit));
    const offset = parseCursorOffset(options.cursor);
    const allTurns = this.sessionTurns.get(resolvedThreadId) || [];
    const pageTurns = allTurns.slice(offset, offset + limit);
    const nextOffset = offset + pageTurns.length;
    const nextCursor = nextOffset < allTurns.length ? `acp:${nextOffset}` : null;
    const contextUsage = offset === 0 ? this.sessionContextUsage.get(resolvedThreadId) : undefined;

    return {
      threadId: resolvedThreadId,
      turns: pageTurns,
      nextCursor,
      truncated: false,
      source: 'appServer',
      contextUsage,
      questionReplies: [],
    };
  }

  async readTurnDiff(threadId: unknown, turnId: unknown): Promise<TurnDiffDocument> {
    const resolvedThreadId = String(threadId || '').trim();
    const resolvedTurnId = String(turnId || '').trim();
    if (!resolvedThreadId) throw new Error('thread_id_required');
    if (!resolvedTurnId) throw new Error('turn_id_required');
    const document = this.turnDiffs.get(turnDiffKey(resolvedThreadId, resolvedTurnId));
    if (!document) throw new Error('turn_diff_unavailable');
    return document;
  }

  async renameSession(threadId: unknown, value: unknown) {
    const resolvedThreadId = String(threadId || '').trim();
    if (!resolvedThreadId || resolvedThreadId.length > 256 || /[\0\r\n]/.test(resolvedThreadId)) {
      throw new Error('thread_id_required');
    }
    const title = normalizeSessionName(value);
    this.sessionTitles.set(resolvedThreadId, title);
    const existing = this.sessionMetadata.get(resolvedThreadId);
    if (existing) existing.title = title;
    this.savePersistedState();
    return { threadId: resolvedThreadId, title };
  }

  async deleteSession(threadId: unknown) {
    const id = typeof threadId === 'string' ? threadId.trim() : '';
    if (!/^[A-Za-z0-9_-]{1,256}$/.test(id)) throw new Error('thread_id_required');
    if (this.getActiveTurn(id)) throw new Error('session_delete_turn_active');

    let meta = this.sessionMetadata.get(id);
    if (!meta?.cwd) {
      await this.listSessions().catch(() => []);
      meta = this.sessionMetadata.get(id);
    }
    if (meta?.cwd) resolveAllowedWorkspace(this.allowedRoots, meta.cwd);

    if (this.loadedSessions.has(id) && this.child) {
      await this.rpcRaw('session/close', { sessionId: id }).catch(() => undefined);
      this.loadedSessions.delete(id);
    }

    const executable = await resolveAntigravityExecutable(this.bin);
    const runClean = () => new Promise<void>((resolveClean, rejectClean) => {
      this.execFileFn(executable, ['conversations', 'clean', '--yes', id], { windowsHide: true }, (error) => {
        if (error) rejectClean(new Error(`session_delete_failed:${error.message}`));
        else resolveClean();
      });
    });
    try {
      await runClean();
    } catch (firstError) {
      if (!this.child || this.activeTurns.size > 0) throw firstError;
      await this.close();
      await runClean();
    }

    this.sessionMetadata.delete(id);
    this.sessionTitles.delete(id);
    this.sessionTurns.delete(id);
    this.sessionContextUsage.delete(id);
    this.sessionPermissionModes.delete(id);
    this.sessionModelSettings.delete(id);
    this.sessionConfigState.delete(id);
    this.clearApprovalsForThread(id);
    for (const [key, doc] of this.turnDiffs) {
      if (doc.threadId === id) this.turnDiffs.delete(key);
    }
    saveSessionModelSettings(this.modelSettingsPath, this.sessionModelSettings);
    this.savePersistedState();
    return { threadId: id, deleted: true };
  }

  async listModels(options: { allowStale?: boolean } = {}): Promise<AntigravityModelOption[]> {
    if (this.modelCatalogCache && this.modelCatalogCache.expiresAt > Date.now()) {
      return this.modelCatalogCache.models;
    }
    if (!this.modelCatalogRead) {
      const reading = this.readModelCatalogFromCli().finally(() => {
        if (this.modelCatalogRead === reading) this.modelCatalogRead = null;
      });
      this.modelCatalogRead = reading;
    }
    if (options.allowStale && this.modelCatalogCache) {
      void this.modelCatalogRead.catch(() => {});
      return this.modelCatalogCache.models;
    }
    return this.modelCatalogRead;
  }

  private async readModelCatalogFromCli(): Promise<AntigravityModelOption[]> {
    const executable = await resolveAntigravityExecutable(this.bin);
    const stdout = await new Promise<string>((resolveOut, rejectOut) => {
      this.execFileFn(executable, ['models'], { windowsHide: true, timeout: 15_000 }, (error, out) => {
        if (error) rejectOut(error);
        else resolveOut(String(out || ''));
      });
    }).catch(() => '');

    const models = parseCliModelsOutput(stdout);
    if (models.length) {
      this.modelCatalogCache = { expiresAt: Date.now() + 5 * 60_000, models };
      return models;
    }
    if (this.modelCatalogCache?.models.length) return this.modelCatalogCache.models;
    return defaultFallbackModels();
  }

  async readModelConfig(threadId: unknown): Promise<AntigravityModelConfig> {
    const resolvedThreadId = String(threadId || '').trim();
    if (!resolvedThreadId) throw new Error('thread_id_required');
    if (!this.sessionConfigState.has(resolvedThreadId) && !this.getActiveTurn(resolvedThreadId)) {
      await this.ensureSessionLoaded(resolvedThreadId).catch(() => undefined);
    }
    const models = await this.listModels({ allowStale: true });
    const remembered = this.sessionModelSettings.get(resolvedThreadId);
    const live = this.sessionConfigState.get(resolvedThreadId);
    const fallbackModel = models.find((candidate) => candidate.isDefault) || models[0];
    if (!fallbackModel) throw new Error('model_not_available');
    const requestedModel = remembered?.model || live?.model || fallbackModel.model;
    const selectedModel = models.find((candidate) => candidate.model === requestedModel) || fallbackModel;
    const requestedEffort = remembered?.reasoningEffort || live?.reasoningEffort || selectedModel.defaultReasoningEffort;
    const reasoningEffort = normalizeReasoningEffort(selectedModel, requestedEffort);
    return {
      model: selectedModel.model,
      reasoningEffort,
      serviceTier: 'default',
      fastMode: false,
      models,
    };
  }

  async updateModelConfig(threadId: unknown, value: JsonObject): Promise<AntigravityModelConfig> {
    const resolvedThreadId = String(threadId || '').trim();
    if (!resolvedThreadId) throw new Error('thread_id_required');
    if (this.getActiveTurn(resolvedThreadId)) throw new Error('model_config_turn_active');

    await this.ensureSessionLoaded(resolvedThreadId);
    const models = await this.listModels();
    const requestedModel = String(value.model || '').trim();
    const model = models.find((candidate) => candidate.model === requestedModel);
    if (!model) throw new Error('model_not_available');
    const effort = String(value.reasoningEffort || '').trim();
    if (!model.supportedReasoningEfforts.some((option) => option.reasoningEffort === effort)) {
      throw new Error('reasoning_effort_not_available');
    }
    if (value.fastMode === true) throw new Error('fast_mode_not_available');

    const modelRes = await this.rpcRaw('session/set_config_option', {
      sessionId: resolvedThreadId,
      configId: 'model',
      value: model.model,
    });
    this.ingestSessionConfigResult(resolvedThreadId, modelRes);

    const hasDistinctEfforts = model.supportedReasoningEfforts.length > 1;
    if (hasDistinctEfforts || EFFORT_LABELS[effort]) {
      const effortRes = await this.rpcRaw('session/set_config_option', {
        sessionId: resolvedThreadId,
        configId: 'thought_level',
        value: effort,
      }).catch(() => null);
      if (effortRes) this.ingestSessionConfigResult(resolvedThreadId, effortRes);
    }

    const settings: RolloutModelSettings = {
      model: model.model,
      reasoningEffort: effort,
      serviceTier: 'default',
    };
    this.sessionModelSettings.set(resolvedThreadId, settings);
    saveSessionModelSettings(this.modelSettingsPath, this.sessionModelSettings);
    this.sessionConfigState.set(resolvedThreadId, {
      model: model.model,
      reasoningEffort: effort,
      mode: this.sessionConfigState.get(resolvedThreadId)?.mode || 'default',
    });
    return { ...settings, fastMode: false, models };
  }

  async readPermissionMode(threadId: unknown) {
    const resolvedThreadId = String(threadId || '').trim();
    if (!resolvedThreadId) throw new Error('thread_id_required');
    const remembered = this.sessionPermissionModes.get(resolvedThreadId);
    if (remembered) return { mode: remembered };
    const liveMode = this.sessionConfigState.get(resolvedThreadId)?.mode;
    if (liveMode) {
      const mapped = mapAcpModeToPermission(liveMode);
      return { mode: mapped };
    }
    return { mode: 'ask' as PermissionMode };
  }

  async updatePermissionMode(threadId: unknown, value: unknown) {
    const resolvedThreadId = String(threadId || '').trim();
    if (!resolvedThreadId) throw new Error('thread_id_required');
    if (!PERMISSION_MODES.includes(value as PermissionMode)) throw new Error('permission_mode_invalid');
    const mode = normalizePermissionMode(value);
    if (mode === 'full' && !this.allowFullAccess) throw new Error('full_access_not_allowed');
    if (this.getActiveTurn(resolvedThreadId)) throw new Error('permission_mode_turn_active');

    await this.ensureSessionLoaded(resolvedThreadId);
    await this.applyAcpPermissionMode(resolvedThreadId, mode);
    this.sessionPermissionModes.set(resolvedThreadId, mode);
    this.savePersistedState();
    return { mode };
  }

  async startTurn(options: {
    text?: unknown;
    threadId?: unknown;
    cwd?: unknown;
    clientId?: string;
    requestId?: string;
    permissionMode?: unknown;
    imagePath?: string;
  }) {
    let resolvedThreadId = String(options.threadId || '').trim();
    if (resolvedThreadId && this.getActiveTurn(resolvedThreadId)) {
      throw new Error('another_turn_is_active');
    }
    const promptText = String(options.text || '').trim();
    const imagePath = options.imagePath ? String(options.imagePath).trim() : '';
    if (!promptText && !imagePath) throw new Error('message_required');

    const requestedPermissionMode = options.permissionMode === undefined
      ? null
      : normalizePermissionMode(options.permissionMode);
    if (options.permissionMode !== undefined && !PERMISSION_MODES.includes(options.permissionMode as PermissionMode)) {
      throw new Error('permission_mode_invalid');
    }
    if (requestedPermissionMode === 'full' && !this.allowFullAccess) {
      throw new Error('full_access_not_allowed');
    }

    await this.ensureStarted();

    let turnCwd = '';
    if (resolvedThreadId) {
      let meta = this.sessionMetadata.get(resolvedThreadId);
      if (!meta?.cwd) {
        await this.listSessions();
        meta = this.sessionMetadata.get(resolvedThreadId);
      }
      if (!meta?.cwd) throw new Error('session_project_directory_unavailable');
      turnCwd = resolveAllowedWorkspace(this.allowedRoots, meta.cwd);
      await this.ensureSessionLoaded(resolvedThreadId, turnCwd);
    } else {
      const candidateCwd = String(options.cwd || '').trim();
      if (!candidateCwd) throw new Error('project_directory_required');
      turnCwd = resolveAllowedWorkspace(this.allowedRoots, candidateCwd);
      const created = await this.rpcRaw('session/new', {
        cwd: turnCwd,
        mcpServers: [],
      });
      resolvedThreadId = String(created?.sessionId || '').trim();
      if (!resolvedThreadId) throw new Error('antigravity_did_not_return_session_id');
      this.loadedSessions.add(resolvedThreadId);
      this.ingestSessionConfigResult(resolvedThreadId, created);
      const defaultTitle = promptText.split(/\r?\n/, 1)[0]?.slice(0, 80) || resolvedThreadId;
      this.sessionMetadata.set(resolvedThreadId, {
        cwd: turnCwd,
        title: defaultTitle,
        updatedAt: new Date().toISOString(),
      });
      if (!this.sessionTurns.has(resolvedThreadId)) {
        this.sessionTurns.set(resolvedThreadId, []);
      }
    }

    const effectivePermissionMode = requestedPermissionMode
      || this.sessionPermissionModes.get(resolvedThreadId)
      || 'ask';
    await this.applyAcpPermissionMode(resolvedThreadId, effectivePermissionMode);
    this.sessionPermissionModes.set(resolvedThreadId, effectivePermissionMode);

    const rememberedModel = this.sessionModelSettings.get(resolvedThreadId);
    const liveConfig = this.sessionConfigState.get(resolvedThreadId);
    if (rememberedModel?.model && rememberedModel.model !== liveConfig?.model) {
      const res = await this.rpcRaw('session/set_config_option', {
        sessionId: resolvedThreadId,
        configId: 'model',
        value: rememberedModel.model,
      }).catch(() => null);
      if (res) this.ingestSessionConfigResult(resolvedThreadId, res);
    }
    if (rememberedModel?.reasoningEffort && rememberedModel.reasoningEffort !== liveConfig?.reasoningEffort) {
      const res = await this.rpcRaw('session/set_config_option', {
        sessionId: resolvedThreadId,
        configId: 'thought_level',
        value: rememberedModel.reasoningEffort,
      }).catch(() => null);
      if (res) this.ingestSessionConfigResult(resolvedThreadId, res);
    }

    const promptBlocks: JsonObject[] = [];
    if (imagePath) {
      const imageBlock = await readPromptImageBlock(imagePath);
      promptBlocks.push(imageBlock);
    }
    if (promptText) {
      promptBlocks.push({ type: 'text', text: promptText });
    }

    const turnId = `acp-turn-${Date.now()}-${++this.turnCounter}`;
    const itemId = `item-${this.turnCounter}`;
    const startedAt = Date.now();
    const turnContext: ActiveTurnContext = {
      clientId: options.clientId,
      requestId: options.requestId,
      threadId: resolvedThreadId,
      turnId,
      cwd: turnCwd,
      state: 'running',
      itemId,
      assistantText: '',
      toolRecords: new Map(),
      diffChunks: [],
      startedAt,
    };
    this.activeTurns.set(resolvedThreadId, turnContext);

    const userItem: StoredTurnItem = {
      type: 'userMessage',
      text: promptText,
      ...(imagePath ? { attachment: { path: imagePath, name: basename(imagePath) } } : {}),
      completedAt: startedAt,
    };
    const storedTurn: StoredTurn = {
      id: turnId,
      status: 'inProgress',
      startedAt,
      completedAt: null,
      items: [userItem],
    };
    const turns = this.sessionTurns.get(resolvedThreadId) || [];
    turns.unshift(storedTurn);
    this.sessionTurns.set(resolvedThreadId, turns.slice(0, MAX_STORED_TURNS_PER_SESSION));

    this.emitTurn('turn.started', { threadId: resolvedThreadId, turnId }, turnContext);

    void this.runPromptTurn(turnContext, storedTurn, promptBlocks);
    return { threadId: resolvedThreadId, executionRoute: 'appServer' as const };
  }

  private async runPromptTurn(
    turnContext: ActiveTurnContext,
    storedTurn: StoredTurn,
    promptBlocks: JsonObject[],
  ) {
    const threadId = turnContext.threadId;
    try {
      const result = turnContext.cancelRequested
        ? { stopReason: 'cancelled' }
        : await this.rpcRaw('session/prompt', {
          sessionId: threadId,
          prompt: promptBlocks,
        }, PROMPT_TIMEOUT_MS);

      const stopReason = String(result?.stopReason || 'end_turn');
      const cancelled = stopReason === 'cancelled' || turnContext.cancelRequested === true;
      const status = cancelled ? 'interrupted' : 'completed';
      const completedAt = Date.now();
      this.finalizeStoredTurn(turnContext, storedTurn, status, completedAt);
      this.clearApprovalsForThread(threadId);
      if (this.getActiveTurn(threadId) === turnContext) this.activeTurns.delete(threadId);
      if (turnContext.assistantText) {
        this.emitTurn('turn.final', { text: turnContext.assistantText }, turnContext);
      }
      this.emitTurn('turn.ended', {
        reason: cancelled ? 'cancelled' : 'completed',
        stopReason,
        status,
        threadId,
        usage: result?.usage,
      }, turnContext);
      this.savePersistedState();
    } catch (error) {
      const completedAt = Date.now();
      const message = publicError(error instanceof Error ? error.message : String(error)).slice(0, 500);
      const cancelled = turnContext.cancelRequested === true;
      this.finalizeStoredTurn(turnContext, storedTurn, cancelled ? 'interrupted' : 'failed', completedAt, message);
      this.clearApprovalsForThread(threadId);
      if (this.getActiveTurn(threadId) === turnContext) this.activeTurns.delete(threadId);
      this.emitTurn('turn.ended', {
        reason: cancelled ? 'cancelled' : 'failed',
        status: cancelled ? 'interrupted' : 'failed',
        threadId,
        error: message,
      }, turnContext);
      this.savePersistedState();
    }
  }

  private finalizeStoredTurn(
    turnContext: ActiveTurnContext,
    storedTurn: StoredTurn,
    status: string,
    completedAt: number,
    errorDetail = '',
  ) {
    storedTurn.status = status;
    storedTurn.completedAt = completedAt;
    const nextItems: StoredTurnItem[] = storedTurn.items.filter((item) => item.type === 'userMessage');
    const toolSummary = buildAcpToolSummary([...turnContext.toolRecords.values()]);
    if (toolSummary) {
      nextItems.push({
        type: 'timelineNotice',
        text: '',
        notice: toolSummary,
        completedAt,
      });
    }
    if (turnContext.assistantText.trim()) {
      nextItems.push({
        type: 'agentMessage',
        phase: 'final_answer',
        status: 'completed',
        text: turnContext.assistantText,
        completedAt,
      });
    }
    if (status === 'interrupted' || status === 'failed') {
      nextItems.push({
        type: 'timelineNotice',
        text: '',
        notice: {
          kind: 'turnStatus',
          status: status === 'interrupted' ? 'aborted' : 'failed',
          ...(errorDetail ? { detail: errorDetail } : {}),
        },
        completedAt,
      });
    }
    storedTurn.items = nextItems;
    if (turnContext.diffChunks.length) {
      const doc = createTurnDiffDocument(turnContext.threadId, turnContext.turnId, turnContext.diffChunks.join('\n'));
      if (doc) this.rememberTurnDiff(doc);
    }
    const meta = this.sessionMetadata.get(turnContext.threadId);
    if (meta) meta.updatedAt = new Date(completedAt).toISOString();
  }

  async steerTurn(): Promise<Record<string, any>> {
    throw new Error('antigravity_turn_steer_unsupported');
  }

  async stopTurn(expectedThreadId?: unknown) {
    const expected = String(expectedThreadId || '').trim();
    if (!expected && this.activeTurns.size > 1) throw new Error('thread_id_required');
    const turn = this.getActiveTurn(expected);
    if (!turn) {
      if (expected && this.activeTurns.size) throw new Error('turn_stop_mismatch');
      return { stopped: false };
    }
    if (expected && turn.threadId && expected !== turn.threadId) throw new Error('turn_stop_mismatch');
    turn.cancelRequested = true;
    turn.state = 'cancelling';
    this.writeRpc({
      jsonrpc: '2.0',
      method: 'session/cancel',
      params: { sessionId: turn.threadId },
    });
    return { stopped: true };
  }

  listApprovals(threadId: unknown, clientId?: string) {
    const targetThreadId = String(threadId || '').trim();
    const active = targetThreadId ? this.getActiveTurn(targetThreadId) : null;
    if (clientId && active) active.clientId = clientId;
    return {
      activeTurn: active ? {
        threadId: active.threadId,
        turnId: active.turnId,
        state: active.state,
      } : null,
      approvals: [...this.approvals.entries()]
        .filter(([, pending]) => !targetThreadId || pending.sessionId === targetThreadId)
        .map(([approvalId, pending]) => ({
          approvalId,
          threadId: pending.sessionId,
          kind: pending.kind,
          summary: pending.summary,
        })),
    };
  }

  async respondApproval(approvalId: unknown, approved: boolean, threadId?: unknown) {
    const key = String(approvalId);
    const pending = this.approvals.get(key);
    if (!pending) throw new Error('approval_not_found');
    const expectedThreadId = String(threadId || '').trim();
    if (expectedThreadId && pending.sessionId !== expectedThreadId) throw new Error('approval_thread_mismatch');

    const optionId = approved ? pending.allowOptionId : pending.rejectOptionId;
    this.writeRpc({
      jsonrpc: '2.0',
      id: pending.id,
      result: { outcome: { outcome: 'selected', optionId } },
    });
    this.approvals.delete(key);
    this.emitTurn('approval.resolved', {
      approvalId: key,
      kind: pending.kind,
      summary: pending.summary,
      approved: approved === true,
    }, this.getActiveTurn(pending.sessionId));
    return { approvalId: key, approved: approved === true };
  }

  getDesktopTurnOverrides() {
    return {};
  }

  async isLargeSession() {
    return false;
  }

  canOwnSession(threadId: unknown) {
    const cwd = this.sessionMetadata.get(String(threadId || '').trim())?.cwd;
    return Boolean(cwd && isAllowedWorkspace(this.allowedRoots, cwd));
  }

  async needsDesktopPermissionRecovery() {
    return false;
  }

  getActiveTurn(threadId?: unknown): ActiveTurnContext | null {
    const id = String(threadId || '').trim();
    if (id) return this.activeTurns.get(id) || null;
    return this.activeTurns.size === 1 ? this.activeTurns.values().next().value! : null;
  }

  async close() {
    this.activeTurns.clear();
    this.approvals.clear();
    this.loadedSessions.clear();
    const child = this.child;
    if (!child) return;
    const closed = new Promise<void>((resolveClose) => {
      const timer = setTimeout(resolveClose, 2_000);
      timer.unref?.();
      child.once('close', () => {
        clearTimeout(timer);
        resolveClose();
      });
    });
    this.handleExit(new Error('Antigravity ACP closed'), child);
    try { child.stdin?.end(); } catch {}
    try { child.kill(); } catch {}
    await closed;
  }

  private async ensureSessionLoaded(sessionId: string, knownCwd?: string): Promise<void> {
    if (this.loadedSessions.has(sessionId)) return;
    const existing = this.sessionLoadReads.get(sessionId);
    if (existing) return existing;

    const loading = (async () => {
      await this.ensureStarted();
      let cwd = knownCwd || this.sessionMetadata.get(sessionId)?.cwd || '';
      if (!cwd) {
        await this.listSessions();
        cwd = this.sessionMetadata.get(sessionId)?.cwd || '';
      }
      if (!cwd) throw new Error('session_not_found');
      const resolvedCwd = resolveAllowedWorkspace(this.allowedRoots, cwd);

      const capture: LoadCapture = { sessionId, updates: [] };
      this.loadCaptures.set(sessionId, capture);
      try {
        const loaded = await this.rpcRaw('session/load', {
          sessionId,
          cwd: resolvedCwd,
          mcpServers: [],
        });
        this.loadedSessions.add(sessionId);
        this.ingestSessionConfigResult(sessionId, loaded);
        if (!this.sessionTurns.has(sessionId) || this.sessionTurns.get(sessionId)!.length === 0) {
          const reconstructed = reconstructTurnsFromAcpUpdates(sessionId, capture.updates);
          if (reconstructed.turns.length) this.sessionTurns.set(sessionId, reconstructed.turns);
          if (reconstructed.contextUsage) this.sessionContextUsage.set(sessionId, reconstructed.contextUsage);
          this.savePersistedState();
        }
      } finally {
        this.loadCaptures.delete(sessionId);
      }
    })().finally(() => {
      if (this.sessionLoadReads.get(sessionId) === loading) this.sessionLoadReads.delete(sessionId);
    });

    this.sessionLoadReads.set(sessionId, loading);
    return loading;
  }

  private async applyAcpPermissionMode(sessionId: string, mode: PermissionMode) {
    const acpMode = mode === 'ask' ? 'default' : 'accept-edits';
    const currentMode = this.sessionConfigState.get(sessionId)?.mode;
    if (currentMode === acpMode) return;
    const result = await this.rpcRaw('session/set_config_option', {
      sessionId,
      configId: 'mode',
      value: acpMode,
    }).catch(() => null);
    if (result) this.ingestSessionConfigResult(sessionId, result);
    if (this.sandbox && mode === 'ask' && this.sessionConfigState.get(sessionId)?.mode !== acpMode) {
      throw new Error('antigravity_permission_mode_unavailable');
    }
  }

  private ingestSessionConfigResult(sessionId: string, result: JsonObject) {
    if (!result || typeof result !== 'object') return;
    if (result._meta?.antigravity?.tier) {
      this.tierInfo = {
        id: String(result._meta.antigravity.tier.id || ''),
        name: String(result._meta.antigravity.tier.name || ''),
      };
    }
    const catalog = buildModelCatalogFromAcp(result.configOptions, result.models);
    if (catalog.length) {
      this.modelCatalogCache = { expiresAt: Date.now() + 5 * 60_000, models: catalog };
    }
    const configOptions: JsonObject[] = Array.isArray(result.configOptions) ? result.configOptions : [];
    const modelValue = String(configOptions.find((c) => c.id === 'model')?.currentValue || '');
    const effortValue = String(configOptions.find((c) => c.id === 'thought_level')?.currentValue || '');
    const modeValue = String(
      configOptions.find((c) => c.id === 'mode')?.currentValue
      || result.modes?.currentModeId
      || 'default',
    );
    if (modelValue || effortValue || modeValue) {
      const prev = this.sessionConfigState.get(sessionId);
      this.sessionConfigState.set(sessionId, {
        model: modelValue || prev?.model || '',
        reasoningEffort: effortValue || prev?.reasoningEffort || 'high',
        mode: modeValue || prev?.mode || 'default',
      });
    }
  }

  private async rpcRaw<T = any>(
    method: string,
    params: JsonObject = {},
    timeoutMs = RPC_TIMEOUT_MS,
    skipEnsureStarted = false,
  ): Promise<T> {
    if (!skipEnsureStarted && (!this.ready || !this.child || this.child.killed)) await this.ensureStarted();
    const id = ++this.nextId;
    const promise = new Promise<T>((resolveRpc, rejectRpc) => {
      let timer: NodeJS.Timeout | null = null;
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          this.pending.delete(id);
          rejectRpc(new Error(`Antigravity RPC timeout: ${method}`));
        }, timeoutMs);
        timer.unref?.();
      }
      this.pending.set(id, { method, resolve: resolveRpc, reject: rejectRpc, timer });
    });
    try {
      this.writeRpc({ jsonrpc: '2.0', id, method, params });
    } catch (error) {
      const pending = this.pending.get(id);
      if (pending) {
        if (pending.timer) clearTimeout(pending.timer);
        this.pending.delete(id);
        pending.reject(error instanceof Error ? error : new Error(String(error)));
      }
    }
    return promise;
  }

  private writeRpc(message: JsonObject) {
    if (!this.child?.stdin?.writable) throw new Error('antigravity_acp_offline');
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private handleLine(line: string) {
    let message: JsonObject;
    try { message = JSON.parse(line); } catch { return; }
    if (!message || typeof message !== 'object' || Array.isArray(message)) return;
    if (message.id != null && typeof message.method === 'string') {
      this.handleServerRequest(message);
      return;
    }
    if (message.id != null && (Object.hasOwn(message, 'result') || Object.hasOwn(message, 'error'))
      && this.pending.has(message.id)) {
      const pending = this.pending.get(message.id)!;
      this.pending.delete(message.id);
      if (pending.timer) clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error(message.error.message || JSON.stringify(message.error)));
      else pending.resolve(Object.hasOwn(message, 'result') ? message.result : message);
      return;
    }
    if (message.method === 'session/update') {
      this.handleSessionUpdate(message.params || {});
    }
  }

  private handleServerRequest(message: JsonObject) {
    const method = String(message.method || '');
    const params = message.params || {};
    if (method !== 'session/request_permission') {
      this.writeRpc({
        jsonrpc: '2.0',
        id: message.id,
        error: { code: -32601, message: `Unsupported ACP request: ${method}` },
      });
      return;
    }
    const sessionId = String(params.sessionId || '').trim();
    const options: JsonObject[] = Array.isArray(params.options) ? params.options : [];
    const allowOption = options.find(opt => opt.kind === 'allow_once')
      || options.find(opt => /allow/i.test(String(opt.kind || opt.optionId || ''))) || options[0];
    const rejectOption = options.find((opt) => /reject|deny/i.test(String(opt.kind || opt.optionId || ''))) || options.at(-1) || allowOption;
    const allowOptionId = String(allowOption?.optionId || 'allow');
    const rejectOptionId = String(rejectOption?.optionId || 'deny');
    const mode = this.sessionPermissionModes.get(sessionId) || 'ask';
    const searchOption = options.find(opt => opt.kind === 'allow_once');
    const searchTool = params.toolCall?.name;
    const approvedSearch = this.webSearch && this.getActiveTurn(sessionId) && searchOption && searchTool === 'search_web';
    if ((mode === 'full' && this.allowFullAccess) || approvedSearch) {
      this.writeRpc({
        jsonrpc: '2.0',
        id: message.id,
        result: { outcome: { outcome: 'selected', optionId: allowOptionId } },
      });
      return;
    }

    const toolCall = params.toolCall || {};
    const kind = mapAcpApprovalKind(toolCall);
    const summary = formatAcpApprovalSummary(toolCall, SUMMARY_LIMIT);
    const approvalId = String(message.id);
    this.approvals.set(approvalId, {
      id: message.id,
      sessionId,
      kind,
      summary,
      allowOptionId,
      rejectOptionId,
      params,
    });
    const active = this.getActiveTurn(sessionId);
    this.emit('turn-event', {
      clientId: active?.clientId,
      requestId: active?.requestId,
      event: 'approval.requested',
      payload: {
        approvalId,
        threadId: sessionId,
        turnId: active?.turnId || '',
        kind,
        summary,
      },
    });
  }

  private handleSessionUpdate(params: JsonObject) {
    const sessionId = String(params.sessionId || '').trim();
    const update = params.update;
    if (!sessionId || !update || typeof update !== 'object') return;

    const capture = this.loadCaptures.get(sessionId);
    if (capture) {
      capture.updates.push(update);
      if (update.sessionUpdate === 'session_info_update' && update.title && !this.sessionTitles.has(sessionId)) {
        const meta = this.sessionMetadata.get(sessionId);
        if (meta) meta.title = String(update.title);
      }
      return;
    }

    const updateType = String(update.sessionUpdate || '');
    if (updateType === 'session_info_update' && update.title) {
      const title = String(update.title).trim();
      if (title && !this.sessionTitles.has(sessionId)) {
        const meta = this.sessionMetadata.get(sessionId);
        if (meta) meta.title = title;
      }
      return;
    }
    if (updateType === 'usage_update') {
      const usage = normalizeContextUsage({
        tokens: update.used,
        contextWindow: update.size,
        updatedAt: Date.now(),
      });
      if (usage) this.sessionContextUsage.set(sessionId, usage);
      return;
    }
    if (updateType === 'current_mode_update' && update.currentModeId) {
      const prev = this.sessionConfigState.get(sessionId);
      this.sessionConfigState.set(sessionId, {
        model: prev?.model || '',
        reasoningEffort: prev?.reasoningEffort || 'high',
        mode: String(update.currentModeId),
      });
      return;
    }

    const active = this.getActiveTurn(sessionId);
    if (!active) return;

    if (updateType === 'agent_thought_chunk') {
      const text = extractChunkText(update.content);
      if (text) this.emitTurn('turn.reasoning', { text }, active);
      return;
    }
    if (updateType === 'agent_message_chunk') {
      const delta = extractChunkText(update.content);
      if (!delta) return;
      active.assistantText += delta;
      this.emitTurn('turn.delta', {
        delta,
        phase: 'final_answer',
        itemId: active.itemId,
      }, active);
      return;
    }
    if (updateType === 'plan' && Array.isArray(update.entries)) {
      const plan = summarizePlanSteps(update.entries);
      if (plan) this.emitTurn('turn.progress', { plan }, active);
      return;
    }
    if (updateType === 'tool_call' || updateType === 'tool_call_update') {
      const toolId = String(update.toolCallId || update.name || `tool-${active.toolRecords.size}`);
      const status = String(update.status || 'in_progress');
      const existing = active.toolRecords.get(toolId);
      const record: AcpToolRecord = {
        id: toolId,
        name: String(update.name || existing?.name || 'tool'),
        kind: String(update.kind || existing?.kind || ''),
        title: String(update.title || existing?.title || update.name || ''),
        status,
        diff: extractToolDiff(update) || existing?.diff,
      };
      active.toolRecords.set(toolId, record);
      if (record.diff && !active.diffChunks.includes(record.diff)) {
        active.diffChunks.push(record.diff);
        const files = summarizeUnifiedDiff(active.diffChunks.join('\n'));
        if (files) this.emitTurn('turn.progress', { files }, active);
      }
      const detail = formatToolDetail(record);
      if (status === 'completed' || status === 'failed') {
        this.emitTurn('tool.completed', { type: record.kind || record.name, status, detail }, active);
      } else if (!existing || status === 'in_progress') {
        this.emitTurn('tool.started', { type: record.kind || record.name, status, detail }, active);
      }
    }
  }

  private emitTurn(event: string, payload: JsonObject, active: ActiveTurnContext | null) {
    if (!active) return;
    this.emit('turn-event', {
      clientId: active.clientId,
      requestId: active.requestId,
      event,
      payload: {
        ...payload,
        threadId: active.threadId,
        turnId: active.turnId,
      },
    });
  }

  private clearApprovalsForThread(threadId: string) {
    for (const [id, pending] of this.approvals) {
      if (pending.sessionId === threadId) {
        this.approvals.delete(id);
        this.writeRpc({
          jsonrpc: '2.0',
          id: pending.id,
          result: { outcome: { outcome: 'cancelled' } },
        });
      }
    }
  }

  private rememberTurnDiff(document: TurnDiffDocument) {
    const key = turnDiffKey(document.threadId, document.turnId);
    this.turnDiffs.delete(key);
    this.turnDiffs.set(key, document);
    while (this.turnDiffs.size > MAX_CACHED_TURN_DIFFS) {
      const oldest = this.turnDiffs.keys().next().value;
      if (oldest === undefined) break;
      this.turnDiffs.delete(oldest);
    }
  }

  private handleExit(error: Error, child = this.child) {
    if (!child || this.child !== child) return;
    this.child = null;
    this.ready = false;
    this.readyPromise = null;
    this.loadedSessions.clear();
    for (const pending of this.pending.values()) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    this.approvals.clear();
    for (const active of this.activeTurns.values()) {
      this.emitTurn('turn.error', { error: publicError(error), terminal: true }, active);
    }
    this.activeTurns.clear();
  }

  private loadPersistedState() {
    if (!this.sessionStorePath) return;
    try {
      const raw = JSON.parse(readFileSync(this.sessionStorePath, 'utf8')) as Partial<PersistedState>;
      if (raw?.version !== 1) return;
      if (raw.titles && typeof raw.titles === 'object') {
        for (const [id, title] of Object.entries(raw.titles)) {
          if (id && typeof title === 'string' && title.trim()) this.sessionTitles.set(id, title.trim());
        }
      }
      if (raw.permissionModes && typeof raw.permissionModes === 'object') {
        for (const [id, mode] of Object.entries(raw.permissionModes)) {
          if (id && PERMISSION_MODES.includes(mode)) {
            this.sessionPermissionModes.set(id, mode === 'full' && !this.allowFullAccess ? 'ask' : mode);
          }
        }
      }
      if (raw.turns && typeof raw.turns === 'object') {
        for (const [id, turns] of Object.entries(raw.turns)) {
          if (id && Array.isArray(turns)) {
            this.sessionTurns.set(id, turns.slice(0, MAX_STORED_TURNS_PER_SESSION));
          }
        }
      }
      if (raw.contextUsage && typeof raw.contextUsage === 'object') {
        for (const [id, usage] of Object.entries(raw.contextUsage)) {
          const normalized = normalizeContextUsage(usage);
          if (id && normalized) this.sessionContextUsage.set(id, normalized);
        }
      }
    } catch {
      // Missing or invalid state file starts cleanly without blocking startup.
    }
  }

  private savePersistedState() {
    if (!this.sessionStorePath) return;
    const recentSessionIds = new Set([...this.sessionTurns.keys()].slice(-MAX_STORED_SESSIONS));
    const doc: PersistedState = {
      version: 1,
      titles: Object.fromEntries([...this.sessionTitles.entries()].slice(-MAX_STORED_SESSIONS)),
      permissionModes: Object.fromEntries([...this.sessionPermissionModes.entries()].slice(-MAX_STORED_SESSIONS)),
      turns: Object.fromEntries(
        [...this.sessionTurns.entries()]
          .filter(([id]) => recentSessionIds.has(id))
          .map(([id, turns]) => [id, turns.slice(0, MAX_STORED_TURNS_PER_SESSION)]),
      ),
      contextUsage: Object.fromEntries([...this.sessionContextUsage.entries()].slice(-MAX_STORED_SESSIONS)),
    };
    try {
      mkdirSync(dirname(this.sessionStorePath), { recursive: true, mode: 0o700 });
      const tmp = `${this.sessionStorePath}.${process.pid}.tmp`;
      rmSync(tmp, { force: true });
      writeFileSync(tmp, `${JSON.stringify(doc)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      renameSync(tmp, this.sessionStorePath);
      try { chmodSync(this.sessionStorePath, 0o600); } catch { /* Windows ACLs apply */ }
    } catch {
      // Non-fatal persistence failure should not abort live turns.
    }
  }
}

async function readPromptImageBlock(filePath: string) {
  const details = await stat(filePath);
  if (!details.isFile() || details.size <= 0 || details.size > MAX_IMAGE_BYTES) {
    throw new Error('attachment_not_found');
  }
  const mimeType = MIME_BY_EXT.get(extname(filePath).toLowerCase()) || 'image/png';
  const handle = await open(filePath, 'r');
  try {
    const bytes = await readBoundedFile(handle, MAX_IMAGE_BYTES, 'attachment', details);
    return { type: 'image', data: bytes.toString('base64'), mimeType };
  } finally {
    await handle.close();
  }
}

function extractChunkText(content: any): string {
  if (!content) return '';
  if (typeof content === 'string') return content;
  if (typeof content.text === 'string') return content.text;
  if (Array.isArray(content)) return content.map(extractChunkText).filter(Boolean).join('\n');
  return '';
}

function mapAcpModeToPermission(mode: string): PermissionMode {
  return mode === 'accept-edits' ? 'auto' : 'ask';
}

function mapAcpApprovalKind(toolCall: JsonObject) {
  const kind = String(toolCall?.kind || '').toLowerCase();
  const name = String(toolCall?.name || '').toLowerCase();
  if (kind === 'execute' || /command|shell/.test(name)) return 'command';
  if (kind === 'edit' || /write|edit|replace|patch/.test(name)) return 'file-change';
  if (/mcp/.test(name)) return 'mcp-tool';
  return 'action';
}

function formatAcpApprovalSummary(toolCall: JsonObject, limit: number) {
  const name = String(toolCall?.name || 'tool').trim();
  const title = String(toolCall?.title || '').trim();
  const input = toolCall?.rawInput || toolCall?.args;
  const cmd = typeof input?.CommandLine === 'string' ? input.CommandLine
    : typeof input?.command === 'string' ? input.command
      : typeof input?.TargetFile === 'string' ? input.TargetFile
        : typeof input?.path === 'string' ? input.path : '';
  const detail = cmd || (title && title !== name ? title : '');
  const summary = detail ? `${name} · ${detail}` : name;
  return summary.slice(0, limit);
}

function extractToolDiff(update: JsonObject): string {
  if (typeof update?.diff === 'string' && update.diff.trim()) return update.diff;
  if (typeof update?.rawOutput?.diff === 'string' && update.rawOutput.diff.trim()) return update.rawOutput.diff;
  return '';
}

function formatToolDetail(record: AcpToolRecord) {
  const base = record.title && record.title !== record.name ? `${record.name} · ${record.title}` : record.name;
  return base.slice(0, 140);
}

function buildAcpToolSummary(records: AcpToolRecord[]) {
  if (!records.length) return undefined;
  const counts = { commands: 0, edits: 0, searches: 0, connectedTools: 0, other: 0 };
  for (const record of records) {
    const kind = record.kind.toLowerCase();
    const name = record.name.toLowerCase();
    if (kind === 'execute' || /run_command|exec/.test(name)) counts.commands += 1;
    else if (kind === 'edit' || /write|edit|replace|patch/.test(name)) counts.edits += 1;
    else if (kind === 'search' || /search|grep|find|web/.test(name)) counts.searches += 1;
    else if (/mcp/.test(name)) counts.connectedTools += 1;
    else counts.other += 1;
  }
  return {
    kind: 'toolSummary',
    total: records.length,
    ...Object.fromEntries(Object.entries(counts).filter(([, count]) => count > 0)),
  };
}

export function reconstructTurnsFromAcpUpdates(sessionId: string, updates: JsonObject[]) {
  const chronologicalTurns: StoredTurn[] = [];
  let currentTurn: StoredTurn | null = null;
  let currentTools: AcpToolRecord[] = [];
  let contextUsage: ContextUsage | undefined;
  let index = 0;

  const flushTurn = () => {
    if (!currentTurn) return;
    const summary = buildAcpToolSummary(currentTools);
    if (summary) {
      const assistantIdx = currentTurn.items.findIndex((item) => item.type === 'agentMessage');
      const noticeItem: StoredTurnItem = { type: 'timelineNotice', text: '', notice: summary };
      if (assistantIdx >= 0) currentTurn.items.splice(assistantIdx, 0, noticeItem);
      else currentTurn.items.push(noticeItem);
    }
    chronologicalTurns.push(currentTurn);
    currentTurn = null;
    currentTools = [];
  };

  for (const update of updates) {
    const type = String(update.sessionUpdate || '');
    if (type === 'usage_update') {
      const normalized = normalizeContextUsage({ tokens: update.used, contextWindow: update.size });
      if (normalized) contextUsage = normalized;
      continue;
    }
    if (type === 'user_message_chunk') {
      flushTurn();
      const text = extractChunkText(update.content);
      currentTurn = {
        id: `${sessionId}:turn:${++index}`,
        status: 'completed',
        startedAt: null,
        completedAt: null,
        items: text ? [{ type: 'userMessage', text }] : [],
      };
      continue;
    }
    if (!currentTurn) continue;
    if (type === 'agent_message_chunk') {
      const text = extractChunkText(update.content);
      if (!text) continue;
      const last = currentTurn.items.at(-1);
      if (last && last.type === 'agentMessage') {
        last.text = `${String(last.text || '')}${text}`;
      } else {
        currentTurn.items.push({
          type: 'agentMessage',
          phase: 'final_answer',
          status: 'completed',
          text,
        });
      }
    } else if (type === 'tool_call' || type === 'tool_call_update') {
      const id = String(update.toolCallId || update.name || currentTools.length);
      const existing = currentTools.find((tool) => tool.id === id);
      const next: AcpToolRecord = {
        id,
        name: String(update.name || existing?.name || 'tool'),
        kind: String(update.kind || existing?.kind || ''),
        title: String(update.title || existing?.title || ''),
        status: String(update.status || 'completed'),
      };
      if (existing) Object.assign(existing, next);
      else currentTools.push(next);
    }
  }
  flushTurn();

  return {
    turns: chronologicalTurns.reverse().slice(0, MAX_STORED_TURNS_PER_SESSION),
    contextUsage,
  };
}

export function buildModelCatalogFromAcp(
  configOptions: unknown,
  modelsField: unknown,
): AntigravityModelOption[] {
  const options: JsonObject[] = Array.isArray(configOptions) ? configOptions : [];
  const modelOption = options.find((opt) => opt?.id === 'model');
  const thoughtOption = options.find((opt) => opt?.id === 'thought_level');
  const modelEntries: JsonObject[] = Array.isArray(modelOption?.options) ? modelOption.options : [];
  const thoughtEntries: JsonObject[] = Array.isArray(thoughtOption?.options) ? thoughtOption.options : [];
  const availableModels: JsonObject[] = Array.isArray((modelsField as JsonObject)?.availableModels)
    ? (modelsField as JsonObject).availableModels
    : [];
  const defaultModelValue = String(modelOption?.currentValue || '');
  const defaultEffortValue = String(thoughtOption?.currentValue || 'high');
  const allEffortIds = thoughtEntries.map((entry) => String(entry.value || '')).filter(Boolean);

  if (!modelEntries.length) return [];

  return modelEntries.map((entry, idx) => {
    const modelId = String(entry.value || '').trim();
    const displayName = String(entry.name || modelId).trim();
    const matchedEfforts = allEffortIds.filter((effort) => (
      availableModels.some((m) => String(m.modelId || '') === `${modelId}-${effort}`)
    ));
    const efforts = (matchedEfforts.length ? matchedEfforts : [defaultEffortValue || 'high'])
      .map((effort) => ({
        reasoningEffort: effort,
        description: EFFORT_LABELS[effort] || effort,
      }));
    const defaultReasoningEffort = efforts.some((e) => e.reasoningEffort === defaultEffortValue)
      ? defaultEffortValue
      : efforts[0].reasoningEffort;
    return {
      model: modelId,
      displayName,
      description: String(entry.description || ''),
      supportedReasoningEfforts: efforts,
      defaultReasoningEffort,
      serviceTiers: [{ id: 'default', name: 'Standard', description: '' }],
      defaultServiceTier: 'default',
      isDefault: defaultModelValue ? modelId === defaultModelValue : idx === 0,
    };
  }).filter((model) => Boolean(model.model));
}

export function parseCliModelsOutput(stdout: string): AntigravityModelOption[] {
  const grouped = new Map<string, { displayName: string; efforts: Set<string> }>();
  const lines = String(stdout || '').split(/\r?\n/);
  for (const line of lines) {
    const match = /^([A-Za-z0-9._-]+)\t+(.+)$/.exec(line.trim());
    if (!match) continue;
    const slug = match[1];
    const label = match[2].trim();
    const effortMatch = /^(.*)-(low|medium|high|xhigh|max)$/.exec(slug);
    const labelSuffix = /\((Low|Medium|High|XHigh|Extra|Max)\)$/.exec(label);
    const baseId = effortMatch ? effortMatch[1] : slug;
    const baseName = labelSuffix ? label.slice(0, labelSuffix.index).trim() : label;
    const effort = effortMatch ? effortMatch[2] : 'high';
    const current = grouped.get(baseId) || { displayName: baseName, efforts: new Set<string>() };
    current.efforts.add(effort);
    grouped.set(baseId, current);
  }
  const effortOrder = ['low', 'medium', 'high', 'xhigh', 'max'];
  const entries = [...grouped.entries()];
  return entries.map(([model, info], idx) => {
    const sortedEfforts = [...info.efforts].sort((a, b) => effortOrder.indexOf(a) - effortOrder.indexOf(b));
    return {
      model,
      displayName: info.displayName,
      description: '',
      supportedReasoningEfforts: sortedEfforts.map((effort) => ({
        reasoningEffort: effort,
        description: EFFORT_LABELS[effort] || effort,
      })),
      defaultReasoningEffort: sortedEfforts.includes('high') ? 'high' : sortedEfforts[0],
      serviceTiers: [{ id: 'default', name: 'Standard', description: '' }],
      defaultServiceTier: 'default',
      isDefault: idx === 0,
    };
  });
}

function defaultFallbackModels(): AntigravityModelOption[] {
  return [{
    model: 'gemini-4-neon',
    displayName: 'Gemini 4 Neon',
    description: '',
    supportedReasoningEfforts: [
      { reasoningEffort: 'low', description: 'Low' },
      { reasoningEffort: 'medium', description: 'Medium' },
      { reasoningEffort: 'high', description: 'High' },
      { reasoningEffort: 'xhigh', description: 'Extra' },
    ],
    defaultReasoningEffort: 'high',
    serviceTiers: [{ id: 'default', name: 'Standard', description: '' }],
    defaultServiceTier: 'default',
    isDefault: true,
  }];
}

function normalizeReasoningEffort(model: AntigravityModelOption, value: unknown) {
  const requested = String(value || '').trim();
  const supported = model.supportedReasoningEfforts.map((o) => o.reasoningEffort);
  if (supported.includes(requested)) return requested;
  if (supported.includes(model.defaultReasoningEffort)) return model.defaultReasoningEffort;
  return supported[0] || 'high';
}

function parseCursorOffset(cursor: unknown) {
  const match = /^acp:(\d+)$/.exec(String(cursor || '').trim());
  return match ? Number.parseInt(match[1], 10) : 0;
}

function turnDiffKey(threadId: string, turnId: string) {
  return `${threadId}\0${turnId}`;
}

export const internals = {
  buildModelCatalogFromAcp,
  normalizeAcpCwd,
  parseCliModelsOutput,
  reconstructTurnsFromAcpUpdates,
};
