import { describe, expect, it } from 'vitest';
import { compile } from '../src/compile.ts';
import { rawHits } from '../src/route-intersections.ts';
import { sharedPair } from '../src/oarsp.ts';
import { inspectNodeLabelRoutes } from '../src/node-labels.ts';

const revision = `lane intake[Intake]
start startHere[Request received]
doc paper[Request]
task assign[Assign reviewer]
task revise[Revise]
xor fixed[Fixed?]
end expired[Expired]
lane reviewer[Reviewer]
task check[Check]
xor valid[Valid?]
lane billing[Billing]
task bill[Bill]
end done[Done]
startHere -> assign
startHere -.-> paper
assign -> check
check -> valid
valid -> bill: Yes
valid -> revise: No
revise -> fixed
fixed ->> check: Yes
fixed -> expired: No
bill -> done`;

const fulfillment = `lane vendor[Vendor]
start s[Requested]
and split
task pack[Pack]
and sync[]
task send[Send]
end done[Done]
lane office[Office]
task choose[Choose]
xor method[Express?]
task book[Book]
task stamp[Stamp]
xor merge[]
s -> split
split -> pack
split -> choose
choose -> method
method -> book: Yes
method -> stamp: No
book -> merge
stamp -> merge
merge -> sync
pack -> sync
sync -> send
send -> done`;

describe.each(['horizontal', 'vertical'] as const)('legible joins (%s)', orientation => {
  const opts = { orientation, strict: true };
  it('keeps the initial and return arrows independent at the same join', () => {
    const { geometry: g } = compile(revision, opts);
    const first = g.edges.find(e => e.from === 'assign')!;
    const back = g.edges.find(e => e.isReturn)!;
    expect(back.to).toBe(first.to);
    expect(first.points.at(-1)).not.toEqual(back.points.at(-1));
    expect(sharedPair(first, back)).toBe(0);
    expect(rawHits(g.edges)).toEqual([]);
    expect(inspectNodeLabelRoutes(g)).toEqual([]);
  });

  it('leaves a straight line to the start document opposite the caption', () => {
    const { geometry: g } = compile(revision, opts);
    expect(g.nodes.find(n => n.id === 'startHere')!.labelSide).toBe(orientation === 'vertical' ? 'left' : 'top');
    expect(g.edges.find(e => e.to === 'paper')!.points).toHaveLength(2);
  });

  it('aligns adjacent joins without delaying the parallel task', () => {
    const base = compile(fulfillment, { ...opts, optimizePlacement: false });
    const current = compile(fulfillment, opts);
    const axis = orientation === 'vertical' ? 'cy' : 'cx';
    const pos = (r: typeof base, id: string) => r.geometry.nodes.find(n => n.id === id)![axis];
    expect(current.normalized).toEqual(base.normalized);
    expect(pos(current, 'pack')).toBe(pos(base, 'pack'));
    expect(pos(current, 'sync')).toBeLessThan(pos(base, 'sync'));
    expect(pos(current, 'sync')).toBe(pos(current, 'merge'));
    expect(current.geometry.edges.find(e => e.from === 'merge')!.points).toHaveLength(2);
    expect(rawHits(current.geometry.edges)).toEqual([]);
  });

  it('does not collapse labeled transfers', () => {
    const { geometry } = compile(fulfillment.replace('merge -> sync', 'merge -> sync: Ready'), opts);
    expect(geometry.edges.find(e => e.from === 'merge')!.points.length).toBeGreaterThan(2);
  });
});

it('keeps the correction branch clear of the onward handoff and rejoins optional approval', () => {
  const source = `lane author[Author]
start begin[Start]
task send[Send]
task repeat[Resubmit]
lane reviewer[Reviewer]
task check[Check]
xor failed[Issue?]
task back[Send back]
lane office[Office]
task audit[Audit]
xor high[High?]
task pay[Pay]
end done[Paid]
lane lead[Lead]
task sign[Approve]
begin -> send
send -> check
check -> failed
failed -> back: Yes
back -> repeat
repeat ->> check
failed => audit: No
audit -> high
high -> sign: Yes
high -> pay: No
sign -> pay
pay -> done`;
  const { geometry: g } = compile(source, { strict: true, style: 'jis' });
  expect(rawHits(g.edges)).toEqual([]);
  const entry = g.edges.find(e => e.from === 'send')!;
  const retry = g.edges.find(e => e.from === 'repeat')!;
  expect(sharedPair(entry, retry)).toBe(0);
  expect(g.edges.find(e => e.from === 'sign')!.points).toHaveLength(2);
  expect(g.edges.find(e => e.to === 'back')!.points).toHaveLength(2);
});

it.each(['horizontal', 'vertical'] as const)('routes late rejections inside the recipient lane (%s)', orientation => {
  const vertical = orientation === 'vertical';
  const source = `lane desk[Desk]
start begin[Start]
task apply[Apply]
lane lead[Lead]
xor first[Accept?]
xor size[Large?]
lane office[Office]
xor final[Release?]
end done[Done]
lane audit[Audit]
xor second[Accept?]
xor risk[Escalate?]
lane board[Board]
xor third[Accept?]
begin -> apply
apply -> first
first -> size: Yes
first ->> apply: Return
size -> final: No
size -> second: Yes
second -> risk: Yes
second ->> apply: Return
risk -> final: No
risk -> third: Yes
third -> final: Yes
third ->> apply: Return
final -> done: Yes
final ->> apply: Return`;
  const opts = { style: 'jis', strict: true, orientation } as const;
  const result = compile(source, opts);
  const g = result.geometry;
  const returns = g.edges.filter(e => e.isReturn);
  expect(returns).toHaveLength(4);
  expect(new Set(returns.map(e => e.to)).size).toBe(1);
  expect(rawHits(g.edges)).toEqual([]);
  const join = g.nodes.find(n => n.id === returns[0]!.to)!;
  for (const edge of returns) {
    const tip = edge.points.at(-1)!;
    expect(Math.hypot(tip.x - join.cx, tip.y - join.cy)).toBeCloseTo(join.w / 2);
    expect(Math.abs(vertical ? tip.y - join.cy : tip.x - join.cx)).toBeLessThanOrEqual(0.6 * join.h / 2);
  }
  const last = returns.find(e => e.from === 'final')!;
  const desk = g.lanes[0]!;
  const rail = vertical ? last.points[1]!.x : last.points[1]!.y;
  expect(rail).toBeGreaterThan(vertical ? desk.x : desk.y);
  expect(rail).toBeLessThan(vertical ? desk.x + desk.w : desk.y + desk.h);
  if (!vertical) {
    expect(rail).toBeLessThanOrEqual(join.y - 20);
    const retry = returns.find(e => e.from === 'second')!;
    expect(Math.abs(retry.labelPos!.y - retry.points[0]!.y)).toBeLessThan(32);
  }
  expect(g.edges.find(e => e.to === 'third')!.points).toHaveLength(2);
  expect(compile(source, opts).svg).toBe(result.svg);
});
