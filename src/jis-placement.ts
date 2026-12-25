import type { NormGraph, Placement } from './types.ts';

// Keep the main decision path moving forward and place a short terminating
// branch level with its decision. Move both cells of the terminal run.
export function alignJisBranchEnds(g: NormGraph, p: Placement): Placement | undefined {
  const byId = new Map(g.nodes.map(n => [n.id, n]));
  const rank = new Map(g.lanes.map((lane, i) => [lane.id, i]));
  const col = new Map(p.col);
  const reserved = new Map(p.reserved);
  let changed = false;
  for (const a of g.nodes) {
    if (a.kind !== 'xor') continue;
    const outgoing = g.edges.filter(e => e.from === a.id);
    if (outgoing.length !== 2 || outgoing.some(e => e.kind !== 'seq' || e.isReturn)) continue;
    const side = outgoing.find(e => byId.get(e.to)?.lane !== a.lane);
    if (!side || !outgoing.some(e => byId.get(e.to)?.lane === a.lane)) continue;
    const b = byId.get(side.to)!;
    if (b.kind !== 'task' || Math.abs(rank.get(a.lane)! - rank.get(b.lane)!) !== 1) continue;
    const following = g.edges.find(e => e.from === b.id && e.kind === 'seq' && !e.isReturn);
    const end = following && byId.get(following.to);
    if (!end || end.kind !== 'end' || b.lane !== end.lane ||
        g.edges.some(e => e !== side && e !== following &&
          (e.from === b.id || e.to === b.id || e.from === end.id || e.to === end.id))) continue;
    const start = col.get(a.id)!, row = p.row.get(b.id)!;
    if (col.get(b.id) !== start + 1 || col.get(end.id) !== start + 2 || p.row.get(end.id) !== row) continue;
    const tracks = reserved.get(b.lane)!;
    const run = tracks.find(t => t.row === row && t.c0 === start + 1 && t.c1 === start + 2);
    if (!run || tracks.some(t => t.c0 <= start && t.c1 >= start)) continue;
    col.set(b.id, start);
    col.set(end.id, start + 1);
    reserved.set(b.lane, tracks.map(t => t === run ? { row, c0: start, c1: start + 1 } : t));
    changed = true;
  }
  if (!changed) return;
  return { ...p, col, reserved, maxCol: Math.max(...col.values()) };
}
