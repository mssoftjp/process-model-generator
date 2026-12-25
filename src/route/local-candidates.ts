import type { EdgeGeom, Geometry, NodeGeom, Pt } from '../types.ts';
import { nodeObstacles, segmentLabelHit } from '../node-labels.ts';
import { rawHits } from '../route-intersections.ts';
import { simplifyPoints } from '../wire.ts';

const direction = (a: Pt, b: Pt): string => `${Math.sign(b.x - a.x)},${Math.sign(b.y - a.y)}`;

export function sameEntry(a: EdgeGeom, b: EdgeGeom): boolean {
  const p = a.points.at(-1)!, q = b.points.at(-1)!;
  return p.x === q.x && p.y === q.y &&
    direction(a.points.at(-2)!, p) === direction(b.points.at(-2)!, q);
}

// The crossing counter deliberately ignores segment ends. Never turn a
// crossing into a false junction, or crowd another port with the shortcut.
function clearTurns(path: Pt[], edge: EdgeGeom, g: Geometry): boolean {
  const near = (p: Pt, line: Pt[]) => line.some((a, i) => {
    const b = line[i + 1];
    return b && p.x > Math.min(a.x, b.x) - 8 && p.x < Math.max(a.x, b.x) + 8 &&
      p.y > Math.min(a.y, b.y) - 8 && p.y < Math.max(a.y, b.y) + 8;
  });
  return !g.edges.some(other => other !== edge &&
    (other.points.some(p => near(p, path)) || path.some(p => near(p, other.points))));
}

// Try both orders of a handoff. Facing cardinal ports also lie on the
// boundaries of diamonds and events. Do not move attached event ports.
function* elbows(a: NodeGeom, b: NodeGeom): Generator<Pt[]> {
  if (a.lane === b.lane || a.attachedTo || b.attachedTo) return;
  const dx = b.cx - a.cx, dy = b.cy - a.cy;
  if (Math.abs(dx) < (a.w + b.w) / 2 + 16 || Math.abs(dy) < (a.h + b.h) / 2 + 16) return;
  yield [{ x: a.cx + Math.sign(dx) * a.w / 2, y: a.cy }, { x: b.cx, y: a.cy },
    { x: b.cx, y: b.cy - Math.sign(dy) * b.h / 2 }];
  yield [{ x: a.cx, y: a.cy + Math.sign(dy) * a.h / 2 }, { x: a.cx, y: b.cy },
    { x: b.cx - Math.sign(dx) * b.w / 2, y: b.cy }];
}

// A late rejection can cut across several earlier approvals. Try the
// outside edge of the receiving lane, never a lane beyond the recipient.
function outsideReturn(a: NodeGeom, b: NodeGeom, e: EdgeGeom, g: Geometry): Pt[] | undefined {
  if (!e.isReturn || e.points.length !== 4 || a.lane === b.lane ||
      a.kind !== 'xor' || b.kind !== 'xor' || b.label) return;
  const lane = g.lanes.find(l => l.id === b.lane);
  if (!lane) return;
  const vertical = g.orientation === 'vertical';
  const side = Math.sign(vertical ? b.cx - a.cx : b.cy - a.cy);
  const port = (n: NodeGeom) => vertical
    ? { x: n.cx + side * n.w / 2, y: n.cy }
    : { x: n.cx, y: n.cy + side * n.h / 2 };
  const start = port(a), end = port(b);
  const rail = (vertical ? lane.x + (side > 0 ? lane.w : 0) : lane.y + (side > 0 ? lane.h : 0)) - side * 12;
  if ((rail - (vertical ? end.x : end.y)) * side < 20) return;
  const turn = (p: Pt) => vertical ? { ...p, x: rail } : { ...p, y: rail };
  const path = [start, turn(start), turn(end), end];
  if (!clearTurns(path, e, g)) return;
  const peers = g.edges.filter(other => other !== e);
  const crossings = (edge: EdgeGeom) => peers.reduce((sum, peer) => sum + rawHits([edge, peer]).length, 0);
  if (crossings({ ...e, points: path }) < crossings(e)) return path;
}

