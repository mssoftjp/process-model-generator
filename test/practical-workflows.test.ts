import { expect, it } from 'vitest';
import { compile, parse } from '../src/compile.ts';
import { rawHits } from '../src/route-intersections.ts';

const decision = `flow request[Purchase request]
lane desk[Intake]
start s[Request received]
xor check[Additional approval?]
task review[Review request]
end hold[Pending review]
end direct[Ready to order]
s -> check
check -> review: Yes
check -> direct: No
review -> hold`;

it.each([
  ['check -> decline -> s', 'E-007'],
  ['review -> review: Retry', 'E-004'],
  ['lane desk[Accounting]', 'E-106'],
  ['review -.-> missingRecord', 'E-102'],
  ['review -.-> bill[Invoice]', 'E-103'],
  ['review[Approve payment] -.-> file\ndoc file[Record]', 'E-104'],
  ['pool client[Customer]\npool client[Partner]', 'E-106'],
])('rejects dropped or guessed work in strict mode (%s)', (extra, code) => {
  const source = decision + '\n' + extra;
  expect(() => compile(source, { strict: true })).toThrow(code);
  expect(parse(source).diagnostics.some(d => d.code === code.replace('E-', 'W-'))).toBe(true);
});

it('pinpoints a chain even when the rest of the process is valid', () => {
  expect(() => compile('lane worker\na[Work]\na -> b -> c', { strict: true })).toThrow('E-007 (line 3)');
});

it('preserves record numbers, literal hashes and trailing comments', () => {
  const ir = parse(decision.replace('Yes', '伝票#100 # comment').replace('No', 'Issue #42 \\#team')).ir;
  expect(ir.edges.map(e => e.label)).toEqual([undefined, '伝票#100', 'Issue #42 #team', undefined]);
});

it.each(['[if ]', '[if ""]', '[if total >= 100000'])('rejects a malformed condition %s', condition => {
  expect(() => compile(decision.replace('Yes', condition), { strict: true })).toThrow('E-317');
});
it('rejects a conditional default even when the source is a decision', () => {
  expect(() => compile(decision.replace('-> direct: No', '->/ direct: [if low] No'), { strict: true })).toThrow('E-316');
});

it.each([['>=', '<', false], ['>', '<=', false], ['>', '<', true], ['>=', '<=', true]])(
  'reviews equality at a threshold for %s and %s', (upper, lower, ambiguous) => {
    const source = decision.replace('Yes', `[if amount ${upper} 100000] Yes`).replace('No', `[if amount ${lower} 100000] No`);
    const result = compile(source, { strict: true });
    expect(result.diagnostics.some(d => d.code === 'W-241')).toBe(ambiguous);
  });

it.each([
  ['税込10万円を超えるか？', '> 100000', '<= 100000', []],
  ['税込10万円以上か？', '> 100000', '<= 100000', ['W-242']],
  ['１０万円未満ですか？', '< 100000.00', '>= 100000', []],
  ['100,000円以下か？', '> 100000', '<= 100000', ['W-242']],
  ['10万円超', '> 100000', '<= 50000', ['W-241', 'W-242']],
  ['10万円超', '> 50000', '<= 50000', ['W-242']],
  ['Limit?', '> 1.50', '>= 1.5', ['W-241']],
  ['Limit?', '> 9007199254740992', '<= 9007199254740993', ['W-241']],
  ['10万円以下かつ承認済みか？', '> 100000', '<= 100000', []],
  ['10万円以上か？', '> 100000 and active', '< 100000', []],
  ['10万円以上か？', '> 100000 and active', '<= 100000', ['W-242']],
] as const)('reviews the question %s and guards %s / %s', (question, yes, no, codes) => {
  const source = decision.replace('Additional approval?', question)
    .replace('Yes', `[if total ${yes}] はい`).replace('No', `[if total ${no}] いいえ`);
  const result = compile(source, { strict: true });
  expect(result.diagnostics.map(d => d.code).filter(c => ['W-241', 'W-242'].includes(c))).toEqual(codes);
});

it.each([
  ['[if total >= 50000] 10万円以上', '->', '[if total < 50000] 10万円未満', ['W-242']],
  ['10万円以上', '->', '10万円未満', []],
  ['10万円以上', '->', '10万円以下', ['W-241', 'W-242']],
  ['5万円以上', '->', '5万円未満', ['W-242']],
  ['[if total > 100000] はい', '->/', 'いいえ', ['W-242']],
  ['[if total >= 100000] はい', '->/', 'いいえ', []],
] as const)('checks numeric captions and defaults %s %s %s', (high, arrow, low, codes) => {
  const source = decision.replace('Additional approval?', '10万円以上？')
    .replace('Yes', high).replace('-> direct: No', `${arrow} direct: ${low}`);
  const result = compile(source, { strict: true });
  expect(result.diagnostics.map(d => d.code).filter(c => ['W-241', 'W-242'].includes(c))).toEqual(codes);
});

it('detects overlapping middle bands without evaluating expressions', () => {
  const source = decision.replace('Yes', '[if price >= 100000] high').replace('No', '[if price < 50000] low')
    + '\nend middle[Manual check]\ncheck -> middle: [if price >= 80000] medium';
  expect(compile(source, { strict: true }).diagnostics.map(d => d.code)).toContain('W-241');
});

