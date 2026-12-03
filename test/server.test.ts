import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { WebSocket } from 'ws';
import { AgentChannels } from '../src/server/agent-channels.js';
import { createBridgeServer, internals as serverInternals } from '../src/server/server.js';
import { createConnectorAuthProof } from '../src/shared/auth.js';
import { createDeviceAuthProof, createDeviceIdentity, type DeviceIdentity } from '../src/shared/device-auth.js';
import type { DeviceRegistry } from '../src/server/device-registry.js';
import { requireCurrentProtocol } from '../src/shared/protocol-contract.js';
import { readDeviceActivity } from '../src/server/device-activity.js';
import {
  DEVICE_KEY_AUTH_CONTEXT,
  browserPairingVerifier,
  createBrowserPairingProof,
} from '../src/shared/pairing-auth.js';

const TOKEN = 'test-token-that-is-longer-than-32-characters';
const CONNECTOR_TOKEN = 'connector-token-that-is-longer-than-32-characters';
test('owner-managed API workers run selected jobs and dependent plan steps through the authenticated relay', {timeout: 20_000}, async t => {
  const providerRequests: { model: string; prompt: string }[] = [];
  const secret = 'fixture-credential-only';
  const scriptedReplies: string[] = [];
  const channels = new AgentChannels(null, { fetch: async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    const prompt = String(body.messages.at(-1).content);
    providerRequests.push({ model: body.model, prompt });
    const text = scriptedReplies.shift() ?? (prompt === 'Reply with OK.' ? 'OK' : 'handoff-' + providerRequests.length);
    return Response.json({ choices: [{ message: { content: text }, finish_reason: 'stop' }] });
  } });
  const relay = createBridgeServer({ connectorToken: TOKEN, requireAccount: true, agentChannels: channels });
  t.after(() => relay.close());
  const address = await relay.listen(0, '127.0.0.1');
  const url = 'ws://127.0.0.1:' + address.port + '/ws';
  const browser = (identity = createDeviceIdentity(), preapprove = true) =>
    authenticateSocket({ url, role: 'client', registry: relay.deviceRegistry, identity, preapprove });
  let nextId = 0;
  const rpc = (socket: WebSocket, action: string, payload = {}) => new Promise<any>((resolve, reject) => {
    const requestId = String(++nextId);
    function onMessage(raw: Buffer) {
      const frame = JSON.parse(raw.toString());
      if (frame.type !== 'relay.response' || frame.requestId !== requestId) return;
      socket.off('message', onMessage);
      if (raw.includes(secret)) reject(new Error('channel credential leaked in relay response'));
      else resolve(frame);
    }
    socket.on('message', onMessage);
    socket.send(JSON.stringify({ type: 'relay.request', requestId, action, payload }));
  });
  const setup = await browser();
  assert.equal((await rpc(setup.socket, 'team.bootstrap', {username:'owner',password:'example owner password'})).ok, true);
  const owner = (await browser(setup.identity)).socket;
  assert.equal((await rpc(owner, 'team.createMember', {username:'member',password:'example member password'})).ok, true);
  const login = await browser(undefined, false);
  assert.equal((await rpc(login.socket, 'team.login',{username:'member',password:'example member password'})).ok, true);
  const member = (await browser(login.identity, false)).socket;

  const input = { name: 'Author', provider: 'deepseek', model: 'author-model', apiKey: secret };
  assert.equal((await rpc(member, 'agent.save', input)).error, 'account_forbidden');
  const a = (await rpc(owner, 'agent.save', input)).data.channel;
  const b = (await rpc(owner, 'agent.save', { ...input, name: 'Editor', model: 'editor-model' })).data.channel;
  const list = (await rpc(member, 'collab.list')).data;
  assert.equal(list.canManageChannels, false);
  assert.deepEqual(list.channels, [a,b]);
  for (const action of ['agent.test','agent.remove']) assert.equal((await rpc(member, action, {id:a.id})).error,'account_forbidden');
  assert.equal(providerRequests.length, 0);
  assert.equal((await rpc(owner, 'agent.test', {id:a.id})).ok, true);
  assert.deepEqual(providerRequests, [{model:'author-model',prompt:'Reply with OK.'}]);
  const projectId = (await rpc(owner, 'collab.createProject', {name:'Design',context:'Release criteria'})).data.project.id;
  const bind = { projectId, deviceId:a.id, enabled:true };
  assert.equal((await rpc(member, 'collab.configureMember', bind)).error, 'account_forbidden');
  for (const deviceId of [a.id, b.id]) assert.equal((await rpc(owner, 'collab.configureMember', {...bind, deviceId})).ok, true);
  assert.equal((await rpc(owner, 'agent.remove', {id:a.id})).error,'agent_channel_in_use');

  const add = async (title: string, targetDeviceId?: string) => {
    const frame = await rpc(member, 'collab.addTask', {projectId, title, targetDeviceId});
    assert.equal(frame.ok, true);
    return frame.data.project.tasks.at(-1).id as string;
  };
  const waiting = await add('Local-only private task');
  const targeted = await add('Prepare a draft', a.id);
  async function waitForTask(id: string) {
    for (let i=0; i<50; i++) {
      const project = (await rpc(member,'collab.list')).data.projects[0];
      const task = project.tasks.find((row: {id:string}) => row.id === id);
      if (task?.status === 'completed') return project;
      assert.notEqual(task?.status, 'failed', task?.result);
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error('API worker did not complete the assigned task');
  }
  const ready = await waitForTask(targeted);
  assert.equal(ready.tasks.find((task: {id:string}) => task.id === waiting).status, 'queued');
  assert.equal(providerRequests.length, 2);
  const separate = await add('Independent review', b.id);
  await waitForTask(separate);
  assert.deepEqual(JSON.parse(providerRequests[2].prompt).previousResults, []);
  const planInput = { projectId, workflowId:'71a70e47-f5ab-4bce-b220-3c09310bc08b', title:'Release handoff',
    planText:'1. #author Draft release notes\n2. #[Editor] Review the notes', integrate:false };
  assert.equal((await rpc(member, 'collab.addPlan', {...planInput, planText:'#deepseek review'})).error, 'collab_mention_ambiguous');
  assert.equal((await rpc(member, 'collab.addPlan', {...planInput, stepTargets:[b.id,a.id]})).error, 'collab_mention_target_mismatch');
  const plan = await rpc(member, 'collab.addPlan', planInput);
  assert.equal(plan.ok, true, plan.error);
  const [draft,review] = plan.data.project.tasks.slice(-2);
  assert.deepEqual(review.prerequisiteIds, [draft.id]);
  const final = await waitForTask(review.id);
  assert.deepEqual(final.tasks.slice(-2).map((row: {status:string;result:string}) => [row.status,row.result]),
    [['completed','handoff-4'],['completed','handoff-5']]);
  assert.deepEqual(providerRequests.map(row=>row.model), ['author-model','author-model','editor-model','author-model','editor-model']);
  const reviewInput = JSON.parse(providerRequests[4].prompt);
  assert.equal(reviewInput.scope, 'Review the notes');
  assert.match(reviewInput.previousResults.join('\n'), /handoff-4/);
  assert.doesNotMatch(providerRequests[4].prompt, /Local-only private task|fixture-credential-only|handoff-2/);
  const post = { projectId, messageId: '10b6c76e-a74c-4f42-8902-defbd1100f03', text: 'Discuss deployment.', targetDeviceIds: [a.id],
    authorName: 'Forged owner', authorId: 'forged' };
  const sent = await rpc(member, 'collab.room.send', post);
  assert.equal(sent.ok, true);
  const message = sent.data.project.roomMessages[0];
  assert.equal(message.authorName, 'member');
  assert.notEqual(message.authorId, 'forged');
  const reply = sent.data.project.tasks.at(-1);
  assert.equal(reply.roomMessageId, message.id);
  await waitForTask(reply.id);
  assert.equal((await rpc(member, 'collab.room.send', post)).ok, true);
  const room = (await rpc(owner, 'collab.list')).data.projects[0];
  assert.equal(room.roomMessages.length, 1);
  assert.equal(room.tasks.filter((task: {roomMessageId?: string}) => task.roomMessageId === message.id).length, 1);
  assert.equal(room.tasks.at(-1).result, 'handoff-6');
  assert.equal(providerRequests.length, 6);
  assert.match(providerRequests.at(-1)!.prompt, /Discuss deployment/);
  assert.doesNotMatch(providerRequests.at(-1)!.prompt, /handoff-5|private task/);

  scriptedReplies.push('Draft ready.\n@Editor Check the release date.',
    'The release date is Friday.\n@Author Incorporate my review.', 'Final release note: Friday.');
  const addressed = { projectId, messageId: crypto.randomUUID(), text: '@Author Please draft the release note.' };
  const invited = await rpc(member, 'collab.room.send', addressed);
  assert.equal(invited.ok, true, invited.error);
  const original = invited.data.project.tasks.at(-1);
  assert.equal(original.targetDeviceId, a.id);
  const withCall = await waitForTask(original.id);
  const call = withCall.tasks.find((task: { roomParentTaskId?: string }) => task.roomParentTaskId === original.id);
  assert.equal(call?.targetDeviceId, b.id);
  assert.equal(call.roomMessageId, addressed.messageId);
  assert.equal(call.instructions, 'Check the release date.');
  const withReturn = await waitForTask(call.id);
  const followUp = withReturn.tasks.find((task: { roomReturnForTaskId?: string }) => task.roomReturnForTaskId === original.id);
  assert.equal(followUp?.targetDeviceId, a.id);
  const finished = await waitForTask(followUp.id);
  assert.equal(finished.tasks.at(-1).result, 'Final release note: Friday.');
  assert.equal((await rpc(member, 'collab.room.send', addressed)).ok, true);
  assert.deepEqual(providerRequests.slice(6).map(row => row.model), ['author-model', 'editor-model', 'author-model']);
  assert.match(providerRequests[7].prompt, /Draft ready/);
  assert.match(providerRequests[8].prompt, /The release date is Friday/);
});
const nextJson = (socket) => once(socket, 'message').then(([data]) => JSON.parse(data.toString()));

function rpc(socket: WebSocket, action: string, payload = {}) {
  const requestId = crypto.randomUUID();
  return new Promise<any>(resolve => {
    const receive = (raw: Buffer) => {
      const frame = JSON.parse(String(raw));
      if (frame.type === 'relay.response' && frame.requestId === requestId) {
        socket.off('message', receive);
        resolve(frame);
      }
    };
    socket.on('message', receive);
    socket.send(JSON.stringify({ type: 'relay.request', requestId, action, payload }));
  });
}

