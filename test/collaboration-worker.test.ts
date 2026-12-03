import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CollaborationWorker, type CollaborationRuntime } from '../src/connector/collaboration-worker.js';
import { agyPublicationFailure, observedPublicationTest, publicationAccess, publicationAgyArgs, publicationEnvironment } from '../src/connector/publication-execution.js';
import type { CollabAssignment } from '../src/shared/collaboration.js';
import type { BridgeFrame } from '../src/shared/protocol.js';

function assignment(id: string, workspace: string): CollabAssignment {
  return {
    projectId: 'project', projectName: 'Example', workspace, context: 'project goal',
    claimId: 'claim-' + id, previousResults: ['handoff from peer'],
    task: { id, title: id, instructions: 'Develop a feature', targetDeviceId: null, fileIds: ['sample'],
      status: 'running', deviceId: 'dev', result: '', createdAt: 0, updatedAt: 0 },
    files: [{ id: 'sample', name: 'src/demo.ts', text: 'export default 1;' }],
  };
}

class Runtime extends EventEmitter implements CollaborationRuntime {
  closed = false;
  stopped = '';
  inputs: BridgeFrame[] = [];
  constructor(private readonly turn: (emit: (event: string, payload?: BridgeFrame) => void) => void) { super(); }
  async ensureStarted() {}
  async respondApproval(approvalId: unknown, approved: boolean) {
    return { approvalId: String(approvalId), approved };
  }
  async startTurn(options: BridgeFrame) {
    this.inputs.push(options);
    this.turn((event, payload) => this.emit('turn-event', {
      event, requestId: options.requestId, payload: { threadId: 'thread', turnId: 'turn', ...payload },
    }));
    return { threadId: 'thread' };
  }
  async readTurnDiff(threadId: string, turnId: string) {
    assert.equal(threadId, 'thread'); assert.equal(turnId, 'turn');
    return { threadId, turnId, content: '+changed', truncated: false, size: 8 };
  }
  async stopTurn(threadId: string) { this.stopped = threadId; return { stopped: true }; }
  async close() { this.closed = true; }
}

test('a publication reviewer gets real prerequisite patches and verification, refuses elevation and omits unobserved tests', async () => {
  const job = assignment('p-review', process.cwd());
  Object.assign(job.task, { publicationRole: 'review', publicationId: 'pub', workspaceEdits: false, worktreeMode: 'off' });
  job.patches = [{taskId: 'build', base: 'a'.repeat(40), content: 'diff --git a/actual b/actual\n+review this line'}];
  job.previousResults = ['Verified runtime evidence: npm test exited 1'];
  let receipt: BridgeFrame | undefined;
  let prompt = '';
  const approvals: unknown[] = [];
  const worker: CollaborationWorker = new CollaborationWorker({
    allowedRoots: [process.cwd()], collaborationRoots: [process.cwd()], isBusy: () => false,
    runtimeName: 'codex', collaborationPermissionMode: 'full',
    createRuntime(cwd, mode, _web, readOnly, publication) {
      assert.equal(cwd, process.cwd()); assert.equal(mode, 'ask'); assert.ok(readOnly && publication);
      const runtime = new Runtime(emit => emit('approval.requested', { approvalId: 'elevate', summary: 'request elevated permissions' }));
      runtime.respondApproval = async (id, granted) => {
        approvals.push(granted);
        const requestId = runtime.inputs[0].requestId;
        prompt = runtime.inputs[0].text;
        runtime.emit('turn-event', {requestId, event: 'turn.final', payload: {text: 'I ran tests in prose.'}});
        runtime.emit('turn-event', {requestId, event: 'turn.ended', payload: {reason: 'completed'}});
        return {approvalId: String(id), approved: granted};
      };
      return runtime;
    },
    send(frame) {
      if (frame.action === 'collab.claim') assert.ok(frame.payload.publicationRead && frame.payload.publicationWrite);
      else { assert.equal(frame.action, 'collab.finish'); receipt = frame.payload; }
      queueMicrotask(() => {
        worker.accept({type:'relay.response',requestId:frame.requestId,ok:true,data:frame.action === 'collab.claim' ? {assignment:job} : {}});
        if (receipt) worker.close();
      });
      return true;
    },
  });
  await worker.run();
  assert.match(prompt,/review this line/); assert.match(prompt,/npm test exited 1/);
  assert.deepEqual(approvals,[false]); assert.deepEqual(receipt?.publicationTests,[]);
  assert.equal(receipt?.status,'completed'); assert.doesNotMatch(receipt?.result,/changed/);
});

