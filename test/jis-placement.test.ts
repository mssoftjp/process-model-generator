import { describe, expect, it } from 'vitest';
import { compile } from '../src/compile.ts';
import { rawHits } from '../src/route-intersections.ts';

const order = `flow order[Order]
lane customer[Customer]
start request[Place order]
lane sales[Sales]
task enter[Enter order]
task send[Request shipping]
lane shipping[Shipping]
xor ready[In stock?]
task buy[Restock]
task sendGoods[Release goods]
end done[Done]
request -> enter
enter -> send
send -> ready
ready -> buy: No
ready -> sendGoods: Yes
buy -> sendGoods
sendGoods -> done`;

const jis = { style: 'jis', strict: true } as const;

describe('JIS handoffs', () => {
  it('aligns adjacent handoffs and keeps the decision, merger and both outcomes', () => {
    const before = compile(order, { ...jis, optimizePlacement: false });
    const after = compile(order, jis);
    expect(after.normalized).toEqual(before.normalized);
    expect(after.geometry.height).toBeLessThan(before.geometry.height);
    expect(after.geometry.width).toBeLessThanOrEqual(before.geometry.width);
    expect(rawHits(after.geometry.edges)).toEqual([]);
    for (const id of ['request', 'send']) {
      const points = after.geometry.edges.find(e => e.from === id)!.points;
      expect(points).toHaveLength(2);
      expect(points[0]!.y).toBe(points[1]!.y);
      expect(points[0]!.x).toBeLessThan(points[1]!.x);
    }
    expect(compile(order, jis).svg).toEqual(after.svg);
  });

  it('places a short terminal branch beside the decision without moving the normal path', () => {
    const r = compile(`lane sales[Sales]
task alert[Send notice]
end missing[Missing]
lane warehouse[Warehouse]
start s[Received]
task check[Check]
xor stock[In stock?]
task pick[Pick]
end shipped[Shipped]
s -> check
check -> stock
stock -> alert: No
alert -> missing
stock => pick: Yes
pick -> shipped`, jis);
    const branch = r.geometry.edges.find(e => e.to === 'alert')!;
    const normal = r.geometry.edges.find(e => e.to === 'pick')!;
    expect(branch.points).toHaveLength(2);
    expect(branch.points[0]!.y).toBe(branch.points[1]!.y);
    expect(branch.points[1]!.x).toBeLessThan(branch.points[0]!.x);
    expect(normal.points[0]!.x).toBe(normal.points.at(-1)!.x);
    expect(normal.points.at(-1)!.y).toBeGreaterThan(normal.points[0]!.y);
    expect(branch.label).toBe('No');
    expect(normal.label).toBe('Yes');
    expect(rawHits(r.geometry.edges)).toEqual([]);
  });

  it('aligns horizontal handoffs without changing the default vertical view', () => {
    const options = { ...jis, orientation: 'horizontal' } as const;
    const old = compile(order, { ...options, optimizePlacement: false });
    const r = compile(order, options);
    expect(r.normalized).toEqual(old.normalized);
    expect(r.geometry.width).toBeLessThan(old.geometry.width);
    expect(r.geometry.height).toBeLessThanOrEqual(old.geometry.height);
    for (const id of ['request', 'send']) {
      const points = r.geometry.edges.find(e => e.from === id)!.points;
      expect(points).toHaveLength(2);
      expect(points[0]!.x).toEqual(points[1]!.x);
      expect(points[0]!.y).toBeLessThan(points[1]!.y);
    }
    expect(rawHits(r.geometry.edges)).toEqual([]);
    expect(compile(order, jis).svg).toEqual(compile(order, { ...jis, orientation: 'vertical' }).svg);
  });

  it('leaves BPMN and non-adjacent role transfers staggered', () => {
    for (const orientation of ['vertical', 'horizontal'] as const) {
      const bpmn = compile(order, { orientation, strict: true });
      expect(bpmn.geometry.edges.find(e => e.from === 'request')!.points.length).toBeGreaterThan(2);
      const r = compile(order.replace('lane sales', 'lane intervening[Intervening]\nlane sales'), { ...jis, orientation });
      expect(r.geometry.edges.find(e => e.from === 'request')!.points.length).toBeGreaterThan(2);
    }
  });

  it('keeps a labeled handoff on separate levels', () => {
    const r = compile(order.replace('request -> enter', 'request -> enter: On receipt'), jis);
    expect(r.geometry.edges.find(e => e.from === 'request')!.points.length).toBeGreaterThan(2);
  });
});
