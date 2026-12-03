import { renameSync } from 'node:fs';

const pause = new Int32Array(new SharedArrayBuffer(4));

/** Windows scanners can briefly open a just-written registry without sharing delete access. */
export function replaceFileSync(temporary: string, destination: string) {
  for (let delay = 10; ; delay *= 2) {
    try {
      renameSync(temporary, destination);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (process.platform !== 'win32' || (code !== 'EPERM' && code !== 'EBUSY') || delay > 80) throw error;
      Atomics.wait(pause, 0, 0, delay);
    }
  }
}
