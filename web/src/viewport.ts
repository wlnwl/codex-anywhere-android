type ViewportHost = Pick<Window, 'innerHeight' | 'addEventListener' | 'removeEventListener'> & {
  visualViewport?: Pick<VisualViewport, 'height' | 'offsetTop' | 'addEventListener' | 'removeEventListener'> | null;
  requestAnimationFrame?(callback: FrameRequestCallback): number;
  setTimeout?: typeof window.setTimeout;
  clearTimeout?: typeof window.clearTimeout;
};

const TEXT_INPUT_TYPES = new Set(['text', 'search', 'password', 'email', 'url', 'tel', 'number']);
const KEYBOARD_THRESHOLD_PX = 120;

export type ViewportMetrics = {
  height: number;
  offsetTop: number;
  keyboardInset: number;
  keyboardOpen: boolean;
};

export function isKeyboardInput(element: Element | null): element is HTMLElement {
  if (!element) return false;
  if (element.tagName === 'TEXTAREA' || element.tagName === 'SELECT') return true;
  if (element.tagName === 'INPUT') {
    const type = ((element as HTMLInputElement).type || 'text').toLowerCase();
    return TEXT_INPUT_TYPES.has(type);
  }
  return (element as HTMLElement).isContentEditable === true;
}

export function measureViewport(win: ViewportHost, doc: Document, baselineHeight = 0) {
  const root = doc.documentElement;
  const vv = win.visualViewport;
  const layoutHeight = Math.max(win.innerHeight || 0, root?.clientHeight || 0);
  const height = Math.max(200, Math.round(vv?.height ?? layoutHeight));
  const offsetTop = Math.max(0, Math.round(vv?.offsetTop ?? 0));
  const keyboardInset = Math.max(0, Math.round(layoutHeight - height - offsetTop));
  const resizedDrop = Math.max(keyboardInset, baselineHeight > height ? baselineHeight - height : 0);
  const keyboardOpen = keyboardInset > KEYBOARD_THRESHOLD_PX ||
    (isKeyboardInput(doc.activeElement) && resizedDrop > KEYBOARD_THRESHOLD_PX);
  return { height, offsetTop, keyboardInset, keyboardOpen, layoutHeight };
}

function pinScrollLogsToBottom(doc: Document, delta: number) {
  if (delta <= 80) return;
  for (const el of doc.querySelectorAll('.message-list, .room-history')) {
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight - delta;
    if (gap < 140) el.scrollTop = el.scrollHeight;
  }
}

export function installViewportMetrics(win: ViewportHost = window, doc: Document = document) {
  let lastHeight = 0;
  let baselineHeight = 0;
  let lastWidth = 0;
  let timer: number | undefined;

  const sync = (focusFollowup = false) => {
    const root = doc.documentElement;
    if (!root) return;
    const width = Math.round(root.clientWidth || 0);
    if (width && width !== lastWidth) {
      baselineHeight = 0;
      lastWidth = width;
    }
    const editing = isKeyboardInput(doc.activeElement);
    const { height, offsetTop, keyboardInset, keyboardOpen, layoutHeight } = measureViewport(win, doc, baselineHeight);
    if (!editing || layoutHeight > baselineHeight) baselineHeight = layoutHeight;
    root.style.setProperty('--app-height', `${height}px`);
    root.style.setProperty('--app-offset-top', `${offsetTop}px`);
    root.style.setProperty('--keyboard-inset', `${keyboardInset}px`);
    if (keyboardOpen) root.setAttribute('data-keyboard-open', 'true');
    else root.removeAttribute('data-keyboard-open');

    const delta = lastHeight > 0 ? lastHeight - height : 0;
    lastHeight = height;
    const schedule = win.requestAnimationFrame?.bind(win) ?? ((cb: FrameRequestCallback) => cb(0));
    if (delta > 80 || focusFollowup) {
      schedule(() => {
        pinScrollLogsToBottom(doc, Math.max(delta, focusFollowup ? 100 : 0));
        const active = doc.activeElement;
        if (isKeyboardInput(active) && !active.closest?.('.composer, .room-composer')) {
          active.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        }
      });
    }
  };

  const onViewportChange = () => sync(false);
  const onFocusChange = (delayMs: number, revealFocused: boolean) => {
    sync(revealFocused);
    if (!win.setTimeout) return;
    if (timer !== undefined) win.clearTimeout?.(timer);
    timer = win.setTimeout(() => {
      timer = undefined;
      sync(revealFocused);
    }, delayMs);
  };
  const onFocusIn = () => onFocusChange(240, true);
  const onFocusOut = () => onFocusChange(140, false);

  sync(false);
  const vv = win.visualViewport;
  vv?.addEventListener('resize', onViewportChange);
  vv?.addEventListener('scroll', onViewportChange);
  win.addEventListener('resize', onViewportChange);
  doc.addEventListener('focusin', onFocusIn);
  doc.addEventListener('focusout', onFocusOut);

  return () => {
    if (timer !== undefined) win.clearTimeout?.(timer);
    vv?.removeEventListener('resize', onViewportChange);
    vv?.removeEventListener('scroll', onViewportChange);
    win.removeEventListener('resize', onViewportChange);
    doc.removeEventListener('focusin', onFocusIn);
    doc.removeEventListener('focusout', onFocusOut);
  };
}
