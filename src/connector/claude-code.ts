import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';
import { boundedUtf8 } from './turn-diffs.js';

const environmentKeys = new Set([
  'PATH','PATHEXT','HOME','USERPROFILE','SYSTEMROOT','SYSTEMDRIVE','COMSPEC','APPDATA','LOCALAPPDATA',
  'PROGRAMDATA','PROGRAMFILES','PROGRAMFILES(X86)','TEMP','TMP','TMPDIR','LANG','LC_ALL','LC_CTYPE',
  'XDG_CONFIG_HOME','XDG_CACHE_HOME','XDG_DATA_HOME','HTTPS_PROXY','HTTP_PROXY','ALL_PROXY','NO_PROXY',
  'SSL_CERT_FILE','NODE_EXTRA_CA_CERTS','CLAUDE_CONFIG_DIR','CLAUDE_CODE_GIT_BASH_PATH',
  'ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN','ANTHROPIC_BASE_URL','CLAUDE_CODE_OAUTH_TOKEN',
]);

async function executable(bin: string) {
  const names = isAbsolute(bin) ? [bin] : (process.env.PATH || '').split(delimiter)
    .filter(dir => isAbsolute(dir) && !/[\\/]/.test(bin))
    .map(dir => join(dir, process.platform === 'win32' && !bin.toLowerCase().endsWith('.exe') ? bin + '.exe' : bin));
  for (const path of names) {
    try { await access(path, constants.X_OK); return path; } catch { /* try the next PATH entry */ }
  }
  throw new Error('claude_code_executable_not_found');
}

export async function runClaudeCode(bin: string, cwd: string, prompt: string, edits: boolean, signal: AbortSignal, webSearch = false,
  allowedPaths?: string[]) {
  const path = await executable(bin);
  signal.throwIfAborted();
  const args = ['-p', '--restricted', '--permission-mode', 'dontAsk', '--strict-mcp-config',
    '--disallowedTools', 'mcp__*', '--settings', '{"disableAllHooks":true}',
    '--no-session-persistence', '--output-format', 'json',
    '--tools', 'Read,Glob,Grep' + (edits ? ',Edit,Write' : '') + (webSearch ? ',WebSearch' : '')];
  const editRules = allowedPaths ? allowedPaths.flatMap(p => ['Edit(./' + p + ')', 'Edit(./' + p + '/**)']) : ['Edit(./**)'];
  const allowed = [...(edits ? editRules : []), ...(webSearch ? ['WebSearch'] : [])];
  if (allowed.length) args.push('--allowedTools', ...allowed); // Claude checks Write against Edit rules as well.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => environmentKeys.has(name.toUpperCase())));
  const script = /\.(?:mjs|cjs|js)$/i.test(path);
  return new Promise<string>((done, fail) => {
    let killTimer: NodeJS.Timeout | undefined;
    const child = execFile(script ? process.execPath : path, script ? [path, ...args] : args,
      { cwd, env, encoding: 'utf8', windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
        signal.removeEventListener('abort', stop);
        clearTimeout(killTimer);
        if (signal.aborted) return fail(signal.reason);
        if (error) {
          // CLI diagnostics can contain prompt excerpts or the provider's raw response.
          const detail = stderr + '\n' + stdout;
          if (/unknown option[^\n]*restricted/i.test(detail)) return fail(new Error('claude_code_requires_v2_1_248'));
          if (/not logged in|please (?:run .*login|sign in)|invalid api key/i.test(detail)) return fail(new Error('claude_code_login_required'));
          return fail(new Error('claude_code_process_failed'));
        }
        let message;
        try { message = JSON.parse(stdout); } catch { return fail(new Error('claude_code_invalid_result')); }
        if (!message || message.type !== 'result' || message.subtype !== 'success' || message.is_error || typeof message.result !== 'string') {
          return fail(new Error('claude_code_turn_failed'));
        }
        const output = boundedUtf8(message.result, 8192);
        done(output.text + (output.truncated ? '\n… [truncated]' : ''));
      });
    function stop() {
      child.kill();
      killTimer = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 2000);
      killTimer.unref();
    }
    signal.addEventListener('abort', stop, { once: true });
    child.stdin?.on('error', () => { /* Early CLI exit is reported by the callback. */ });
    child.stdin?.end(prompt, 'utf8');
  });
}
