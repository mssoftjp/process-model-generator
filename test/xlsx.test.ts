import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { compile } from '../src/compile.ts';
import { renderXlsx } from '../src/xlsx.ts';
import { readZipEntries } from '../src/zip.mjs';
import { alignElbow, connections, connectorRoutes, shapeGeometry } from '../src/xlsx-connectors.ts';
import type { EdgeGeom } from '../src/types.ts';

const cli = fileURLToPath(new URL('../skills/process-model-generator/scripts/process-model-generator.mjs', import.meta.url));
const example = `flow purchase[Purchases & "expenses"]
pool office[Office]
lane employee[Applicant]
start s[Start]
submit[申請する]
lane manager[Manager]
review[Check amount]
xor valid[Approved?]
end paid[Paid]
end declined[Declined]
s -> submit
submit -> review
review -> valid
valid -> paid: Yes
valid -> declined: No`;

function drawing(bytes: Buffer): string {
  const parts = readZipEntries(bytes);
  expect([...parts.keys()].some(k => /media|externalLinks|vbaProject/.test(k))).toBe(false);
  expect(parts.get('xl/worksheets/sheet1.xml')!.toString()).toContain('<drawing r:id="rId1"/>');
  const xml = parts.get('xl/drawings/drawing1.xml')!.toString();
  expect(xml).not.toMatch(/<xdr:pic|NaN|Infinity/);
  const ids = [...xml.matchAll(/<xdr:cNvPr id="(\d+)"/g)].map(m => m[1]);
  expect(new Set(ids).size).toBe(ids.length);
  // Excel for the web can reassign IDs at edit time if ID 1 is taken.
  expect(ids.map(Number)).toEqual(Array.from({ length: ids.length }, (_, i) => i + 2));
  expect(xml).not.toMatch(/<a:xfrm[^>]* rot=/);
  const anchors = [...xml.matchAll(/<xdr:oneCellAnchor>([\s\S]*?)<\/xdr:oneCellAnchor>/g)];
  expect(anchors).toHaveLength(ids.length);
  for (const [, item] of anchors) {
    const [col, dx, row, dy] = [...item!.matchAll(/<xdr:(?:col|colOff|row|rowOff)>(\d+)</g)].map(m => Number(m[1]));
    expect(dx).toBeLessThan(90 * 9525);
    expect(dy).toBeLessThan(20 * 9525);
    expect(item).toContain(`<a:off x="${col! * 90 * 9525 + dx!}" y="${row! * 20 * 9525 + dy!}"/>`);
  }
  return xml;
}

it.each(['jis', 'bpmn'] as const)('exports editable %s objects at the compiled coordinates', style => {
  for (const orientation of ['horizontal', 'vertical'] as const) {
    const g = compile(`orientation ${orientation}\n${example}`, { strict: true, style }).geometry;
    const bytes = renderXlsx([{ y: 0, geometry: g }], g.width, g.height);
    const xml = drawing(bytes);
    expect(xml).toContain('Purchases &amp; &quot;expenses&quot;');
    expect(xml).toContain('<a:t>申請する</a:t>');
    expect(xml).toContain('prst="diamond"');
    expect(xml).toContain(style === 'jis' ? 'prst="flowChartTerminator"' : 'prst="roundRect"');
    const shapes = [...xml.matchAll(/<xdr:sp>([\s\S]*?)<\/xdr:sp>/g)].map(m => m[1]!);
    const ids = new Map<string, string>();
    for (const node of g.nodes) {
      const shape = shapes.find(s => s.includes(`name="node-${node.id} (`))!;
      expect(shape).toContain(`<a:off x="${node.x * 9525}" y="${node.y * 9525}"/>`);
      ids.set(node.id, /<xdr:cNvPr id="(\d+)"/.exec(shape)![1]!);
    }
    const arrows = [...xml.matchAll(/<xdr:cxnSp>([\s\S]*?)<\/xdr:cxnSp>/g)];
    expect(arrows).toHaveLength(g.edges.length);
    for (const [i, edge] of g.edges.entries()) {
      expect(arrows[i]![1]).toContain(`<a:stCxn id="${ids.get(edge.from)}"`);
      expect(arrows[i]![1]).toContain(`<a:endCxn id="${ids.get(edge.to)}"`);
      expect(arrows[i]![1]).toContain('<a:tailEnd type="triangle"');
    }
  }
});