test('publication rejects forged writable roles, missing scope, malformed paths, escalation and writes above the node limit', () => {
  const task = assignment('x', process.cwd()).task;
  Object.assign(task, {publicationId:'pub', publicationRole:'work', workspaceEdits:true, worktreeMode:'required', gitBaseline:'a'.repeat(40), allowedPaths:['src']});
  assert.equal(publicationAccess(task,true),'write');
  assert.throws(() => publicationAccess(task,false));
  for (const changed of [{publicationRole:'planner' as const},{publicationRole:'review' as const},{allowedPaths:[]},
    {allowedPaths:['../bad']},{gitBaseline:'HEAD'},{worktreeMode:'auto' as const},{webSearch:true}]) {
    assert.throws(() => publicationAccess({...task, ...changed},true));
  }
});

test('execution receipts require an actual test command and numeric exit status, preserving no command arguments', () => {
  for (const [raw,command] of [
    ['npm run typecheck:node','npm run typecheck:node'], ['/bin/bash -lc "npm test"','npm test'],
    ['"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command "npm test"','npm test'],
    ['node --test test/real.test.js','node --test'], ['./gradlew testDebugUnitTest','gradlew testDebugUnitTest'],
    ['gradlew.bat test','gradlew test'], ['.\\gradlew.bat :app:connectedDebugAndroidTest','gradlew connectedDebugAndroidTest'],
  ]) assert.deepEqual(observedPublicationTest(raw,1),{command,exitCode:1});
  for (const raw of ['echo npm test','npm test || true','npm test --help','npm test --api-key example','npm test\nfalse',
    './gradlew testDebugUnitTest -Pkey=example','npm test; npm test','pytest --collect-only','npm test | cat']) {
    assert.equal(observedPublicationTest(raw,0),undefined);
  }
  assert.equal(observedPublicationTest('npm test',null),undefined);
  assert.ok(Object.keys(publicationEnvironment()).every(key=>!key.toUpperCase().startsWith('BRIDGE_')));
});

test('AGY publication permissions deny shell, MCP and unscoped reads of external workspaces, including nodes ordinarily configured for turbo', () => {
  for (const paths of [[], ['src/demo.ts']]) {
    const args = publicationAgyArgs(process.cwd(), paths);
    const settings = JSON.parse(args[args.indexOf('--settings') + 1]);
    assert.ok(args.includes('--sandbox')); assert.ok(args.includes('--disable-slash-commands'));
    assert.ok(!args.includes('--dangerously-skip-permissions'));
    assert.equal(settings.allowNonWorkspaceAccess,false);
    assert.ok(settings.permissions.deny.includes('mcp(*)') && settings.permissions.deny.includes('command(*)'));
    assert.ok(settings.permissions.deny.includes('unsandboxed(*)'));
    assert.equal(settings.permissions.deny.includes('write_file(*)'),!paths.length);
    assert.deepEqual(settings.permissions.allow,paths.map(p=>'write_file('+join(process.cwd(),p)+')'));
  }
  assert.equal(agyPublicationFailure('Error: authentication required'),'collab_agy_publication_login_required');
  assert.equal(agyPublicationFailure('rpc error: upstream transport ended: EOF'),'collab_agy_publication_network_error');
  assert.equal(agyPublicationFailure('private diagnostic'),'collab_agy_publication_process_failed');
});

