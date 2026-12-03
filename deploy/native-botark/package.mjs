import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, createReadStream, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [checkoutArg, electronArg, bundleArg] = process.argv.slice(2);
if (!bundleArg) throw new Error('Usage: node package.mjs <BotArk checkout> <electron-v45.4.1-linux-x64.zip> <output.tar>');
const source = resolve(checkoutArg);
const electron = resolve(electronArg);
const bundle = resolve(bundleArg);
const here = fileURLToPath(new URL('.', import.meta.url));
const stage = mkdtempSync(join(tmpdir(), 'aianywhere-botark-'));
const sha = async path => {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
};
function npm(args, cwd) {
  const options = { cwd, stdio: 'inherit', env: { ...process.env, ELECTRON_SKIP_BINARY_DOWNLOAD: '1' } };
  if (process.platform === 'win32') execFileSync('cmd.exe', ['/d', '/c', 'npm', ...args], options);
  else execFileSync('npm', args, options);
}
try {
  const expected = 'e1d077c7a087d7e344350ea0c5cd2b7dc5af3d9bf7979474f38e0fc1a560b875';
  if (await sha(electron) !== expected) throw new Error('Electron Linux x64 archive differs from the pinned release');
  execFileSync(process.execPath, [join(here, '../../scripts/prepare-botark-native.mjs'), source], { stdio: 'inherit' });
  const install = ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline'];
  npm(install, source);
  npm(['run', 'build'], source);
  const app = join(stage, 'app');
  mkdirSync(app);
  for (const file of ['package.json', 'package-lock.json', 'LICENSE']) copyFileSync(join(source, file), join(app, file));
  npm([...install, '--omit=dev', '--os=linux', '--cpu=x64'], app);
  cpSync(join(source, 'out'), join(app, 'out'), { recursive: true });
  cpSync(join(source, 'build'), join(app, 'build'), { recursive: true });
  execFileSync('tar', ['-czf', join(stage, 'app.tar.gz'), '-C', app, '.']);
  copyFileSync(electron, join(stage, 'electron.zip'));
  const scripts = ['install.sh', 'session.sh', 'aianywhere-botark-native.service'];
  for (const name of scripts) copyFileSync(join(here, name), join(stage, name));
  execFileSync('tar', ['-cf', bundle, '-C', stage, 'electron.zip', 'app.tar.gz', ...scripts]);
  writeFileSync(bundle + '.sha256', (await sha(bundle)) + '  ' + basename(bundle) + '\n');
} finally {
  rmSync(stage, { recursive: true, force: true });
}
