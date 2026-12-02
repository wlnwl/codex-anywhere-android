import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveAgentMention } from '../src/shared/agent-mentions.js';

const routes = [
  { id: 'device-1', name: 'Studio Desktop', aliases: ['codex'] },
  { id: 'device-2', name: 'Claude Code', aliases: ['claude', 'claude-code'] },
  { id: 'api:example', name: '模型 审查', aliases: ['deepseek'] },
];

test('line-leading slug, bracketed display name and route ID select one enabled agent', () => {
  for (const [source, id] of [
    ['#CODEX review tests', 'device-1'], [' #claude-code: review tests', 'device-2'],
    ['#deepseek：review tests', 'api:example'], ['#[模型 审查] review tests', 'api:example'],
    ['#[device-2]review tests', 'device-2'], ['#[api:example] review tests', 'api:example'],
    ['#studio-desktop review tests', 'device-1'],
  ]) assert.deepEqual(resolveAgentMention(source, routes), { scope: 'review tests', target: id });
  for (const scope of ['See #codex for review', 'Fix issue #24', '# Notes', '## Markdown heading']) {
    assert.deepEqual(resolveAgentMention(scope, routes), {scope, target:null});
  }
});

test('unknown and ambiguous mentions fail deterministically, and exact IDs disambiguate same-name agents', () => {
  const renamed = { id: 'remote-claude', name: 'Claude Code', aliases: ['device-2','claude'] };
  const both = [...routes, renamed];
  assert.throws(() => resolveAgentMention('#claude Review', both), /collab_mention_ambiguous/);
  assert.throws(() => resolveAgentMention('#[Claude Code] Review', both), /collab_mention_ambiguous/);
  assert.deepEqual(resolveAgentMention('#[device-2] Review', both), {scope:'Review',target:'device-2'});
  assert.throws(() => resolveAgentMention('#deepseek Review', routes.slice(0,2)), /collab_mention_unknown/);
  assert.throws(() => resolveAgentMention('#[unconfigured] Review', both), /collab_mention_unknown/);
  for (const raw of ['#[missing bracket', '#codex', '#codex：', '#[] Review', '#[ ] Review', '#claude/code Review']) {
    assert.throws(() => resolveAgentMention(raw, both), /collab_mention_invalid/);
  }
});