it('keeps a long task editable as one paragraph and recognizable in the Selection Pane', () => {
  const label = '申請内容を確認する';
  const g = compile(example.replace('申請する', label), { strict: true }).geometry;
  expect(g.nodes.find(n => n.id === 'submit')!.labelLines).toHaveLength(2);
  const xml = drawing(renderXlsx([{ geometry: g, y: 37 }], g.width, g.height + 37));
  const task = xml.split('</xdr:sp>').find(s => s.includes('name="node-submit ('))!;
  expect(task).toMatch(/name="node-submit \(\d+\) 申請内容を確認する"/);
  expect(task).toContain(`<a:t>${label}</a:t>`);
  expect(task.match(/<a:p>/g)).toHaveLength(1);
  expect(task).toMatch(/wrap="square" lIns="[1-9]\d*"/);
});

it.each([
  [900, 560, 'J28', '9', 'landscape'],
  [550, 900, 'G45', '9', 'portrait'],
  [2400, 701, 'AA36', '8', 'landscape'],
  [705, 1800, 'H90', '8', 'portrait'],
] as const)('defines the print area and paper for a %i by %i sheet', (w, h, last, paper, orientation) => {
  const parts = readZipEntries(renderXlsx([{ text: 'Title', y: 0, size: 16 }], w, h));
  const sheet = parts.get('xl/worksheets/sheet1.xml')!.toString();
  expect(sheet).toContain(`<dimension ref="A1:${last}"/>`);
  expect(sheet).toContain('defaultColWidth="10" defaultRowHeight="15"');
  expect(parts.get('xl/styles.xml')!.toString()).toContain('<sz val="12"/><name val="Arial"/>');
  expect(sheet).toContain('<pageMargins left="0.25" right="0.25"');
  expect(sheet).toContain(`paperSize="${paper}" orientation="${orientation}" fitToWidth="1" fitToHeight="1"`);
  expect(parts.get('xl/workbook.xml')!.toString()).toContain(
    `name="_xlnm.Print_Area" localSheetId="0">Process!$A$1:$${last.replace(/(\d+)/, '$$$1')}</definedName>`);
});

it('allows for the native rounded-corner margin on a close-fitting BPMN label', () => {
  for (const orientation of ['horizontal', 'vertical'] as const) {
    const g = compile(example.replace('申請する', '経費を登録する'), { strict: true, orientation }).geometry;
    const xml = drawing(renderXlsx([{ geometry: g, y: 0 }], g.width, g.height));
    const task = xml.split('</xdr:sp>').find(s => s.includes('name="node-submit ('))!;
    expect(task).toContain('prst="roundRect"');
    expect(task).toContain('wrap="square" lIns="9525" tIns="0" rIns="9525"');
    expect(task).toContain('<a:t>経費を登録する</a:t>');
  }
});

it.each([[5400, 1100, 'overThenDown'], [1100, 5400, 'downThenOver']] as const)(
  'avoids shrinking a large %i by %i workflow to a single page', (w, h, order) => {
    const parts = readZipEntries(renderXlsx([], w, h));
    const sheet = parts.get('xl/worksheets/sheet1.xml')!.toString();
    expect(sheet).toContain('fitToPage="0"');
    expect(sheet).toContain('paperSize="8"');
    expect(sheet).toContain(`scale="75" pageOrder="${order}"`);
    expect(sheet).not.toContain('fitToWidth');
  });

it('backs up a page break when it would cut through a task', () => {
  const g = compile(example, { strict: true }).geometry;
  const task = g.nodes.find(n => n.id === 'submit')!;
  task.x = 1950;
  task.w = 120;
  const parts = readZipEntries(renderXlsx([{ geometry: g, y: 0 }], 3800, 1100));
  const sheet = parts.get('xl/worksheets/sheet1.xml')!.toString();
  expect(sheet).toContain('<colBreaks count="1" manualBreakCount="1"><brk id="21"');
});

