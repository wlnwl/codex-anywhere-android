import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const revision = 'ead0e2929b30e252d7375be32588c2bb3955f373';
if (!process.argv[2]) throw new Error('Usage: node scripts/prepare-botark-native.mjs <BotArk v0.18.0 checkout>');
const root = resolve(process.argv[2]);
const overlay = fileURLToPath(new URL('../native-botark/', import.meta.url));
const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
if (git('rev-parse', 'HEAD').trim() !== revision) throw new Error('Expected upstream BotArk v0.18.0 at ' + revision);
const files = new Map();
function rewrite(path, replacements) {
  const original = git('show', 'HEAD:' + path);
  let target = original;
  for (const [before, after] of replacements) {
    if (target.split(before).length !== 2) throw new Error('Unexpected upstream source at ' + path);
    target = target.replace(before, after);
  }
  files.set(path, { original, target });
}
rewrite('src/main/index.ts', [
  ["import { attachMuseSessionManager,", "import { installNativeHost } from './anywhere-native/host'\nimport { attachMuseSessionManager,"],
  ['  attachMuseSessionManager(win, views)', '  const museManager = attachMuseSessionManager(win, views)\n  installNativeHost(win, museManager)'],
]);
rewrite('src/preload/index.ts', [
  ["  contextBridge.exposeInMainWorld('electron', bridge)", "  contextBridge.exposeInMainWorld('anywhereNative', { publishAccounts: (rows: unknown) => ipcRenderer.send('aianywhere:native-accounts', rows) })\n  contextBridge.exposeInMainWorld('electron', bridge)"],
]);
rewrite('src/main/cue/cueOpenApi.ts', [
  ['          afterMessageId: string(taskMessages(before.data)[0]?.id),',
    '          afterMessageId: string(taskMessages(before.data)[0]?.id),\n' +
    '          emptyBeforeSend: Array.isArray(object(before.data).messages) && taskMessages(before.data).length === 0,'],
  ["(status === 'waiting'\n                    ? {", "(status === 'waiting' && !opts?.requestId?.startsWith('anywhere-cue:')\n                    ? {"],
]);
rewrite('src/main/cue/cueChatSocket.ts', [
  ["      if (payloadSessionId !== sessionId) return\n\n      const payloadType",
    "      if (payloadSessionId !== sessionId) return\n" +
    "      if (requestId?.startsWith('anywhere-cue:')) {\n" +
    "        if (!seenUserEcho) return\n" +
    "        if (ev?.['type'] === 'chat' && ev['sender'] === 'user') {\n" +
    "          settleErr(new Error('Cue received another user turn'))\n" +
    "          return\n" +
    "        }\n" +
    "      }\n\n      const payloadType"],
]);
rewrite('src/renderer/src/main.tsx', [
  ["import '@fontsource-variable/inter'", "import './anywhere-native'\nimport '@fontsource-variable/inter'"],
]);

for (const [path, { original, target }] of files) {
  const current = (await readFile(join(root, path), 'utf8')).replace(/\r\n/g, '\n');
  if (current !== original && current !== target) throw new Error('Unexpected local edits in ' + path);
}
const nativeDir = join(root, 'src/main/anywhere-native');
await mkdir(nativeDir, { recursive: true });
for (const name of ['host.ts', 'accounts.ts', 'muse.ts', 'dot.ts', 'cue.ts', 'cue.upstream.test.ts']) {
  await writeFile(join(nativeDir, name), await readFile(join(overlay, name)));
}
await writeFile(join(root, 'src/renderer/src/anywhere-native.ts'), await readFile(join(overlay, 'publish-accounts.ts')));
for (const [path, { target }] of files) await writeFile(join(root, path), target);
console.log('Prepared AI Anywhere native host for BotArk ' + revision);
