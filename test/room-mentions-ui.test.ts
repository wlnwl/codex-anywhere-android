import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { act, createElement } from 'react';
import type { CollabProject } from '../src/shared/collaboration.js';

test('the room combines typed and roster invitations, resolves ambiguous picks by ID, and gates web search', async () => {
  register('data:text/javascript,' + encodeURIComponent(`export function load(url, context, next) {
    return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
  }`), import.meta.url);
  const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>');
  Object.defineProperty(document, 'oninput', { value: null, configurable: true });
  const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (callback: FrameRequestCallback) => callback(0) };
  const previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true });
  const { createRoot } = await import('react-dom/client');
  const { CollaborationRoom } = await import('../web/src/collaboration-room.js');
  const root = createRoot(document.getElementById('root')!);
  const routes = [
    {id:'local', name:'Codex', webSearch:true, aliases:[]},
    {id:'api:one', name:'Dot 1', webSearch:false, aliases:['dot']},
    {id:'api:two', name:'Dot 2', webSearch:false, aliases:['dot']},
    {id:'other', name:'Codex', webSearch:true, aliases:[]},
  ].map(route => ({...route, runtime:'test', availability:'在线', online:true}));
  const project: CollabProject = {id:'proj', name:'Proj', createdAt:1, context:'', members:[],
    roomMessages:[{id:'thread', text:'Start', targetDeviceIds:[], authorId:'me', authorName:'User', createdAt:1}],
    tasks:[{id:'child', title:'Invite', instructions:'Inspect the tests', roomParentTaskId:'parent', roomCallerName:'Dot 2',
      roomMessageId:'thread', roomAgentName:'Codex', fileIds:[], status:'queued', targetDeviceId:'local', deviceId:null,
      result:'', createdAt:1, updatedAt:1}]};
  project.tasks.push({...project.tasks[0], id:'return', roomReturnForTaskId:'parent', roomParentTaskId:'child',
    roomCallerName:'Codex', targetDeviceId:'api:two', instructions:'Please confirm receipt'});
  const writes: Record<string, unknown>[] = [];
  try {
    await act(async () => root.render(createElement(CollaborationRoom, {project, agents:routes, busy:false, assign(){}, configure(){},
      async commit(action, payload) { assert.equal(action, 'collab.room.send'); writes.push(payload); return project; } })));
    assert.match(document.querySelector('.room-invitation')!.textContent!, /由 Dot 2 邀请.*Inspect the tests/);
    assert.match(document.querySelectorAll('.room-invitation')[1].textContent!, /Codex 回传给 Dot 2.*Please confirm receipt/);
    const input = document.querySelector('textarea')!;
    input.setSelectionRange = (start, end) => { input.selectionStart = start!; input.selectionEnd = end!; };
    const type = async (value: string) => {
      const descriptor = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!;
      descriptor.set!.call(input, value);
      input.setSelectionRange(value.length, value.length);
      await act(async () => { input.dispatchEvent(new window.Event('input', {bubbles:true})); });
    };
    const key = async (value: string, isComposing = false) => {
      const event = new window.Event('keydown', {bubbles:true, cancelable:true});
      Object.defineProperties(event, {key:{value}, isComposing:{value:isComposing}});
      await act(async () => { input.dispatchEvent(event); });
    };
    const search = document.querySelector('.room-search input')!;
    const send = document.querySelector('button.room-send')!;
    await type('请 @Codex');
    assert.equal(send.hasAttribute('disabled'), true);
    assert.match(document.querySelector('[role=status]')!.textContent!, /多个成员/);
    const options = () => [...document.querySelectorAll<HTMLButtonElement>('[role=option]')];
    assert.deepEqual(options().map(option => option.textContent), ['Codex · local', 'Codex · other']);
    await key('ArrowDown');
    assert.match(options().find(option => option.getAttribute('aria-selected') === 'true')!.textContent!, /other/);
    await key('Enter', true);
    assert.equal(input.value, '请 @Codex');
    await key('ArrowUp');
    await key('Enter');
    assert.equal(input.value, '请 @[local] ');
    assert.equal(send.hasAttribute('disabled'), false);
    assert.equal(search.hasAttribute('disabled'), false);
    const manual = document.querySelectorAll('.room-roster button');
    await act(async () => { manual[0].click(); manual[1].click(); });
    assert.equal(search.hasAttribute('disabled'), true);
    assert.match(document.querySelector('.room-composer')!.textContent!, /模型 API/);
    await act(async () => { document.querySelector('form')!.dispatchEvent(new window.Event('submit', {bubbles:true, cancelable:true})); });
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].targetDeviceIds, ['local', 'api:one']);
    assert.equal(writes[0].text, '请 @[local] ');
    assert.equal(writes[0].webSearch, undefined);
    assert.equal(input.value, '');
    await type('Hi @');
    assert.equal(options().length, 4);
    await key('Escape');
    assert.equal(options().length, 0);
    await act(async () => { document.querySelector<HTMLButtonElement>('.room-mention')!.click(); });
    await act(async () => { options().find(option => option.textContent === 'Dot 2')!.click(); });
    assert.equal(input.value, 'Hi @[Dot 2] ');
    for (const source of ['mail me@example', 'an inline `@co` example', '    @co']) {
      await type(source);
      assert.equal(options().length, 0);
    }
  } finally {
    await act(async () => root.unmount());
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('the room advertises direct replies for muse and dot without @ and submits explicit targets when @-mentioned', async () => {
  const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>');
  Object.defineProperty(document, 'oninput', { value: null, configurable: true });
  const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (callback: FrameRequestCallback) => callback(0) };
  const previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true });
  const { createRoot } = await import('react-dom/client');
  const { CollaborationRoom } = await import('../web/src/collaboration-room.js');
  const root = createRoot(document.getElementById('root')!);
  const routes = [
    { id: 'api:botark-muse:1', name: 'Muse · muse · xjpvps', aliases: ['muse'], runtime: 'botark-muse', webSearch: false },
    { id: 'api:botark-dot:1', name: 'Dot · one · xjpvps', aliases: ['dot'], runtime: 'botark-dot', webSearch: false },
    { id: 'api:botark-dot:2', name: 'Dot · xjpvps', aliases: ['dot'], runtime: 'botark-dot', webSearch: false },
    { id: 'api:botark-cue:1', name: 'Cue · cue · xjpvps', aliases: ['cue'], runtime: 'botark-cue', webSearch: false },
    { id: 'codex', name: 'Codex', aliases: [], runtime: 'codex', webSearch: true },
  ].map(route => ({ ...route, availability: '在线', online: true }));
  const project: CollabProject = { id: 'proj', name: 'Proj', createdAt: 1, context: '', members: [], roomMessages: [], tasks: [] };
  const writes: Record<string, unknown>[] = [];
  try {
    await act(async () => {
      root.render(createElement(CollaborationRoom, {
        project, agents: routes, busy: false, assign() {}, configure() {},
        commit: async (_action, payload) => { writes.push(payload); return project; },
      }));
    });
    const auto = document.querySelector('.room-targets-auto');
    assert.ok(auto);
    assert.match(auto.textContent!, /Muse · muse · xjpvps/);
    assert.match(auto.textContent!, /Dot · one · xjpvps/);
    assert.match(auto.textContent!, /Dot · xjpvps/);
    assert.doesNotMatch(auto.textContent!, /Cue · cue · xjpvps/);
    const directCount = [...document.querySelectorAll('.room-roster button')].filter(btn => btn.textContent?.includes('无需 @')).length;
    assert.equal(directCount, 3);
    const input = document.querySelector('textarea')!;
    const send = document.querySelector<HTMLButtonElement>('button.room-send')!;
    const search = document.querySelector<HTMLInputElement>('.room-search input')!;
    const type = async (value: string) => { await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value);
      input.selectionStart = input.selectionEnd = value.length;
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
    }); };
    await type('Direct question without mention');
    assert.equal(send.hasAttribute('disabled'), false);
    assert.equal(search.hasAttribute('disabled'), true);
    await act(async () => { document.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); });
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].targetDeviceIds, []);

    await type('@Codex please check');
    assert.equal(document.querySelector('.room-targets-auto'), null);
    assert.equal(search.hasAttribute('disabled'), false);
    await act(async () => { document.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); });
    assert.equal(writes.length, 2);
    assert.deepEqual(writes[1].targetDeviceIds, ['codex']);
  } finally {
    await act(async () => root.unmount());
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