it.each(['rect', 'diamond', 'roundRect', 'ellipse', 'foldedCorner', 'can'])(
  'reserves native sites and scales distinct %s ports with the object', preset => {
    const target = { id: 8, preset, box: { x: 50, y: 20, w: 100, h: 100 } };
    const source = { id: 9, preset: 'rect', box: { x: 40, y: 180, w: 120, h: 40 } };
    const connect = (x: number, y: number) => connections([{ x, y: 180 }, { x, y }], source, target);
    const first = preset === 'ellipse' ? 8 : preset === 'can' ? 5 : 4;
    const center = preset === 'ellipse' ? 4 : preset === 'can' ? 3 : 2;
    expect(connect(100, 120)).toContain(`endCxn id="8" idx="${center}"`);
    expect(shapeGeometry(target)).toContain(`prst="${preset}"`);
    const bottom = preset === 'diamond' ? 90 : preset === 'ellipse' ? 110 : 120;
    expect(connect(70, bottom)).toContain(`endCxn id="8" idx="${first}"`);
    expect(connect(130, bottom)).toContain(`endCxn id="8" idx="${first + 1}"`);
    expect(connect(70, bottom)).toContain(`endCxn id="8" idx="${first}"`);
    const xml = shapeGeometry(target);
    expect(xml.match(/<a:cxn /g)).toHaveLength(first + 2);
    expect(xml).toContain('name="w0" fmla="*/ w 190500 952500"');
    expect(xml).toContain('name="w1" fmla="*/ w 762000 952500"');
    expect(xml).toContain(`name="h1" fmla="*/ h ${(bottom - 20) * 9525} 952500"`);
    expect(xml).toContain('<a:cxn ang="5400000"><a:pos x="w1" y="h1"/></a:cxn>');
  });

it.each(['horizontal', 'vertical'] as const)('keeps separate message sites on a %s external pool', orientation => {
  const g = compile(`orientation ${orientation}
flow request[Information requests]
pool client[Client]
pool office[Office]
lane staff[Staff]
start(message) s[Request received]
check[Check request]
task(send) reply[Send answer]
end done[Done]
s -> check
check -> reply
reply -> done
client ~> s: Request
reply ~> client: Answer`, { strict: true }).geometry;
  const xml = drawing(renderXlsx([{ y: 40, geometry: g }], g.width, g.height + 40));
  const pool = xml.split('</xdr:sp>').find(s => s.includes('name="pool-client ('))!;
  const id = /<xdr:cNvPr id="(\d+)"/.exec(pool)![1]!;
  expect(pool.match(/<a:cxn /g)).toHaveLength(6);
  expect(xml).toContain(`<a:stCxn id="${id}" idx="4"/>`);
  expect(xml).toContain(`<a:endCxn id="${id}" idx="5"/>`);
  expect(xml).toContain('name="label-node-s ');
  expect(xml).toContain('name="label-edge-');
});

it('centers a free elbow on the Excel sites and preserves blocked routes and source geometry', () => {
  const from = { id: 1, preset: 'diamond', box: { x: 446, y: 500, w: 176, h: 88 } };
  const to = { id: 2, preset: 'rect', box: { x: 690, y: 632, w: 128, h: 48 } };
  const edge = { id: 'approval', from: 'choice', to: 'check', label: 'Yes',
    points: [{ x: 622, y: 544 }, { x: 696, y: 544 }, { x: 696, y: 632 }] } as EdgeGeom;
  const adjusted = alignElbow(edge, from, to, [], [edge]);
  expect(adjusted.points).toEqual([{ x: 622, y: 544 }, { x: 754, y: 544 }, { x: 754, y: 632 }]);
  expect(edge.points[2]!.x).toBe(696);
  const captioned = { ...edge, labelPos: { x: 704, y: 590 } };
  expect(alignElbow(captioned, from, to, [], [captioned])).toBe(captioned);
  const obstacle = { x: 732, y: 560, w: 40, h: 40 };
  expect(alignElbow(edge, from, to, [obstacle], [edge])).toBe(edge);
  const nearby = { ...edge, id: 'nearby', points: [{ x: 740, y: 572 }, { x: 820, y: 572 }] };
  expect(alignElbow(edge, from, to, [], [edge, nearby])).toBe(edge);
});

