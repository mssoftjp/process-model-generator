import { nodeObstacles, segmentLabelHit } from '../node-labels.ts';
import { EDGE_FONT_SIZE, measureText } from '../metrics.ts';
import type { EdgeGeom, Geometry, NodeGeom, Pt } from '../types.ts';

// A straight message on the shared time coordinate can replace two stubs
// and an excursion across the gap. All candidates are checked in context
// alongside the connected-route candidates before the compiler adopts one.
export function* messageShortcuts(g: Geometry): Generator<Geometry> {
  if (g.pools.length < 2) return;
  const vertical = g.orientation === 'vertical';
  const time = vertical ? 'y' : 'x', across = vertical ? 'x' : 'y';
  const at = (n: NodeGeom) => vertical ? n.cy : n.cx;
  const position = (n: NodeGeom) => vertical ? n.cx : n.cy;
  const size = (n: NodeGeom) => vertical ? n.w : n.h;
  const point = (t: number, a: number): Pt => vertical ? { x: a, y: t } : { x: t, y: a };
  const pool = (n: NodeGeom) => g.pools.findIndex(p =>
    position(n) > p[across] && position(n) < p[across] + (vertical ? p.w : p.h));
  const nodes = new Map(g.nodes.map(n => [n.id, n]));
  const messages = g.edges.filter(e => e.kind === 'msg');
  for (const e of messages) {
    if (e.fromPool || e.points.length <= 2) continue;
    const a = nodes.get(e.from);
    const b = e.toPool ? undefined : nodes.get(e.to);
    if (!a || a.kind !== 'task' || (!e.toPool && (!b || at(b) !== at(a)))) continue;
    const i = pool(a), j = b ? pool(b) : g.pools.findIndex(p => p.id === e.toPool);
    if (i < 0 || j < 0 || Math.abs(i - j) !== 1) continue;
    const sign = Math.sign(j - i);
    // A message between aligned tasks can pass an intervening event
    // beside its caption. Keep the reverse direction on its own port.
    if (b?.kind === 'task') {
      if (e.points.length < 4 || a.attachedTo || b.attachedTo) continue;
      const limit = Math.min(vertical ? a.h : a.w, vertical ? b.h : b.w) / 2 - 10;
      const obstacles = g.nodes.filter(n => n !== a && n !== b).flatMap(nodeObstacles);
      for (const offset of new Set([0, -limit, limit])) {
        const t = at(a) + offset;
        const p = point(t, position(a) + sign * size(a) / 2);
        const q = point(t, position(b) - sign * size(b) / 2);
        const lo = Math.min(p[across], q[across]), hi = Math.max(p[across], q[across]);
        if (g.edges.some(other => other !== e && other.points.some(v =>
          Math.abs(v[time] - t) < 12 && v[across] > lo - 10 && v[across] < hi + 10))) continue;
        if (obstacles.some(box => segmentLabelHit(p, q,
          { x: box.x - 4, y: box.y - 4, w: box.w + 8, h: box.h + 8 }))) continue;
        const w = measureText(e.label ?? '', EDGE_FONT_SIZE);
        const caption = vertical
          ? { x: p.x + (sign > 0 ? 12 : -12 - w), y: t + (offset < 0 ? -24 : 8) }
          : { x: t + (offset < 0 ? -24 - w : 8), y: p.y + (sign > 0 ? 12 : -27) };
        yield { ...g, edges: g.edges.map(edge => edge === e
          ? { ...edge, points: [p, q], hops: undefined, labelPos: e.label ? caption : undefined }
          : { ...edge, hops: undefined }) };
      }
      continue;
    }
    if (b && b.kind !== 'start') continue;
    const start = point(at(a), position(a) + sign * size(a) / 2);
    const end = point(at(a), b ? position(b) - sign * size(b) / 2 : e.points.at(-1)![across]);
    const changes = new Map<EdgeGeom, Pt[]>([[e, [start, end]]]);

    // A solicited reply may already use the center of the requesting task.
    // Shift its last leg toward its sender, retaining the original gap track.
    const reply = messages.find(other => !other.toPool && other.to === e.from &&
      other.points.at(-1)![time] === at(a) && other.points.at(-1)![across] === start[across]);
    if (reply) {
      const p = reply.points;
      if (p.length !== 4 || p[2]![time] !== at(a) || p[1]![across] !== p[2]![across] ||
          Math.abs(p[1]![time] - at(a)) < 32 || (vertical ? a.h : a.w) < 48) continue;
      const t = at(a) + Math.sign(p[1]![time] - at(a)) * 16;
      changes.set(reply, [p[0]!, p[1]!, point(t, p[2]![across]), point(t, start[across])]);
    }
    // An unrelated bend on the new segment would look like a junction.
    // Interior-crossing counts alone cannot detect those contacts.
    const lo = Math.min(start[across], end[across]) - 8;
    const hi = Math.max(start[across], end[across]) + 8;
    if (g.edges.some(other => !changes.has(other) && other.points.some(p =>
      Math.abs(p[time] - start[time]) < 8 && p[across] > lo && p[across] < hi))) continue;

    // Keep a displaced request caption near the new sender port, on the
    // outside of the pair. The label solver will move it if that slot is busy.
    const right = !reply || reply.points[1]![time] < at(a);
    const width = measureText(e.label ?? '', EDGE_FONT_SIZE);
    const caption = vertical
      ? { x: start.x + (sign > 0 ? 14 : -22 - width), y: start.y + (right ? 8 : -8 - EDGE_FONT_SIZE - 4) }
      : { x: start.x + (right ? 8 : -24 - width), y: start.y + (sign > 0 ? 12 : -16 - EDGE_FONT_SIZE) };
    yield { ...g, edges: g.edges.map(edge => ({
      ...edge, points: changes.get(edge) ?? edge.points, hops: undefined,
      labelPos: edge === e && edge.label ? caption : edge.labelPos,
    })) };
  }
}
