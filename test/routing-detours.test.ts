import { describe, expect, it } from 'vitest';
import { compile } from '../src/compile.ts';
import { inspectNodeLabelRoutes } from '../src/node-labels.ts';
import { rawHits } from '../src/route-intersections.ts';

describe.each(['horizontal', 'vertical'] as const)('short orthogonal routes (%s)', orientation => {
  it('uses one turn per unobstructed handoff without changing lane order', () => {
    const { geometry: g } = compile(`lane Desk
start begin
task a[Review]
lane Sales
task b[Confirm]
lane Billing
task c[Invoice]
end done
begin -> a
a -> b
b -> c
c -> done`, { orientation, strict: true });
    expect(g.lanes.map(l => l.label)).toEqual(['Desk', 'Sales', 'Billing']);
    for (const from of ['a', 'b']) {
      const { points } = g.edges.find(e => e.from === from)!;
      expect(points).toHaveLength(3);
      for (const coord of ['x', 'y'] as const) {
        expect([points[0]![coord], points[2]![coord]]).toContain(points[1]![coord]);
      }
    }
    expect(rawHits(g.edges)).toEqual([]);
  });

  it('keeps a bypass close to the skipped tasks even when a later task is larger', () => {
    const { geometry: g } = compile(`lane Desk
start begin
xor decision[Ready?]
task fix[Prepare evidence]
task check[Confirm]
xor join
task sign[Put the finalized copy into the repository]
end done
begin -> decision
decision => fix: no
fix -> check
check -> join
decision -> join: yes
join -> sign
sign -> done`, { orientation, strict: true });
    const bypass = g.edges.find(e => e.from === 'decision' && e.to === 'join')!;
    const task = g.nodes.find(n => n.id === 'fix')!;
    const gap = orientation === 'horizontal'
      ? bypass.points[1]!.y - task.y - task.h
      : bypass.points[1]!.x - task.x - task.w;
    expect(gap).toBeGreaterThanOrEqual(16);
    expect(gap).toBeLessThanOrEqual(24);
    expect(inspectNodeLabelRoutes(g)).toEqual([]);
  });
});

it('keeps a JIS document input separate from the sequence entering its reader', () => {
  const { geometry: g } = compile(`lane Intake
start received[Received]
doc order[Request]
task enter[Enter order]
store db[System]
end done[Saved]
received -> enter
received -.-> order
order -.-> enter
enter -.-> db
enter -> done`, { style: 'jis', strict: true });
  const input = g.edges.find(e => e.from === 'order')!;
  const incoming = g.edges.find(e => e.from === 'received' && e.to === 'enter')!;
  expect(input.kind).toBe('assoc');
  expect(input.points).toHaveLength(2);
  expect(input.points.at(-1)).not.toEqual(incoming.points.at(-1));
});
