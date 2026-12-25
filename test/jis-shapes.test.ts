import { describe, expect, it } from 'vitest';
import { compile } from '../src/compile.ts';
import { externalNodeLabel } from '../src/node-labels.ts';
import { LINE_H, measureText } from '../src/metrics.ts';
import { jisInset } from '../src/jis-shapes.ts';

const source = `flow check[Order review]
lane clerk[Review]
start a[受付]
and b[]
task c[担当部署を確認]
and d[]
xor e[申請金額が100万円以上かつ海外取引か？]
task(call) f[管理者確認]
end g[手続終了]
lane dept[Verification]
task h[期間を確認]
doc(input) i[申請書情報]
doc j[出力情報]
a -> b
b -> c
b -> h
i -.-> h
h -.-> j
h -> d
c -> d
d -> e
e -> f: Yes
f -> g
e -> g: No`;

describe('JIS-style symbols', () => {
  for (const orientation of ['horizontal', 'vertical'] as const) {
    it(`fits multilingual text and terminates on symbol outlines in ${orientation} charts`, () => {
      const { geometry, diagnostics, svg } = compile(source, { strict: true, style: 'jis', orientation });
      expect(diagnostics.filter(d => d.level === 'error' || d.code.startsWith('O-'))).toEqual([]);
      expect(geometry.nodes.every(n => !externalNodeLabel(n))).toBe(true);
      for (const name of ['terminal', 'process', 'predefined', 'decision', 'connector', 'parallel', 'document', 'data']) {
        expect(svg).toContain(`data-jis="${name}"`);
      }
      const decision = geometry.nodes.find(n => n.id === 'e')!;
      expect(decision.labelLines.join('')).toBe('申請金額が100万円以上かつ海外取引か？');
      const maxWidth = Math.max(...decision.labelLines.map(line => measureText(line)));
      expect(maxWidth / decision.w + decision.labelLines.length * LINE_H / decision.h).toBeLessThan(1);
      const connector = geometry.nodes.find(n => n.kind === 'xor' && !n.label)!;
      for (const edge of geometry.edges) {
        const point = edge.from === connector.id ? edge.points[0] : edge.to === connector.id ? edge.points.at(-1) : undefined;
        if (point) expect(Math.hypot(point.x - connector.cx, point.y - connector.cy)).toBeCloseTo(connector.w / 2);
      }
      const document = geometry.nodes.find(n => n.id === 'j')!;
      expect(jisInset(document, 'bottom', 0)).toBe(6);
      expect(jisInset(document, 'bottom', document.w / 4)).toBeGreaterThan(6);
      expect(jisInset(document, 'bottom', -document.w / 4)).toBeLessThan(6);
      const input = geometry.nodes.find(n => n.id === 'i')!;
      expect(jisInset(input, 'right', 0)).toBe(7);
      expect(jisInset(input, 'left', 0)).toBe(7);
    });
  }

  it('preserves a distinct decision when the split label is missing', () => {
    const { svg } = compile(source.replace(/xor e\[.*?\]/, 'xor e[]'), { style: 'jis', strict: true });
    expect(svg.match(/data-jis="decision"/g)).toHaveLength(1);
    expect(svg.match(/data-jis="connector"/g)).toHaveLength(1);
  });
});
