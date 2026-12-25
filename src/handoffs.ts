import type { Geometry, NormGraph, Placement, Pt } from './types.ts';

// The logical time axis becomes the vertical axis in a role-column chart.
// Collapse only isolated pairs, so the arrow is the sole reading direction
// on that line and two handoffs can never fold back onto one another.
export function alignHandoffs(g: NormGraph, p: Placement, mode: 'jis' | 'joins' | 'decisions'): Placement | undefined {
  const rank = new Map(g.lanes.map((lane, i) => [lane.id, i]));
  const byId = new Map(g.nodes.map(n => [n.id, n]));
  const occupancy = Array<number>(p.maxCol + 1).fill(0);
  for (const c of p.col.values()) occupancy[c]!++;
  const aligned = new Set<number>();
  for (const e of g.edges) {
    if (e.kind !== 'seq' || e.isReturn || (mode !== 'decisions' && e.label) || e.condition || e.isConditional || e.isDefault) continue;
    const a = byId.get(e.from), b = byId.get(e.to);
    if (!a || !b) continue;
    const i = rank.get(a.lane)!, j = rank.get(b.lane)!;
    if (Math.abs(i - j) !== 1 || g.lanes[i]!.pool !== g.lanes[j]!.pool) continue;
    const left = p.col.get(a.id)!, right = p.col.get(b.id)!;
    if (right !== left + 1 || occupancy[left] !== 1 || occupancy[right] !== 1 ||
        aligned.has(left) || aligned.has(right + 1)) continue;
    if (mode === 'decisions') {
      // For an optional approval with a rejection loop, keep the amount
      // decision and the adjacent approver level on the way out.
      if (a.kind !== 'xor' || b.kind !== 'xor' || !a.label || !b.label ||
          g.edges.some(peer => peer !== e && peer.to === b.id)) continue;
      const alternate = g.edges.filter(peer => peer !== e && peer.from === a.id);
      const approval = g.edges.filter(peer => peer.from === b.id);
      if (alternate.length !== 1 || approval.length !== 2 ||
          alternate[0]!.kind !== 'seq' || alternate[0]!.isReturn ||
          !approval.some(peer => peer.kind === 'seq' && peer.isReturn) ||
          !approval.some(peer => peer.kind === 'seq' && !peer.isReturn && peer.to === alternate[0]!.to)) continue;
    } else if (mode === 'joins') {
      // Two successive joins in neighboring lanes can synchronize in the
      // same column without delaying a short branch at the upstream fork.
      if (a.kind !== 'xor' || b.kind !== 'and' || a.label || b.label ||
          g.edges.some(peer => peer !== e && peer.from === a.id) ||
          ![a, b].every(n => g.edges.filter(peer => peer.to === n.id &&
            peer.kind === 'seq' && !peer.isReturn).length >= 2)) continue;
    } else {
      if ((a.kind !== 'start' && a.kind !== 'task') ||
          (b.kind !== 'task' && b.kind !== 'end' && b.kind !== 'xor')) continue;
      // A single optional approval returns directly to the bypass join.
      const incoming = g.edges.filter(peer => peer.to === b.id && peer !== e);
      if (incoming.length) {
        const bypass = incoming[0]!, split = byId.get(bypass.from);
        if (incoming.length !== 1 || a.kind !== 'task' || b.kind !== 'xor' || b.label ||
            bypass.kind !== 'seq' || bypass.isReturn || split?.kind !== 'xor' || split.lane !== b.lane ||
            !g.edges.some(side => side.from === split.id && side.to === a.id &&
              side.kind === 'seq' && !side.isReturn)) continue;
      }
      if (g.edges.some(peer => peer !== e && (peer.from === a.id ||
          (peer.kind !== 'seq' && (peer.to === a.id || peer.from === b.id))))) continue;
    }
    aligned.add(right);
  }
  return mergeColumns(p, aligned);
}

// Separating simultaneous messages can move both endpoints and leave an
// empty time slot. Keep their ordering and re-route before accepting it.
export function compactEmptyColumns(p: Placement): Placement | undefined {
  const used = new Set(p.col.values());
  const empty = new Set<number>();
  for (let i = 1; i < p.maxCol; i++) if (!used.has(i)) empty.add(i);
  return mergeColumns(p, empty);
}

function mergeColumns(p: Placement, aligned: Set<number>): Placement | undefined {
  if (!aligned.size) return;
  let removed = 0;
  const remap = Array.from({ length: p.maxCol + 1 }, (_, i) => {
    if (aligned.has(i)) removed++;
    return i - removed;
  });
  const col = new Map([...p.col].map(([id, c]) => [id, remap[c]!]));
  const reserved = new Map([...p.reserved].map(([lane, intervals]) => [lane,
    intervals.map(r => ({ row: r.row, c0: remap[r.c0]!, c1: remap[r.c1]! })),
  ]));
  return { ...p, col, reserved, maxCol: p.maxCol - removed };
}

// A shorter branch may widen an unrelated return loop. Compare actual
// distances and bends, and do not trade away any individual straight run.
export function shorterRuns(before: Geometry, after: Geometry, requireFewerTurns = true): boolean {
  let saved = 0;
  let fewerTurns = false;
  for (const [i, e] of after.edges.entries()) {
    const old = before.edges[i]!;
    if (e.points.length > old.points.length) return false;
    if (e.points.length < old.points.length) fewerTurns = true;
    saved += distance(old.points) - distance(e.points);
  }
  return (!requireFewerTurns || fewerTurns) && saved > 0;
}

// Reflow can move endpoints apart when a second line makes a row taller.
// Allow that increase only if no individual path adds bends or backtracking.
export function directReflow(before: Geometry, after: Geometry): boolean {
  const detour = (p: Pt[]) => distance(p) - distance([p[0]!, p.at(-1)!]);
  return after.edges.every((edge, i) => {
    const old = before.edges[i]!;
    return edge.points.length <= old.points.length && detour(edge.points) <= detour(old.points) + 0.01;
  });
}

function distance(points: Pt[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!;
    total += Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
  }
  return total;
}
