import { rawHits } from './route-intersections.ts';
import { inspectEdgeLabels } from './edge-labels.ts';
import { inspectNodeLabelRoutes } from './node-labels.ts';
import type { Geometry, Ir } from './types.ts';

// Each handoff crosses one cut for every boundary between its two lanes.
// Minimizing the sum of cut weights minimizes intervening lanes. For equal
// costs prefer the fewest inversions of the supplied order, then earlier IDs
// by declaration position. No business frequency is inferred from the graph.
function minimumOrder(weights: number[][]): number[] {
  const n = weights.length;
  const full = (1 << n) - 1;
  const cuts = new Float64Array(full + 1);
  const count = new Uint8Array(full + 1);
  const degree = weights.map(row => row.reduce((a, b) => a + b, 0));
  for (let mask = 1; mask <= full; mask++) {
    const bit = mask & -mask, added = 31 - Math.clz32(bit);
    const smaller = mask ^ bit;
    count[mask] = count[smaller]! + 1;
    let cut = cuts[smaller]! + degree[added]!;
    for (let rest = smaller; rest; rest &= rest - 1) {
      cut -= 2 * weights[added]![31 - Math.clz32(rest & -rest)]!;
    }
    cuts[mask] = cut;
  }

  const cost = new Float64Array(full + 1);
  const next = new Uint8Array(full);
  // One extra boundary always outweighs every possible inversion.
  const scale = n * (n - 1) / 2 + 1;
  for (let mask = full - 1; mask >= 0; mask--) {
    let best = Infinity;
    for (let rest = full ^ mask; rest; rest &= rest - 1) {
      const bit = rest & -rest;
      const index = 31 - Math.clz32(bit);
      const inversions = count[mask >>> (index + 1)]!;
      const total = cost[mask | bit]! + inversions;
      if (total < best) {
        best = total;
        next[mask] = index;
      }
    }
    cost[mask] = best + scale * cuts[mask]!;
  }
  const result: number[] = [];
  for (let mask = 0; mask !== full; mask |= 1 << next[mask]!) result.push(next[mask]!);
  return result;
}

export function laneOrderCandidate(ir: Ir) {
  const lanes = ir.lanes.slice();
  const changes: string[] = [];
  const roles = new Map(ir.nodes.map(n => [n.id, n.lane]));
  for (const pool of new Set(ir.lanes.map(l => l.pool))) {
    const order = ir.lanes.filter(l => l.pool === pool && !l.blackbox).map(l => l.id);
    if (order.length < 3 || order.length > 16) continue;
    const index = new Map(order.map((id, i) => [id, i]));
    const weights = order.map(() => order.map(() => 0));
    const pairs: [number, number][] = [];
    for (const edge of ir.edges) {
      if (edge.kind !== 'seq') continue;
      const a = index.get(roles.get(edge.from)!);
      const b = index.get(roles.get(edge.to)!);
      if (a === undefined || b === undefined || a === b) continue;
      weights[a]![b]!++;
      weights[b]![a]!++;
      pairs.push([a, b]);
    }
    const initial = pairs.reduce((sum, [a, b]) => sum + Math.abs(a - b) - 1, 0);
    if (!initial) continue;
    const best = minimumOrder(weights);
    const reduced = pairs.reduce((sum, [a, b]) => sum + Math.abs(best.indexOf(a) - best.indexOf(b)) - 1, 0);
    if (reduced >= initial) continue;
    const positions = order.map(id => ir.lanes.findIndex(lane => lane.id === id));
    best.forEach((i, j) => { lanes[positions[j]!] = ir.lanes[positions[i]!]!; });
    changes.push(`${best.map(i => order[i]).join(' / ')} (intervening lanes on handoffs: ${initial} -> ${reduced})`);
  }
  return changes.length ? { lanes, changes } : undefined;
}

export function laneMetrics(g: Geometry) {
  let length = 0, bends = 0;
  for (const edge of g.edges) {
    for (let i = 1; i < edge.points.length; i++) {
      const a = edge.points[i - 1]!, b = edge.points[i]!;
      length += Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
      if (i > 1 && (edge.points[i - 2]!.x === a.x) !== (a.x === b.x)) bends++;
    }
  }
  const labels = inspectEdgeLabels(g);
  return {
    crossings: rawHits(g.edges).length, bends, length: Math.round(length),
    nodeLabels: inspectNodeLabelRoutes(g).length, nodeHits: labels.nodeHits,
    edgeHits: labels.edgeHits, labelHits: labels.labelHits, stolen: labels.stolen,
    ambiguous: labels.ambiguous,
  };
}
