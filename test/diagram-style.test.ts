import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compile } from '../src/compile.ts';
import { rawHits } from '../src/route-intersections.ts';

const cli = fileURLToPath(new URL('../skills/process-model-generator/scripts/process-model-generator.mjs', import.meta.url));
const source = `flow order[Order]
lane intake[Intake]
start s[Received]
lane accounts[Accounts]
end e[Settled]
lane audit[Audit]
task check[Check request]
s -> check
check -> e`;

describe('diagram style selection', () => {
  it('keeps explicit lane order while suggesting less transit through unrelated roles', () => {
    const bpmn = compile(source, { strict: true });
    const jis = compile(source, { strict: true, style: 'jis' });
    expect(jis.geometry.orientation).toBe('vertical');
    expect(bpmn.geometry.orientation).toBe('horizontal');
    expect(jis.normalized).toEqual(bpmn.normalized);
    expect(jis.geometry.lanes.map(l => l.id)).toEqual(['intake', 'accounts', 'audit']);
    expect(jis.diagnostics.find(d => d.code === 'N-542')?.message).toContain('1 -> 0');
    expect(compile('orientation horizontal\n' + source, { style: 'jis' }).geometry.orientation).toBe('horizontal');
  });

  it('does not silently turn events and inclusive splits into ordinary JIS shapes', () => {
    for (const kind of ['start(timer)', 'xor(or)', 'mid(message)', 'task(user,loop)']) {
      expect(() => compile(source.replace('task check', kind + ' check'), { style: 'jis' })).toThrow(/E-540: check/);
    }
    expect(compile(source.replace('start s', 'start(message) s'), { style: 'jis' }).diagnostics.some(d => d.code === 'W-541')).toBe(true);
  });

  it('supports the skill flags and uses the same style for delivery evaluation', () => {
    const dir = mkdtempSync(join(tmpdir(), 'diagram-style-'));
    try {
      const file = join(dir, 'order.flow');
      const svg = join(dir, 'order.svg');
      const report = join(dir, 'report.md');
      writeFileSync(file, source);
      writeFileSync(report, '');
      const render = (...args: string[]) => {
        execFileSync(process.execPath, [cli, ...args, file, '-o', svg, '--strict'], { stdio: 'pipe' });
        return readFileSync(svg, 'utf8');
      };
      expect(render('-bpmn')).toEqual(render());
      expect(render('-jis')).toContain('data-style="jis"');
      const evaluate = (flag: string) => spawnSync(process.execPath,
        [cli, 'eval', flag, '--dir', dir, '--report', report], { encoding: 'utf8' }).stderr;
      expect(evaluate('-jis')).not.toContain('E-500');
      expect(evaluate('-bpmn')).toContain('E-500');
      for (const args of [['-jis', '-bpmn', file], ['-jis', 'example.bpmn']]) {
        expect(spawnSync(process.execPath, [cli, ...args]).status).toBe(2);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

it('routes a rework loop on the clear side of a picking list', () => {
  const result = compile(`lane Warehouse
start s[Order]
task issue[Issue list]
doc list[Picking list]
task pick[Pick goods]
task inspect[Inspect goods]
xor accepted[Ready to ship?]
end done[Packed]
s -> issue
issue -.-> list
issue -> pick
list -.-> pick
pick -> inspect
inspect -> accepted
accepted ->> pick: No
accepted -> done: Yes`, { style: 'jis', strict: true });
  expect(rawHits(result.geometry.edges)).toEqual([]);
  expect(result.geometry.edges.find(e => e.isReturn)?.points.length).toBe(4);
});

it('keeps output documents off parallel branch continuations', () => {
  const result = compile(`lane Prep
start s[Requested]
and fork[]
task pack[Pack]
and join[]
end e[Ready]
lane Planning
task choose[Plan]
xor mode[Special?]
task quote[Get quotes]
doc prices[Prices]
task select[Select]
task order[Order]
or options[Options?]
task mark[Mark]
doc tag[Tag]
or ready[]
xor merge[]
lane Support
task cover[Insure]
s -> fork
fork -> pack
fork -> choose
choose -> mode
mode -> quote: Yes
quote -.-> prices
quote -> select
select -> order
order -> merge
mode -> options: No
options -> mark: Always
options -> cover: If needed
mark -.-> tag
mark -> ready
cover -> ready
ready -> merge
merge -> join
pack -> join
join -> e`, { strict: true });
  expect(rawHits(result.geometry.edges)).toEqual([]);
});
