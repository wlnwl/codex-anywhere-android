import { stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';

type ResolveAntigravityExecutableOptions = {
  platform?: NodeJS.Platform;
  localAppData?: string;
};

/** Resolve the Antigravity CLI (`agy`) binary on Windows and Unix hosts. */
export async function resolveAntigravityExecutable(
  configured = 'agy',
  options: ResolveAntigravityExecutableOptions = {},
) {
  const value = String(configured || 'agy').trim() || 'agy';
  const platform = options.platform || process.platform;
  if (platform !== 'win32') return value;

  const localAppData = options.localAppData ?? process.env.LOCALAPPDATA ?? '';
  if (!localAppData) return value;
  const managedBinRoot = resolve(localAppData, 'agy', 'bin');
  const defaultCommand = value.toLowerCase() === 'agy' || value.toLowerCase() === 'agy.exe';
  if (!defaultCommand && (!isAbsolute(value) || !isInside(managedBinRoot, value))) return value;

  const candidate = join(managedBinRoot, 'agy.exe');
  try {
    const details = await stat(candidate);
    if (details.isFile()) return candidate;
  } catch {
    // Fall back to PATH resolution when the default Windows installer path is absent.
  }
  return value;
}

function isInside(root: string, candidate: string) {
  const child = relative(root, resolve(candidate));
  return child === '' || (!child.startsWith('..') && !isAbsolute(child));
}
