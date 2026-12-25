import { describe, expect, it } from 'vitest';
import { compile } from '../src/compile.ts';
import { rawHits } from '../src/route-intersections.ts';
import { externalNodeLabel, inspectNodeLabelRoutes } from '../src/node-labels.ts';
import { inspectEdgeLabels, edgeLabelBox } from '../src/edge-labels.ts';

const request = `flow review[Review]
pool customer[Customer]
pool office[Office]
lane desk[Desk]
start(message) arrival[Received]
task request[Request evaluation and receive preliminary result]
task(send) reply[Notify requester]
end done[Completed]
arrival -> request
request -> reply
reply -> done
pool support[Support]
lane analyst[Analyst]
start(message) incoming[Request received]
task calculate[Calculate]
task(send) report[Report initial result]
end finished[Finished]
incoming -> calculate
calculate -> report
report -> finished
customer ~> arrival: Review
request ~> incoming: Evaluation request
report ~> request: Initial result
reply ~> customer: Outcome`;

describe.each(['horizontal', 'vertical'] as const)('adjacent pool shortcuts (%s)', orientation => {
  it('separates a direct request from its returning message and keeps the black box exit clear', () => {
    const { geometry } = compile(request, { orientation, strict: true });
    const messages = geometry.edges.filter(e => e.kind === 'msg');
    const outgoing = messages.find(e => e.from === 'request')!;
    const incoming = messages.find(e => e.to === 'request')!;
    const reply = messages.find(e => e.from === 'reply')!;
    expect(outgoing.points).toHaveLength(2);
    expect(incoming.points).toHaveLength(4);
    expect(reply.points).toHaveLength(2);
    const axis = orientation === 'horizontal' ? 'x' : 'y';
    expect(incoming.points.at(-1)![axis] - outgoing.points[0]![axis]).toBeGreaterThanOrEqual(12);
    expect(rawHits(geometry.edges)).toEqual([]);
    expect(inspectEdgeLabels(geometry).details).toEqual([]);
  });
});

it('puts communicating tracks on facing sides without moving participants', () => {
  const source = `pool buyer[Buyer]
pool office[Office]
lane a[Desk]
start(message) order[Order received]
task ask[Request estimate]
xor known[Ready?]
task(send) delay[Report delay]
catch(message) price[Estimate received]
task(send) respond[Confirm price]
end done[Confirmed]
order -> ask
ask -> known
known -> respond: Yes
known -> delay: No
delay -> price
price -> respond
respond -> done
pool supplier[Supplier]
lane b[Service]
start(message) query[Request received]
task check[Check availability]
task(send) result[Return status]
xor ready[Available?]
task calculate[Calculate estimate]
task(send) confirm[Send estimate]
end closed[Closed]
query -> check
check -> result
result -> ready
ready -> closed: Yes
ready -> calculate: No
calculate -> confirm
confirm -> closed
buyer ~> order: Order
ask ~> query: Estimate request
result ~> ask: Status
delay ~> buyer: Delay
confirm ~> price: Estimate
respond ~> buyer: Price`;
  const before = compile(source, { strict: true, optimizePlacement: false });
  const after = compile(source, { strict: true });
  expect(after.normalized).toEqual(before.normalized);
  expect(rawHits(after.geometry.edges).length).toBeLessThan(rawHits(before.geometry.edges).length);
  expect(inspectEdgeLabels(after.geometry).details).toEqual([]);
});

const meeting = `pool visitor[Visitor]
lane v[Visitor]
start s[Start]
task pause[Wait]
task attend[Go to meeting point]
end t[Joined]
s -> pause
pause -> attend
attend -> t
pool host[Host]
lane h[Host]
start open[Open]
xor resume[]
xor(event) wait[Which happens first?]
catch(message) arrival[Group arrives]
catch(timer) due[5 minutes]
task(send) page[Call visitor]
task admit[Admit visitor]
end done[Done]
open -> resume
resume -> wait
wait -> arrival
wait -> due
due -> page
page ->> resume
arrival -> admit
admit -> done
page ~> attend: Announcement
attend ~> arrival: Arrival`;

it('clears both the event and its caption on a direct announcement', () => {
  const r = compile(meeting, { strict: true });
  const g = r.geometry;
  const page = g.edges.find(e => e.kind === 'msg' && e.from === 'page')!;
  const arrival = g.nodes.find(n => n.id === 'arrival')!;
  const box = externalNodeLabel(arrival)!.box;
  expect(page.points).toHaveLength(2);
  expect(page.points[0]!.x).toBe(page.points[1]!.x);
  expect(Math.abs(page.points[0]!.x - (box.x + box.w / 2)) - box.w / 2).toBeGreaterThanOrEqual(10);
  expect(inspectNodeLabelRoutes(g)).toEqual([]);
  expect(inspectEdgeLabels(g).details).toEqual([]);
  expect(rawHits(g.edges)).toHaveLength(1);
  expect(page.hops).toHaveLength(1);
  expect(r.svg).toContain('data-message-bridge="true"');
  expect(r.svg).toContain('stroke-dasharray="7 4"');
});

it('retains the detour if a wide event caption blocks both sides', () => {
  const g = compile(meeting.replace('Group arrives', 'Visitor arrives at the venue'), { strict: true }).geometry;
  expect(g.edges.find(e => e.from === 'page' && e.kind === 'msg')!.points.length).toBeGreaterThan(2);
  expect(inspectNodeLabelRoutes(g)).toEqual([]);
});

it('reclaims an empty slot without changing message order or adding turns', () => {
  const base = compile(meeting, { strict: true, optimizePlacement: false });
  const current = compile(meeting, { strict: true });
  expect(current.normalized).toEqual(base.normalized);
  expect(current.geometry.width).toBeLessThan(base.geometry.width);
  for (const [index, e] of current.geometry.edges.entries()) {
    expect(e.points.length).toBeLessThanOrEqual(base.geometry.edges[index]!.points.length);
  }
});

it('keeps request and reply text away from participant borders', () => {
  const g = compile(request, { strict: true }).geometry;
  const borders = g.lanes.flatMap(l => [l.y, l.y + l.h]);
  for (const e of g.edges.filter(e => e.kind === 'msg')) {
    const box = edgeLabelBox(e)!;
    expect(borders.every(y => y <= box.y - 3 || y >= box.y + box.h + 3)).toBe(true);
  }
});