it.each(['horizontal', 'vertical'] as const)('keeps the action together in a %s task label', orientation => {
  const result = compile('lane desk\nreview[申請内容を確認する]\ncheck[規程と照合する]\nreview -> check', { orientation });
  expect(result.geometry.nodes.filter(n => n.kind === 'task').map(n => n.labelLines))
    .toEqual([['申請内容を', '確認する'], ['規程と', '照合する']]);
});
it.each(['check -> direct: Yes', 'check -> direct', ''])('flags an incomplete choice without inventing a result (%s)', line => {
  const r = compile(decision.replace('check -> direct: No', line).replace('end direct[Ready to order]', line ? 'end direct[Ready to order]' : ''), { strict: true });
  expect(r.diagnostics.map(d => d.code)).toContain('W-238');
  expect(r.normalized.edges.filter(e => e.from === 'check')).toHaveLength(line ? 2 : 1);
});

const pair = `lane staff
start s
and fork[]
a[Check invoice]
b[Check receipt]
and join[]
pay[Register payment]
end e
s -> fork
fork -> a: A
fork -> b: B
a -> join
b -> join
join -> pay
pay -> e`;

it('compares straight-path joins and forks without inferring synchronization', () => {
  const warnings = (s: string) => compile(s, { strict: true }).diagnostics.map(d => d.code);
  expect(warnings(pair)).not.toContain('W-239');
  expect(warnings(pair.replace('and fork', 'xor fork'))).toContain('W-239');
  expect(warnings(pair.replace('and join[]', 'join[Release]'))).toContain('W-239');
  expect(() => warnings(pair.replace('a: A', 'a: [if needed] A'))).toThrow('E-316');
});

it('distinguishes an event race from a choice between ordinary actions', () => {
  const race = pair.replace('and fork', 'xor(event) fork').replace('and join', 'xor join');
  expect(() => compile(race, { strict: true })).toThrow('E-318');
  const valid = race.replace('a[Check invoice]', 'task(receive) a[Confirmation]').replace('b[Check receipt]', 'catch(timer) b[Deadline]');
  expect(() => compile(valid, { strict: true })).not.toThrow();
  expect(() => compile(valid.replace('b: B', 'b: [if late] B'), { strict: true })).toThrow('E-318');
  expect(() => compile(valid.replace('catch(timer)', 'catch(message)'), { strict: true })).toThrow('E-318');
});

it.each(['doc(input,output)', 'start(message,throw)', 'task(user,global)', 'or(bogus)', 'end(message,nonint)', 'task(eventSub,call,message)'])('does not discard contradictory markers on %s', type => {
  expect(() => compile('lane desk\n' + type + ' item', { strict: true })).toThrow('E-311');
});
it('allows explicit none events', () => {
  expect(() => compile('lane desk\nstart(none) s\nend(none) e\ns -> e', { strict: true })).not.toThrow();
});

it.each(['horizontal', 'vertical'] as const)('keeps message-triggered rework behind the initial review (%s)', orientation => {
  const source = `pool client[Client]
pool office[Office]
lane lead[Approver]
review[Review]
xor ok[Accept?]
end done
lane desk[Intake]
start(message) s[Request]
prepare[Prepare]
client ~> s: Request
s -> prepare
prepare -> review
review -> ok
ok -> prepare: Return
ok -> done: Accept`;
  const r = compile(source, { strict: true, orientation });
  expect(r.normalized.edges.filter(e => e.isReturn).map(e => e.from)).toEqual(['ok']);
  const pos = (id: string) => r.geometry.nodes.find(n => n.id === id)![orientation === 'horizontal' ? 'cx' : 'cy'];
  expect(pos('s')).toBeLessThan(pos('prepare'));
  expect(pos('prepare')).toBeLessThan(pos('review'));
});

it.each(['horizontal', 'vertical'] as const)('keeps the register with its owner and the write clear of the exit (%s)', orientation => {
  const r = compile(`lane desk[窓口]
start contact[返品の連絡が来た]
check[注文番号を確認する]
store ledger[返品台帳（窓口が管理）]
lane warehouse[倉庫]
register[返品受付を台帳に登録する]
end done[返品受付を登録した]
contact -> check
check -> register
register -> done
register -.-> ledger`, { orientation, style: 'jis', strict: true });
  expect(r.normalized.nodes.find(n => n.id === 'ledger')!.lane).toBe('desk');
  expect(r.normalized.nodes.find(n => n.id === 'register')!.lane).toBe('warehouse');
  expect(rawHits(r.geometry.edges)).toEqual([]);
});

it('retains the primary record owner across distant writes and never clones into another pool', () => {
  const tasks = Array.from({ length: 8 }, (_, i) => 'step' + i);
  const source = ['pool office', 'lane records', 'store db[Register]', 'task read', 'lane desk', 'start s',
    ...tasks.map(id => 'task ' + id), 'end done', 's -> read', 'read -> step0',
    ...tasks.slice(1).map((id, i) => tasks[i] + ' -> ' + id), 'step7 -> done',
    'db -.-> read', 'step0 -.-> db', 'db -.-> step7'].join('\n');
  const same = compile(source, { strict: true }).normalized.nodes;
  expect(same.find(n => n.id === 'db')!.lane).toBe('records');
  expect(same.filter(n => n.repeatOf === 'db')).toHaveLength(1);
  const cross = compile(source + '\npool client\nlane external\ntask lookup\ndb -.-> lookup', { strict: true });
  expect(cross.normalized.nodes.some(n => n.repeatOf === 'db')).toBe(false);
  expect(cross.diagnostics.map(d => d.code)).toContain('W-240');
});