test(
  'account-scoped BotArk direct chats use only bound channels, survive reconnects and keep receipts out of project broadcasts',
  { timeout: 20_000 },
  async (t) => {
    const oldUrl = process.env.BRIDGE_BOTARK_WINDOWS_NATIVE_URL;
    process.env.BRIDGE_BOTARK_WINDOWS_NATIVE_URL = 'http://127.0.0.1:1'; // Transport is replaced by a controlled local fixture.
    t.after(() => {
      if (oldUrl === undefined) delete process.env.BRIDGE_BOTARK_WINDOWS_NATIVE_URL;
      else process.env.BRIDGE_BOTARK_WINDOWS_NATIVE_URL = oldUrl;
    });
    const channels = new AgentChannels(null);
    const bot = {
      id: 'dot-1',
      accountId: 'dot-account',
      platform: 'dot' as const,
      name: 'Dot 1',
      accountName: 'Dot',
      status: 'online'
    };
    const dot = channels.importBotArk('windows', bot);
    const unbound = channels.importBotArk('windows', { ...bot, id: 'dot-2', name: 'Dot 2' });
    const provider = channels.save({ name: 'api', provider: 'deepseek', model: 'api', apiKey: 'fixture-key' });
    let answer!: (v: string) => void;
    const sends: string[] = [];
    t.mock.method(channels, 'runDirect', async (_id: string, text: string) => {
      sends.push(text);
      if (text === 'missing login') throw new Error('botark_native_login_required');
      return new Promise<string>((resolve) => {
        answer = resolve;
      });
    });
    const relay = createBridgeServer({ connectorToken: TOKEN, requireAccount: true, agentChannels: channels });
    t.after(() => relay.close());
    const address = await relay.listen(0, '127.0.0.1');
    const url = 'ws://127.0.0.1:' + address.port + '/ws';
    const browser = (identity = createDeviceIdentity(), preapprove = true) =>
      authenticateSocket({ url, role: 'client', registry: relay.deviceRegistry, identity, preapprove });
    const bootstrap = await browser();
    await rpc(bootstrap.socket, 'team.bootstrap', { username: 'owner', password: 'fixture owner password' });
    const owner = (await browser(bootstrap.identity)).socket;
    await rpc(owner, 'team.createMember', { username: 'member', password: 'fixture member password' });
    const login = await browser(undefined, false);
    assert.equal((await rpc(login.socket, 'direct.channels')).error, 'account_login_required');
    await rpc(login.socket, 'team.login', { username: 'member', password: 'fixture member password' });
    const member = (await browser(login.identity, false)).socket;
    const twin = (await browser(login.identity, false)).socket;
    const ownerEvents: any[] = [],
      memberEvents: any[] = [];
    owner.on('message', (raw) => {
      const f = JSON.parse(String(raw));
      if (f.type === 'direct.changed') ownerEvents.push(f);
    });
    twin.on('message', (raw) => {
      const f = JSON.parse(String(raw));
      if (f.type === 'direct.changed') memberEvents.push(f);
    });
    const projectId = (await rpc(owner, 'collab.createProject', { name: 'Team' })).data.project.id;
    for (const id of [dot.id, provider.id])
      assert.equal((await rpc(owner, 'collab.configureMember', { projectId, deviceId: id, enabled: true })).ok, true);
    const directory = (await rpc(member, 'direct.channels')).data;
    assert.deepEqual(
      directory.channels.map((c: { id: string }) => c.id),
      [dot.id]
    );
    assert.equal(directory.channels[0].botArkNode, 'windows');
    const request = { channelId: dot.id, clientMessageId: 'single', text: 'Private message.' };
    for (const id of [unbound.id, provider.id])
      assert.equal(
        (await rpc(member, 'direct.send', { ...request, channelId: id })).error,
        'direct_channel_unavailable'
      );
    assert.equal((await rpc(member, 'agent.test', { id: dot.id })).error, 'account_forbidden');
    const [first, duplicate] = await Promise.all([
      rpc(member, 'direct.send', request),
      rpc(twin, 'direct.send', request)
    ]);
    assert.equal(first.data.turn.status, 'pending');
    assert.deepEqual(duplicate.data.turn, first.data.turn);
    assert.equal((await rpc(owner, 'agent.test', { id: dot.id })).error, 'agent_channel_busy');
    const busy = (await rpc(member, 'direct.send', { ...request, clientMessageId: 'busy' })).data.turn;
    assert.equal(busy.status, 'failed');
    assert.equal(busy.error, 'botark_native_busy');
    assert.equal((await rpc(twin, 'direct.send', { ...request, text: 'replace' })).error, 'direct_message_id_conflict');
    member.close();
    answer('Actual private reply.');
    const again = (await browser(login.identity, false)).socket;
    const mine = (await rpc(again, 'direct.history', { channelId: dot.id })).data.turns;
    assert.equal(mine.length, 2);
    assert.equal(
      mine.find((m: { clientMessageId: string }) => m.clientMessageId === 'single').reply,
      'Actual private reply.'
    );
    assert.equal((await rpc(again, 'direct.send', request)).data.turn.status, 'completed');
    const eventsBeforeFailure = memberEvents.length;
    await rpc(again, 'direct.send', { ...request, clientMessageId: 'offline', text: 'missing login' });
    const refreshed = (await rpc(twin, 'direct.history', { channelId: dot.id })).data.turns;
    assert.equal(
      refreshed.find((m: { clientMessageId: string }) => m.clientMessageId === 'offline').error,
      'botark_native_login_required'
    );
    assert.ok(memberEvents.length > eventsBeforeFailure);
    assert.deepEqual(sends, ['Private message.', 'missing login']);
    assert.deepEqual(
      (await rpc(owner, 'direct.history', { channelId: dot.id, accountId: directory.accountId })).data.turns,
      []
    );
    assert.deepEqual(ownerEvents, []);
    assert.ok(memberEvents.every((f) => f.channelId === dot.id && !('text' in f) && !('reply' in f)));
    const project = (await rpc(owner, 'collab.list')).data.projects[0];
    assert.equal(project.roomMessages?.length ?? 0, 0);
    assert.equal(project.tasks.length, 0);
    let groupRelease!: (result: string) => void, groupClaim!: () => void;
    const claimed = new Promise<void>((resolve) => {
      groupClaim = resolve;
    });
    t.mock.method(channels, 'run', async () => {
      groupClaim();
      return new Promise<string>((resolve) => {
        groupRelease = resolve;
      });
    });
    await rpc(again, 'direct.send', {
      ...request,
      clientMessageId: 'before-group',
      text: 'private while a task waits'
    });
    const job = await rpc(owner, 'collab.addTask', {
      projectId,
      title: 'Group work',
      instructions: 'Group work',
      targetDeviceId: dot.id
    });
    assert.equal(job.ok, true, job.error);
    assert.equal((await rpc(owner, 'collab.list')).data.projects[0].tasks.at(-1).status, 'queued');
    answer('actual second reply');
    await claimed;
    const reserved = (await rpc(twin, 'direct.send', { ...request, clientMessageId: 'during-group' })).data.turn;
    assert.equal(reserved.error, 'botark_native_busy');
    groupRelease('group handoff');
    for (let i = 0; i < 30; i++) {
      if ((await rpc(owner, 'collab.list')).data.projects[0].tasks.at(-1).status === 'completed') break;
      await new Promise((r) => setTimeout(r, 10));
    }
    await rpc(owner, 'collab.configureMember', { projectId, deviceId: dot.id, enabled: false });
    assert.deepEqual((await rpc(twin, 'direct.channels')).data.channels, []);
    assert.equal((await rpc(twin, 'direct.history', { channelId: dot.id })).error, 'direct_channel_unavailable');
    assert.equal((await rpc(twin, 'direct.send', request)).error, 'direct_channel_unavailable');
  }
);

test('published goals wait for their author to confirm before API work and independent acceptance', { timeout: 20_000 }, async t => {
  let assigneeId = '', reviewerId = '';
  const calls: string[] = [];
  const channels = new AgentChannels(null, { fetch: async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    const instructions = body.messages[0].content as string;
    let response: string;
    if (instructions.startsWith('Propose a plan')) {
      calls.push('plan');
      response = JSON.stringify({ steps: [{ key: 'inspect', title: 'Inspect the report', assigneeId,
        permission: 'read', paths: [], dependsOn: [], deliverable: 'An evidence summary' }], reviewerId });
    } else if (instructions.startsWith('Independently review')) {
      calls.push('review');
      assert.match(body.messages.at(-1).content, /Observed the requested evidence/);
      response = JSON.stringify({ decision: 'pass', evidence: 'The summary covers the requested criteria.' });
    } else {
      calls.push('work');
      response = 'Observed the requested evidence.';
    }
    return Response.json({ choices: [{ message: { content: response }, finish_reason: 'stop' }] });
  } });
  const relay = createBridgeServer({ connectorToken: TOKEN, requireAccount: true, agentChannels: channels });
  t.after(() => relay.close());
  const address = await relay.listen(0, '127.0.0.1');
  const url = 'ws://127.0.0.1:' + address.port + '/ws';
  const browser = (identity = createDeviceIdentity(), preapprove = true) =>
    authenticateSocket({ url, role: 'client', registry: relay.deviceRegistry, identity, preapprove });
  const setup = await browser();
  assert.equal((await rpc(setup.socket, 'team.bootstrap', { username: 'owner', password: 'fixture owner password' })).ok, true);
  const owner = (await browser(setup.identity)).socket;
  await rpc(owner, 'team.createMember', { username: 'publisher', password: 'fixture publisher password' });
  const login = await browser(undefined, false);
  await rpc(login.socket, 'team.login', { username: 'publisher', password: 'fixture publisher password' });
  const publisher = (await browser(login.identity, false)).socket;
  const projectId = (await rpc(owner, 'collab.createProject', { name: 'Release team' })).data.project.id;
  const bind = async (name: string) => {
    const channel = (await rpc(owner, 'agent.save', { provider: 'deepseek', name, model: name, apiKey: 'fixture-only' })).data.channel;
    assert.equal((await rpc(owner, 'collab.configureMember', { projectId, deviceId: channel.id, enabled: true })).ok, true);
    return channel.id as string;
  };
  assigneeId = await bind('Auditor');
  reviewerId = await bind('Verifier');
  const messageId = crypto.randomUUID();
  const request = { projectId, messageId, goal: 'Inspect the report', constraints: 'Read only', acceptance: 'Cover the stated evidence' };
  const sent = await rpc(publisher, 'collab.publishTask', request);
  assert.equal(sent.ok, true, sent.error);
  async function until(status: string) {
    let progress = '';
    for (let i = 0; i < 100; i++) {
      const snapshot = (await rpc(publisher, 'collab.list')).data;
      const project = snapshot.projects.find((row: { id: string }) => row.id === projectId);
      const publication = project.publications.find((row: { id: string }) => row.id === messageId);
      if (publication.status === status) return { project, publication, viewerId: snapshot.viewerId };
      progress = JSON.stringify({ status: publication.status, blocker: publication.blocker,
        tasks: project.tasks.map((row: { publicationRole?: string; status: string }) => [row.publicationRole, row.status]), calls });
      assert.notEqual(publication.status, 'blocked', publication.blocker);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error('Publication did not reach ' + status + ' ' + progress);
  }
  const draft = await until('proposed');
  assert.equal(draft.publication.authorId, draft.viewerId);
  assert.deepEqual(calls, ['plan']);
  assert.equal((await rpc(publisher, 'collab.publishTask', request)).ok, true);
  const approval = { projectId, publicationId: messageId, revision: draft.publication.revision };
  assert.equal((await rpc(owner, 'collab.confirmPublication', { ...approval, authorId: draft.viewerId })).ok, false);
  assert.equal((await rpc(publisher, 'collab.confirmPublication', approval)).ok, true);
  const done = await until('completed');
  assert.deepEqual(calls, ['plan', 'work', 'review']);
  assert.equal(done.project.roomMessages.filter((row: { id: string }) => row.id === messageId).length, 1);
  assert.ok(done.project.tasks.every((row: { publicationId?: string; status: string }) => row.publicationId === messageId && row.status === 'completed'));
});

