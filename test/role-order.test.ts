import { describe, expect, it } from 'vitest';
import { compile, parse } from '../src/compile.ts';
import { laneOrderCandidate, laneMetrics } from '../src/lane-order.ts';
import { rawHits } from '../src/route-intersections.ts';

const path = `lane a[A]
start request[Received]
lane b[B]
end done[Done]
lane c[C]
approve[Approve]
lane d[D]
check[Check]
request -> check
check -> approve
approve -> done`;

describe('role order comparison', () => {
  it('escapes an adjacent-swap local minimum and preserves the declared order', () => {
    const ir = parse(path).ir;
    const proposed = laneOrderCandidate(ir)!;
    expect(proposed.lanes.map(l => l.id)).toEqual(['a', 'd', 'c', 'b']);
    const original = compile(path, { strict: true });
    expect(original.geometry.lanes.map(l => l.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(original.diagnostics.find(d => d.code === 'N-542')?.message).toContain('2 -> 0');
    expect(original.svg).toEqual(compile(path).svg);
  });

  it('keeps the same participants and black box positions with repeated local lane IDs', () => {
    const ir = parse('pool source[Source]\npool first[First]\n' + path + '\npool other[Other]\nlane a[A]\nstart local[Local]').ir;
    const before = ir.lanes.map(l => [l.pool, l.blackbox]);
    const candidate = laneOrderCandidate(ir)!;
    expect(candidate.lanes.map(l => [l.pool, l.blackbox])).toEqual(before);
    expect(candidate.lanes.at(-1)).toBe(ir.lanes.at(-1));
    expect(candidate.lanes[0]).toBe(ir.lanes[0]);
  });
});

const race = `lane clerk[Clerk]
start s[Start]
xor check[Eligible?]
task send[Send reminder]
xor(event) first[]
catch(message) objection[Objection]
catch(timer) timeout[Deadline]
catch(message) payment[Payment]
task review[Review]
task book[Book payment]
end a[Declined]
end b[Reviewed]
end c[Expired]
end d[Paid]
s -> check
check -> a: No
check -> send: Yes
send -> first
first -> objection
first -> timeout
first -> payment
objection -> review
review -> b
timeout -> c
payment -> book
book -> d`;

describe.each(['horizontal', 'vertical'] as const)('three-way event split (%s)', orientation => {
  it('preserves event triggers and separates their exit ports', () => {
    const before = compile(race, { orientation, strict: true, optimizePlacement: false });
    const after = compile(race, { orientation, strict: true });
    expect(after.normalized).toEqual(before.normalized);
    const exits = after.geometry.edges.filter(e => e.from === 'first');
    expect(new Set(exits.map(e => JSON.stringify(e.points[0]))).size).toBe(3);
    expect(rawHits(after.geometry.edges)).toEqual([]);
    expect(laneMetrics(after.geometry).bends).toBeLessThanOrEqual(laneMetrics(before.geometry).bends);
  });
});

it('minimizes intervening roles with a stable tie break on all four-lane graphs', () => {
  const ids = ['a', 'b', 'c', 'd'];
  const permutations = (x: string[]): string[][] => x.length === 0 ? [[]] :
    x.flatMap(id => permutations(x.filter(other => id !== other)).map(rest => [id, ...rest]));
  const orders = permutations(ids);
  const pairs = ids.flatMap((a, i) => ids.slice(i + 1).map(b => [a, b] as const));
  const declarations = ids.map(id => `lane ${id}\ntask step${id}[Work]`).join('\n');
  for (let mask = 0; mask < 64; mask++) {
    const edges = pairs.filter((_, i) => mask & (1 << i));
    const ir = parse([declarations, ...edges.map(([a, b]) => `step${a} -> step${b}`)].join('\n')).ir;
    const score = (order: string[]) => {
      const span = edges.reduce((sum, [a, b]) => sum + Math.abs(order.indexOf(a) - order.indexOf(b)), 0);
      const inversions = pairs.filter(([a, b]) => order.indexOf(a) > order.indexOf(b)).length;
      return span * 7 + inversions;
    };
    const best = orders.slice().sort((a, b) => score(a) - score(b))[0];
    expect(laneOrderCandidate(ir)?.lanes.map(l => l.id) ?? ids).toEqual(best);
  }
});
