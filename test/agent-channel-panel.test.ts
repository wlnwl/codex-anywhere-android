import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { AgentChannelsPanel, type Channel } from '../web/src/agent-channels.js';
import { BotArkPanel } from '../web/src/botark-panel.js';

test('save-and-join retries only membership after a failed join and can reuse the channel in another project', async () => {
  const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>');
  Object.defineProperty(window, 'location', { configurable: true, value: { protocol: 'https:' } });
  const globals = {
    window, document, IS_REACT_ACT_ENVIRONMENT: true,
    // linkedom does not implement the browser's FormData(form) constructor.
    FormData: class extends URLSearchParams {
      constructor(form: HTMLFormElement) {
        super();
        for (const input of form.querySelectorAll<HTMLInputElement>('input[name]')) this.set(input.name, input.value);
      }
    },
  };
  const saved = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  const root = createRoot(document.getElementById('root')!);
  const channel: Channel = { id: 'api:editor', name: 'Editor', provider: 'anthropic', model: 'editor', baseUrl: '', enabled: true };
  const channels: Channel[] = [];
  const joined = new Set<string>();
  let projectId = 'First';
  let rejectJoin = true;
  const calls: string[] = [];
  async function request<T>(action: string, payload: Record<string, unknown>) {
    calls.push(action);
    if (action === 'agent.save') {
      assert.equal(payload.apiKey, 'test-key');
      assert.equal(payload.name, 'Editor');
      channels.push(channel);
      return { channel } as T;
    }
    assert.equal(action, 'collab.configureMember');
    assert.deepEqual(payload, { projectId, deviceId: channel.id, workspace: '', enabled: true });
    if (rejectJoin) throw new Error('collab_project_busy');
    joined.add(projectId);
    return {} as T;
  }
  function render() {
    root.render(createElement(AgentChannelsPanel, {
      request, channels, botArkMode: 'desktop', initialOpen: true, refresh: render, online: true,
      project: { id: projectId, name: projectId, members: joined.has(projectId) ? [{ deviceId: channel.id, workspace: '', enabled: true }] : [] },
    }));
  }
  async function clickJoin() {
    const join = [...document.querySelectorAll('li button')].find(button => button.textContent === '加入“' + projectId + '”');
    assert.ok(join);
    await act(async () => { join.dispatchEvent(new window.Event('click', { bubbles: true })); });
  }
  try {
    await act(async () => render());
    assert.ok(document.querySelector('details[open] form'));
    document.querySelector<HTMLInputElement>('input[name=name]')!.value = 'Editor';
    document.querySelector<HTMLInputElement>('input[name=model]')!.value = 'editor';
    document.querySelector<HTMLInputElement>('input[name=apiKey]')!.value = 'test-key';
    const submitter = document.querySelector('button[value=join]')!;
    assert.match(submitter.textContent!, /First/);
    const submit = Object.assign(new window.Event('submit', { bubbles: true, cancelable: true }), { submitter });
    await act(async () => { document.querySelector('form')!.dispatchEvent(submit); });
    assert.deepEqual(calls, ['agent.save', 'collab.configureMember']);
    assert.equal(document.querySelector('form'), null);
    assert.ok(document.querySelector('[role=alert]'));
    assert.ok(document.querySelector('li'));
    rejectJoin = false;
    await clickJoin();
    assert.match(document.querySelector('li')!.textContent!, /已加入“First”/);
    assert.equal(document.querySelector('[role=alert]'), null);
    projectId = 'Second';
    await act(async () => render());
    await clickJoin();
    assert.match(document.querySelector('li')!.textContent!, /已加入“Second”/);
    assert.deepEqual(calls, ['agent.save', 'collab.configureMember', 'collab.configureMember', 'collab.configureMember']);
  } finally {
    await act(async () => root.unmount());
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('cloud assistant directory distinguishes readiness and account state, uses the cloud binding and keeps old channels visible', async () => {
  const { window, document } = parseHTML('<html><body><main id="root"></main></body></html>');
  Object.defineProperty(window, 'location', { configurable: true, value: { protocol: 'https:' } });
  const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true };
  const saved = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  const root = createRoot(document.getElementById('root')!);
  const old: Channel = { id: 'api:old', provider: 'botark-dot', name: 'Old account', model: 'bot', enabled: false, baseUrl: '' };
  const bot = { id: 'bot', platform: 'dot', accountId: 'cloud-account', accountName: 'Cloud account', name: 'Cloud Dot', status: 'online' };
  let directory = { ready: false, bots: [] as (typeof bot)[] };
  const imports: Record<string, unknown>[] = [];
  const request = async <T,>(action: string, payload: Record<string, unknown>) => {
    if (action === 'agent.botark.refresh') return directory as T;
    assert.equal(action, 'agent.botark.import');
    imports.push(payload);
    return { channel: { ...old, id: 'api:cloud', botArkMode: 'cloud' } } as T;
  };
  const button = (text: string) => [...document.querySelectorAll('button')].find(node => node.textContent === text)!;
  try {
    await act(async () => root.render(createElement(BotArkPanel, { mode: 'cloud', channels: [old], online: true, refresh() {}, request })));
    assert.equal(document.querySelector('input[name=pairUri]'), null);
    assert.doesNotMatch(document.body.textContent!, /桌面|配对/);
    assert.match(document.body.textContent!, /正在准备账号目录/);
    assert.match(document.body.textContent!, /Old account.*历史通道/);
    directory = { ready: true, bots: [] };
    await act(async () => button('读取云端助手').click());
    assert.match(document.body.textContent!, /账号目录已就绪，尚无/);
    directory.bots = [bot, { ...bot, id: 'offline', name: 'Offline Dot', status: 'offline' }];
    await act(async () => button('读取云端助手').click());
    const offlineRow = [...document.querySelectorAll('li')].find(row => row.textContent?.includes('Offline Dot'))!;
    assert.match(offlineRow.textContent!, /离线/);
    assert.ok(offlineRow.querySelector('button')?.disabled);
    await act(async () => button('保存助手').click());
    assert.deepEqual(imports, [{ node: 'cloud', platform: 'dot', botId: 'bot', accountId: 'cloud-account' }]);
    const nodes = { windows: 'DESKTOP-17', cloud: 'xjpvps' };
    const reads: string[] = [];
    const joins: string[] = [];
    let finishFirstWindowsRead!: (value: typeof directory) => void;
    const doubleDirectory = async <T,>(action: string, payload: Record<string, unknown>) => {
      if (action === 'agent.botark.refresh') {
        reads.push(String(payload.node));
        if (reads.length === 1) return new Promise<typeof directory>(resolve => { finishFirstWindowsRead = resolve; }) as Promise<T>;
        return { ready: true, bots: [payload.node === 'windows' ? { ...bot, platform:'cue', name:'PC helper' } : bot] } as T;
      }
      if (action === 'collab.configureMember') {
        joins.push(String(payload.deviceId));
        return {} as T;
      }
      assert.equal(action, 'agent.botark.import');
      assert.deepEqual(payload, { node: reads.at(-1), platform: reads.at(-1) === 'windows' ? 'cue' : bot.platform, botId: bot.id, accountId: bot.accountId });
      return { channel: { id: 'api:' + payload.node } } as T;
    };
    await act(async () => root.render(createElement(BotArkPanel, {
      key: 'dual', mode: 'cloud', nodes, channels: [old], online: true, request: doubleDirectory, refresh() {},
      project: { id: 'p', name: 'Team', members: [], tasks: [], createdAt: 0, context: '' },
    })));
    const select = document.querySelector('select')!;
    const choose = (id: string) => act(async () => {
      select.querySelector(`option[value="${id}"]`)!.selected = true;
      select.dispatchEvent(new window.Event('change', { bubbles: true }));
    });
    assert.deepEqual(reads, ['windows']);
    assert.match(select.textContent!, /DESKTOP-17.*xjpvps/);
    await choose('cloud');
    await act(async () => finishFirstWindowsRead({ ready: true, bots: [{ ...bot, name: 'Stale Windows bot' }] }));
    assert.doesNotMatch(document.body.textContent!, /Stale Windows bot/);
    await act(async () => button('加入「Team」').click());
    await choose('windows');
    const cueRow = [...document.querySelectorAll('li')].find(row => row.textContent?.includes('PC helper'))!;
    assert.match(cueRow.textContent!, /Cue · BotArk/);
    assert.doesNotMatch(cueRow.textContent!, /Muse/);
    await act(async () => button('加入「Team」').click());
    assert.deepEqual(reads, ['windows', 'cloud', 'windows']);
    assert.deepEqual(joins, ['api:cloud', 'api:windows']);
    await act(async () => root.render(createElement(BotArkPanel, { key: 'desktop', mode: 'desktop', channels: [], online: true, refresh() {}, request })));
    assert.ok(document.querySelector('input[name=pairUri]'));
    assert.doesNotMatch(document.body.textContent!, /读取云端助手/);
  } finally {
    await act(async () => root.unmount());
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