test('native publication dispatch uses the signed connector’s current project workspace and pinned Git revision', async t => {
  const relay = createBridgeServer({ connectorToken: TOKEN });
  t.after(() => relay.close());
  const address = await relay.listen(0, '127.0.0.1'), url = 'ws://127.0.0.1:' + address.port + '/ws';
  const registry = relay.deviceRegistry;
  const { socket: member } = await authenticateSocket({ url, role: 'client', registry });
  const { socket: codex } = await authenticateSocket({ url, role: 'connector', registry, deviceId: 'writer', token: TOKEN });
  const { socket: agy } = await authenticateSocket({ url, role: 'connector', registry, deviceId: 'reviewer', token: TOKEN });
  const projectId = (await rpc(member, 'collab.createProject', { name: 'Android' })).data.project.id;
  for (const [deviceId, workspace] of [['writer', '/repo/writer'], ['reviewer', '/repo/reviewer']]) {
    assert.equal((await rpc(member, 'collab.configureMember', { projectId, deviceId, workspace, enabled: true })).ok, true);
  }
  const caps = { runtimeName: 'codex', worktrees: true, publicationRead: true, publicationWrite: true };
  const base = 'a'.repeat(40);
  const report = (head: string) => ({ ...caps, publicationBaselines: [{ projectId, workspace: '/repo/writer', head }] });
  const firstPoll = await rpc(codex, 'collab.claim', caps);
  assert.deepEqual(firstPoll.data.publicationWorkspaces, [{ projectId, workspace: '/repo/writer' }]);
  assert.equal((await rpc(agy, 'collab.claim', { ...caps, runtimeName: 'antigravity' })).data.assignment, null);
  await rpc(codex, 'collab.claim', report(base));
  const pub = { projectId, messageId: crypto.randomUUID(), goal: 'Fix reconnection', constraints: 'Keep the relay protocol', acceptance: 'Cover the reconnect case' };
  assert.equal((await rpc(member, 'collab.publishTask', pub)).ok, true);
  const planner = (await rpc(codex, 'collab.claim', report(base))).data.assignment;
  assert.equal(planner.task.publicationRole, 'planner');
  assert.equal(planner.task.workspaceEdits, false);
  const plan = { steps: [{ key: 'fix', title: 'Fix reconnect', assigneeId: 'writer', permission: 'write', paths: ['android/Reconnect.kt'],
    dependsOn: [], deliverable: 'Patch and regression evidence' }], reviewerId: 'reviewer' };
  assert.equal((await rpc(codex, 'collab.finish', { projectId, taskId: planner.task.id, claimId: planner.claimId,
    status: 'completed', result: JSON.stringify(plan) })).ok, true);
  const approval = { projectId, publicationId: pub.messageId, revision: 1 };
  await rpc(codex, 'collab.claim', { ...caps, publicationBaselines: [{ projectId, workspace: '/repo/reviewer', head: base }] });
  assert.equal((await rpc(member, 'collab.confirmPublication', approval)).ok, false);
  await rpc(codex, 'collab.claim', report('b'.repeat(40)));
  assert.equal((await rpc(member, 'collab.confirmPublication', approval)).error, 'collab_publication_baseline_mismatch');
  await rpc(codex, 'collab.claim', report(base));
  assert.equal((await rpc(member, 'collab.confirmPublication', approval)).ok, true);
  assert.equal((await rpc(agy, 'collab.claim', { ...caps, runtimeName: 'antigravity' })).data.assignment, null);
  assert.equal((await rpc(codex, 'collab.claim', { runtimeName: 'codex', worktrees: true })).data.assignment, null);
  const work = (await rpc(codex, 'collab.claim', report(base))).data.assignment;
  assert.equal(work.task.gitBaseline, base);
  assert.deepEqual(work.task.allowedPaths, ['android/Reconnect.kt']);
});

test('cloud BotArk discovers accounts, isolates desktop history and sends through an owner-imported channel', { timeout: 15_000 }, async t => {
  const folder = await mkdtemp(join(tmpdir(), 'cloud-botark-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const tokenFile = join(folder, 'host-key');
  await writeFile(tokenFile, TOKEN);
  const oldUrl = process.env.BRIDGE_BOTARK_NATIVE_URL, oldFile = process.env.BRIDGE_BOTARK_NATIVE_TOKEN_FILE;
  t.after(() => {
    if (oldUrl === undefined) delete process.env.BRIDGE_BOTARK_NATIVE_URL; else process.env.BRIDGE_BOTARK_NATIVE_URL = oldUrl;
    if (oldFile === undefined) delete process.env.BRIDGE_BOTARK_NATIVE_TOKEN_FILE; else process.env.BRIDGE_BOTARK_NATIVE_TOKEN_FILE = oldFile;
  });
  delete process.env.BRIDGE_BOTARK_NATIVE_URL;
  delete process.env.BRIDGE_BOTARK_NATIVE_TOKEN_FILE;
  const bot = { platform: 'meta-muse' as const, id: 'muse', accountId: 'selected', accountName: 'Team account', name: 'Muse', status: 'online' };
  let ready = false;
  let signedIn = true;
  const turns: Record<string, string>[] = [];
  const channels = new AgentChannels(null, { fetch: async (url, init) => {
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + TOKEN);
    assert.equal(init?.redirect, 'error');
    if (url === 'http://127.0.0.1:19473/v1/assistants') return Response.json({ ready, bots: !ready ? [] : [
      { ...bot, botId: bot.id, sessionId: 'private-platform-session' },
    ] });
    assert.equal(url, 'http://127.0.0.1:19473/v1/turns');
    turns.push(JSON.parse(String(init?.body)));
    return signedIn ? Response.json({ text: 'Native reply' }) : Response.json({ error: 'botark_native_login_required' }, { status: 409 });
  } });
  const legacy = channels.importBotArk({ baseUrl: 'http://127.0.0.1:19472', deviceToken: 'legacy-only', bots: [bot], expires: 0 }, bot);
  const server = createBridgeServer({ connectorToken: TOKEN, requireAccount: true, agentChannels: channels });
  t.after(() => server.close());
  const addr = await server.listen(0, '127.0.0.1');
  const browser = (identity = createDeviceIdentity()) => authenticateSocket({
    role: 'client', identity, url: 'ws://127.0.0.1:' + addr.port + '/ws', registry: server.deviceRegistry,
  });
  const setup = await browser();
  assert.equal((await rpc(setup.socket, 'team.bootstrap', { username: 'owner', password: 'fixture owner password' })).ok, true);
  const owner = (await browser(setup.identity)).socket;
  const projectId = (await rpc(owner, 'collab.createProject', { name: 'Shared chat' })).data.project.id;
  assert.equal((await rpc(owner, 'collab.configureMember', { projectId, deviceId: legacy.id, enabled: true })).ok, true);
  process.env.BRIDGE_BOTARK_NATIVE_URL = 'http://127.0.0.1:19473';
  process.env.BRIDGE_BOTARK_NATIVE_TOKEN_FILE = tokenFile;
  const list = (await rpc(owner, 'collab.list')).data;
  assert.equal(list.botArkMode, 'cloud');
  assert.equal(list.channels[0].enabled, false);
  assert.equal(list.projects[0].members[0].deviceId, legacy.id);
  assert.equal(list.agentCatalog.some((a: { id: string }) => a.id === legacy.id), false);
  assert.equal((await rpc(owner, 'agent.test', { id: legacy.id })).error, 'botark_source_mismatch');
  assert.equal((await rpc(owner, 'collab.addTask', { projectId, targetDeviceId: legacy.id, title: 'Old binding' })).error, 'collab_unknown_target');
  assert.equal((await rpc(owner, 'agent.botark.pair')).error, 'botark_cloud_pairing_unavailable');
  assert.deepEqual((await rpc(owner, 'agent.botark.refresh')).data, { ready: false, bots: [] });
  const selected = { platform: bot.platform, botId: bot.id, accountId: bot.accountId };
  assert.equal((await rpc(owner, 'agent.botark.import', selected)).error, 'botark_cloud_not_ready');
  ready = true;
  assert.deepEqual((await rpc(owner, 'agent.botark.refresh')).data, { ready: true, bots: [bot] });
  assert.equal((await rpc(owner, 'agent.botark.import', { ...selected, accountId: 'other' })).error, 'botark_unknown_bot');
  bot.status = 'offline';
  assert.equal((await rpc(owner, 'agent.botark.import', selected)).error, 'botark_native_login_required');
  bot.status = 'online';
  const native = (await rpc(owner, 'agent.botark.import', selected)).data.channel;
  assert.equal(native.botArkMode, 'cloud');
  assert.notEqual(native.id, legacy.id);
  assert.equal((await rpc(owner, 'agent.botark.import', selected)).data.channel.id, native.id);
  assert.equal((await rpc(owner, 'agent.test', { id: native.id })).ok, true);
  assert.equal(turns.length, 1);
  assert.deepEqual(turns[0], { ...selected, requestId: turns[0].requestId, text: 'Reply with OK.' });
  assert.match(turns[0].requestId, /^[\da-f-]{36}$/);
  assert.equal((await rpc(owner, 'collab.configureMember', { projectId, deviceId: native.id, enabled: true })).ok, true);
  const messageId = crypto.randomUUID();
  assert.equal((await rpc(owner, 'collab.room.send', {
    projectId, messageId, targetDeviceIds: [native.id], text: 'Check the shared room',
  })).ok, true);
  for (;;) {
    const project = (await rpc(owner, 'collab.list')).data.projects[0];
    const job = project.tasks.find((row: { roomMessageId?: string }) => row.roomMessageId === messageId);
    if (job.status === 'completed' || job.status === 'failed') {
      assert.equal(job.result, 'Native reply');
      assert.equal(job.deviceId, native.id);
      break;
    }
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.match(turns[1].text, /Check the shared room/);
  assert.notEqual(turns[1].requestId, turns[0].requestId);
  signedIn = false;
  assert.equal((await rpc(owner, 'agent.test', { id: native.id })).error, 'botark_native_login_required');
  process.env.BRIDGE_BOTARK_NATIVE_URL = 'https://example.com';
  assert.equal((await rpc(owner, 'agent.test', { id: native.id })).error, 'botark_cloud_config_invalid');
  delete process.env.BRIDGE_BOTARK_NATIVE_URL;
  assert.equal((await rpc(owner, 'agent.botark.refresh')).error, 'botark_cloud_config_invalid');
  delete process.env.BRIDGE_BOTARK_NATIVE_TOKEN_FILE;
  assert.equal((await rpc(owner, 'agent.test', { id: native.id })).error, 'botark_source_mismatch');
  assert.equal(turns.length, 3);
});

test('native BotArk channels on Windows and xjpvps keep separate identities, credentials, ownership and failures', { timeout: 15_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'two-botark-nodes-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = {
    BRIDGE_BOTARK_NATIVE_URL: 'http://127.0.0.1:19473', BRIDGE_BOTARK_NATIVE_TOKEN_FILE: join(dir, 'cloud-key'),
    BRIDGE_BOTARK_WINDOWS_NATIVE_URL: 'http://localhost:19474', BRIDGE_BOTARK_WINDOWS_NATIVE_TOKEN_FILE: join(dir, 'windows-key'),
    BRIDGE_BOTARK_CLOUD_NAME: 'xjpvps', BRIDGE_BOTARK_WINDOWS_NAME: 'DESKTOP-ROOM',
  };
  const old = Object.keys(env).map(key => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  t.after(() => { for (const [key, value] of old) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  await writeFile(env.BRIDGE_BOTARK_NATIVE_TOKEN_FILE, TOKEN);
  await writeFile(env.BRIDGE_BOTARK_WINDOWS_NATIVE_TOKEN_FILE, CONNECTOR_TOKEN);

  // This is the v1 encrypted representation written before channels carried a native node.
  const file = join(dir, 'channels.json');
  const selected = { platform: 'dot', botId: 'same-bot', accountId: 'same-account' };
  const cue = { ...selected, platform: 'cue' };
  const muse = { ...selected, platform: 'meta-muse' };
  const oldCloud = { id: 'api:original', name: 'Dot', provider: 'botark-dot', model: selected.botId,
    baseUrl: '', enabled: true, apiKey: '', botArkMode: 'cloud', botArkAccountId: selected.accountId };
  const key = randomBytes(32), iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify([oldCloud]), 'utf8'), cipher.final()]);
  await writeFile(file + '.key', key);
  await writeFile(file, JSON.stringify({ version: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: encrypted.toString('base64') }));
  const requests: string[] = [];
  const turns: string[] = [];
  let windowsOffline = false;
  const fetcher: typeof fetch = async (url, init) => {
    const { port, hostname, pathname } = new URL(String(url));
    assert.equal(hostname, '127.0.0.1');
    assert.ok(port === '19473' || port === '19474');
    const node = port === '19473' ? 'cloud' : 'windows';
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + (node === 'cloud' ? TOKEN : CONNECTOR_TOKEN));
    requests.push(node + pathname);
    if (node === 'windows' && windowsOffline) throw new Error('offline');
    if (pathname === '/v1/turns') {
      const body = JSON.parse(String(init?.body));
      assert.deepEqual([body.botId, body.accountId], [selected.botId, selected.accountId]);
      turns.push(node + '/' + body.platform);
      return Response.json({ text: node + ' replied' });
    }
    assert.equal(pathname, '/v1/assistants');
    const available = node === 'windows' ? [selected, cue, muse] : [selected];
    return Response.json({ ready: true, bots: available.map(bot => ({ ...bot, name: 'Dot', accountName: node + ' account', status: 'online' })) });
  };
  const channels = new AgentChannels(file, { fetch: fetcher });
  const server = createBridgeServer({ connectorToken: TOKEN, requireAccount: true, agentChannels: channels });
  t.after(() => server.close());
  const addr = await server.listen(0, '127.0.0.1');
  const browser = (identity = createDeviceIdentity(), preapprove = true) => authenticateSocket({
    role: 'client', identity, url: 'ws://127.0.0.1:' + addr.port + '/ws', registry: server.deviceRegistry, preapprove,
  });
  const setup = await browser();
  await rpc(setup.socket, 'team.bootstrap', { username: 'owner', password: 'fixture owner password' });
  const owner = (await browser(setup.identity)).socket;
  await rpc(owner, 'team.createMember', { username: 'member', password: 'fixture member password' });
  const login = await browser(undefined, false);
  await rpc(login.socket, 'team.login', { username: 'member', password: 'fixture member password' });
  const member = (await browser(login.identity, false)).socket;
  assert.deepEqual((await rpc(owner, 'collab.list')).data.botArkNodes, { cloud: 'xjpvps', windows: 'DESKTOP-ROOM' });
  for (const action of ['agent.botark.refresh', 'agent.botark.import']) {
    assert.equal((await rpc(member, action, { ...selected, node: 'windows' })).error, 'account_forbidden');
    assert.equal((await rpc(owner, action, { ...selected, node: 'elsewhere' })).error, 'botark_unknown_node');
    assert.equal((await rpc(owner, action, { ...selected, node: null })).error, 'botark_unknown_node');
  }
  assert.deepEqual(requests, []);
  assert.equal((await rpc(owner, 'agent.botark.refresh', { node: 'windows' })).data.bots[0].accountName, 'windows account');
  const [cloud, win] = await Promise.all([rpc(owner, 'agent.botark.import', selected), rpc(owner, 'agent.botark.import', { ...selected, node: 'windows' })]);
  assert.equal(cloud.data.channel.id, oldCloud.id);
  assert.equal(cloud.data.channel.botArkNode, 'cloud');
  assert.equal(win.data.channel.botArkNode, 'windows');
  assert.notEqual(win.data.channel.id, oldCloud.id);
  const reloaded = new AgentChannels(file, { fetch: fetcher });
  assert.deepEqual(reloaded.list().map(c => c.botArkNode).sort(), ['cloud', 'windows']);
  assert.equal((await rpc(owner, 'agent.botark.import', { ...selected, node: 'windows' })).data.channel.id, win.data.channel.id);
  const catalog = (await rpc(member, 'collab.list')).data.agentCatalog;
  assert.ok(catalog.find((r: {id: string}) => r.id === win.data.channel.id).aliases.includes('Dot · DESKTOP-ROOM'));
  assert.equal((await rpc(member, 'agent.test', { id: win.data.channel.id })).error, 'account_forbidden');
  await Promise.all([reloaded.test(oldCloud.id), reloaded.test(win.data.channel.id)]);
  assert.deepEqual(requests.slice(-2).sort(), ['cloud/v1/turns', 'windows/v1/turns']);
  assert.deepEqual(turns.slice(-2).sort(), ['cloud/dot', 'windows/dot']);
  const windowsCue = { ...cue, node: 'windows' };
  assert.equal((await rpc(member, 'agent.botark.import', windowsCue)).error, 'account_forbidden');
  assert.equal((await rpc(owner, 'agent.botark.import', { ...cue, node:'cloud' })).error, 'botark_unknown_bot');
  assert.equal((await rpc(owner, 'agent.botark.import', { ...windowsCue, accountId:'unknown' })).error, 'botark_unknown_bot');
  const cueChannel = (await rpc(owner, 'agent.botark.import', windowsCue)).data.channel;
  const museChannel = (await rpc(owner, 'agent.botark.import', { ...muse, node:'windows' })).data.channel;
  assert.equal(cueChannel.provider, 'botark-cue');
  assert.equal(museChannel.provider, 'botark-muse');
  assert.equal(new Set([win.data.channel.id, cueChannel.id, museChannel.id]).size, 3);
  assert.equal((await rpc(owner, 'agent.botark.import', windowsCue)).data.channel.id, cueChannel.id);
  const persisted = new AgentChannels(file, { fetch: fetcher });
  await persisted.test(cueChannel.id);
  await persisted.test(museChannel.id);
  assert.deepEqual(turns.slice(-2), ['windows/cue', 'windows/meta-muse']);
  windowsOffline = true;
  const count = requests.length;
  assert.equal((await rpc(owner, 'agent.botark.refresh', { node: 'windows' })).error, 'botark_cloud_unreachable');
  assert.equal((await rpc(owner, 'agent.test', { id: win.data.channel.id })).error, 'botark_cloud_unreachable');
  assert.deepEqual(requests.slice(count), ['windows/v1/assistants', 'windows/v1/turns']);
  assert.equal((await rpc(owner, 'agent.botark.refresh')).data.bots[0].accountName, 'cloud account');
  assert.equal((await rpc(owner, 'agent.test', { id: oldCloud.id })).ok, true);
  process.env.BRIDGE_BOTARK_WINDOWS_NATIVE_URL = 'https://not-loopback.example';
  const attempted = requests.length;
  assert.equal((await rpc(owner, 'agent.botark.import', { ...selected, node: 'windows' })).error, 'botark_cloud_config_invalid');
  assert.equal(requests.length, attempted);
  delete process.env.BRIDGE_BOTARK_WINDOWS_NATIVE_URL;
  delete process.env.BRIDGE_BOTARK_WINDOWS_NATIVE_TOKEN_FILE;
  assert.equal((await rpc(owner, 'agent.test', { id: win.data.channel.id })).error, 'botark_node_unavailable');
  assert.equal((await rpc(owner, 'agent.botark.refresh', { node: 'windows' })).error, 'botark_node_unavailable');
  assert.equal(requests.length, attempted);
  assert.equal((await rpc(owner, 'collab.list')).data.channels.find((c: {id:string}) => c.id === win.data.channel.id).enabled, false);
  process.env.BRIDGE_BOTARK_WINDOWS_NATIVE_URL = env.BRIDGE_BOTARK_WINDOWS_NATIVE_URL;
  process.env.BRIDGE_BOTARK_WINDOWS_NATIVE_TOKEN_FILE = env.BRIDGE_BOTARK_WINDOWS_NATIVE_TOKEN_FILE;
  delete process.env.BRIDGE_BOTARK_NATIVE_URL;
  delete process.env.BRIDGE_BOTARK_NATIVE_TOKEN_FILE;
  assert.deepEqual((await rpc(owner, 'collab.list')).data.botArkNodes, { windows: 'DESKTOP-ROOM' });
  assert.equal((await rpc(owner, 'agent.botark.refresh')).error, 'botark_node_unavailable');
  assert.equal((await rpc(owner, 'agent.test', { id: oldCloud.id })).error, 'botark_node_unavailable');
  assert.equal(requests.length, attempted);
});