// Pull a U-shaped bypass towards its endpoints without changing the side
// of the bypass or crossing a body / caption that it already skirts.
function tighten(points: Pt[], g: Geometry): Pt[] | undefined {
  if (points.length !== 4) return;
  const a = points[0]!, b = points[1]!, c = points[2]!, d = points[3]!;
  const h = b.y === c.y;
  const axis = h ? 'y' : 'x', span = h ? 'x' : 'y';
  const side = Math.sign(b[axis] - a[axis]);
  if (!side || side !== Math.sign(c[axis] - d[axis])) return;
  let extent = Math.max(side * a[axis], side * d[axis]) + 24;
  if (extent + 8 >= side * b[axis]) return;
  for (const n of g.nodes) for (const box of nodeObstacles(n)) {
    if (box[span] > Math.max(a[span], d[span]) + 10 ||
        box[span] + (h ? box.w : box.h) < Math.min(a[span], d[span]) - 10) continue;
    const far = side * box[axis] + (side > 0 ? (h ? box.h : box.w) : 0);
    if (far <= side * b[axis]) extent = Math.max(extent, far + 20);
  }
  if (extent + 8 >= side * b[axis]) return;
  return [a, { ...b, [axis]: side * extent }, { ...c, [axis]: side * extent }, d];
}

// Slide just the vertical leg of a right-going handoff. The two horizontal
// legs trade length, so this cannot add a bend or lengthen the route.
function slideHandoff(e: EdgeGeom, g: Geometry, count: number): Pt[] | undefined {
  const boxes = g.nodes.flatMap(nodeObstacles);
  const peers = g.edges.filter(other => other !== e);
  let best: Pt[] | undefined;
  for (let i = 1; i + 2 < e.points.length; i++) {
    const a = e.points[i - 1]!, b = e.points[i]!, c = e.points[i + 1]!, d = e.points[i + 2]!;
    if (a.y !== b.y || b.x !== c.x || c.y !== d.y || a.x >= b.x || c.x >= d.x) continue;
    const top = Math.min(b.y, c.y) - 8, bottom = Math.max(b.y, c.y) + 8;
    const stops = boxes.filter(o => o.y < bottom && o.y + o.h > top)
      .map(o => ({ left: o.x, right: o.x + o.w }));
    for (const other of peers) for (let j = 1; j < other.points.length; j++) {
      const p = other.points[j - 1]!, q = other.points[j]!;
      if (p.x === q.x && Math.min(p.y, q.y) < bottom && Math.max(p.y, q.y) > top) {
        stops.push({ left: p.x, right: p.x });
      }
    }
    stops.push({ left: d.x, right: d.x });
    let start = a.x;
    for (const stop of stops.sort((u, v) => u.left - v.left)) {
      if (start >= d.x || !count) break;
      const gap = stop.left - start;
      const x = start + gap / 2;
      start = Math.max(start, stop.right);
      if (gap < 32 || x === b.x) continue;
      const p = { x, y: b.y }, q = { x, y: c.y };
      // Only the extension of a horizontal leg can run into a new obstacle.
      const u = x > b.x ? b : c, v = x > b.x ? p : q;
      if (boxes.some(o => segmentLabelHit(u, v,
        { x: o.x - 8, y: o.y - 8, w: o.w + 16, h: o.h + 16 }))) continue;
      const points = e.points.slice();
      points[i] = p;
      points[i + 1] = q;
      if (!clearTurns(points, e, g)) continue;
      const trial = { ...e, points };
      const hits = peers.reduce((n, other) => n + rawHits([trial, other]).length, 0);
      if (hits < count) { count = hits; best = points; }
    }
  }
  return best;
}

