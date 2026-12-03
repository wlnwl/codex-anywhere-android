export type AgentMentionTarget = { id: string; name: string; aliases: readonly string[]; webSearch?: boolean };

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