test('only owners can approve pending signed connectors and reconnect them under their claimed route', { timeout: 15_000 }, async t => {
  const server = createBridgeServer({ connectorToken: TOKEN, requireAccount: true });
  t.after(() => server.close());
  const addr = await server.listen(0, '127.0.0.1');
  const url = 'ws://127.0.0.1:' + addr.port + '/ws';
  const registry = server.deviceRegistry;
  const client = (identity = createDeviceIdentity(), preapprove = true) =>
    authenticateSocket({ url, registry, role: 'client', identity, preapprove });
  const connect = (deviceId: string, identity = createDeviceIdentity()) =>
    authenticateSocket({ url, registry, role: 'connector', deviceId, identity, token: TOKEN, preapprove: false });
  const sponsor = await client();
  assert.equal((await rpc(sponsor.socket, 'team.bootstrap', { username: 'owner', password: 'fixture owner password' })).ok, true);
  const owner = (await client(sponsor.identity)).socket;
  assert.equal((await rpc(owner, 'team.createMember', { username: 'user', password: 'fixture member password' })).ok, true);
  const loggedOut = await client(undefined, false);
  const other = await connect('remote-pc');
  assert.equal(other.auth.type, 'auth.pairing');
  assert.equal((await rpc(loggedOut.socket, 'connector.pending')).error, 'account_login_required');
  assert.equal((await rpc(loggedOut.socket, 'team.login', { username: 'user', password: 'fixture member password' })).ok, true);
  const member = (await client(loggedOut.identity, false)).socket;
  const browserPending = registry.requestPairing({ role: 'client', device: { ...createDeviceIdentity(), signature: '' }, address: 'fixture' });
  const { pending } = (await rpc(owner, 'connector.pending')).data;
  assert.equal(pending.length, 1);
  assert.deepEqual(Object.keys(pending[0]).sort(), ['requestId', 'id', 'routeDeviceId', 'label', 'requestedAt'].sort());
  assert.equal(pending[0].id, other.identity.id);
  assert.equal(pending[0].routeDeviceId, 'remote-pc');
  const approval = { requestId: pending[0].requestId };
  assert.equal((await rpc(member, 'connector.pending')).error, 'account_forbidden');
  assert.equal((await rpc(member, 'connector.approve', approval)).error, 'account_forbidden');
  assert.equal((await rpc(owner, 'connector.approve', { requestId: browserPending.requestId })).error, 'connector_request_not_found');
  assert.equal(registry.isApproved('client', browserPending), false);
  assert.deepEqual((await rpc(owner, 'connector.approve', approval)).data,
    { id: other.identity.id, routeDeviceId: 'remote-pc', label: 'Test device' });
  assert.equal((await rpc(owner, 'connector.approve', approval)).error, 'connector_request_not_found');
  const online = await connect('remote-pc', other.identity);
  assert.equal(online.auth.type, 'auth.ok');
  assert.equal(server.connectors.has('remote-pc'), true);
  assert.equal((await connect('remote-pc')).auth.type, 'auth.pairing');
  const collision = (await rpc(owner, 'connector.pending')).data.pending[0];
  assert.equal((await rpc(owner, 'connector.approve', { requestId: collision.requestId })).error, 'device_route_conflict');
  assert.equal(registry.isApproved('connector', other.identity), true);
  const stale = registry.requestPairing({ role: 'connector', routeDeviceId: 'expired', device: { ...createDeviceIdentity(),
    signature: '' }, address: 'fixture', now: Date.now() - 16 * 60_000 });
  assert.equal((await rpc(owner, 'connector.approve', { requestId: stale.requestId })).error, 'connector_request_not_found');
});

