import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement, Fragment } from 'react';
import { parseHTML } from 'linkedom';
import type { DirectChannel, DirectTurn } from '../src/shared/direct-chat.js';

test('private assistant picker, delivery recovery and history are scoped by channel and account', async () => {
  const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>');
  Object.defineProperty(document, 'oninput', { value: null });
  const saved = new Map<string,string>();
  const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true,
    localStorage: { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, val: string) => saved.set(key,val) } };
  const previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true });
  const { createRoot } = await import('react-dom/client');
  const { default: Chat } = await import('../web/src/direct-chat.js');
  const { useDirectChannels } = await import('../web/src/direct-channels.js');
  const { EnvironmentSwitcher } = await import('../web/src/environment-switcher.js');
  const root = createRoot(document.getElementById('root')!);
  const channels: DirectChannel[] = [
    { id:'d1', name:'Dot 1', provider:'botark-dot', nodeName:'PC' },
    { id:'d2', name:'Dot 1', provider:'botark-dot', nodeName:'VPS' },
    { id:'m', name:'Muse', provider:'botark-muse', nodeName:'PC' },
    { id:'c', name:'Cue', provider:'botark-cue', nodeName:'PC' },
  ];
  const sendCalls: Record<string, unknown>[] = [];
  let account = 'Alice', revision = 0, instance = 0, late: (() => void) | undefined;
  const first: DirectTurn = { clientMessageId:'a', text:'Alice question', reply:'account-specific reply', status:'completed', createdAt:1, updatedAt:2 };
  const older = { ...first, clientMessageId:'older', text:'Earlier question', createdAt:0 };
  let latest = [first];
  const request = async <T,>(action: string, data: Record<string, unknown>) => {
    if (action === 'direct.channels') return { accountId:account, channels } as T;
    if (action === 'direct.history') {
      if (data.channelId === 'm') await new Promise<void>(resolve => { late = resolve; });
      return { turns:account !== 'Alice' || data.channelId !== 'd1' ? [] : data.before ? [older] : latest,
        hasMore:account === 'Alice' && data.channelId === 'd1' && !data.before } as T;
    }
    assert.equal(action, 'direct.send');
    sendCalls.push(data);
    if (sendCalls.length === 1) throw Error('request_timeout');
    const turn: DirectTurn = { clientMessageId:String(data.clientMessageId), text:String(data.text), createdAt:5, updatedAt:5, status:'pending' };
    latest = [...latest, turn];
    return { turn } as T;
  };
  function Harness() {
    const directory = useDirectChannels(account, true, 1, request);
    return createElement(Fragment, null,
      createElement(EnvironmentSwitcher, {value:'codex', environmentIds:['agy','codex'], onlineEnvironmentIds:['agy','codex'],
        directChannels:directory.channels, directChannelId:directory.id, onDirectChange:directory.select, onChange:() => directory.select('')}),
      directory.id && createElement(Chat, {key:account + directory.id, channel:directory.channels?.find(c => c.id === directory.id),
        channelsLoaded:!!directory.channels, directoryError:directory.error, onReloadDirectory:directory.retry,
        online:true, request, revision, openSidebar() {} }));
  }
  const render = () => act(async () => root.render(createElement(Harness, { key:instance })));
  const pick = (label: string) => act(async () => { document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click(); });
  const submit = () => act(async () => { document.querySelector('form.composer')!.dispatchEvent(new window.Event('submit', {bubbles:true, cancelable:true})); });
  try {
    await render();
    await pick('Dot 1 · PC');
    assert.match(document.querySelector('[role=log]')!.textContent!, /account-specific reply/);
    assert.equal(document.querySelector('.environment-shortcuts button[aria-pressed=true]')!.getAttribute('aria-label'), 'Dot 1 · PC');
    await act(async () => { document.querySelector<HTMLButtonElement>('.load-older')!.click(); });
    assert.match(document.querySelector('[role=log]')!.textContent!, /Earlier question.*Alice question/);
    const draft = document.querySelector('textarea')!;
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(draft, '    return result;\n');
    await act(async () => { draft.dispatchEvent(new window.Event('input', {bubbles:true})); });
    await submit(); assert.match(document.querySelector('[role=alert]')!.textContent!, /request_timeout/);
    await submit(); assert.equal(sendCalls.length, 2); assert.deepEqual(sendCalls[0], sendCalls[1]);
    assert.equal(sendCalls[1].channelId, 'd1');
    assert.equal(sendCalls[1].text, '    return result;\n');
    assert.match(document.querySelector('[role=log]')!.textContent!, /等待助手回复/);
    latest = latest.map(turn => turn.status === 'pending' ? {...turn, updatedAt:6, status:'failed', error:'botark_native_busy'} : turn);
    revision++; await render();
    assert.match(document.querySelector('[role=log]')!.textContent!, /本次回复失败.*botark_native_busy/);
    assert.match(document.querySelector('[role=log]')!.textContent!, /Earlier question/);
    await pick('Muse · PC'); await pick('Dot 1 · VPS');
    await act(async () => { late!(); });
    assert.equal(document.querySelector('[role=log]')!.textContent, '');
    await pick('Dot 1 · PC'); instance++; await render();
    assert.match(document.querySelector('[role=log]')!.textContent!, /Alice question/);
    account = 'Bob'; await render();
    assert.equal(document.querySelector('[role=log]'), null);
    await pick('Dot 1 · PC'); assert.equal(document.querySelector('[role=log]')!.textContent, '');
    await act(async () => { [...document.querySelectorAll<HTMLButtonElement>('.environment-shortcut')].find(b => b.textContent?.endsWith('codex'))!.click(); });
    assert.equal(document.querySelector('form.composer'), null);
    assert.ok([...saved.values()].every(value => !value.includes('question')), 'only the channel selection is persisted locally');
  } finally {
    await act(async () => root.unmount());
    for (const [key, descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
  }
});
