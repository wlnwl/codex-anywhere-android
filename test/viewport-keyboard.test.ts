import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { installViewportMetrics } from '../web/src/viewport.js';

test('viewport meta opts into interactive-widget=resizes-content and keyboard CSS locks layout to --app-height', () => {
  const html = readFileSync('web/index.html', 'utf8');
  assert.match(html, /interactive-widget=resizes-content/);
  const styles = readFileSync('web/src/styles.scss', 'utf8');
  assert.match(styles, /\.app-shell\s*\{[^}]*height:\s*var\(--app-height/s);
  const room = readFileSync('web/src/styles/_collaboration-room.scss', 'utf8');
  assert.match(room, /\.workspace-page\.collab-board\s*\{[^}]*height:\s*var\(--app-height/s);
  assert.match(room, /\.room-history\s*\{[^}]*flex:\s*1 1 0;[^}]*min-height:\s*72px;/s);
  assert.match(room, /\.workspace-page\s+\.room-composer textarea[^}]*font-size:\s*16px/s);
});

test('installViewportMetrics tracks iOS and Android visualViewport height, offset, and scroll pinning across keyboard transitions', () => {
  const { document } = parseHTML(`
    <html><body>
      <div class="room-history"></div>
      <div class="room-composer"><textarea id="room-input"></textarea></div>
      <form class="dialog-form"><input id="modal-input" type="text" /></form>
    </body></html>
  `);
  const root = document.documentElement;
  Object.defineProperty(root, 'clientHeight', { value: 844, configurable: true });

  const history = document.querySelector<HTMLElement>('.room-history')!;
  Object.defineProperty(history, 'scrollHeight', { value: 1200, configurable: true });
  Object.defineProperty(history, 'clientHeight', { value: 320, configurable: true });
  history.scrollTop = 870;

  let scrolledIntoView = 0;
  const modalInput = document.querySelector<HTMLInputElement>('#modal-input')!;
  modalInput.scrollIntoView = () => { scrolledIntoView++; };

  const vvListeners = new Map<string, Set<() => void>>();
  const winListeners = new Map<string, Set<() => void>>();
  const vv = {
    height: 844,
    offsetTop: 0,
    addEventListener(type: string, fn: () => void) {
      let set = vvListeners.get(type);
      if (!set) vvListeners.set(type, set = new Set());
      set.add(fn);
    },
    removeEventListener(type: string, fn: () => void) {
      vvListeners.get(type)?.delete(fn);
    },
  };
  const win = {
    innerHeight: 844,
    visualViewport: vv,
    addEventListener(type: string, fn: () => void) {
      let set = winListeners.get(type);
      if (!set) winListeners.set(type, set = new Set());
      set.add(fn);
    },
    removeEventListener(type: string, fn: () => void) {
      winListeners.get(type)?.delete(fn);
    },
    requestAnimationFrame(cb: FrameRequestCallback) { cb(0); return 1; },
  };

  const cleanup = installViewportMetrics(win, document);
  assert.equal(root.style.getPropertyValue('--app-height'), '844px');
  assert.equal(root.style.getPropertyValue('--keyboard-inset'), '0px');
  assert.equal(root.hasAttribute('data-keyboard-open'), false);

  // Simulate iOS Safari virtual keyboard opening with viewport offset
  Object.defineProperty(document, 'activeElement', { value: modalInput, configurable: true });
  vv.height = 460;
  vv.offsetTop = 24;
  for (const fn of vvListeners.get('resize') ?? []) fn();

  assert.equal(root.style.getPropertyValue('--app-height'), '460px');
  assert.equal(root.style.getPropertyValue('--app-offset-top'), '24px');
  assert.equal(root.style.getPropertyValue('--keyboard-inset'), '360px');
  assert.equal(root.getAttribute('data-keyboard-open'), 'true');
  assert.equal(history.scrollTop, 1200);
  assert.ok(scrolledIntoView >= 1);

  // Simulate Android Chrome interactive-widget=resizes-content (layout innerHeight also shrinks)
  vv.height = 460;
  vv.offsetTop = 0;
  win.innerHeight = 460;
  Object.defineProperty(root, 'clientHeight', { value: 460, configurable: true });
  for (const fn of vvListeners.get('resize') ?? []) fn();
  assert.equal(root.getAttribute('data-keyboard-open'), 'true');

  // Keyboard closes
  vv.height = 844;
  win.innerHeight = 844;
  Object.defineProperty(root, 'clientHeight', { value: 844, configurable: true });
  Object.defineProperty(document, 'activeElement', { value: document.body, configurable: true });
  for (const fn of vvListeners.get('resize') ?? []) fn();
  assert.equal(root.hasAttribute('data-keyboard-open'), false);
  assert.equal(root.style.getPropertyValue('--keyboard-inset'), '0px');

  cleanup();
  assert.equal(vvListeners.get('resize')?.size, 0);
});