test('required team login gates inventory, direct routes and team administration across device sessions', {timeout: 20000}, async t => {
  const relay = createBridgeServer({ connectorToken: TOKEN, requireAccount: true });
  t.after(() => relay.close());
  const address = await relay.listen(0, '127.0.0.1');
  const url = 'ws://127.0.0.1:' + address.port + '/ws';
  const pair = (identity = createDeviceIdentity()) =>
    authenticateSocket({ url, role: 'client', registry: relay.deviceRegistry, identity });
  const direct = (identity = createDeviceIdentity()) =>
    authenticateSocket({ url, role: 'client', registry: relay.deviceRegistry, identity, preapprove: false });
  const connector = await authenticateSocket({ url, role: 'connector', registry: relay.deviceRegistry, deviceId: 'workstation', token: TOKEN });
  let seq = 0;
  function waitMessage(socket: WebSocket, predicate: (frame: any) => boolean) {
    return new Promise<any>(resolve => {
      function receive(message: Buffer) {
        const frame = JSON.parse(message.toString());
        if (predicate(frame)) { socket.off('message', receive); resolve(frame); }
      }
      socket.on('message', receive);
    });
  }
  function req(socket: WebSocket, action: string, payload = {}) {
    const requestId = String(++seq);
    const result = waitMessage(socket, f => f.type === 'relay.response' && f.requestId === requestId);
    socket.send(JSON.stringify({type:'relay.request', requestId, action, payload}));
    return result;
  }
  const first = await pair();
  const locked = await direct();
  assert.deepEqual(locked.teamAuthOffer, {required:true, configured:false, directLogin:true});
  assert.deepEqual(first.auth.teamAuth, {required:true, configured:false, directLogin:true, canBootstrap:true, account:null});
  assert.deepEqual(locked.auth.teamAuth, {...first.auth.teamAuth,canBootstrap:false});
  assert.equal(locked.auth.collaboration, false);
  assert.equal(relay.clients.has(locked.auth.clientId), false);
  assert.equal((await req(locked.socket, 'team.bootstrap', {username:'intruder', password:'test passphrase only'})).error, 'account_forbidden');
  assert.equal(relay.deviceRegistry.isApproved('client', locked.identity), false);
  assert.deepEqual(first.auth.devices, []);
  assert.deepEqual(first.auth.environments, []);
  assert.equal((await req(locked.socket, 'collab.list')).error, 'account_login_required');
  const events: string[] = [];
  locked.socket.on('message', data => events.push(JSON.parse(String(data)).type));
  const offered = waitMessage(locked.socket, f => f.type === 'channel.error');
  locked.socket.send(JSON.stringify({type:'channel.offer',deviceId:'workstation'}));
  assert.equal((await offered).error, 'account_login_required');
  connector.socket.send(JSON.stringify({type:'channel.ready',clientId:locked.auth.clientId}));
  const pong = waitMessage(connector.socket, f => f.type === 'pong');
  connector.socket.send('{"type":"ping"}');
  await pong;
  assert.equal((await req(first.socket,'team.bootstrap',{username:'owner',password:'test passphrase for owner'})).ok,true);
  const owner = await pair(first.identity);
  assert.equal(owner.auth.teamAuth.account.role, 'owner');
  assert.deepEqual(owner.auth.devices,['workstation']);
  assert.equal((await req(owner.socket, 'team.createMember', {username:'member',password:'test passphrase for member'})).ok,true);
  assert.equal((await req(owner.socket, 'collab.createProject', {name:'Work'})).ok,true);
  assert.equal((await req(locked.socket, 'team.overview')).error,'account_login_required');
  assert.equal(events.includes('channel.ready') || events.includes('presence') || events.includes('collab.changed'), false);
  assert.equal((await req(locked.socket, 'team.login', {username:'member',password:'incorrect passphrase'})).error,'authentication_failed');
  assert.equal(relay.deviceRegistry.isApproved('client', locked.identity), false);
  assert.equal(relay.deviceRegistry.list().pending.length, 0);
  assert.equal((await req(locked.socket, 'team.login', {username:'member',password:'test passphrase for member'})).ok,true);
  assert.equal(relay.deviceRegistry.isApproved('client', locked.identity), true);
  assert.equal(relay.deviceRegistry.listApproved().find(d => d.id === locked.identity.id)?.accountEnrolled,true);
  assert.equal((await req(locked.socket, 'collab.list')).error, 'account_login_required');
  const member = await direct(locked.identity);
  assert.equal(member.auth.teamAuth.account.role,'member');
  assert.equal((await req(member.socket,'collab.list')).data.projects[0].name,'Work');
  assert.equal((await req(member.socket,'device.rename',{deviceId:'workstation', label:'Oops'})).error,'account_forbidden');
  assert.equal((await req(member.socket,'team.createMember',{username:'other',password:'test passphrase for other'})).error,'account_forbidden');
  const unbound = await pair();
  assert.equal((await req(member.socket,'team.revokeDevice',{deviceId:unbound.identity.id})).ok,false);
  assert.equal(relay.deviceRegistry.isApproved('client',unbound.identity),true);
  assert.equal((await req(member.socket,'team.revokeDevice',{deviceId:owner.identity.id})).error,'account_forbidden');
  const closed = once(member.socket,'close');
  assert.equal((await req(owner.socket,'team.setEnabled',{accountId:member.auth.teamAuth.account.id,enabled:false})).ok, true);
  assert.equal((await closed)[0],4005);
  assert.equal((await pair(locked.identity)).auth.teamAuth.account,null);
  assert.equal((await req(owner.socket,'team.setEnabled',{accountId:member.auth.teamAuth.account.id,enabled:true})).ok,true);
  assert.equal((await req(locked.socket,'team.login',{username:'member',password:'test passphrase for member'})).ok,true);
  const reconnected = await pair(locked.identity);
  const revoked = once(reconnected.socket, 'close');
  assert.equal((await req(owner.socket,'team.revokeDevice',{deviceId:locked.identity.id})).ok, true);
  assert.equal((await revoked)[0],4403);
  assert.equal(relay.deviceRegistry.isApproved('client',locked.identity),false);
  const afterRevocation = await direct(locked.identity);
  assert.equal(afterRevocation.auth.teamAuth.account,null);
  assert.equal((await req(afterRevocation.socket,'collab.list')).error,'account_login_required');
  assert.equal((await req(afterRevocation.socket,'team.login',{username:'member',password:'test passphrase for member'})).ok,true);
  assert.equal((await direct(locked.identity)).auth.teamAuth.account.role,'member');
  const loggedOut = once(owner.socket,'close');
  assert.equal((await req(owner.socket,'team.logout')).ok,true);
  assert.equal((await loggedOut)[0],4005);
  assert.equal((await pair(first.identity)).auth.teamAuth.account,null);
});

test('password failure limits apply across fresh unregistered device keys from the same address', async t => {
  const relay = createBridgeServer({ connectorToken: TOKEN, requireAccount: true, authFailureLimit: 2 });
  t.after(() => relay.close());
  const address = await relay.listen(0, '127.0.0.1');
  const url = 'ws://127.0.0.1:' + address.port + '/ws';
  for (const expected of ['authentication_failed', 'authentication_failed', 'team_auth_rate_limited']) {
    const { socket } = await authenticateSocket({ url, role: 'client', registry: relay.deviceRegistry, preapprove: false });
    const reply = nextJson(socket);
    socket.send(JSON.stringify({type: 'relay.request', requestId: 'login', action: 'team.login',
      payload: {username: 'unknown', password: 'test passphrase only'}}));
    assert.equal((await reply).error, expected);
    socket.close();
  }
  assert.deepEqual(relay.deviceRegistry.list(), {approved: [], pending: []});
});

test('Relay releases a disconnected browser identity at each connector', async t => {
  const server = createBridgeServer({ connectorToken: TOKEN });
  t.after(() => server.close());
  const address = await server.listen(0, '127.0.0.1');
  const url = `ws://127.0.0.1:${address!.port}/ws`;
  const node = await authenticateSocket({ url, role: 'connector', token: TOKEN, deviceId: 'pc', registry: server.deviceRegistry });
  const browser = await authenticateSocket({ url, role: 'client', registry: server.deviceRegistry });
  const released = nextJson(node.socket);
  browser.socket.close();
  const frame = await released;
  assert.equal(frame.type, 'client.disconnected');
  assert.equal(frame.clientId, browser.auth.clientId);
  node.socket.close();
});

test('Relay exposes approved offline names, renames across clients, and rejects another identity using an occupied route', async t => {
  const server = createBridgeServer({ connectorToken: TOKEN });
  t.after(() => server.close());
  const address = await server.listen(0, '127.0.0.1');
  const url = `ws://127.0.0.1:${address!.port}/ws`;
  const pc = await authenticateSocket({ url, role: 'connector', token: TOKEN, deviceId: 'pc', registry: server.deviceRegistry });
  const other = await authenticateSocket({ url, role: 'connector', token: TOKEN, deviceId: 'other', registry: server.deviceRegistry });
  other.socket.close(); await once(other.socket, 'close');
  const browser = await authenticateSocket({ url, role: 'client', registry: server.deviceRegistry });
  assert.deepEqual(browser.auth.devices, ['pc']);
  assert.deepEqual(browser.auth.environments.map(entry => [entry.id, entry.online]), [['other', false], ['pc', true]]);
  assert.equal(browser.auth.environments[0].publicKey, undefined);
  const secondBrowser = await authenticateSocket({ url, role: 'client', registry: server.deviceRegistry });
  const waitFrame = (socket: WebSocket, predicate: (frame: any) => boolean) => new Promise<any>(resolve => {
    const listener = (data) => { const frame = JSON.parse(String(data)); if (predicate(frame)) { socket.off('message', listener); resolve(frame); } };
    socket.on('message', listener);
  });
  const renamed = waitFrame(browser.socket, frame => frame.type === 'relay.response' && frame.requestId === 'rename');
  const broadcast = waitFrame(secondBrowser.socket, frame => frame.type === 'presence'
    && frame.environments.some(entry => entry.label === '家里电脑'));
  browser.socket.send(JSON.stringify({ type: 'relay.request', requestId: 'rename', action: 'device.rename', payload: { deviceId: 'pc', label: '家里电脑' } }));
  assert.equal((await renamed).ok, true);
  await broadcast;
  assert.equal(server.deviceRegistry.listApproved().find(entry => entry.routeDeviceId === 'pc')?.label, '家里电脑');
  const impostor = await authenticateSocket({ url, role: 'connector', token: TOKEN, deviceId: 'pc',
    identity: other.identity, registry: server.deviceRegistry });
  assert.equal(impostor.auth.error, 'device_route_mismatch');
  assert.equal(pc.socket.readyState, WebSocket.OPEN);
  const pong = waitFrame(pc.socket, frame => frame.type === 'pong');
  pc.socket.send('{"type":"ping"}'); await pong;
  pc.socket.close(); browser.socket.close(); secondBrowser.socket.close(); impostor.socket.close();
});

test('server requires only the connector bootstrap credential', () => {
  assert.throws(
    () => createBridgeServer({ connectorToken: 'short' }),
    /BRIDGE_CONNECTOR_TOKEN/,
  );
  assert.doesNotThrow(() => createBridgeServer({ connectorToken: CONNECTOR_TOKEN }));
});

async function openSocket(url: string, options = {}) {
  const socket = new WebSocket(url, options);
  const challengeMessage = nextJson(socket);
  await once(socket, 'open');
  const challenge = await challengeMessage;
  assert.equal(challenge.type, 'auth.challenge');
  assert.match(challenge.challenge, /^[a-f0-9]{64}$/);
  assert.equal(challenge.deviceAuth, undefined);
  return {
    socket,
    challenge: challenge.challenge as string,
    protocol: challenge.protocol,
    teamAuthOffer: challenge.teamAuth,
    frameVersion: challenge.version,
  };
}

async function authenticateSocket({
  url, role, token, deviceId = '', options = {}, registry, identity = createDeviceIdentity(), preapprove = true,
}: {
  url: string;
  role: 'client' | 'connector';
  token?: string;
  deviceId?: string;
  options?: ConstructorParameters<typeof WebSocket>[1];
  registry: DeviceRegistry;
  identity?: DeviceIdentity;
  preapprove?: boolean;
}) {
  if (preapprove && !registry.isApproved(role, identity)) {
    const registered = registry.requestPairing({
      role,
      routeDeviceId: role === 'connector' ? deviceId : undefined,
      device: { id: identity.id, publicKey: identity.publicKey, signature: '0'.repeat(128), label: 'Test device' },
      address: '127.0.0.1',
    });
    registry.approve(registered.requestId);
  }
  const opened = await openSocket(url, options);
  const protocol = requireCurrentProtocol(opened.protocol);
  if (role === 'connector') {
    if (!token) throw new Error('connector token required');
    const proof = createConnectorAuthProof(token, opened.challenge, deviceId);
    opened.socket.send(JSON.stringify({
      type: 'auth.connector', role, deviceId, proof,
      device: createDeviceAuthProof(identity, {
        challenge: opened.challenge, role, routeDeviceId: deviceId, authProof: proof,
      }, 'Test device'),
      protocol,
    }));
  } else {
    opened.socket.send(JSON.stringify({
      type: 'auth.device', role,
      device: createDeviceAuthProof(identity, {
        challenge: opened.challenge, role, authProof: DEVICE_KEY_AUTH_CONTEXT,
      }, 'Test device'),
      protocol,
    }));
  }
  return { ...opened, auth: await nextJson(opened.socket), identity };
}

