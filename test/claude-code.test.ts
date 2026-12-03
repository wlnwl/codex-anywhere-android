import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { runClaudeCode } from '../src/connector/claude-code.js';
import { CollaborationWorker } from '../src/connector/collaboration-worker.js';
import { loadConnectorConfig } from '../src/connector/config.js';
import type { BridgeFrame } from '../src/shared/protocol.js';

async function fixture(t: TestContext, body: string) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'aianywhere-claude-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const bin = join(directory, 'mock-claude.mjs'), cwd = join(directory, 'checkout');
  await mkdir(cwd);
  await writeFile(bin, body);
  return { bin, cwd };
}
const live = new AbortController().signal;
const fake = `
import {writeFileSync} from 'node:fs';
let prompt = ''; for await (const x of process.stdin) prompt += x;
const flags = process.argv.slice(2);
if (flags.includes('--allowedTools')) writeFileSync('fixture.txt','edited');
const observed = {flags,prompt,cwd:process.cwd(),bridge:!!process.env.BRIDGE_CONNECTOR_TOKEN};
process.stdout.write(JSON.stringify({type:'result',subtype:'success',is_error:false,result:JSON.stringify(observed)}));
`;

test('local Claude collaboration signs on as its own runtime, submits the prompt on stdin and scopes the approved tools', async t => {
  const {bin,cwd} = await fixture(t, fake);
  const config = loadConnectorConfig({BRIDGE_CONNECTOR_TOKEN:'t'.repeat(32), BRIDGE_COLLAB_AGENT:'claude-code', CLAUDE_BIN:bin});
  assert.equal(config.agent,'codex'); assert.equal(config.claudeBin,bin);
  assert.equal(config.collaborationAgent,'claude-code');
  assert.equal(loadConnectorConfig({BRIDGE_CONNECTOR_TOKEN:'t'.repeat(32),BRIDGE_AGENT:'antigravity'}).collaborationAgent,'antigravity');
  assert.throws(() => loadConnectorConfig({BRIDGE_CONNECTOR_TOKEN:'t'.repeat(32),BRIDGE_COLLAB_AGENT:'invalid'}), /BRIDGE_COLLAB_AGENT/);

  const saved = process.env.BRIDGE_CONNECTOR_TOKEN;
  process.env.BRIDGE_CONNECTOR_TOKEN = 'fixture-value';
  t.after(() => { if (saved === undefined) delete process.env.BRIDGE_CONNECTOR_TOKEN; else process.env.BRIDGE_CONNECTOR_TOKEN = saved; });
  let finished: BridgeFrame | undefined;
  const worker = new CollaborationWorker({
    allowedRoots: [cwd], collaborationRoots: [cwd], runtimeName:'claude-code', claudeBin:bin, isBusy:()=>false,
    createRuntime() { throw new Error('unexpected chat runtime'); },
    send(frame) {
      if (frame.action === 'collab.claim') assert.equal(frame.payload.runtimeName,'claude-code');
      if (frame.action === 'collab.finish') finished = frame.payload;
      queueMicrotask(() => {
        worker.accept({type:'relay.response',requestId:frame.requestId,ok:true,data:frame.action === 'collab.claim' ? {assignment:{
          workspace:cwd,projectName:'fixture',projectId:'p',claimId:'c',context:'shared goal',files:[],previousResults:['previous'],
          task:{id:'task',title:'Test',instructions:'Use the fixture',workspaceEdits:true},
        }} : {ok:true}});
        if (finished) worker.close();
      });
      return true;
    },
  });
  await worker.run(); assert.equal(finished?.status,'completed');
  const output=JSON.parse(finished.result);
  assert.equal(output.cwd,cwd); assert.equal(output.bridge,false);
  assert.match(output.prompt,/shared goal/); assert.match(output.prompt,/previous/);
  assert.equal(output.flags.includes(output.prompt),false);
  assert.ok(output.flags.includes('--restricted') && output.flags.includes('-p') && output.flags.includes('--strict-mcp-config'));
  assert.equal(output.flags[output.flags.indexOf('--permission-mode')+1],'dontAsk');
  assert.equal(output.flags[output.flags.indexOf('--tools')+1],'Read,Glob,Grep,Edit,Write');
  assert.equal(await readFile(join(cwd,'fixture.txt'),'utf8'),'edited');

  const readOnly=JSON.parse(await runClaudeCode(bin,cwd,'Inspect',false,live));
  assert.equal(readOnly.flags[readOnly.flags.indexOf('--tools')+1],'Read,Glob,Grep');
  assert.ok(!readOnly.flags.includes('--allowedTools'));
  const search = JSON.parse(await runClaudeCode(bin, cwd, 'Look up public references', false, live, true));
  assert.equal(search.flags[search.flags.indexOf('--tools') + 1], 'Read,Glob,Grep,WebSearch');
  assert.equal(search.flags[search.flags.indexOf('--allowedTools') + 1], 'WebSearch');
  const scoped = JSON.parse(await runClaudeCode(bin,cwd,'Only an approved path',true,live,false,['src/main']));
  assert.deepEqual(scoped.flags.slice(scoped.flags.indexOf('--allowedTools') + 1), ['Edit(./src/main)', 'Edit(./src/main/**)']);
});

test('a rejected or interrupted CLI turn fails without returning raw diagnostics', async t => {
  const {bin,cwd} = await fixture(t, "process.stderr.write('mock-private-diagnostic');process.exit(1);");
  await assert.rejects(runClaudeCode(bin,cwd,'read',false,live),/^Error: claude_code_process_failed$/);
  await writeFile(bin,"console.log(JSON.stringify({type:'result',subtype:'success',is_error:true,result:'error contents'}));");
  await assert.rejects(runClaudeCode(bin,cwd,'read',false,live),/^Error: claude_code_turn_failed$/);
  await writeFile(bin,"process.stderr.write('unknown option --restricted');process.exit(1);");
  await assert.rejects(runClaudeCode(bin,cwd,'read',false,live),/requires_v2_1_248/);
  await writeFile(bin,"setInterval(()=>{},10000)");
  await assert.rejects(runClaudeCode(bin,cwd,'read',false,AbortSignal.timeout(250)), {name:'TimeoutError'});
});