test('a worker drains sequential tasks, shares only its own answer and diff, and interrupts requests for permission', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'aianywhere-worker-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const queue = ['one', 'two', 'three'].map(id => assignment(id, dir));
  const runtimes: Runtime[] = [];
  const finished: BridgeFrame[] = [];
  const worker: CollaborationWorker = new CollaborationWorker({
    allowedRoots: [dir], collaborationRoots: [dir], isBusy: () => false,
    createRuntime: () => {
      assert.ok(runtimes.every(runtime => runtime.closed));
      const runtime = new Runtime(emit => {
        if (runtimes.length === 2) return emit('approval.requested');
        emit('turn.reasoning', { text: 'private thoughts' });
        emit('turn.final', { text: 'Verified local change' });
        emit('turn.ended', { reason: 'completed' });
      });
      runtimes.push(runtime);
      return runtime;
    },
    send(frame) {
      const data = frame.action === 'collab.claim' ? { assignment: queue.shift() } : { ok: true };
      if (frame.action === 'collab.finish') finished.push(frame.payload);
      queueMicrotask(() => {
        worker.accept({ type: 'relay.response', requestId: frame.requestId, ok: true, data });
        if (finished.length === 3) worker.close();
      });
      return true;
    },
  });
  await worker.run();
  assert.deepEqual(finished.map(row => [row.taskId, row.status]), [['one', 'completed'], ['two', 'failed'], ['three', 'completed']]);
  assert.match(finished[0].result, /Verified local change[\s\S]*\+changed/);
  assert.doesNotMatch(finished[0].result, /private thoughts/);
  assert.equal(finished[1].result, 'collaboration_human_input_required');
  assert.equal(runtimes[1].stopped, 'thread');
  for (const runtime of runtimes) {
    assert.equal(runtime.inputs[0].permissionMode, 'ask');
    assert.match(runtime.inputs[0].text, /handoff from peer/);
    assert.match(runtime.inputs[0].text, /export default 1;/);
  }
});

test('the opted-in worker applies full access to ordinary and edit-enabled tasks, and keeps explicit approval tasks scoped', async () => {
  const queue = [undefined, true, false].map((edits, index) => {
    const job = assignment(String(index), process.cwd());
    if (edits !== undefined) Object.assign(job.task, { workspaceEdits: edits, workflowId: 'workflow' });
    return job;
  });
  const modes: string[] = [];
  const runtimes: Runtime[] = [];
  const worker: CollaborationWorker = new CollaborationWorker({
    allowedRoots: [process.cwd()], collaborationRoots: [process.cwd()], isBusy: () => false,
    collaborationPermissionMode: 'full',
    createRuntime(_cwd, mode) {
      modes.push(mode);
      const runtime = new Runtime(emit => emit('turn.ended', { reason: 'completed' }));
      runtimes.push(runtime);
      return runtime;
    },
    send(frame) {
      if (frame.action === 'collab.claim') assert.equal(frame.payload.collaborationPermissionMode, 'full');
      const data = frame.action === 'collab.claim' ? { assignment: queue.shift() } : {};
      queueMicrotask(() => {
        worker.accept({ type: 'relay.response', requestId: frame.requestId, ok: true, data });
        if (!queue.length && frame.action === 'collab.finish') worker.close();
      });
      return true;
    },
  });
  await worker.run();
  assert.deepEqual(modes, ['full', 'full', 'ask']);
  assert.deepEqual(runtimes.map(r => r.inputs[0].permissionMode), modes);
});

test('a worker sends each operator decision to the requested native approval on the same turn', async () => {
  const commands = ['allow', 'deny'];
  const decisions: Array<[unknown, boolean, unknown]> = [];
  let currentTask = 0;
  const worker: CollaborationWorker = new CollaborationWorker({
    allowedRoots: [process.cwd()], collaborationRoots: [process.cwd()], isBusy: () => false,
    createRuntime: () => {
      const runtime = new Runtime(emit => emit('approval.requested', { approvalId: 'native-17', summary: 'Run tests' }));
      runtime.respondApproval = async (approvalId: unknown, approved: boolean, threadId?: unknown) => {
        decisions.push([approvalId, approved, threadId]);
        runtime.emit('turn-event', { event: 'turn.ended', requestId: runtime.inputs[0].requestId,
          payload: { threadId, turnId: 'turn', reason: 'completed' } });
        return { approvalId: String(approvalId), approved };
      };
      return runtime;
    },
    send(frame) {
      let data: BridgeFrame = {};
      if (frame.action === 'collab.claim') data = { assignment: assignment(String(currentTask), process.cwd()) };
      if (frame.action === 'collab.pollApproval') {
        assert.equal(frame.payload.claimId, 'claim-' + currentTask);
        assert.equal(frame.payload.summary, 'Run tests');
        data = { decision: commands[currentTask] };
      }
      if (frame.action === 'collab.finish') currentTask++;
      queueMicrotask(() => {
        worker.accept({ type: 'relay.response', requestId: frame.requestId, ok: true, data });
        if (currentTask === commands.length) worker.close();
      });
      return true;
    },
  });
  await worker.run();
  assert.deepEqual(decisions, [['native-17', true, 'thread'], ['native-17', false, 'thread']]);
});

