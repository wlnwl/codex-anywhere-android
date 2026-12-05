export type AgentMentionTarget = { id: string; name: string; roomName?: string; aliases: readonly string[]; runtime?: string; webSearch?: boolean };

export function isAutoRoomResponder(agent: Pick<AgentMentionTarget, 'runtime'>) {
  return agent.runtime === 'botark-muse' || agent.runtime === 'botark-dot';
}

export function defaultRoomResponders<T extends Pick<AgentMentionTarget, 'runtime'>>(agents: readonly T[], limit: number) {
  return agents.filter(isAutoRoomResponder).slice(0, limit);
}

function normalizeLabel(value: string) {
  return value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
}

/** The caller supplies the project's enabled routes as seen by this relay. */
export function resolveAgentMention(scope: string, agents: readonly AgentMentionTarget[]): { scope: string; target: string | null } {
  const line = scope.trimStart();
  if (!/^#(?:\[|[\p{L}\p{N}_])/u.test(line)) return { scope, target: null };
  const bracketed = line.startsWith('#[');
  const match = bracketed
    ? line.match(/^#\[([^\]\r\n]+)\]/u)
    : line.match(/^#([\p{L}\p{N}_][\p{L}\p{N}_.-]*)(?=$|[\s:：])/u);
  if (!match || !match[1].trim()) throw new Error('collab_mention_invalid');
  const selector = match[1].trim();
  const label = normalizeLabel(selector);
  // An exact bracketed route ID takes precedence even if another route uses it as a display name.
  const byId = bracketed && agents.find(agent => agent.id === selector);
  const matches = byId ? [byId] : agents.filter(agent =>
    [agent.name, ...agent.aliases].some(value => {
      const normalized = normalizeLabel(value);
      return label === normalized || (!bracketed && label === normalized.replace(/ /g, '-'));
    }));
  if (!matches.length) throw new Error('collab_mention_unknown');
  if (matches.length > 1) throw new Error('collab_mention_ambiguous');
  const text = line.slice(match[0].length).trim().replace(/^[:：]\s*/u, '');
  if (!text) throw new Error('collab_mention_invalid');
  return { scope: text, target: matches[0].id };
}

/** Collect ordinary Markdown lines, masking inline code while keeping original offsets for requests. */
function roomLines(text: string) {
  const result: { source: string; visible: string }[] = [];
  let paragraph: string[] = [];
  let fence = '';
  let quotedParagraph = false;
  function flush() {
    if (!paragraph.length) return;
    const source = paragraph.join('\n');
    const ticks = [...source.matchAll(/`+/g)];
    const nextLength = new Map<number, number>();
    const closing = ticks.map(() => -1);
    for (let i = ticks.length - 1; i >= 0; i--) {
      closing[i] = nextLength.get(ticks[i][0].length) ?? -1;
      nextLength.set(ticks[i][0].length, i);
    }
    const parts: string[] = [];
    let start = 0;
    for (let i = 0; i < ticks.length; i++) {
      if (closing[i] < 0 || source[ticks[i].index - 1] === '\\') continue;
      const open = ticks[i].index;
      i = closing[i];
      const end = ticks[i].index + ticks[i][0].length;
      parts.push(source.slice(start, open), source.slice(open, end).replace(/[^\n]/g, '\0'));
      start = end;
    }
    const visible = (parts.join('') + source.slice(start)).split('\n');
    paragraph.forEach((line, i) => result.push({ source: line, visible: visible[i] }));
    paragraph = [];
  }
  for (const line of text.split(/\r\n?|\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    const quote = /^ {0,3}>[ \t]?(.*)$/.exec(line);
    const startsBlock = /^ {0,3}(?:#{1,6}(?:\s|$)|(?:[-+*]|1[.)])\s+|(?:[-*_][ \t]*){3,}$)/u;
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = '';
    } else if (quote) {
      flush();
      quotedParagraph = !!quote[1].trim() && !startsBlock.test(quote[1]) && !/^\s*(?:`{3,}|~{3,})/u.test(quote[1]);
    } else if (quotedParagraph && line.trim() && !marker && !startsBlock.test(line)) {
      // Markdown allows a quoted paragraph to continue without another leading ">".
    } else if (marker) {
      flush();
      quotedParagraph = false;
      fence = marker[1];
    } else if (!line.trim() || /^(?: {4}| {0,3}\t)/.test(line)) {
      flush();
      quotedParagraph = false;
    } else {
      quotedParagraph = false;
      paragraph.push(line);
      continue;
    }
    result.push({ source: line, visible: '' });
  }
  flush();
  return result;
}

function startsRoomMention(text: string, at: number) {
  if (!at) return true;
  if (/[\w\p{Script=Latin}.+%/@\\-]/u.test(text[at - 1])) return false;
  // Internationalized email local parts can also end with a non-Latin letter.
  return !(/[\p{L}\p{N}!#$&'*=?^`{|}~]/u.test(text[at - 1]) && /^[\p{L}\p{N}-]+\.[\p{L}\p{N}-]+/u.test(text.slice(at + 1)));
}

/** The range a completion replaces when typing in ordinary message text. */
export function roomMentionDraft(text: string, caret: number) {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf('@');
  if (at < 0 || !startsRoomMention(text, at)) return null;
  const prefix = text.slice(at + 1, caret);
  if (!/^(?:\[[^\]\r\n]*|[\p{L}\p{N}_.· -]*)$/u.test(prefix)) return null;
  const lines = before.split(/\r\n?|\n/);
  const col = lines[lines.length - 1].lastIndexOf('@');
  if (roomLines(text)[lines.length - 1]?.visible[col] !== '@') return null;
  return { start: at, end: caret, query: prefix.replace(/^\[/, '') };
}

function roomSelector(agents: readonly AgentMentionTarget[]) {
  const labels = new Map<string, Set<string>>();
  const numberedNames = new Set<string>();
  let longest = 0;
  for (const agent of agents) {
    for (const value of [agent.name, agent.roomName ?? agent.name, ...agent.aliases]) {
      const label = normalizeLabel(value);
      if (!label) continue;
      let ids = labels.get(label);
      if (!ids) labels.set(label, ids = new Set());
      ids.add(agent.id);
      longest = Math.max(longest, label.length);
      const numbered = /^(.*?) \d+(?:\s|$)/u.exec(label);
      if (numbered) numberedNames.add(numbered[1]);
    }
  }
  return (selector: string) => {
    let ids: Set<string> | undefined;
    let length = 0;
    if (selector.startsWith('[')) {
      const end = selector.indexOf(']');
      if (end < 0 || !selector.slice(1, end).trim() || selector.slice(0, end).includes('\0')) throw new Error('collab_mention_invalid');
      const name = selector.slice(1, end).trim();
      length = end + 1;
      const exact = agents.find(agent => agent.id === name);
      if (exact) return { target: exact.id, length };
      ids = labels.get(normalizeLabel(name));
    } else {
      // Keep the longest complete catalog label, including spaces or punctuation inside its name.
      for (const boundary of selector.matchAll(/(?=$|[^\p{L}\p{N}_.-]|\.(?![\p{L}\p{N}_-]))|(?<=[\p{Script=Latin}\d])(?=\p{Script=Han})/gu)) {
        const end = boundary.index;
        const label = normalizeLabel(selector.slice(0, end));
        if (label.length > longest || selector[end] === '\0') break;
        if (!end || /\s/.test(selector[end - 1])) continue;
        const match = labels.get(label);
        if (match) { ids = match; length = end; }
      }
      if (/^\s+\d/u.test(selector.slice(length)) && numberedNames.has(normalizeLabel(selector.slice(0, length)))) {
        throw new Error('collab_mention_unknown');
      }
    }
    if (!ids) throw new Error('collab_mention_unknown');
    if (ids.size !== 1) throw new Error('collab_mention_ambiguous');
    return { target: [...ids][0], length };
  };
}

/** Resolve explicit human invitations in ordinary message text against enabled project members. */
export function resolveRoomMentions(text: string, agents: readonly AgentMentionTarget[]): string[] {
  const resolve = roomSelector(agents);
  const targets = new Set<string>();
  for (const { visible } of roomLines(text)) {
    const mentions = /@(?=\[|[\p{L}\p{N}_])/gu;
    for (let at = mentions.exec(visible); at; at = mentions.exec(visible)) {
      if (!startsRoomMention(visible, at.index)) continue;
      const { target, length } = resolve(visible.slice(mentions.lastIndex));
      targets.add(target);
      mentions.lastIndex += length;
    }
  }
  return [...targets];
}

/** A model requests one peer per line. Unknown or quoted examples do not start tasks. */
export function roomAgentCalls(text: string, agents: readonly AgentMentionTarget[]): { target: string; request: string }[] {
  const resolve = roomSelector(agents);
  const calls: { target: string; request: string }[] = [];
  for (const { source, visible } of roomLines(text)) {
    const at = /^ {0,3}@(?=\[|[\p{L}\p{N}_])/u.exec(visible);
    if (!at) continue;
    try {
      const { target, length } = resolve(visible.slice(at[0].length));
      const tail = source.slice(at[0].length + length);
      if (!/^[\s:：,，]/u.test(tail)) continue;
      const request = tail.trim().replace(/^[:：,，]\s*/u, '');
      if (/[\p{L}\p{N}]/u.test(request)) calls.push({ target, request });
    } catch {
      // An unavailable or ambiguous addressee in a reply cannot invalidate the reply itself.
    }
  }
  return calls;
}
