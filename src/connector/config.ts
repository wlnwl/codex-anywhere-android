import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { normalizeAuthDeviceId } from '../shared/auth.js';
import { normalizeBridgeUrl } from '../shared/protocol.js';
import { PERMISSION_MODES, type PermissionMode } from '../shared/permission-mode.js';

export type ConnectorAgent = 'codex' | 'antigravity';

export type ConnectorConfig = {
  token: string;
  url: string;
  deviceId: string;
  deviceLabel: string;
  agent: ConnectorAgent;
  collaborationAgent: ConnectorAgent | 'claude-code';
  claudeBin: string;
  mode: 'desktop' | 'headless';
  codexBin: string;
  antigravityBin: string;
  antigravityAppDataDir: string;
  stateDir: string;
  allowedRoots: string[];
  collaborationRoots: string[];
  networkAccess: boolean;
  allowFullAccess: boolean;
  defaultPermissionMode: PermissionMode;
  collaborationPermissionMode?: PermissionMode;
  allowAnyFileDownload: boolean;
};

export function loadConnectorConfig(
  environment: NodeJS.ProcessEnv = process.env,
  workingDirectory = process.cwd(),
  platform = process.platform,
): ConnectorConfig {
  const token = String(environment.BRIDGE_CONNECTOR_TOKEN || '');
  if (token.length < 32) {
    throw new Error('BRIDGE_CONNECTOR_TOKEN must contain at least 32 characters');
  }

  const configuredAllowedRoots = String(environment.CODEX_ALLOWED_ROOTS || '')
    .split(delimiter)
    .map((value) => value.trim())
    .filter(Boolean);

  const deviceId = normalizeAuthDeviceId(environment.BRIDGE_DEVICE_ID);
  const deviceLabel = String(environment.BRIDGE_DEVICE_LABEL || deviceId)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, 80) || deviceId;
  const configuredAgent = String(environment.BRIDGE_AGENT || 'codex').trim().toLowerCase();
  if (configuredAgent !== 'codex' && configuredAgent !== 'antigravity') {
    throw new Error('BRIDGE_AGENT must be codex or antigravity');
  }
  const agent: ConnectorAgent = configuredAgent;
  const collaborationAgent = environment.BRIDGE_COLLAB_AGENT?.trim().toLowerCase() || agent;
  if (collaborationAgent !== agent && collaborationAgent !== 'claude-code') {
    throw new Error('BRIDGE_COLLAB_AGENT must match BRIDGE_AGENT or be claude-code');
  }
  const configuredMode = String(environment.CODEX_CONNECTOR_MODE || '').trim().toLowerCase();
  if (configuredMode && configuredMode !== 'desktop' && configuredMode !== 'headless') {
    throw new Error('CODEX_CONNECTOR_MODE must be desktop or headless');
  }
  const configuredStateDir = String(environment.BRIDGE_STATE_DIR || '').trim();
  const stateDir = configuredStateDir
    ? resolve(configuredStateDir)
    : agent === 'antigravity'
      ? join(homedir(), '.aianywhere', 'antigravity')
      : join(homedir(), '.aianywhere');

  const allowFullAccess = environment.CODEX_ALLOW_FULL_ACCESS === '1';
  function configuredPermission(name: string): PermissionMode | undefined {
    const value = environment[name]?.trim() as PermissionMode | undefined;
    if (!value) return undefined;
    if (!PERMISSION_MODES.includes(value)) throw new Error(name + ' must be ask, auto or full');
    return value === 'full' && !allowFullAccess ? undefined : value;
  }

  return {
    token,
    url: normalizeBridgeUrl(environment.BRIDGE_URL || 'ws://127.0.0.1:3300/ws'),
    deviceId,
    deviceLabel,
    agent,
    collaborationAgent,
    claudeBin: environment.CLAUDE_BIN?.trim() || 'claude',
    mode: configuredMode === 'desktop' || configuredMode === 'headless'
      ? configuredMode : agent === 'antigravity' ? 'headless' : platform === 'win32' ? 'desktop' : 'headless',
    codexBin: String(environment.CODEX_BIN || 'codex').trim() || 'codex',
    antigravityBin: String(environment.ANTIGRAVITY_BIN || 'agy').trim() || 'agy',
    antigravityAppDataDir: String(environment.ANTIGRAVITY_APP_DATA_DIR || '').trim(),
    stateDir,
    allowedRoots: configuredAllowedRoots.length ? configuredAllowedRoots : [workingDirectory],
    collaborationRoots: String(environment.BRIDGE_COLLAB_ROOTS || '')
      .split(delimiter).map(value => value.trim()).filter(Boolean),
    networkAccess: environment.CODEX_NETWORK_ACCESS === '1',
    allowFullAccess,
    defaultPermissionMode: configuredPermission('BRIDGE_DEFAULT_PERMISSION_MODE') ?? 'ask',
    collaborationPermissionMode: configuredPermission('BRIDGE_COLLAB_PERMISSION_MODE'),
    allowAnyFileDownload: environment.CODEX_ALLOW_ANY_FILE_DOWNLOAD === '1',
  };
}