test('a full-access worker answers only its own native approval and leaves questions for a human', async () => {
  const decisions: unknown[][] = [];
  const actions: string[] = [];
  const finished: BridgeFrame[] = [];
  const worker: CollaborationWorker = new CollaborationWorker({
    allowedRoots: [process.cwd()], collaborationRoots: [process.cwd()], isBusy: () => false,
    collaborationPermissionMode: 'full',
    createRuntime() {
      const runtime = new Runtime(emit => {
        emit('turn.started');
        emit('approval.requested', { threadId: 'other', approvalId: 'other-approval' });
        emit('approval.requested', { turnId: 'other', approvalId: 'old-approval' });
        emit('approval.requested', { approvalId: 'own-approval' });
      });
      runtime.respondApproval = async (id: unknown, approved: boolean, thread?: unknown) => {
        decisions.push([id, approved, thread]);
        runtime.emit('turn-event', { event: 'turn.questions', requestId: runtime.inputs[0].requestId,
          payload: { threadId: thread, turnId: 'turn' } });
        return { approvalId: String(id), approved };
      };
      return runtime;
    },
    send(frame) {
      actions.push(frame.action);
      const data = frame.action === 'collab.claim' ? { assignment: assignment('one', process.cwd()) } : { decision: 'deny' };
      if (frame.action === 'collab.finish') finished.push(frame.payload);
      queueMicrotask(() => {
        worker.accept({ type: 'relay.response', requestId: frame.requestId, ok: true, data });
        if (finished.length) worker.close();
      });
      return true;
    },
  });
  await worker.run();
  assert.deepEqual(decisions, [['own-approval', true, 'thread']]);
  assert.deepEqual(actions, ['collab.claim', 'collab.finish']);
  assert.equal(finished[0].result, 'collaboration_human_input_required');
});

test('a worker enforces both local allowlists and rejects missing directories before launching an agent', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'aianywhere-roots-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const collab = join(dir, 'collab');
  const ordinary = join(collab, 'ordinary');
  await mkdir(ordinary, { recursive: true });
  const queue = [dir, collab, join(ordinary, 'missing')].map((path, i) => assignment(String(i), path));
  const finished: BridgeFrame[] = [];
  const worker: CollaborationWorker = new CollaborationWorker({
    allowedRoots: [ordinary], collaborationRoots: [collab], isBusy: () => false,
    createRuntime() { throw new Error('UNEXPECTED_RUNTIME'); },
    send(frame) {
      const data = frame.action === 'collab.claim' ? { assignment: queue.shift() } : { ok: true };
      if (frame.action === 'collab.finish') finished.push(frame.payload);
      queueMicrotask(() => {
        worker.accept({ type: 'relay.response', requestId: frame.requestId, ok: true, data });
        if (finished.length === 3) worker.close();
      });
      return true;
    },
  });
  await worker.run();
  assert.equal(finished.length, 3);
  assert.ok(finished.every(row => row.status === 'failed' && row.result !== 'UNEXPECTED_RUNTIME'));
});

test('losing the relay stops the current isolated turn and never publishes its result', async () => {
  const frames: string[] = [];
  const runtime = new Runtime(emit => {
    emit('turn.started');
    queueMicrotask(() => worker.close());
  });
  const worker: CollaborationWorker = new CollaborationWorker({
    allowedRoots: [process.cwd()], collaborationRoots: [process.cwd()], isBusy: () => false, createRuntime: () => runtime,
    send(frame) {
      frames.push(frame.action);
      queueMicrotask(() => worker.accept({ type: 'relay.response', requestId: frame.requestId, ok: true,
        data: { assignment: assignment('task', process.cwd()) } }));
      return true;
    },
  });
  await worker.run();
  assert.deepEqual(frames, ['collab.claim']);
  assert.equal(runtime.stopped, 'thread');
  assert.equal(runtime.closed, true);
});

