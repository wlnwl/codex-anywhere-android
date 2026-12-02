import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { AgentChannelsPanel, type Channel } from '../web/src/agent-channels.js';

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
      request, channels, initialOpen: true, refresh: render, online: true,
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