/** Fixed-node candidates. The caller must validate the entire diagram before adopting. */
export function* localSequenceCandidates(g: Geometry): Generator<Geometry> {
  const replace = (changes: Map<string, Pt[]>): Geometry => ({
    ...g, edges: g.edges.map(e => ({ ...e, points: changes.get(e.id) ?? e.points, hops: undefined })),
  });
  const sequences = g.edges.filter(e => e.kind === 'seq');
  const nodes = new Map(g.nodes.map(n => [n.id, n]));
  const horizontal = g.orientation === 'horizontal';
  const hits = horizontal ? rawHits(g.edges) : [];
  for (const e of sequences) {
    // A one-turn approach can still hide a return arrow on the same
    // gateway port. Try the other elbow for the initial visit.
    if (e.points.length < 4 && !(e.points.length === 3 && !e.isReturn &&
        sequences.some(r => r !== e && (r.isReturn || horizontal && nodes.get(e.to)?.kind === 'xor') &&
          r.to === e.to && sameEntry(e, r)))) continue;
    const a = nodes.get(e.from), b = nodes.get(e.to);
    if (!a || !b) continue;
    const crossed = hits.filter(h => h.a === e.id || h.b === e.id).length;
    if (crossed && !e.isReturn && a.lane !== b.lane && !a.attachedTo && !b.attachedTo) {
      const moved = slideHandoff(e, g, crossed);
      if (moved) yield replace(new Map([[e.id, moved]]));
    }
    const outside = outsideReturn(a, b, e, g);
    if (outside) yield replace(new Map([[e.id, outside]]));
    // A bypass may cross a handoff to a neighboring lane and share its
    // return arrow. Try the opposite side of the same decision and join.
    const splitBypass = crossed && a.kind === 'xor' && b.kind === 'xor' && !b.label &&
      e.points[0]!.x === a.cx && e.points.at(-1)!.x === b.cx;
    if ((e.isReturn || splitBypass) && a.lane === b.lane && e.points.length === 4 && !a.attachedTo && !b.attachedTo) {
      const lane = g.lanes.find(l => l.id === a.lane);
      const vertical = g.orientation === 'vertical';
      const axis = vertical ? 'x' : 'y';
      const center = vertical ? a.cx : a.cy;
      const ends = [e.points[0]!, e.points[3]!];
      if (lane && e.points[1]![axis] === e.points[2]![axis] && center === (vertical ? b.cx : b.cy) &&
          (ends[0]![axis] - center) * (ends[1]![axis] - center) > 0) {
        const path = e.points.map(p => ({ ...p, [axis]: 2 * center - p[axis] }));
        const limit = lane[axis] + (vertical ? lane.w : lane.h);
        const track = Math.max(lane[axis] + 12, Math.min(limit - 12, path[1]![axis]));
        path[1]![axis] = path[2]![axis] = track;
        if (Math.abs(track - center) >= Math.max(...ends.map(p => Math.abs(p[axis] - center))) + 12 &&
            clearTurns(path, e, g)) yield replace(new Map([[e.id, path]]));
      }
    }
    const bypass = tighten(e.points, g);
    if (bypass && clearTurns(bypass, e, g)) yield replace(new Map([[e.id, bypass]]));
    for (const path of elbows(a, b)) {
      if (!clearTurns(path, e, g)) continue;
      if (g.nodes.some(n => n !== a && n !== b && nodeObstacles(n).some(box => {
        const padded = { x: box.x - 8, y: box.y - 8, w: box.w + 16, h: box.h + 16 };
        return segmentLabelHit(path[0]!, path[1]!, padded) || segmentLabelHit(path[1]!, path[2]!, padded);
      }))) continue;
      yield replace(new Map([[e.id, path]]));
    }
  }
  // Exchange occupied ports, retaining each route's upstream corridor. Only parallel
  // terminal approaches on the same face qualify; no new boundary points are invented.
  for (let i = 0; i < sequences.length; i++) {
    const a = sequences[i]!;
    for (const b of sequences.slice(i + 1)) {
      if (a.to !== b.to || a.points.length < 3 || b.points.length < 3) continue;
      const ap = a.points.at(-1)!, bp = b.points.at(-1)!;
      const aq = a.points.at(-2)!, bq = b.points.at(-2)!;
      if (direction(aq, ap) !== direction(bq, bp)) continue;
      const horizontal = aq.y === ap.y;
      if (horizontal ? ap.x !== bp.x : ap.y !== bp.y) continue;
      const tail = (e: EdgeGeom, port: Pt): Pt[] => {
        const p = e.points.slice(0, -2);
        const q = e.points.at(-2)!;
        return [...p, horizontal ? { x: q.x, y: port.y } : { x: port.x, y: q.y }, { ...port }];
      };
      yield replace(new Map([[a.id, tail(a, bp)], [b.id, tail(b, ap)]]));
    }
  }
  // Generate short orthogonal paths using existing corridor coordinates, preserving
  // the direction of both port stems. Geometry and business flags remain unchanged.
  for (const e of sequences) {
    const p = e.points;
    if (p.length < 5) continue;
    const a = p[0]!, b = p.at(-1)!;
    const paths: Pt[][] = [];
    for (const x of new Set(p.map(q => q.x))) paths.push([a, { x, y: a.y }, { x, y: b.y }, b]);
    for (const y of new Set(p.map(q => q.y))) paths.push([a, { x: a.x, y }, { x: b.x, y }, b]);
    for (const path of paths) {
      const q = simplifyPoints(path);
      if (q.length < 2 || q.length >= p.length ||
          direction(q[0]!, q[1]!) !== direction(p[0]!, p[1]!) ||
          direction(q.at(-2)!, q.at(-1)!) !== direction(p.at(-2)!, p.at(-1)!)) continue;
      yield replace(new Map([[e.id, q]]));
    }
  }
}