it('preserves adjustable elbows and splits only unsupported routes into native connectors', () => {
  const route = (...coords: [number, number][]) => connectorRoutes(coords.map(([x, y]) => ({ x, y })))[0]!;
  const up = route([110, 200], [110, 160], [170, 160], [170, 100]);
  expect(up.transform).toBe(' flipV="1"');
  expect(up.geometry).toContain('bentConnector4');
  const handoff = route([170, 376], [170, 440], [454, 440]);
  expect(handoff.box).toEqual({ x: 170, y: 376, w: 284, h: 64 });
  expect(handoff.transform).toBe('');
  expect(handoff.geometry).toContain('bentConnector3');
  expect(handoff.geometry).toContain('name="adj1" fmla="val 0"');
  expect(up.geometry).toContain('fmla="val 40000"');
  const back = route([892, 330], [892, 98], [276, 98], [276, 128]);
  expect(back.box).toEqual({ x: 276, y: 128, w: 616, h: 202 });
  expect(back.geometry).toContain('bentConnector4');
  expect(back.geometry).toContain('name="adj1" fmla="val 0"');
  expect(back.geometry).toContain('name="adj2" fmla="val 114851"');
  const loop = connectorRoutes([{ x: 120, y: 180 }, { x: 120, y: 20 }, { x: 40, y: 20 }, { x: 40, y: 180 }]);
  expect(loop).toHaveLength(2);
  expect(loop[0]!.points.at(-1)).toEqual({ x: 80, y: 20 });
  expect(loop[1]!.points[0]).toEqual(loop[0]!.points.at(-1));
  expect(loop.every(p => p.geometry.includes('bentConnector'))).toBe(true);
});

it('keeps one arrowhead and a shared joint for a U-turn after export', () => {
  const g = compile(example, { strict: true }).geometry;
  const e = g.edges[0]!;
  const from = g.nodes.find(n => n.id === e.from)!;
  const to = g.nodes.find(n => n.id === e.to)!;
  to.y = from.y;
  to.x = from.x + 300;
  const x1 = from.x + from.w / 2, x2 = to.x + to.w / 2;
  const turn = { ...e, points: [{ x: x1, y: from.y }, { x: x1, y: 12 }, { x: x2, y: 12 }, { x: x2, y: to.y }] };
  const geometry = { ...g, edges: [turn] };
  const xml = drawing(renderXlsx([{ geometry, y: 0 }], g.width, g.height));
  const joint = /<xdr:cNvPr id="(\d+)" name="joint-/.exec(xml)![1];
  const arrows = [...xml.matchAll(/<xdr:cxnSp>([\s\S]*?)<\/xdr:cxnSp>/g)].map(m => m[1]!);
  expect(arrows).toHaveLength(2);
  expect(arrows.join('')).not.toContain('custGeom');
  expect(arrows[0]).toContain(`endCxn id="${joint}"`);
  expect(arrows[0]).toContain('tailEnd type="none"');
  expect(arrows[1]).toContain(`stCxn id="${joint}"`);
  expect(arrows[1]).toContain('tailEnd type="triangle"');
});

it('writes the workbook from the distributed CLI, preserving the default SVG and existing files on error', () => {
  const dir = mkdtempSync(join(tmpdir(), 'process-xlsx-'));
  try {
    const input = join(dir, 'source.flow'), output = join(dir, 'diagram.XLSX');
    writeFileSync(input, example);
    const run = (...args: string[]) => execFileSync(process.execPath, [cli, ...args], { stdio: 'pipe' });
    expect(run(input).toString()).toMatch(/^<svg /);
    run('-o', output, input, '-jis', '--strict');
    const bytes = readFileSync(output);
    expect(drawing(bytes)).toContain('flowChartTerminator');
    writeFileSync(input, example.replace('start s', 'start(timer) s'));
    expect(spawnSync(process.execPath, [cli, input, '-jis', '-o', output, '--strict']).status).toBe(1);
    expect(readFileSync(output)).toEqual(bytes);
    const xml = fileURLToPath(new URL('fixtures/benchmark/upstream/nested.bpmn', import.meta.url));
    run(xml, '-o', output, '--strict');
    const nested = drawing(readFileSync(output));
    expect(nested).toContain('Error caught');
    expect(nested).toContain('Whole process');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