test('Codex reconnect notifications wait for the final turn outcome; a dead runtime fails immediately', async () => {
  const cases = ['recovered', 'retries-exhausted', 'failure-detail', 'runtime-exit'];
  let current = 0;
  const finished: BridgeFrame[] = [];
  const worker: CollaborationWorker = new CollaborationWorker({
    allowedRoots: [process.cwd()], collaborationRoots: [process.cwd()], isBusy: () => false,
    createRuntime: () => new Runtime(emit => {
      emit('turn.error', { error: 'Reconnecting... 2/5', willRetry: true });
      switch (cases[current++]) {
        case 'recovered':
          emit('turn.final', { text: 'Recovered answer' }); emit('turn.ended', { reason: 'completed' }); break;
        case 'retries-exhausted':
          emit('turn.ended', { reason: 'failed', error: 'Upstream unreachable' }); break;
        case 'failure-detail':
          emit('turn.error', { error: 'Model at capacity', willRetry: false }); emit('turn.ended', { reason: 'failed' }); break;
        case 'runtime-exit':
          emit('turn.error', { error: 'Codex app-server closed', terminal: true }); break;
      }
    }),
    send(frame) {
      const data = frame.action === 'collab.claim' ? { assignment: assignment(cases[current], process.cwd()) } : { ok: true };
      if (frame.action === 'collab.finish') finished.push(frame.payload);
      queueMicrotask(() => {
        worker.accept({ type: 'relay.response', requestId: frame.requestId, ok: true, data });
        if (finished.length === cases.length) worker.close();
      });
      return true;
    },
  });
  await worker.run();
  assert.match(finished[0].result, /Recovered answer/);
  assert.equal(finished[0].status, 'completed');
  assert.deepEqual(finished.slice(1).map(row => [row.status, row.result]), [
    ['failed', 'Upstream unreachable'], ['failed', 'Model at capacity'], ['failed', 'Codex app-server closed'],
  ]);
});


test('room replies use a disposable directory and deny ordinary approvals even on a full-access worker', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'project-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const job = assignment('room-reply', dir);
  job.task.roomMessageId = 'message';
  job.task.webSearch = true;
  job.task.worktreeMode = 'off';
  let scratch = '';
  let decision: boolean | undefined;
  let finished: BridgeFrame | undefined;
  const runtime = new Runtime(emit => {
    emit('approval.requested', { approvalId: 'cmd', summary: 'Run a command' });
    setImmediate(() => { emit('turn.final', { text: 'Discussed' }); emit('turn.ended', { reason: 'completed' }); });
  });
  runtime.respondApproval = async (id, approved) => { decision = approved; return { approvalId: String(id), approved }; };
  const worker = new CollaborationWorker({
    allowedRoots: [dir], collaborationRoots: [dir], isBusy: () => false, collaborationPermissionMode: 'full',
    createRuntime(cwd, mode, webSearch, readOnly) {
      assert.notEqual(cwd, dir);
      assert.equal(mode, 'ask');
      assert.equal(readOnly, true);
      assert.equal(webSearch, true);
      scratch = cwd;
      return runtime;
    },
    send(frame) {
      assert.ok(['collab.claim', 'collab.finish'].includes(frame.action));
      if (frame.action === 'collab.finish') finished = frame.payload;
      queueMicrotask(() => {
        worker.accept({ type: 'relay.response', requestId: frame.requestId, ok: true,
          data: frame.action === 'collab.claim' ? { assignment: job } : {} });
        if (finished) worker.close();
      });
      return true;
    },
  });
  await worker.run();
  assert.equal(decision, false);
  assert.equal(finished?.result, 'Discussed');
  assert.equal(runtime.inputs[0].cwd, scratch);
  await assert.rejects(readdir(scratch), { code: 'ENOENT' });
  assert.deepEqual(await readdir(dir), []);
});
