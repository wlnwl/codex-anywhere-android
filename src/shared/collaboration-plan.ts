import { resolveAgentMention, type AgentMentionTarget } from './agent-mentions.js';

export type CollaborationPlanStep = {
  number: number;
  scope: string;
  after: number[];
  paths: string[];
  target: string | null;
};

// Paths are hints for scheduling, never paths to open on the relay.
function mentionedPaths(scope: string) {
  const tokens = scope.matchAll(/`([^`]+)`|(?:\.{1,2}[\\/])?(?:[a-zA-Z0-9_@.-]+[\\/])+[a-zA-Z0-9_@.*-]*|[a-zA-Z0-9_-]+\.[a-zA-Z][a-zA-Z0-9_-]*|\b(?:Dockerfile|Makefile)\b/g);
  const paths = new Set<string>();
  for (const [raw, quoted] of tokens) {
    const path = (quoted ?? raw).replace(/\\/g, '/').replace(/^\.\/+/, '')
      .replace(/\/(?:\*+)?$/, '').replace(/[.,]+$/, '').normalize('NFC').toLowerCase();
    if (path && (quoted === undefined || /[./]/.test(path) || /^(makefile|dockerfile)$/.test(path))) paths.add(path);
  }
  return [...paths];
}

export function parseCollaborationPlan(planText: string, agents: readonly AgentMentionTarget[] = []): CollaborationPlanStep[] {
  if (typeof planText !== 'string' || !planText.trim()) throw new Error('collab_empty_plan');
  const lines = planText.trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (planText.length > 16_384 || lines.length > 16) throw new Error('collab_plan_too_large');
  const steps = lines.map((line, index) => {
    const number = index + 1;
    const prefix = line.match(/^(?:(\d+)[.)、．](?!\d)\s*|[-*•]\s+(?:\[[ xX]\]\s*)?)/);
    if (prefix?.[1] && Number(prefix[1]) !== number) throw new Error('collab_plan_numbering');
    const mention = resolveAgentMention(line.slice(prefix?.[0].length ?? 0).trim(), agents);
    let scope = mention.scope;
    const after: number[] = [];
    const marker = /(?:\[|【)\s*(?:after\b|depends\s+on\b|依赖|前置)\s*[:：]?\s*([^\]】]*)(?:\]|】)/gi;
    scope = scope.replace(marker, (_all, list: string) => {
      const ids = list.split(/\s*[,，、]\s*/).map(id => id.trim());
      if (ids.some(id => !/^#?\d+$/.test(id))) throw new Error('collab_plan_dependency');
      after.push(...ids.map(id => Number(id.replace(/^#/, ''))));
      return '';
    }).trim();
    if (/(?:\[|【)\s*(?:after\b|depends\s+on\b|依赖|前置)/i.test(scope)) throw new Error('collab_plan_dependency');
    if (!scope || scope.length > 2048) throw new Error('collab_invalid_plan_step');
    if (after.some(id => id < 1 || id > lines.length || id === number)) throw new Error('collab_plan_dependency');

    // An explicit dependency list overrides the implicit test/review barrier.
    if (index && !after.length) {
      if (/^(?:然后|接着|随后|再(?=[\u3400-\u9fff])|then\b|next\b)/i.test(scope)) after.push(index);
      else if (/^(?:验证|回归测试|集成测试|运行测试|执行测试|审查|验收|verify\b|review\b|run (?:the )?(?:tests\b|test suite\b))/i.test(scope)) {
        for (let id = 1; id < number; id++) after.push(id);
      }
    }
    return { number, scope, after: [...new Set(after)], paths: mentionedPaths(scope), target: mention.target };
  });

  // Honour explicit forward references before serializing two tasks that touch
  // the same path. This also detects cycles before any task is queued.
  const ordered: CollaborationPlanStep[] = [];
  const visited = new Set<number>();
  while (ordered.length < steps.length) {
    const next = steps.find(step => !visited.has(step.number) && step.after.every(id => visited.has(id)));
    if (!next) throw new Error('collab_plan_cycle');
    for (const previous of ordered) {
      if (!next.after.includes(previous.number) && next.paths.some(path =>
        previous.paths.some(other => path === other || path.startsWith(other + '/') || other.startsWith(path + '/')))) {
        next.after.push(previous.number);
      }
    }
    next.after.sort((a, b) => a - b);
    ordered.push(next);
    visited.add(next.number);
  }
  return steps;
}