test('live Relay activity counts only authenticated sockets and follows ping, close and revocation', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'anywhere-live-activity-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let now = Date.now();
  const server = createBridgeServer({ connectorToken: TOKEN, deviceRegistryPath: join(directory, 'devices.json'),
    // Leave room for real pong delivery while parallel suites perform crypto
    // and synchronous registry writes; this test measures activity, not latency.
    clock: () => now, heartbeatIntervalMs: 1000 });
  const address = await server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  const url = `ws://127.0.0.1:${address.port}/ws`;
  const unauthenticated = await openSocket(url);
  unauthenticated.socket.pong();
  assert.equal(readDeviceActivity(server.deviceActivity.path)!.devices.length, 0);
  unauthenticated.socket.close();
  const first = await authenticateSocket({ url, role: 'client', registry: server.deviceRegistry });
  const second = await authenticateSocket({ url, role: 'client', registry: server.deviceRegistry, identity: first.identity });
  const row = () => readDeviceActivity(server.deviceActivity.path)!.devices.find((device) => device.id === first.identity.id)!;
  assert.equal(row().connections, 2);
  now += 5000;
  const pong = new Promise<void>((resolve) => second.socket.on('message', (data) => { if (JSON.parse(String(data)).type === 'pong') resolve(); }));
  second.socket.send('{"type":"ping"}'); await pong;
  server.deviceActivity.flush(); assert.equal(row().lastSeenAt, now);
  first.socket.close(); await once(first.socket, 'close');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(row().connections, 1);
  const revoked = once(second.socket, 'close');
  server.deviceRegistry.remove('client', first.identity.id);
  await revoked;
  await new Promise((resolve) => setTimeout(resolve, 20));
  server.deviceActivity.flush();
  assert.equal(readDeviceActivity(server.deviceActivity.path)!.devices.length, 0);
  const response = await fetch(`http://127.0.0.1:${address.port}/devices.json.activity.json`);
  assert.doesNotMatch(await response.text(), new RegExp(first.identity.id));
});

test('activity keeps replacement Connector counts separate from a browser using the same identity', async (t) => {
  const server = createBridgeServer({ connectorToken: TOKEN });
  const address = await server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  const url = `ws://127.0.0.1:${address.port}/ws`;
  const identity = createDeviceIdentity();
  const browser = await authenticateSocket({ url, role: 'client', registry: server.deviceRegistry, identity });
  const old = await authenticateSocket({ url, role: 'connector', token: TOKEN, deviceId: 'pc', registry: server.deviceRegistry, identity });
  const closed = once(old.socket, 'close');
  const replacement = await authenticateSocket({ url, role: 'connector', token: TOKEN, deviceId: 'pc', registry: server.deviceRegistry, identity });
  await closed;
  await new Promise((resolve) => setTimeout(resolve, 20));
  const devices = server.deviceActivity.snapshot().devices;
  assert.equal(devices.find((device) => device.role === 'connector')!.connections, 1);
  assert.equal(devices.find((device) => device.role === 'client')!.connections, 1);
  browser.socket.close(); replacement.socket.close();
});

test('server requires the current protocol and rejects missing protocol metadata', async (t) => {
  const server = createBridgeServer({ connectorToken: TOKEN });
  const address = await server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  const url = `ws://127.0.0.1:${address.port}/ws`;

  const current = await authenticateSocket({
    url, role: 'client', registry: server.deviceRegistry,
  });
  assert.equal(current.frameVersion, 4);
  assert.equal(current.auth.protocol.version, 4);
  assert.equal(current.auth.protocol.capabilities.includes('strict-protocol.v1'), true);
  assert.equal(current.auth.protocol.capabilities.includes('browser-pairing.v1'), true);
  assert.equal(current.auth.protocol.capabilities.includes('e2ee-channel.v1'), true);
  current.socket.close();

  const identity = createDeviceIdentity();
  const opened = await openSocket(url);
  const proof = '0'.repeat(64);
  const closed = once(opened.socket, 'close');
  opened.socket.send(JSON.stringify({
    type: 'auth.response', role: 'client', proof,
    device: createDeviceAuthProof(identity, {
      challenge: opened.challenge, role: 'client', authProof: proof,
    }, 'Outdated browser'),
  }));
  const [code] = await closed;
  assert.equal(code, 4406);
});

test('one-time pairing enrolls a browser and approved device-key auth needs no shared token', async (t) => {
  const server = createBridgeServer({ connectorToken: TOKEN });
  const address = await server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  const url = `ws://127.0.0.1:${address.port}/ws`;
  const identity = createDeviceIdentity();
  const pairing = server.deviceRegistry.createBrowserPairing();
  const verifier = browserPairingVerifier(pairing.credential.secret);

  const enrollment = await openSocket(url);
  const enrollmentProof = createBrowserPairingProof({
    verifier,
    challenge: enrollment.challenge,
    pairingId: pairing.credential.id,
    deviceId: identity.id,
    publicKey: identity.publicKey,
  });
  enrollment.socket.send(JSON.stringify({
    type: 'auth.enroll',
    role: 'client',
    pairingId: pairing.credential.id,
    proof: enrollmentProof,
    protocol: requireCurrentProtocol(enrollment.protocol),
    device: createDeviceAuthProof(identity, {
      challenge: enrollment.challenge,
      role: 'client',
      authProof: enrollmentProof,
    }, 'Paired phone'),
  }));
  const enrolled = await nextJson(enrollment.socket);
  assert.equal(enrolled.type, 'auth.ok');
  assert.equal(enrolled.authMode, 'pairing');
  assert.equal(server.deviceRegistry.isApproved('client', identity), true);
  enrollment.socket.close();

  const deviceLogin = await openSocket(url);
  deviceLogin.socket.send(JSON.stringify({
    type: 'auth.device',
    role: 'client',
    protocol: requireCurrentProtocol(deviceLogin.protocol),
    device: createDeviceAuthProof(identity, {
      challenge: deviceLogin.challenge,
      role: 'client',
      authProof: DEVICE_KEY_AUTH_CONTEXT,
    }, 'Paired phone'),
  }));
  const authenticated = await nextJson(deviceLogin.socket);
  assert.equal(authenticated.type, 'auth.ok');
  assert.equal(authenticated.authMode, 'device');
  deviceLogin.socket.close();

  const replay = await openSocket(url);
  const replayClose = once(replay.socket, 'close');
  const replayProof = createBrowserPairingProof({
    verifier,
    challenge: replay.challenge,
    pairingId: pairing.credential.id,
    deviceId: identity.id,
    publicKey: identity.publicKey,
  });
  replay.socket.send(JSON.stringify({
    type: 'auth.enroll', role: 'client', pairingId: pairing.credential.id, proof: replayProof,
    protocol: requireCurrentProtocol(replay.protocol),
    device: createDeviceAuthProof(identity, {
      challenge: replay.challenge, role: 'client', authProof: replayProof,
    }),
  }));
  assert.equal((await replayClose)[0], 4003);
});

test('an unapproved device key cannot sign in or create a pending approval request', async (t) => {
  const server = createBridgeServer({ connectorToken: TOKEN });
  const address = await server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  const identity = createDeviceIdentity();
  const opened = await openSocket(`ws://127.0.0.1:${address.port}/ws`);
  const close = once(opened.socket, 'close');
  opened.socket.send(JSON.stringify({
    type: 'auth.device', role: 'client',
    protocol: requireCurrentProtocol(opened.protocol),
    device: createDeviceAuthProof(identity, {
      challenge: opened.challenge, role: 'client', authProof: DEVICE_KEY_AUTH_CONTEXT,
    }),
  }));
  const pairing = await nextJson(opened.socket);
  assert.equal(pairing.type, 'auth.pairing');
  assert.equal((await close)[0], 4403);
  assert.equal(server.deviceRegistry.list().pending.length, 0);
});

