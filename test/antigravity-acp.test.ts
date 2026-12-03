import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { createInterface } from 'node:readline';
import {
  AntigravityAcpServer,
  antigravitySessionStorePath,
  internals,
  normalizeAcpCwd,
} from '../src/connector/antigravity-acp.js';
import { resolveAntigravityExecutable } from '../src/connector/antigravity-executable.js';
import { loadConnectorConfig } from '../src/connector/config.js';
import { createRequestHandler } from '../src/connector/request-handler.js';

const TOKEN = 'a'.repeat(32);

type RpcCall = { method: string; params: Record<string, any> };

function createMockAcpHarness(options: {
  sessions?: Array<{ sessionId: string; cwd: string; title?: string; updatedAt?: string }>;
  replayUpdates?: Record<string, any[]>;
  modelsCliOutput?: string;
  onPrompt?: (ctx: {
    params: Record<string, any>;
    sendNotification: (method: string, params: Record<string, any>) => void;
    sendServerRequest: (id: string, method: string, params: Record<string, any>) => Promise<any>;
    waitForCancel: Promise<void>;
  }) => Promise<Record<string, any>>;
} = {}) {
  const rpcCalls: RpcCall[] = [];
  const execCalls: Array<{ file: string; args: string[] }> = [];
  const deletedIds: string[] = [];
  const launches: string[][] = [];
  let spawnCount = 0;

  const configOptions = [
    {
      id: 'model',
      currentValue: 'gemini-4-neon',
      options: [
        { value: 'gemini-4-neon', name: 'Gemini 4 Neon', description: 'Flagship reasoning' },
        { value: 'orchestrator', name: 'Orchestrator', description: 'Routing agent' },
      ],
    },
    {
      id: 'thought_level',
      currentValue: 'high',
      options: [
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' },
        { value: 'high', name: 'High' },
        { value: 'xhigh', name: 'Extra High' },
      ],
    },
    {
      id: 'mode',
      currentValue: 'default',
      options: [
        { value: 'default', name: 'Ask' },
        { value: 'accept-edits', name: 'Accept Edits' },
      ],
    },
  ];

  const modelsField = {
    availableModels: [
      { modelId: 'gemini-4-neon-low' },
      { modelId: 'gemini-4-neon-medium' },
      { modelId: 'gemini-4-neon-high' },
      { modelId: 'gemini-4-neon-xhigh' },
      { modelId: 'orchestrator' },
    ],
  };

  const spawnFn = ((_command: string, args: string[]) => {
    launches.push(args);
    spawnCount += 1;
    const child = new EventEmitter() as any;
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.killed = false;
    const pendingServerRequests = new Map<string | number, (response: any) => void>();
    const cancelResolvers = new Map<string, () => void>();

    const writeLine = (payload: Record<string, any>) => {
      child.stdout.write(`${JSON.stringify(payload)}\n`);
    };

    const sendNotification = (method: string, params: Record<string, any>) => {
      writeLine({ jsonrpc: '2.0', method, params });
    };

    const sendServerRequest = (id: string, method: string, params: Record<string, any>) => new Promise((resolveReq) => {
      pendingServerRequests.set(id, resolveReq);
      writeLine({ jsonrpc: '2.0', id, method, params });
    });

    child.kill = () => {
      if (child.killed) return true;
      child.killed = true;
      queueMicrotask(() => child.emit('close', 0, null));
      return true;
    };

    const rl = createInterface({ input: child.stdin });
    rl.on('line', async (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && msg.method === undefined) {
        const resolver = pendingServerRequests.get(msg.id);
        if (resolver) {
          pendingServerRequests.delete(msg.id);
          resolver(msg);
        }
        return;
      }

      const method = String(msg.method || '');
      const params = msg.params || {};
      rpcCalls.push({ method, params });

      if (msg.id === undefined) {
        if (method === 'session/cancel') {
          cancelResolvers.get(String(params.sessionId || ''))?.();
        }
        return;
      }

      const reply = (result: any) => writeLine({ jsonrpc: '2.0', id: msg.id, result });

      if (method === 'initialize') {
        reply({
          protocolVersion: 1,
          agentInfo: { name: 'Antigravity ACP Server', version: '1.5.21' },
        });
        return;
      }
      if (method === 'session/list') {
        reply({ sessions: options.sessions || [] });
        return;
      }
      if (method === 'session/new') {
        const newSessionId = `sess-new-${spawnCount}`;
        reply({
          sessionId: newSessionId,
          _meta: { antigravity: { tier: { id: 'pro', name: 'Google AI Pro' } } },
          configOptions,
          models: modelsField,
        });
        return;
      }
      if (method === 'session/load') {
        const sessionId = String(params.sessionId || '');
        const updates = options.replayUpdates?.[sessionId] || [];
        for (const update of updates) {
          sendNotification('session/update', { sessionId, update });
        }
        reply({
          _meta: { antigravity: { tier: { id: 'pro', name: 'Google AI Pro' } } },
          configOptions,
          models: modelsField,
        });
        return;
      }
      if (method === 'session/set_config_option') {
        const target = configOptions.find((entry) => entry.id === params.configId);
        if (target) target.currentValue = String(params.value || '');
        reply({ configOptions });
        return;
      }
      if (method === 'session/prompt') {
        const sessionId = String(params.sessionId || '');
        let onCancel!: () => void;
        const waitForCancel = new Promise<void>((res) => { onCancel = res; });
        cancelResolvers.set(sessionId, onCancel);
        try {
          const result = options.onPrompt
            ? await options.onPrompt({ params, sendNotification, sendServerRequest, waitForCancel })
            : { stopReason: 'end_turn', usage: { inputTokens: 12, outputTokens: 24 } };
          reply(result);
        } finally {
          cancelResolvers.delete(sessionId);
        }
        return;
      }
      if (method === 'session/close') {
        reply({});
        return;
      }
      writeLine({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Unknown method: ${method}` } });
    });

    return child;
  }) as any;

  const execFileFn = ((file: string, args: string[], _opts: any, cb?: any) => {
    const callback = typeof _opts === 'function' ? _opts : cb;
    const argList = Array.isArray(args) ? args : [];
    execCalls.push({ file, args: argList });
    if (argList[0] === 'models') {
      callback(null, options.modelsCliOutput || 'gemini-4-neon-high\tGemini 4 Neon (High)\norchestrator\tOrchestrator\n', '');
      return {} as any;
    }
    if (argList[0] === 'conversations' && argList[1] === 'clean') {
      deletedIds.push(String(argList.at(-1) || ''));
      callback(null, '', '');
      return {} as any;
    }
    callback(new Error(`Unexpected exec: ${argList.join(' ')}`), '', '');
    return {} as any;
  }) as any;

  return { rpcCalls, execCalls, deletedIds, launches, spawnFn, execFileFn, getSpawnCount: () => spawnCount };
}

test('the dedicated ACP runtime skips permission prompts only with local full access', async () => {
  for (const [allowFullAccess, skipPermissions, expected] of [[false, true, false], [true, false, false], [true, true, true]]) {
    const harness = createMockAcpHarness();
    const runtime = new AntigravityAcpServer({ ...harness, allowFullAccess, skipPermissions });
    try {
      await runtime.ensureStarted();
      assert.equal(harness.launches[0].includes('--dangerously-skip-permissions'), expected);
    } finally { await runtime.close(); }
  }
});

test('an ACP full-access chat selects one-time approval without a phone prompt or a process-wide override', { timeout: 4000 }, async () => {
  let selected: string | undefined;
  const harness = createMockAcpHarness({ onPrompt: async ({ params, sendServerRequest }) => {
    const response = await sendServerRequest('permission1', 'session/request_permission', {
      sessionId: params.sessionId, toolCall: { kind: 'execute' }, options: [
        { kind: 'allow_always', optionId: 'persist' }, { kind: 'allow_once', optionId: 'once' }, { kind: 'reject_once', optionId: 'deny' },
      ],
    });
    selected = response.result.outcome.optionId;
    return { stopReason: 'end_turn' };
  } });
  const runtime = new AntigravityAcpServer({ ...harness, allowFullAccess: true });
  try {
    const done = new Promise<void>((resolve, reject) => runtime.on('turn-event', ({ event }) => {
      if (event === 'approval.requested') reject(new Error('unexpected approval prompt'));
      if (event === 'turn.ended') resolve();
    }));
    await runtime.startTurn({ cwd: process.cwd(), text: 'Run a command', permissionMode: 'full' });
    await done;
    assert.equal(selected, 'once');
    assert.equal(harness.launches[0].includes('--dangerously-skip-permissions'), false);
  } finally { await runtime.close(); }
});

test('collaboration web search grants a single native lookup while other AGY tools still require approval', { timeout: 4000 }, async () => {
  const decisions: string[] = [];
  const harness = createMockAcpHarness({ onPrompt: async ({ params, sendServerRequest }) => {
    for (const name of ['search_web', 'run_command']) {
      const response = await sendServerRequest(name, 'session/request_permission', {
        sessionId: params.sessionId, toolCall: { name }, options: [
          { kind: 'allow_once', optionId: 'once' }, { kind: 'reject_once', optionId: 'deny' },
        ],
      });
      decisions.push(response.result.outcome.optionId);
    }
    return { stopReason: 'end_turn' };
  } });
  const runtime = new AntigravityAcpServer({ ...harness, webSearch: true });
  try {
    const done = new Promise<void>(resolve => runtime.on('turn-event', ({ event, payload }) => {
      if (event === 'approval.requested') void runtime.respondApproval(payload.approvalId, false, payload.threadId);
      if (event === 'turn.ended') resolve();
    }));
    await runtime.startTurn({ cwd: process.cwd(), text: 'Check a web reference', permissionMode: 'ask' });
    await done;
    assert.deepEqual(decisions, ['once', 'deny']);
    assert.ok(!harness.launches[0].includes('--dangerously-skip-permissions'));
  } finally { await runtime.close(); }
});

test('loadConnectorConfig supports BRIDGE_AGENT=antigravity with isolated defaults and rejects unknown agents', () => {
  const agyConfig = loadConnectorConfig(
    {
      BRIDGE_CONNECTOR_TOKEN: TOKEN,
      BRIDGE_AGENT: 'antigravity',
      ANTIGRAVITY_BIN: ' C:\\tools\\agy.exe ',
      ANTIGRAVITY_APP_DATA_DIR: ' C:\\Users\\demo\\.gemini\\antigravity ',
    },
    'C:\\work',
    'win32',
  );

  assert.equal(agyConfig.agent, 'antigravity');
  assert.equal(agyConfig.mode, 'headless');
  assert.equal(agyConfig.antigravityBin, 'C:\\tools\\agy.exe');
  assert.equal(agyConfig.antigravityAppDataDir, 'C:\\Users\\demo\\.gemini\\antigravity');
  assert.match(agyConfig.stateDir, /\.aianywhere[\\/]antigravity$/);

  const customStateConfig = loadConnectorConfig({
    BRIDGE_CONNECTOR_TOKEN: TOKEN,
    BRIDGE_AGENT: 'Antigravity',
    BRIDGE_STATE_DIR: '/var/lib/agy-bridge',
  }, '/srv/app', 'linux');
  assert.equal(customStateConfig.agent, 'antigravity');
  assert.equal(customStateConfig.mode, 'headless');
  assert.equal(customStateConfig.antigravityBin, 'agy');
  assert.equal(customStateConfig.stateDir, resolve('/var/lib/agy-bridge'));

  assert.throws(
    () => loadConnectorConfig({ BRIDGE_CONNECTOR_TOKEN: TOKEN, BRIDGE_AGENT: 'other-agent' }),
    /codex or antigravity/,
  );
});

test('normalizeAcpCwd strips leading slash from Windows drive paths and parseCliModelsOutput groups efforts', () => {
  assert.equal(normalizeAcpCwd('/C:/Users/demo/project', 'win32'), resolve('C:/Users/demo/project'));
  assert.equal(internals.normalizeAcpCwd('  ', 'win32'), '');

  const cliModels = internals.parseCliModelsOutput([
    'gemini-4-neon-xhigh\tGemini 4 Neon (Extra)',
    'gemini-4-neon-low\tGemini 4 Neon (Low)',
    'gemini-4-neon-high\tGemini 4 Neon (High)',
    'orchestrator\tOrchestrator',
    '',
  ].join('\n'));

  assert.equal(cliModels.length, 2);
  assert.equal(cliModels[0].model, 'gemini-4-neon');
  assert.deepEqual(
    cliModels[0].supportedReasoningEfforts.map((entry) => entry.reasoningEffort),
    ['low', 'high', 'xhigh'],
  );
  assert.equal(cliModels[0].defaultReasoningEffort, 'high');
  assert.equal(cliModels[1].model, 'orchestrator');
  assert.equal(cliModels[1].supportedReasoningEfforts.length, 1);
});

test('resolveAntigravityExecutable honors explicit paths and falls back cleanly', async () => {
  assert.equal(await resolveAntigravityExecutable('D:\\custom\\agy.exe', { platform: 'win32' }), 'D:\\custom\\agy.exe');
  assert.equal(await resolveAntigravityExecutable('agy', { platform: 'linux' }), 'agy');
});

test('AntigravityAcpServer loads history replay, normalizes Windows cwds, updates models/permissions, and persists state', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'agy-acp-history-'));
  try {
    const projectDir = join(tempRoot, 'proj-a');
    mkdirSync(projectDir, { recursive: true });
    const acpSessionCwd = process.platform === 'win32'
      ? `/${projectDir.replace(/\\/g, '/')}`
      : projectDir;

    const harness = createMockAcpHarness({
      sessions: [
        { sessionId: 'sess-1', cwd: acpSessionCwd, title: 'Replay Session', updatedAt: '2026-12-01T10:00:00.000Z' },
      ],
      replayUpdates: {
        'sess-1': [
          { sessionUpdate: 'usage_update', used: 1200, size: 100000 },
          { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'First question' } },
          { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'First answer' } },
          { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Second question' } },
          { sessionUpdate: 'tool_call', toolCallId: 't-1', name: 'read_file', kind: 'read', status: 'in_progress' },
          { sessionUpdate: 'tool_call_update', toolCallId: 't-1', name: 'read_file', kind: 'read', status: 'completed' },
          { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Second answer' } },
        ],
      },
    });

    const server = new AntigravityAcpServer({
      bin: '/mock/agy',
      allowedRoots: [projectDir],
      allowFullAccess: false,
      modelSettingsPath: join(tempRoot, 'model-settings.json'),
      sessionStorePath: antigravitySessionStorePath('dev-1', tempRoot),
      spawnFn: harness.spawnFn,
      execFileFn: harness.execFileFn,
    });

    const listed = await server.listSessions();
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, 'sess-1');
    assert.equal(listed[0].cwd, projectDir);
    assert.equal(listed[0].canStartNewSession, true);

    const history = await server.listSessionTurns('sess-1');
    assert.equal(history.turns.length, 2);
    assert.equal(history.turns[0].items[0].text, 'Second question');
    assert.equal(history.turns[0].items[1].type, 'timelineNotice');
    assert.equal(history.turns[0].items[2].text, 'Second answer');
    assert.equal(history.turns[1].items[0].text, 'First question');
    assert.deepEqual(history.contextUsage, {
      tokens: 1200,
      contextWindow: 100000,
    });
    assert.equal(server.getStatusInfo().tier?.name, 'Google AI Pro');

    const modelConfig = await server.readModelConfig('sess-1');
    assert.equal(modelConfig.model, 'gemini-4-neon');
    assert.equal(modelConfig.reasoningEffort, 'high');
    assert.equal(modelConfig.models.length, 2);

    const updatedModel = await server.updateModelConfig('sess-1', {
      model: 'gemini-4-neon',
      reasoningEffort: 'xhigh',
    });
    assert.equal(updatedModel.reasoningEffort, 'xhigh');
    await assert.rejects(
      () => server.updateModelConfig('sess-1', { model: 'gemini-4-neon', reasoningEffort: 'xhigh', fastMode: true }),
      /fast_mode_not_available/,
    );

    const updatedPerm = await server.updatePermissionMode('sess-1', 'auto');
    assert.equal(updatedPerm.mode, 'auto');
    assert.ok(harness.rpcCalls.some((c) => c.method === 'session/set_config_option' && c.params.configId === 'mode' && c.params.value === 'accept-edits'));
    await assert.rejects(
      () => server.updatePermissionMode('sess-1', 'full'),
      /full_access_not_allowed/,
    );

    const renamed = await server.renameSession('sess-1', 'Renamed ACP Thread');
    assert.equal(renamed.title, 'Renamed ACP Thread');
    await server.close();

    const reloaded = new AntigravityAcpServer({
      bin: '/mock/agy',
      allowedRoots: [projectDir],
      modelSettingsPath: join(tempRoot, 'model-settings.json'),
      sessionStorePath: antigravitySessionStorePath('dev-1', tempRoot),
      spawnFn: harness.spawnFn,
      execFileFn: harness.execFileFn,
    });
    const persistedPerm = await reloaded.readPermissionMode('sess-1');
    const persistedModel = await reloaded.readModelConfig('sess-1');
    const persistedSession = await reloaded.readSession('sess-1');
    assert.equal(persistedPerm.mode, 'auto');
    assert.equal(persistedModel.reasoningEffort, 'xhigh');
    assert.equal(persistedSession.title, 'Renamed ACP Thread');
    assert.equal(persistedSession.turns.length, 2);
    await reloaded.close();
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('AntigravityAcpServer handles streaming turn, image attachment, permission approval, turn diff, and deletion', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'agy-acp-turn-'));
  try {
    const projectDir = join(tempRoot, 'proj-b');
    mkdirSync(projectDir, { recursive: true });
    const pngPath = join(tempRoot, 'sample.png');
    writeFileSync(pngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

    let capturedPromptParams: Record<string, any> | null = null;
    const harness = createMockAcpHarness({
      onPrompt: async ({ params, sendNotification, sendServerRequest }) => {
        capturedPromptParams = params;
        const diffText = [
          'diff --git a/README.md b/README.md',
          '--- a/README.md',
          '+++ b/README.md',
          '@@ -1 +1,2 @@',
          ' hello',
          '+world',
        ].join('\n');
        sendNotification('session/update', {
          sessionId: params.sessionId,
          update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Planning edit...' } },
        });
        sendNotification('session/update', {
          sessionId: params.sessionId,
          update: { sessionUpdate: 'tool_call', toolCallId: 'edit-1', name: 'edit_file', kind: 'edit', status: 'in_progress' },
        });
        const permReply = await sendServerRequest('perm-1', 'session/request_permission', {
          sessionId: params.sessionId,
          toolCall: { name: 'run_command', kind: 'execute', rawInput: { command: 'npm test' } },
          options: [
            { optionId: 'allow-once', kind: 'allow_once', name: 'Allow once' },
            { optionId: 'reject-once', kind: 'reject_once', name: 'Reject' },
          ],
        });
        assert.equal(permReply.result.outcome.optionId, 'allow-once');
        sendNotification('session/update', {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'edit-1',
            name: 'edit_file',
            kind: 'edit',
            status: 'completed',
            diff: diffText,
          },
        });
        sendNotification('session/update', {
          sessionId: params.sessionId,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done updating file.' } },
        });
        return { stopReason: 'end_turn', usage: { inputTokens: 15, outputTokens: 30 } };
      },
    });

    const server = new AntigravityAcpServer({
      bin: '/mock/agy',
      allowedRoots: [projectDir],
      modelSettingsPath: join(tempRoot, 'model-settings.json'),
      sessionStorePath: join(tempRoot, 'state.json'),
      spawnFn: harness.spawnFn,
      execFileFn: harness.execFileFn,
    });

    const events: any[] = [];
    let ended!: () => void;
    const turnEnded = new Promise<void>((resolveEnd) => { ended = resolveEnd; });
    server.on('turn-event', (frame) => {
      events.push(frame);
      if (frame.event === 'approval.requested') {
        const pending = server.listApprovals(frame.payload.threadId);
        assert.equal(pending.approvals.length, 1);
        assert.equal(pending.approvals[0].kind, 'command');
        void server.respondApproval(frame.payload.approvalId, true, frame.payload.threadId);
      }
      if (frame.event === 'turn.ended') ended();
    });

    const started = await server.startTurn({
      cwd: projectDir,
      text: 'Update README',
      imagePath: pngPath,
      clientId: 'cli-1',
      requestId: 'req-1',
    });
    assert.equal(started.threadId, 'sess-new-1');
    assert.equal(started.executionRoute, 'appServer');

    await assert.rejects(() => server.steerTurn(), /antigravity_turn_steer_unsupported/);

    await turnEnded;
    assert.ok(capturedPromptParams);
    assert.equal(capturedPromptParams!.prompt[0].type, 'image');
    assert.equal(capturedPromptParams!.prompt[0].mimeType, 'image/png');
    assert.equal(capturedPromptParams!.prompt[0].data, readFileSync(pngPath).toString('base64'));
    assert.deepEqual(capturedPromptParams!.prompt[1], { type: 'text', text: 'Update README' });

    const startedEvent = events.find((e) => e.event === 'turn.started');
    assert.ok(startedEvent?.payload?.turnId);
    assert.ok(events.some((e) => e.event === 'turn.reasoning' && e.payload.text === 'Planning edit...'));
    assert.ok(events.some((e) => e.event === 'approval.resolved' && e.payload.approved === true));
    assert.ok(events.some((e) => e.event === 'turn.final' && e.payload.text === 'Done updating file.'));

    const diffDoc = await server.readTurnDiff('sess-new-1', startedEvent.payload.turnId);
    assert.match(diffDoc.content, /\+world/);

    const deleted = await server.deleteSession('sess-new-1');
    assert.deepEqual(deleted, { threadId: 'sess-new-1', deleted: true });
    assert.deepEqual(harness.deletedIds, ['sess-new-1']);
    await server.close();
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('AntigravityAcpServer recycles idle ACP process if session clean initially hits file lock', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'agy-acp-clean-retry-'));
  try {
    const projectDir = join(tempRoot, 'proj-lock');
    mkdirSync(projectDir, { recursive: true });
    let cleanAttempts = 0;
    const baseHarness = createMockAcpHarness();
    const execFileFn = ((file: string, args: string[], opts: any, cb?: any) => {
      const callback = typeof opts === 'function' ? opts : cb;
      if (Array.isArray(args) && args[0] === 'conversations' && args[1] === 'clean') {
        cleanAttempts += 1;
        if (cleanAttempts === 1) {
          callback(new Error('file locked while ACP open'), '', '');
          return {} as any;
        }
      }
      return baseHarness.execFileFn(file, args, opts, cb);
    }) as any;

    const server = new AntigravityAcpServer({
      bin: '/mock/agy',
      allowedRoots: [projectDir],
      modelSettingsPath: join(tempRoot, 'model-settings.json'),
      sessionStorePath: join(tempRoot, 'state.json'),
      spawnFn: baseHarness.spawnFn,
      execFileFn,
    });
    await server.ensureStarted();
    assert.ok(server.child);
    const result = await server.deleteSession('sess-locked-1');
    assert.deepEqual(result, { threadId: 'sess-locked-1', deleted: true });
    assert.equal(cleanAttempts, 2);
    assert.equal(server.child, null);
    await server.close();
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('AntigravityAcpServer stopTurn cancels in-flight session/prompt via session/cancel', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'agy-acp-cancel-'));
  try {
    const projectDir = join(tempRoot, 'proj-c');
    mkdirSync(projectDir, { recursive: true });
    const harness = createMockAcpHarness({
      onPrompt: async ({ waitForCancel }) => {
        await waitForCancel;
        return { stopReason: 'cancelled' };
      },
    });

    const server = new AntigravityAcpServer({
      bin: '/mock/agy',
      allowedRoots: [projectDir],
      modelSettingsPath: join(tempRoot, 'model-settings.json'),
      sessionStorePath: join(tempRoot, 'state.json'),
      spawnFn: harness.spawnFn,
      execFileFn: harness.execFileFn,
    });

    let endFrame: any = null;
    const endedPromise = new Promise<void>((res) => {
      server.on('turn-event', (frame) => {
        if (frame.event === 'turn.ended') {
          endFrame = frame;
          res();
        }
      });
    });

    const { threadId } = await server.startTurn({ cwd: projectDir, text: 'Long running task' });
    const stopResult = await server.stopTurn(threadId);
    assert.deepEqual(stopResult, { stopped: true });
    await endedPromise;

    assert.equal(endFrame.payload.reason, 'cancelled');
    assert.equal(endFrame.payload.status, 'interrupted');
    assert.equal(server.activeTurns.size, 0);
    await server.close();
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('createRequestHandler exposes Antigravity capabilities in connector.status and forwards native imagePath', async () => {
  const startCalls: any[] = [];
  const handle = createRequestHandler({
    codex: {
      child: {},
      activeTurns: new Map(),
      getActiveTurn: () => null,
      listSessions: async () => [],
      readSession: async () => ({}),
      renameSession: async (threadId: string, name: string) => ({ threadId, title: name }),
      deleteSession: async (threadId: string) => ({ threadId, deleted: true }),
      listSessionTurns: async () => ({}),
      readTurnDiff: async () => ({}),
      readModelConfig: async () => ({}),
      updateModelConfig: async (_id: string, value: any) => value,
      readPermissionMode: async () => ({ mode: 'ask' }),
      updatePermissionMode: async (_id: string, mode: string) => ({ mode }),
      startTurn: async (payload: any) => { startCalls.push(payload); return { threadId: 'sess-1' }; },
      steerTurn: async () => { throw new Error('antigravity_turn_steer_unsupported'); },
      stopTurn: async () => ({ stopped: false }),
      listApprovals: () => ({ approvals: [] }),
      respondApproval: async () => ({}),
      getDesktopTurnOverrides: () => ({}),
      isLargeSession: async () => false,
      canOwnSession: () => true,
      needsDesktopPermissionRecovery: async () => false,
    },
    desktop: null,
    attachments: {
      save: async () => ({}),
      nativeInput: async (img: any) => String(img?.path || '/tmp/mock.png'),
      read: async () => ({}),
    },
    visualizations: { read: async () => ({}) },
    downloads: { open: async () => ({}), read: async () => ({}), close: async () => ({}), readMarkdown: async () => ({}), readText: async () => ({}) },
    deviceId: 'agy-pc',
    deviceLabel: 'Antigravity PC',
    agent: 'antigravity',
    allowedRoots: ['C:\\work\\proj'],
    agentStatus: () => ({
      agentInfo: { name: 'Antigravity ACP Server', version: '1.5.21' },
      tier: { id: 'pro', name: 'Google AI Pro' },
    }),
    mode: 'headless',
    networkAccess: true,
    allowFullAccess: false,
  } as any);

  const status = await handle({ action: 'connector.status', payload: {}, clientId: 'c1', requestId: 'r1' });
  assert.equal(status.ok, true);
  assert.equal(status.data.agent, 'antigravity');
  assert.equal(status.data.agentLabel, 'Antigravity');
  assert.deepEqual(status.data.allowedRoots, ['C:\\work\\proj']);
  assert.equal(status.data.agentDetails.tier.name, 'Google AI Pro');
  assert.equal(status.data.capabilities.antigravity, true);
  assert.equal(status.data.capabilities.accountControl, false);
  assert.equal(status.data.capabilities.turnSteer, false);
  assert.equal(status.data.capabilities.nativeImages, true);
  assert.equal(status.data.capabilities.sessionDelete, true);

  const started = await handle({
    action: 'turn.start',
    payload: { cwd: 'C:\\work\\proj', text: 'Look at this', image: { path: '/uploads/shot.png' } },
    clientId: 'c1',
    requestId: 'r2',
  });
  assert.equal(started.ok, true);
  assert.equal(startCalls.length, 1);
  assert.equal(startCalls[0].imagePath, '/uploads/shot.png');
});
