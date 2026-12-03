import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { act, createElement } from 'react';
import type { CollabProject, CollabPublication, CollabTask } from '../src/shared/collaboration.js';

test('publishing, plan confirmation, patch evidence and rework stay in the original discussion', async () => {
  register('data:text/javascript,' + encodeURIComponent(`export function load(url, context, next) {
    return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
  }`), import.meta.url);
  const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>');
  Object.defineProperty(document, 'oninput', { value: null });
  const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (callback: FrameRequestCallback) => callback(0) };
  const previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true });
  const { createRoot } = await import('react-dom/client');
  const { default: CollaborationBoard } = await import('../web/src/collaboration-board.js');
  const root = createRoot(document.getElementById('root')!);
  const initial = { id:'hello', text:'Keep the previous discussion', authorId:'owner', authorName:'Ann', targetDeviceIds:[], createdAt:1 };
  let project: CollabProject = {id:'p', name:'Project', members:[], context:'', createdAt:1, tasks:[], roomMessages:[initial]};
  let viewerId = 'owner', revision = 0;
  let pub: CollabPublication;
  const calls: {action:string; data:Record<string, unknown>}[] = [];
  const request = async <T,>(action:string, data:Record<string, unknown>) => {
    if (action === 'collab.list') return {projects:[project], viewerId, agentCatalog:[
      {id:'a', name:'Alice', aliases:[], runtime:'codex'}, {id:'b', name:'Bob', aliases:[], runtime:'agy'}]} as T;
    if (action === 'collab.files.list') return {files:[]} as T;
    calls.push({action, data});
    if (action === 'collab.publishTask') {
      if (calls.filter(call => call.action === action).length === 1) throw Error('lost connection');
      pub = { id:String(data.messageId), authorId:'owner', authorName:'Ann', goal:String(data.goal),
        constraints:String(data.constraints), acceptance:String(data.acceptance), createdAt:2, status:'planning', revision:1 };
      project = {...project, publications:[pub], roomMessages:[initial,{...initial, id:pub.id, publicationId:pub.id, text:pub.goal}]};
    }
    if (action === 'collab.confirmPublication') project = {...project, publications:[pub = {...pub, status:'executing', confirmedAt:3, canReplan:false}]};
    if (action === 'collab.taskPatch') return { content:'diff --git a/src/a.ts b/src/a.ts\n+verified-line' } as T;
    return {project, files:[]} as T;
  };
  const render = async () => { await act(async () => root.render(createElement(CollaborationBoard, {view:'board', setView(){}, isOwner:true,
    deviceIds:[], onlineIds:[], labels:{}, revision:++revision, request, relayOnline:true, onClose(){} }))); };
  const button = (label:string) => [...document.querySelectorAll<HTMLButtonElement>('.project-room button')].find(node => node.textContent === label);
  const click = async (label:string) => {
    const target = button(label);
    assert.ok(target, label); assert.equal(target.hasAttribute('disabled'), false, label);
    await act(async () => { target.click(); });
  };
  const type = async (selector:string, value:string) => {
    const el = document.querySelector<HTMLTextAreaElement>(selector)!;
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value);
    await act(async () => { el.dispatchEvent(new window.Event('input', {bubbles:true})); });
  };
  const submit = async () => { await act(async () => {
    document.querySelector('.publication-form')!.dispatchEvent(new window.Event('submit', {bubbles:true, cancelable:true}));
  }); };
  try {
    await render();
    await type('.room-composer textarea', 'an unsent group message');
    assert.equal(document.querySelector('.room-send')!.hasAttribute('disabled'), false, 'draft reached the stateful chat composer');
    await click('发布任务');
    assert.deepEqual([...document.querySelectorAll<HTMLTextAreaElement>('.publication-form textarea')].map(el=>el.name), ['goal','constraints','acceptance']);
    assert.equal(button('发布并生成方案')!.hasAttribute('disabled'), true);
    await type('[name=goal]', 'Fix startup'); await type('[name=constraints]', 'Keep existing data'); await type('[name=acceptance]', 'Startup test passes');
    await submit(); await submit();
    const submitted = calls.filter(call => call.action === 'collab.publishTask');
    assert.equal(submitted.length, 2); assert.deepEqual(submitted[0], submitted[1]);
    assert.deepEqual(Object.keys(submitted[0].data).sort(), ['acceptance','constraints','goal','messageId','projectId']);
    assert.equal(document.querySelector('.room-send')!.hasAttribute('disabled'), false, 'previous chat draft remains sendable');
    const card = () => document.querySelector('.publication-card')!;
    assert.match(document.querySelector('[role=log]')!.textContent!, /Keep the previous discussion.*规划中.*Fix startup/);
    assert.equal(button('确认方案并开工'), undefined);
    const plan = { reviewerId:'b', steps:[{key:'fix', title:'Repair', permission:'write' as const, assigneeId:'a',
      paths:['src/a.ts'], dependsOn:[], deliverable:'Patch'}, {key:'docs', title:'Describe', permission:'read' as const,
      assigneeId:'a', paths:['docs'], dependsOn:['fix'], deliverable:'Notes'}] };
    pub = {...pub!, status:'proposed', plan, canReplan:true, blocker:'collab_publication_member_offline'};
    project = {...project, publications:[pub]}; await render();
    assert.match(card().textContent!, /Alice.*允许修改.*src\/a.ts.*Patch.*Describe.*只读范围.*前置步骤Repair/);
    assert.match(card().textContent!, /指定成员离线/); assert.equal(button('确认方案并开工')!.hasAttribute('disabled'), true);
    await click('重新规划');
    assert.deepEqual(calls.at(-1), {action:'collab.replanPublication', data:{projectId:'p',publicationId:pub.id, revision:1}});
    pub = {...pub, blocker:undefined, revision:2}; project = {...project, publications:[pub]}; viewerId='guest'; await render();
    assert.equal(button('确认方案并开工'), undefined); assert.equal(button('重新规划'), undefined);
    viewerId='owner'; await render(); await click('确认方案并开工');
    assert.deepEqual(calls.at(-1), {action:'collab.confirmPublication',data:{projectId:'p',publicationId:pub.id, revision:2}});
    assert.equal(button('确认方案并开工'), undefined);
    const work:CollabTask = {id:'work', title:'Repair', instructions:'Do the repair', targetDeviceId:'a', deviceId:'a', fileIds:[],
      status:'completed', result:'Worker reported a fix', createdAt:1, updatedAt:3, publicationId:pub.id, publicationStepKey:'fix',
      publicationRole:'work', worktree:{base:'f'.repeat(40), branch:'isolated', path:'/tmp/work'}, worktreePatchHash:'a'.repeat(64),
      publicationTests:[{command:'npm test', exitCode:7}]};
    const review:CollabTask = {...work, id:'review', publicationRole:'review', targetDeviceId:'b', deviceId:'b', status:'failed',
      result:JSON.stringify({decision:'changes_requested', evidence:'Startup remains broken'}), worktree:undefined, worktreePatchHash:undefined, publicationTests:[]};
    project = {...project, tasks:[work,review]}; await render();
    assert.match(card().textContent!, /已认领 · Alice.*npm test.*退出码 7/);
    assert.match(card().textContent!, /未上报可核对的测试记录.*需要修改.*Startup remains broken/);
    await click('查看代码改动'); assert.match(card().textContent!, /verified-line/);
    assert.deepEqual(calls.at(-1), {action:'collab.taskPatch',data:{projectId:'p',taskId:'work'}});
    await click('重新执行复查'); assert.deepEqual(calls.at(-1), {action:'collab.retryTask',data:{projectId:'p',taskId:'review'}});
    await click('按原方案返工');
    assert.deepEqual(calls.at(-1), {action:'collab.revisePublication',data:{projectId:'p',publicationId:pub.id, revision:2, reviewTaskId:'review'}});
    project = {...project, publications:[{...pub, round:2}], tasks:[work,review,{...work, publicationRound:2, id:'new-work',
      status:'queued', deviceId:null, result:'', worktree:undefined, worktreePatchHash:undefined, publicationTests:undefined}]}; await render();
    assert.match(card().textContent!, /第 2 轮.*等待认领.*第 1 轮记录.*Startup remains broken/);
    assert.equal(button('按原方案返工'), undefined); assert.equal(button('重新执行复查'), undefined);
  } finally {
    await act(async () => root.unmount());
    for (const [key, desc] of previous) { if (desc) Object.defineProperty(globalThis, key, desc); else Reflect.deleteProperty(globalThis,key); }
  }
});