test('server exposes a no-store runtime UI language configuration', async (t) => {
  const server = createBridgeServer({
    connectorToken: TOKEN,
    uiLanguage: 'en-US',
  });
  const address = await server.listen(0, '127.0.0.1');
  t.after(() => server.close());

  const response = await fetch(`http://127.0.0.1:${address.port}/config.js`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.match(response.headers.get('content-type'), /^text\/javascript/);
  const config = await response.text();
  assert.match(config, /"locale":"en"/);
});

test('runtime UI language defaults to Chinese', async (t) => {
  const server = createBridgeServer({ connectorToken: TOKEN });
  const address = await server.listen(0, '127.0.0.1');
  t.after(() => server.close());

  const response = await fetch(`http://127.0.0.1:${address.port}/config.js`);
  assert.match(await response.text(), /"locale":"zh-CN"/);
});

test('server rejects unsafe HTTP methods and handles HEAD without a body', async (t) => {
  const server = createBridgeServer({ connectorToken: TOKEN });
  const address = await server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${address.port}`;

  const rejected = await fetch(`${origin}/config.js`, { method: 'POST' });
  assert.equal(rejected.status, 405);
  assert.equal(rejected.headers.get('allow'), 'GET, HEAD');

  const head = await fetch(`${origin}/config.js`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  assert.ok(Number(head.headers.get('content-length')) > 0);
});

test('malformed encoded paths return 400 without stopping the relay', async (t) => {
  const server = createBridgeServer({ connectorToken: TOKEN });
  const address = await server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${address.port}`;

  assert.equal((await fetch(`${origin}/%E0%A4%A`)).status, 400);
  assert.equal((await fetch(`${origin}/health`)).status, 200);
});

test('static middleware serves assets and preserves SPA fallback caching', async (t) => {
  const fixtureDir = await mkdtemp(join(tmpdir(), 'bridge-static-test-'));
  const publicDir = join(fixtureDir, 'public');
  await mkdir(publicDir);
  await writeFile(join(publicDir, 'index.html'), '<main>Codex Anywhere</main>');
  await writeFile(join(publicDir, 'app.css'), 'body { color: white; }');
  await writeFile(join(fixtureDir, 'private.txt'), 'must not be served');
  const server = createBridgeServer({ connectorToken: TOKEN, publicDir });
  const address = await server.listen(0, '127.0.0.1');
  t.after(async () => {
    await server.close();
    await rm(fixtureDir, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${address.port}`;
  const fetchOnce = (path: string) => fetch(`${origin}${path}`, { headers: { connection: 'close' } });

  const page = await fetchOnce('/sessions/example');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /^text\/html/);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.match(await page.text(), /Codex Anywhere/);

  const asset = await fetchOnce('/app.css');
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get('content-type'), /^text\/css/);
  assert.equal(asset.headers.get('cache-control'), 'public, max-age=3600');
  assert.match(await asset.text(), /color: white/);

  const missingAsset = await fetchOnce('/missing.js');
  assert.equal(missingAsset.status, 404);
  await missingAsset.arrayBuffer();
  const traversalAttempt = await fetchOnce('/..%2fprivate.txt');
  assert.equal(traversalAttempt.status, 200);
  const traversalBody = await traversalAttempt.text();
  assert.match(traversalBody, /Codex Anywhere/);
  assert.doesNotMatch(traversalBody, /must not be served/);
});

test('static compression negotiates encodings without changing asset bytes or HTML caching', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'bridge-compressed-static-'));
  const source = 'console.log("压缩静态资源");\n'.repeat(100);
  await writeFile(join(directory, 'index.html'), '<main>hello</main>');
  await writeFile(join(directory, 'app.js'), source);
  await writeFile(join(directory, 'app.js.gz'), gzipSync(source));
  await writeFile(join(directory, 'app.js.br'), brotliCompressSync(Buffer.from(source)));
  const server = createBridgeServer({ connectorToken: TOKEN, publicDir: directory });
  const address = await server.listen(0, '127.0.0.1');
  t.after(async () => { await server.close(); await rm(directory, { recursive: true, force: true }); });
  const origin = `http://127.0.0.1:${address.port}`;
  for (const encoding of ['identity', 'gzip', 'br']) {
    const response = await fetch(`${origin}/app.js`, { headers: { 'accept-encoding': encoding } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-encoding'), encoding === 'identity' ? null : encoding);
    assert.match(response.headers.get('content-type') || '', /javascript/);
    assert.match(response.headers.get('vary') || '', /Accept-Encoding/i);
    assert.equal(response.headers.get('cache-control'), 'public, max-age=3600');
    assert.equal(await response.text(), source);
    if (encoding !== 'identity') assert.ok(Number(response.headers.get('content-length')) < Buffer.byteLength(source));
  }
  const page = await fetch(`${origin}/sessions/example`, { headers: { 'accept-encoding': 'br, gzip' } });
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.equal(await page.text(), '<main>hello</main>');
});

test('content security policy limits WebSocket connections to the current host', async (t) => {
  const server = createBridgeServer({ connectorToken: TOKEN, trustProxy: true });
  const address = await server.listen(0, '127.0.0.1');
  t.after(() => server.close());

  const response = await fetch(`http://127.0.0.1:${address.port}/`, {
    headers: { connection: 'close', host: 'codex.example.com', 'x-forwarded-proto': 'https' },
  });
  const policy = response.headers.get('content-security-policy');
  assert.match(policy, new RegExp(`connect-src 'self' wss:\\/\\/127\\.0\\.0\\.1:${address.port};`));
  const connectSources = policy.split(';').find((directive) => directive.trim().startsWith('connect-src'))
    .trim().split(/\s+/).slice(1);
  assert.equal(connectSources.includes('ws:'), false);
  assert.equal(connectSources.includes('wss:'), false);
  assert.match(policy, /frame-src 'self' blob:;/);
  assert.equal(response.headers.get('permissions-policy'), 'camera=(self), microphone=(), geolocation=()');
  await response.arrayBuffer();
});

test('server authenticates current devices and rejects plaintext application frames', async (t) => {
  const server = createBridgeServer({ connectorToken: TOKEN });
  const address = await server.listen(0, '127.0.0.1');
  const sockets: WebSocket[] = [];
  t.after(() => { for (const socket of sockets) socket.terminate(); return server.close(); });
  // Presence is an independent push; it can arrive between any two replies.
  const nextReply = (socket: WebSocket) => new Promise<any>(resolve => {
    const listener = (data: any) => {
      const frame = JSON.parse(String(data));
      if (frame.type === 'presence') return;
      socket.off('message', listener); resolve(frame);
    };
    socket.on('message', listener);
  });
  const url = `ws://127.0.0.1:${address.port}/ws`;

  const connectorConnection = await authenticateSocket({
    url, role: 'connector', token: TOKEN, deviceId: 'personal-pc', registry: server.deviceRegistry,
  });
  const connector = connectorConnection.socket;
  sockets.push(connector);
  assert.equal(connectorConnection.auth.type, 'auth.ok');

  const clientConnection = await authenticateSocket({
    url, role: 'client', registry: server.deviceRegistry,
  });
  const client = clientConnection.socket;
  sockets.push(client);
  const auth = clientConnection.auth;
  assert.equal(auth.type, 'auth.ok');
  assert.equal(auth.identityId, undefined);
  assert.deepEqual(auth.devices, ['personal-pc']);
  assert.equal(auth.secureDevices, undefined);

  const pongReply = nextReply(client);
  client.send(JSON.stringify({ type: 'ping', at: 123 }));
  const pong = await pongReply;
  assert.equal(pong.type, 'pong');
  assert.equal(typeof pong.at, 'number');

  const rejectionReply = nextReply(client);
  client.send(JSON.stringify({ type: 'request', requestId: 'r1', action: 'connector.status', deviceId: 'personal-pc', payload: {} }));
  const rejected = await rejectionReply;
  assert.equal(rejected.requestId, 'r1');
  assert.equal(rejected.error, 'secure_channel_required');
  connector.close();
  client.close();
});

test('server routes secure-channel control and ciphertext frames without reading their payload', async (t) => {
  const server = createBridgeServer({ connectorToken: TOKEN });
  const address = await server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  const url = `ws://127.0.0.1:${address.port}/ws`;

  const connectorConnection = await authenticateSocket({
    url, role: 'connector', token: TOKEN, deviceId: 'personal-pc', registry: server.deviceRegistry,
  });
  const clientConnection = await authenticateSocket({
    url, role: 'client', registry: server.deviceRegistry,
  });
  const offer = {
    initiator: {
      id: clientConnection.identity.id,
      publicKey: clientConnection.identity.publicKey,
      ephemeralPublicKey: 'a'.repeat(43),
    },
    opaque: 'relay-must-not-interpret-this',
  };
  clientConnection.socket.send(JSON.stringify({
    type: 'channel.offer', deviceId: 'personal-pc', offer,
  }));
  const routedOffer = await nextJson(connectorConnection.socket);
  assert.equal(routedOffer.type, 'channel.offer');
  assert.deepEqual(routedOffer.offer, offer);
  assert.ok(routedOffer.clientId);

  const accept = {
    transcript: {
      responder: {
        id: connectorConnection.identity.id,
        publicKey: connectorConnection.identity.publicKey,
      },
    },
    opaque: 'still-not-relay-readable',
  };
  connectorConnection.socket.send(JSON.stringify({
    type: 'channel.accept', clientId: routedOffer.clientId, accept,
  }));
  const routedAccept = await nextJson(clientConnection.socket);
  assert.equal(routedAccept.type, 'channel.accept');
  assert.deepEqual(routedAccept.accept, accept);
  assert.equal(routedAccept.clientId, undefined);
  assert.equal(routedAccept.deviceId, 'personal-pc');

  const encryptedRequest = { channelId: 'opaque', ciphertext: 'browser-ciphertext' };
  clientConnection.socket.send(JSON.stringify({
    type: 'secure', deviceId: 'personal-pc', envelope: encryptedRequest,
  }));
  const routedRequest = await nextJson(connectorConnection.socket);
  assert.deepEqual(routedRequest.envelope, encryptedRequest);
  assert.equal(routedRequest.clientId, routedOffer.clientId);

  const encryptedResponse = { channelId: 'opaque', ciphertext: 'connector-ciphertext' };
  connectorConnection.socket.send(JSON.stringify({
    type: 'secure', clientId: routedOffer.clientId, envelope: encryptedResponse,
  }));
  const routedResponse = await nextJson(clientConnection.socket);
  assert.deepEqual(routedResponse.envelope, encryptedResponse);
  assert.equal(routedResponse.clientId, undefined);

  connectorConnection.socket.close();
  clientConnection.socket.close();
});

test('server advertises and independently routes multiple connector environments', async (t) => {
  const server = createBridgeServer({ connectorToken: TOKEN });
  const address = await server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  const url = `ws://127.0.0.1:${address.port}/ws`;

  const local = await authenticateSocket({
    url, role: 'connector', token: TOKEN, deviceId: 'personal-pc', registry: server.deviceRegistry,
  });
  const ecs = await authenticateSocket({
    url, role: 'connector', token: TOKEN, deviceId: 'ecs', registry: server.deviceRegistry,
  });
  const browser = await authenticateSocket({ url, role: 'client', registry: server.deviceRegistry });
  assert.deepEqual(browser.auth.devices, ['ecs', 'personal-pc']);

  browser.socket.send(JSON.stringify({
    type: 'channel.offer', deviceId: 'personal-pc',
    offer: { initiator: browser.identity, marker: 'local' },
  }));
  browser.socket.send(JSON.stringify({
    type: 'channel.offer', deviceId: 'ecs',
    offer: { initiator: browser.identity, marker: 'ecs' },
  }));
  assert.equal((await nextJson(local.socket)).offer.marker, 'local');
  assert.equal((await nextJson(ecs.socket)).offer.marker, 'ecs');

  local.socket.close();
  ecs.socket.close();
  browser.socket.close();
});

test('browser shared-token authentication is not supported', async (t) => {
  const server = createBridgeServer({ connectorToken: TOKEN });
  const address = await server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  const url = `ws://127.0.0.1:${address.port}/ws`;
  const identity = createDeviceIdentity();
  const opened = await openSocket(url);
  const proof = '0'.repeat(64);
  const close = once(opened.socket, 'close');
  opened.socket.send(JSON.stringify({
    type: 'auth.response', role: 'client', proof,
    protocol: requireCurrentProtocol(opened.protocol),
    device: createDeviceAuthProof(identity, {
      challenge: opened.challenge, role: 'client', authProof: proof,
    }, 'Unapproved browser'),
  }));
  assert.equal((await close)[0], 4406);
  const inventory = server.deviceRegistry.list();
  assert.equal(inventory.approved.length, 0);
  assert.equal(inventory.pending.length, 0);
});

test('revoking a device closes its active socket on the next relay heartbeat', async (t) => {
  const server = createBridgeServer({
    connectorToken: TOKEN,
    heartbeatIntervalMs: 20,
  });
  const address = await server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  const connection = await authenticateSocket({
    url: `ws://127.0.0.1:${address.port}/ws`,
    role: 'client',
    registry: server.deviceRegistry,
  });
  assert.equal(connection.auth.type, 'auth.ok');

  const closed = once(connection.socket, 'close');
  assert.equal(server.deviceRegistry.remove('client', connection.identity.id), true);
  const [code] = await closed;
  assert.equal(code, 4403);
});

test('authenticated browsers cannot query the device registry outside the secure channel', async (t) => {
  const server = createBridgeServer({ connectorToken: TOKEN });
  const address = await server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  const url = `ws://127.0.0.1:${address.port}/ws`;
  const browser = await authenticateSocket({
    url, role: 'client', registry: server.deviceRegistry,
  });
  // Authentication can enqueue a presence frame before this request's error.
  const rejection = new Promise<any>((resolve) => {
    const listener = (data) => {
      const frame = JSON.parse(data.toString());
      if (frame.type === 'presence') return;
      browser.socket.off('message', listener);
      resolve(frame);
    };
    browser.socket.on('message', listener);
  });
  browser.socket.send(JSON.stringify({
    type: 'request', requestId: 'list-devices', action: 'devices.list', payload: {},
  }));
  const rejected = await rejection;
  assert.equal(rejected.type, 'error');
  assert.equal(rejected.error, 'secure_channel_required');
  assert.equal(rejected.data, undefined);
  browser.socket.close();
});

test('server temporarily locks repeated authentication failures per real client address', async (t) => {
  const server = createBridgeServer({
    connectorToken: TOKEN,
    trustProxy: true,
    authFailureLimit: 2,
    authFailureWindowMs: 60_000,
    authLockMs: 60_000,
  });
  const address = await server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  const url = `ws://127.0.0.1:${address.port}/ws`;

  async function failAuthentication(clientAddress) {
    const identity = createDeviceIdentity();
    const { socket, challenge, protocol } = await openSocket(url, { headers: { 'x-real-ip': clientAddress } });
    const close = once(socket, 'close');
    const proof = '0'.repeat(64);
    socket.send(JSON.stringify({
      type: 'auth.enroll', role: 'client', pairingId: 'a'.repeat(16), proof,
      protocol: requireCurrentProtocol(protocol),
      device: createDeviceAuthProof(identity, {
        challenge, role: 'client', authProof: proof,
      }),
    }));
    return { socket, close };
  }

  const first = await failAuthentication('203.0.113.10');
  assert.equal((await first.close)[0], 4003);
  const second = await failAuthentication('203.0.113.10');
  assert.equal((await second.close)[0], 4429);

  const lockedSocket = new WebSocket(url, { headers: { 'x-real-ip': '203.0.113.10' } });
  const lockedClose = once(lockedSocket, 'close');
  await once(lockedSocket, 'open');
  assert.equal((await lockedClose)[0], 4429);

  const otherAddress = await authenticateSocket({
    url, role: 'client', registry: server.deviceRegistry,
    options: { headers: { 'x-real-ip': '203.0.113.11' } },
  });
  assert.equal(otherAddress.auth.type, 'auth.ok');
  otherAddress.socket.close();
});

test('server rejects raw bearer tokens and captured device-proof replay', async (t) => {
  const server = createBridgeServer({ connectorToken: TOKEN });
  const address = await server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  const url = `ws://127.0.0.1:${address.port}/ws`;

  const raw = await openSocket(url);
  const rawClose = once(raw.socket, 'close');
  raw.socket.send(JSON.stringify({ type: 'auth', role: 'client', token: TOKEN }));
  assert.equal((await rawClose)[0], 4406);

  const identity = createDeviceIdentity();
  const requested = server.deviceRegistry.requestPairing({
    role: 'client',
    device: { id: identity.id, publicKey: identity.publicKey, signature: '0'.repeat(128) },
    address: '127.0.0.1',
  });
  server.deviceRegistry.approve(requested.requestId);
  const first = await openSocket(url);
  const capturedDevice = createDeviceAuthProof(identity, {
    challenge: first.challenge, role: 'client', authProof: DEVICE_KEY_AUTH_CONTEXT,
  });
  first.socket.close();

  const second = await openSocket(url);
  assert.notEqual(first.challenge, second.challenge);
  const replayClose = once(second.socket, 'close');
  second.socket.send(JSON.stringify({
    type: 'auth.device', role: 'client', device: capturedDevice,
    protocol: requireCurrentProtocol(second.protocol),
  }));
  assert.equal((await replayClose)[0], 4407);
});

test('the connector credential cannot authenticate a browser', async (t) => {
  const server = createBridgeServer({ connectorToken: CONNECTOR_TOKEN });
  const address = await server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  const url = `ws://127.0.0.1:${address.port}/ws`;

  const connector = await authenticateSocket({
    url, role: 'connector', token: CONNECTOR_TOKEN, deviceId: 'personal-pc', registry: server.deviceRegistry,
  });
  assert.equal(connector.auth.type, 'auth.ok');

  const impostor = await openSocket(url);
  const close = once(impostor.socket, 'close');
  impostor.socket.send(JSON.stringify({
    type: 'auth.connector', role: 'connector', deviceId: 'personal-pc',
    protocol: requireCurrentProtocol(impostor.protocol),
    proof: createConnectorAuthProof('wrong-connector-token-that-is-long-enough', impostor.challenge, 'personal-pc'),
  }));
  assert.equal((await close)[0], 4003);
  assert.equal(server.connectors.size, 1);
  assert.equal(connector.socket.readyState, WebSocket.OPEN);

  const clientImpostor = await openSocket(url);
  const clientClose = once(clientImpostor.socket, 'close');
  clientImpostor.socket.send(JSON.stringify({
    type: 'auth.response', role: 'client',
    protocol: requireCurrentProtocol(clientImpostor.protocol),
    proof: createConnectorAuthProof(CONNECTOR_TOKEN, clientImpostor.challenge, 'personal-pc'),
  }));
  assert.equal((await clientClose)[0], 4406);
  connector.socket.close();
});

test('authenticated sockets expire and can reconnect with a fresh proof', async (t) => {
  const server = createBridgeServer({ connectorToken: TOKEN, sessionMaxAgeMs: 40 });
  const address = await server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  const url = `ws://127.0.0.1:${address.port}/ws`;

  const identity = createDeviceIdentity();
  const first = await authenticateSocket({
    url, role: 'client', registry: server.deviceRegistry, identity,
  });
  const firstClose = once(first.socket, 'close');
  assert.equal((await firstClose)[0], 4005);
  const second = await authenticateSocket({
    url, role: 'client', registry: server.deviceRegistry, identity,
  });
  assert.equal(second.auth.type, 'auth.ok');
  second.socket.close();
});

test('authentication failure tracking is bounded and evicts the stalest address', () => {
  const { AuthFailureLimiter } = serverInternals;
  const limiter = new AuthFailureLimiter({ maxEntries: 3, limit: 8 });
  limiter.recordFailure('203.0.113.1');
  limiter.recordFailure('203.0.113.2');
  limiter.recordFailure('203.0.113.3');
  limiter.recordFailure('203.0.113.1');
  limiter.recordFailure('203.0.113.4');
  assert.equal(limiter.entries.size, 3);
  assert.equal(limiter.entries.has('203.0.113.1'), true);
  assert.equal(limiter.entries.has('203.0.113.2'), false);
  assert.equal(limiter.entries.has('203.0.113.3'), true);
  assert.equal(limiter.entries.has('203.0.113.4'), true);
});

test('server rejects browser WebSocket connections from another origin', async (t) => {
  const server = createBridgeServer({ connectorToken: TOKEN });
  const address = await server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  const socket = new WebSocket(`ws://127.0.0.1:${address.port}/ws`, {
    headers: { origin: 'https://attacker.example' },
  });
  const [, response] = await once(socket, 'unexpected-response');
  assert.equal(response.statusCode, 403);
  response.resume();
});

test('collaboration over authenticated sockets only grants project control to clients and one claim to a worker', async t => {
  const server = createBridgeServer({ connectorToken: TOKEN });
  const address = await server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  const url = 'ws://127.0.0.1:' + address.port + '/ws';
  const browser = await authenticateSocket({ url, role: 'client', registry: server.deviceRegistry });
  const second = await authenticateSocket({ url, role: 'client', registry: server.deviceRegistry });
  const alpha = await authenticateSocket({ url, role: 'connector', deviceId: 'alpha', token: TOKEN, registry: server.deviceRegistry });
  const beta = await authenticateSocket({ url, role: 'connector', deviceId: 'beta', token: TOKEN, registry: server.deviceRegistry });
  function waitFor(socket: WebSocket, predicate: (frame: any) => boolean) {
    return new Promise<any>(resolve => {
      function message(data: Buffer) {
        const frame = JSON.parse(data.toString());
        if (!predicate(frame)) return;
        socket.off('message', message);
        resolve(frame);
      }
      socket.on('message', message);
    });
  }
  let serial = 0;
  function rpc(socket: WebSocket, action: string, payload: Record<string, unknown> = {}) {
    const requestId = String(++serial);
    const response = waitFor(socket, frame => frame.type === 'relay.response' && frame.requestId === requestId);
    socket.send(JSON.stringify({ type: 'relay.request', requestId, action: 'collab.' + action, payload }));
    return response;
  }
  const changed = waitFor(second.socket, frame => frame.type === 'collab.changed');
  const created = await rpc(browser.socket, 'createProject', { name: 'Release' });
  const projectId = created.data.project.id;
  await changed;
  assert.equal((await rpc(second.socket, 'list')).data.projects[0].name, 'Release');
  for (const deviceId of ['alpha', 'beta']) assert.equal((await rpc(second.socket, 'configureMember',
    { projectId, deviceId, workspace: '/' + deviceId, enabled: true })).ok, true);
  const { files } = (await rpc(browser.socket, 'files.add', { projectId, name: 'design.md', text: 'Review this change' })).data;
  const fileId = files[0].id;
  assert.equal((await rpc(browser.socket, 'addTask', { projectId, title: 'Review', fileIds: [fileId] })).ok, true);
  assert.equal((await rpc(second.socket, 'files.remove', { projectId, fileId })).error, 'collab_file_in_use');
  assert.equal((await rpc(alpha.socket, 'list')).error, 'unsupported_relay_action');
  assert.equal((await rpc(alpha.socket, 'files.list', { projectId })).error, 'unsupported_relay_action');
  assert.equal((await rpc(browser.socket, 'claim')).error, 'unsupported_relay_action');
  const claims = await Promise.all([rpc(alpha.socket, 'claim'), rpc(beta.socket, 'claim')]);
  const taken = claims.map(frame => frame.data.assignment).filter(Boolean);
  assert.equal(taken.length, 1);
  const [assignment] = taken;
  assert.deepEqual(assignment.files, files);
  const snapshot = (await rpc(second.socket, 'list')).data.projects[0];
  assert.doesNotMatch(JSON.stringify(snapshot), new RegExp(assignment.claimId));
  const winner = assignment.task.deviceId === 'alpha' ? alpha : beta;
  const loser = winner === alpha ? beta : alpha;
  const worktree = { projectId, taskId: assignment.task.id, claimId: assignment.claimId,
    path: '/tasks/job', branch: 'aianywhere/branch', base: 'f'.repeat(40) };
  assert.equal((await rpc(browser.socket, 'worktreeReady', worktree)).error, 'unsupported_relay_action');
  assert.equal((await rpc(loser.socket, 'worktreeReady', worktree)).error, 'collab_claim_mismatch');
  assert.equal((await rpc(winner.socket, 'worktreeReady', worktree)).ok, true);
  const running = (await rpc(second.socket, 'list')).data.projects[0].tasks.find((task: {id:string}) => task.id === assignment.task.id);
  assert.deepEqual(running.worktree, { path: worktree.path, branch: worktree.branch, base: worktree.base });
  assert.equal((await rpc(browser.socket, 'pollApproval', {claimId: assignment.claimId})).error, 'unsupported_relay_action');
  assert.equal((await rpc(loser.socket, 'pollApproval', {claimId: assignment.claimId})).error, 'collab_claim_mismatch');
  assert.equal((await rpc(winner.socket, 'decideApproval', {claimId: assignment.claimId})).error, 'unsupported_relay_action');
  const approval = { projectId, taskId: assignment.task.id, claimId: assignment.claimId,
    approvalId: 'verify', summary: 'Run project checks' };
  assert.deepEqual((await rpc(winner.socket, 'pollApproval', approval)).data, {decision:null});
  assert.equal((await rpc(browser.socket, 'decideApproval', {projectId, taskId: approval.taskId,
    approvalId: approval.approvalId, decision:'allow'})).ok, true);
  assert.deepEqual((await rpc(winner.socket, 'pollApproval', approval)).data, {decision:'allow'});
  const finish = { projectId, taskId: assignment.task.id, claimId: assignment.claimId, status: 'completed', result: 'Changes reviewed' };
  assert.equal((await rpc(loser.socket, 'finish', finish)).error, 'collab_claim_mismatch');
  assert.equal((await rpc(winner.socket, 'finish', finish)).ok, true);
  assert.equal((await rpc(second.socket, 'files.remove', { projectId, fileId })).ok, true);
  await rpc(alpha.socket, 'claim', { runtimeName: 'codex', taskReview: true });
  await rpc(beta.socket, 'claim', { runtimeName: 'antigravity', taskReview: true });
  assert.equal((await rpc(second.socket, 'configureReview', { projectId, reviewDeviceId: 'alpha' })).error, 'collab_review_agent_required');
  assert.equal((await rpc(beta.socket, 'configureReview', { projectId, reviewDeviceId: 'beta' })).error, 'unsupported_relay_action');
  assert.equal((await rpc(second.socket, 'configureReview', { projectId, reviewDeviceId: 'beta' })).ok, true);
  await rpc(browser.socket, 'addTask', { projectId, title: 'Interrupted', targetDeviceId: 'alpha' });
  const failed = (await rpc(alpha.socket, 'claim')).data.assignment;
  await rpc(alpha.socket, 'finish', { projectId, taskId: failed.task.id, claimId: failed.claimId, status: 'failed', result: 'Interrupted' });
  assert.equal((await rpc(beta.socket, 'claim', { runtimeName: 'codex', taskReview: true })).data.assignment, null);
  assert.equal((await rpc(beta.socket, 'claim', { runtimeName: 'antigravity' })).data.assignment, null);
  const review = (await rpc(beta.socket, 'claim', { runtimeName: 'antigravity', taskReview: true })).data.assignment;
  assert.equal(review.review.taskId, failed.task.id);
  assert.equal((await rpc(beta.socket, 'finish', { projectId, taskId: review.task.id, claimId: review.claimId,
    status: 'completed', result: 'Investigate locally.', reviewDecision: 'blocked' })).ok, true);
  server.deviceRegistry.remove('client', second.identity.id);
  assert.equal((await rpc(second.socket, 'list')).error, 'device_not_approved');
  for (const item of [alpha, beta, browser, second]) item.socket.close();
});
