import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveAgentMention, resolveRoomMentions, roomAgentCalls } from '../src/shared/agent-mentions.js';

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

const room = [...routes,
  { id: 'dot1', name: 'Dot 1', roomName: 'Dot 1 · Work PC', aliases: ['dot'] },
  { id: 'dot2', name: 'Dot 10', aliases: ['dot'] },
];

test('room invitations resolve multiple names, longest whole labels, Chinese prose and unique aliases', () => {
  assert.deepEqual(resolveRoomMentions('请@codex帮我检查，@Dot 10 解释；@Dot 1请复核。@codex @模型 审查。', room),
    ['device-1', 'dot2', 'dot1', 'api:example']);
  assert.deepEqual(resolveRoomMentions('@Ｄｏｔ　１ · Work PC，@[device-2] 和 @Dot 1 · Work PC 一起', room), ['dot1', 'device-2']);
  assert.throws(() => resolveRoomMentions('@codex-build 消息', room), /collab_mention_unknown/);
  assert.throws(() => resolveRoomMentions('@Dot 100 请回答', room.filter(agent => agent.id !== 'dot2')), /collab_mention_unknown|collab_mention_ambiguous/);
  assert.throws(() => resolveRoomMentions('@dot, 检查', room), /collab_mention_ambiguous/);
  assert.deepEqual(resolveRoomMentions('@[dot2]', [...room, {id: 'collision', name: 'dot2', aliases: []}]), ['dot2']);
  for (const raw of ['@[]', '@[ ]', '@[not closed']) assert.throws(() => resolveRoomMentions(raw, room), /collab_mention_invalid/);
});

test('human mentions ignore addresses, escaped handles, Markdown code and quoted examples', () => {
  const text = ['mail agent@codex.dev or see https://site.test/@someone', String.raw`\@ignored`,
    '`@missing` and ``@inner ` @missing``', 'some `multiline', '@missing here`',
    '~~~typescript', '@missing', '~~~', '> @missing', '    @missing', '', '请 @claude。'].join('\n');
  assert.deepEqual(resolveRoomMentions(text, room), ['device-2']);
  assert.deepEqual(resolveRoomMentions('starts with an unmatched ` before @codex', room), ['device-1']);
  assert.deepEqual(resolveRoomMentions('国际邮件 用户名@foo.example 和 café@codex.dev。', room), []);
});

test('model calls require a concrete request on an unquoted line and preserve its original content', () => {
  const text = ['@codex: review @Dot 1 and `a()`', '@[dot2]，复核 • 内容', '@Dot 1 · Work PC：查一下',
    '@agy unknown', '@dot ambiguous', '@[] bad', '@codex', '@codex。', '@codex，', '@codex ??', '@[dot1]glued',
    '> @codex example', '  > @codex quoted', '    @codex code', '````js', '```', '@codex code', '````',
    'text @codex example', '`prefix` @codex example', ' `code', '@codex example`',
    ' @claude review the output'].join('\n');
  assert.deepEqual(roomAgentCalls(text, room), [
    {target:'device-1', request:'review @Dot 1 and `a()`'}, {target:'dot2', request:'复核 • 内容'},
    {target:'dot1', request:'查一下'}, {target:'device-2', request:'review the output'},
  ]);
  const lazyQuote = '> 示例\n@codex 这段仍属于引用\n\n@claude 真正请求';
  assert.deepEqual(roomAgentCalls(lazyQuote, room), [{target:'device-2', request:'真正请求'}]);
  assert.deepEqual(resolveRoomMentions(lazyQuote, room), ['device-2']);
});
