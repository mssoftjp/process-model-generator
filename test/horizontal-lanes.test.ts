import { expect, it } from 'vitest';
import { compile } from '../src/compile.ts';
import { laneMetrics } from '../src/lane-order.ts';
import { rawHits } from '../src/route-intersections.ts';

const nested = `lane intake[Intake]
start s[Open]
xor mode[New?]
xor kind[Listed?]
a[Describe]
b[Price]
c[Allocate]
d[Select]
e[Add]
f[Allocate]
send[Submit]
lookup[Locate]
xor action[Keep?]
drop[Discard]
end stop[Closed]
edit[Edit]
resend[Resubmit]
lane lead[Lead]
xor approved[Ready?]
lane buyer[Buyer]
end done[Approved]
s -> mode
mode -> kind: Yes
mode -> lookup: No
kind -> a: No
a -> b
b -> c
c -> send
kind -> d: Yes
d -> e
e -> f
f -> send
send -> approved
lookup -> action
action -> drop: No
drop -> stop
action -> edit: Yes
edit -> resend
resend -> approved
approved ->> lookup: No
approved -> done: Yes`;

it.each(['jis', 'bpmn'] as const)('keeps nested choices together in the same horizontal lane (%s)', style => {
  const opts = { orientation: 'horizontal', style, strict: true } as const;
  const baseline = compile(nested, { ...opts, optimizePlacement: false });
  const result = compile(nested, opts);
  const g = result.geometry;
  expect(result.normalized).toEqual(baseline.normalized);
  expect(g.lanes.map(l => l.id)).toEqual(['intake', 'lead', 'buyer']);
  const y = (id: string) => g.nodes.find(n => n.id === id)!.cy;
  expect(y('d')).toBeLessThan(y('lookup'));
  expect(y('d')).toEqual(y('f'));
  const arrivals = g.edges.filter(e => e.from === 'send' || e.from === 'resend');
  expect(arrivals).toHaveLength(2);
  expect(arrivals[0]!.to).toBe(arrivals[1]!.to);
  expect(arrivals[0]!.points.at(-1)).not.toEqual(arrivals[1]!.points.at(-1));
  expect(laneMetrics(g).crossings).toBe(0);
  expect(laneMetrics(g).bends).toBeLessThan(laneMetrics(baseline.geometry).bends);
});

it('separates a bypass from the handoff to an optional reviewer', () => {
  const source = `lane office[Office]
start s
xor needed[Review required?]
ask[Request review]
finish[File result]
end done
lane reviewer[Reviewer]
inspect[Review case]
s -> needed
needed -> ask: Yes
needed -> finish: No
ask -> inspect
inspect -> finish
finish -> done`;
  const g = compile(source, { orientation: 'horizontal', style: 'jis', strict: true }).geometry;
  const bypass = g.edges.find(e => e.from === 'needed' && e.to !== 'ask')!;
  const handoff = g.edges.find(e => e.from === 'inspect')!;
  expect(bypass.to).toBe(handoff.to);
  expect(bypass.points.at(-1)).not.toEqual(handoff.points.at(-1));
  expect(rawHits(g.edges)).toHaveLength(0);
});

it('keeps the escalation and closure paths clear of each other around shared documents', () => {
  const source = `lane desk[Desk]
start s[Alert]
log[Log alert]
doc ticket[Ticket]
lane first[Support]
check[Diagnose]
xor solved[Resolved?]
close[Close ticket]
lane second[Engineering]
inspect[Inspect]
xor known[Cause known?]
fix[Repair]
lane lead[Lead]
approve[Approve report]
end done
s -> log
log -> check
check -> solved
solved => inspect: Escalate
solved -> close: Yes
inspect -> known
known => fix: Yes
known -> check: Need details
fix -> approve
close -> approve
approve -> done
log -.-> ticket
ticket -.-> check
ticket -.-> inspect
fix -.-> report[Report]
report -.-> approve`;
  const g = compile(source, { orientation: 'horizontal' }).geometry;
  expect(rawHits(g.edges.filter(e => e.kind === 'seq'))).toHaveLength(0);
  expect(rawHits(g.edges).length).toBeLessThanOrEqual(2);
});

it('compacts long horizontal JIS rows at phrase boundaries and keeps units with amounts', () => {
  const ids = Array.from({ length: 12 }, (_, i) => 'review' + i);
  const source = ['lane desk[受付]', 'start begin', ...ids.map(id => id + '[申請内容を確認する]'),
    'xor cost[申請額は10万円以上か？]', 'end high', 'end low',
    ...ids.map((id, i) => (ids[i - 1] ?? 'begin') + ' -> ' + id),
    ids.at(-1) + ' -> cost', 'cost -> high: Yes', 'cost -> low: No'].join('\n');
  const opts = { orientation: 'horizontal', style: 'jis', strict: true } as const;
  const before = compile(source, { ...opts, optimizePlacement: false });
  const result = compile(source, opts);
  expect(result.normalized).toEqual(before.normalized);
  expect(result.geometry.width).toBeLessThan(before.geometry.width);
  const lines = (id: string) => result.geometry.nodes.find(n => n.id === id)!.labelLines;
  expect(lines('review0')).toEqual(['申請内容を', '確認する']);
  expect(lines('cost')).toEqual(['申請額は', '10万円以上か？']);
});

it('stacks Japanese side headings, retaining horizontal text in vertical charts and rotated Latin runs', () => {
  const source = `pool org[事務局]
lane sales[営業部]
start begin[開始]
task write[費用配分を入力]
lane sys[ERP管理]
end done[完了]
begin -> write
write -> done`;
  const h = compile(source, { strict: true });
  const v = compile(source, { strict: true, orientation: 'vertical' });
  expect(h.svg).toMatch(/aria-label="営業部"><tspan [^>]+>営<\/tspan>/);
  expect(h.svg).toContain('aria-label="事務局"');
  expect(h.svg).toMatch(/rotate\(-90 [^>]+>ERP管理<\/text>/);
  expect(h.geometry.nodes.find(n => n.id === 'write')!.labelLines).toEqual(['費用配分を', '入力']);
  expect(v.svg).toContain('>営業部</text>');
  expect(v.geometry.nodes.find(n => n.id === 'write')!.labelLines).toEqual(['費用配分を', '入力']);
});

it('narrows a wide BPMN sequence without dropping words or introducing bends', () => {
  const ids = Array.from({ length: 18 }, (_, i) => 'task' + i);
  const source = ['lane service[Service]', 'start begin', ...ids.map(id => id + '[Collect meal]'),
    'end done', ...ids.map((id, i) => (ids[i - 1] ?? 'begin') + ' -> ' + id), ids.at(-1) + ' -> done'].join('\n');
  const before = compile(source, { strict: true, optimizePlacement: false });
  const result = compile(source, { strict: true });
  expect(result.normalized).toEqual(before.normalized);
  expect(result.geometry.width).toBeLessThan(before.geometry.width);
  expect(laneMetrics(result.geometry).bends).toBe(0);
  for (const n of result.geometry.nodes.filter(n => n.kind === 'task')) {
    expect(n.labelLines.join(' ')).toBe('Collect meal');
  }
});
