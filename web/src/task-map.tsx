import { useId } from 'react';
import { t } from './i18n';

type MapNode = { id: string; title: string; owner: string; after: string[]; status?: string };

export function TaskMap({ nodes, onSelect }: { nodes: MapNode[]; onSelect?: (id: string) => void }) {
  const arrow = useId().replace(/:/g, '');
  if (nodes.length < 2) return null;
  const levels = new Map<string, number>();
  const ids = new Set(nodes.map(node => node.id));
  // Plans allow explicit forward references. Resolve levels from prerequisites, independent of display order.
  let pending = nodes;
  while (pending.length) {
    const next = pending.filter(node => !node.after.every(id => !ids.has(id) || levels.has(id)));
    if (next.length === pending.length) break;
    for (const node of pending) if (!next.includes(node)) {
      levels.set(node.id, Math.max(0, ...node.after.map(id => (levels.get(id) ?? -1) + 1)));
    }
    pending = next;
  }
  const counts: number[] = [];
  const boxes = nodes.map(node => {
    const level = levels.get(node.id) ?? 0;
    const row = counts[level] ?? 0;
    counts[level] = row + 1;
    return { node, x: level * 198 + 6, y: row * 75 + 6 };
  });
  const positions = new Map(boxes.map(box => [box.node.id, box]));
  const width = counts.length * 198 - 21;
  const height = Math.max(...counts) * 75;
  return <div className="task-map-scroll" tabIndex={0} role="region" aria-label={t('任务分工与依赖图', 'Task assignments and dependencies')}>
    <div className="task-map-canvas" style={{ width, height }}>
      <svg aria-hidden="true" width={width} height={height}>
        <defs><marker id={arrow} refX="6" refY="3" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M0 0 L6 3 L0 6" fill="currentColor" /></marker></defs>
        {boxes.flatMap(({ node, x, y }) => node.after.map(id => {
          const parent = positions.get(id);
          if (!parent) return null;
          const from = parent.x + 164, middle = (from + x) / 2;
          return <path key={node.id + ':' + id} d={`M${from} ${parent.y + 28} C${middle} ${parent.y + 28} ${middle} ${y + 28} ${x - 2} ${y + 28}`}
            fill="none" stroke="currentColor" markerEnd={`url(#${arrow})`} />;
        }))}
      </svg>
      {boxes.map(({ node, x, y }) => {
        const props = { className: 'task-map-node ' + (node.status || ''), style: { left: x, top: y },
          title: [node.title, node.owner, ...node.after.map(id => positions.get(id)?.node.title).filter(Boolean)].join(' · ') };
        const content = <><strong>{node.title}</strong><span>{node.owner}</span></>;
        return onSelect ? <button key={node.id} type="button" {...props} onClick={() => onSelect(node.id)}>{content}</button>
          : <div key={node.id} {...props}>{content}</div>;
      })}
    </div>
  </div>;
}
