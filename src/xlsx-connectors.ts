import type { EdgeGeom, Pt } from './types.ts';
import { segmentLabelHit, type Box } from './node-labels.ts';

// DrawingML lengths are in English Metric Units (96 px per inch).
export const emu = (px: number) => Math.round(px * 9525);

export interface Endpoint {
  id: number;
  preset: string;
  box: Box;
  ports?: (Pt & { side: number })[];
}

// Use the preset's cardinal connection site when a single elbow has room
// to move. The shared layout may deliberately use an offset port.
function cardinal({ preset, box: { x, y, w, h } }: Endpoint, p: Pt, bend: Pt): Pt {
  if (p.x === bend.x) {
    const bottom = preset === 'flowChartDocument' ? h * 20172 / 21600 : h;
    return { x: x + w / 2, y: bend.y < p.y ? y : y + bottom };
  }
  const inset = preset === 'flowChartInputOutput' ? w / 10 : 0;
  return { x: bend.x < p.x ? x + inset : x + w - inset, y: y + h / 2 };
}

export function alignElbow(e: EdgeGeom, from: Endpoint, to: Endpoint, obstacles: Box[], routes: EdgeGeom[]): EdgeGeom {
  if (e.points.length !== 3 || e.fromPool || e.toPool || e.from === e.to) return e;
  const [a, b, c] = e.points as [Pt, Pt, Pt];
  const start = cardinal(from, a, b), end = cardinal(to, c, b);
  if (start.x === a.x && start.y === a.y && end.x === c.x && end.y === c.y) return e;
  const mid = a.x === b.x ? { x: start.x, y: end.y } : { x: end.x, y: start.y };
  // Do not reverse an arrow or move its branch caption away from the line.
  if (e.labelPos || (e.label && (a.x === b.x ? start.x !== a.x : start.y !== a.y))) return e;
  for (const [p, old] of [[start, a], [end, c]] as const) {
    if ((mid.x - p.x) * Math.sign(b.x - old.x) + (mid.y - p.y) * Math.sign(b.y - old.y) < 12) return e;
    if (obstacles.some(box => segmentLabelHit(p, mid, box))) return e;
    for (const other of routes) {
      if (other.id === e.id) continue;
      for (let i = 1; i < other.points.length; i++) {
        const u = other.points[i - 1]!, v = other.points[i]!;
        if (segmentLabelHit(p, mid, {
          x: Math.min(u.x, v.x) - 3, y: Math.min(u.y, v.y) - 3,
          w: Math.abs(u.x - v.x) + 6, h: Math.abs(u.y - v.y) + 6,
        })) return e;
      }
    }
  }
  return { ...e, points: [start, mid, end] };
}

// Site order is defined by each DrawingML preset, not by the node's lane.
function site(shape: Endpoint, point: Pt, outside: Pt): number {
  const side = outside.y < point.y ? 0 : outside.x < point.x ? 1 : outside.y > point.y ? 2 : 3;
  if (['rect', 'diamond', 'roundRect', 'ellipse', 'foldedCorner', 'can'].includes(shape.preset)) {
    const center = cardinal(shape, point, outside);
    if (Math.hypot(point.x - center.x, point.y - center.y) > 1) {
      const ports = shape.ports ??= [];
      const i = ports.findIndex(p => p.side === side && p.x === point.x && p.y === point.y);
      const first = shape.preset === 'ellipse' ? 8 : shape.preset === 'can' ? 5 : 4;
      if (i >= 0) return first + i;
      ports.push({ ...point, side });
      return first + ports.length - 1;
    }
  }
  switch (shape.preset) {
    case 'ellipse': return side * 2;
    case 'can': return [1, 2, 3, 4][side]!;
    case 'flowChartInputOutput': return [1, 2, 4, 5][side]!;
    default: return side;
  }
}

// Keep all native sites, followed by the individual route endpoints.
// Guides scale the sites with the shape when it is resized in Excel.
export function shapeGeometry({ preset, ports, box }: Endpoint): string {
  if (!ports) return `<a:prstGeom prst="${preset}"><a:avLst/></a:prstGeom>`;
  const guides: string[] = [];
  const sites = [['hc', 't'], ['l', 'vc'], ['hc', 'b'], ['r', 'vc']] as const;
  const angles = [16200000, 10800000, 5400000, 0];
  const connection = (angle: number, x: string, y: string) =>
    `<a:cxn ang="${angle}"><a:pos x="${x}" y="${y}"/></a:cxn>`;
  const diagonal = [['il', 'it'], ['il', 'ib'], ['ir', 'ib'], ['ir', 'it']] as const;
  const topRim = preset === 'can' ? connection(5400000, 'hc', 'rim') : '';
  const standard = topRim + sites.map(([x, y], i) => {
    const cardinal = connection(angles[i]!, x, y);
    if (preset !== 'ellipse') return cardinal;
    const [dx, dy] = diagonal[i]!;
    return cardinal + connection((angles[i]! + 18900000) % 21600000, dx, dy);
  }).join('');
  const extra = ports.map((p, i) => {
    const guide = (axis: string, delta: number, size: number) => {
      const name = axis + i;
      guides.push(`<a:gd name="${name}" fmla="*/ ${axis} ${emu(delta)} ${emu(size)}"/>`);
      return name;
    };
    return connection(angles[p.side]!, guide('w', p.x - box.x, box.w), guide('h', p.y - box.y, box.h));
  }).join('');
  let adjustments = '', handles = '', detail = '', path: string;
  let rect = 'l="l" t="t" r="r" b="b"';
  const move = (x: string, y: string) => `<a:moveTo><a:pt x="${x}" y="${y}"/></a:moveTo>`;
  const line = (x: string, y: string) => `<a:lnTo><a:pt x="${x}" y="${y}"/></a:lnTo>`;
  if (preset === 'can') {
    adjustments = '<a:gd name="adj" fmla="val 25000"/>';
    guides.push('<a:gd name="cap" fmla="*/ ss adj 200000"/><a:gd name="rim" fmla="*/ cap 2 1"/><a:gd name="base" fmla="+- h 0 cap"/>');
    handles = '<a:ahXY gdRefY="adj" minY="0" maxY="50000"><a:pos x="hc" y="rim"/></a:ahXY>';
    rect = 'l="l" t="rim" r="r" b="base"';
    const arc = (start: number) => `<a:arcTo wR="wd2" hR="cap" stAng="${start}" swAng="10800000"/>`;
    path = move('l', 'cap') + arc(10800000) + line('r', 'base') + arc(0);
    detail = move('r', 'cap') + arc(0);
  } else if (preset === 'ellipse') {
    guides.push('<a:gd name="il" fmla="*/ w 14645 100000"/><a:gd name="it" fmla="*/ h 14645 100000"/>',
      '<a:gd name="ir" fmla="+- w 0 il"/><a:gd name="ib" fmla="+- h 0 it"/>');
    rect = 'l="il" t="it" r="ir" b="ib"';
    path = move('l', 'vc') + '<a:arcTo wR="wd2" hR="hd2" stAng="10800000" swAng="10800000"/>' +
      '<a:arcTo wR="wd2" hR="hd2" stAng="0" swAng="10800000"/>';
  } else if (preset === 'foldedCorner') {
    adjustments = '<a:gd name="adj" fmla="val 16667"/>';
    guides.push('<a:gd name="fold" fmla="*/ ss adj 100000"/><a:gd name="fx" fmla="+- w 0 fold"/><a:gd name="fy" fmla="+- h 0 fold"/>');
    handles = '<a:ahXY gdRefX="adj" minX="0" maxX="50000"><a:pos x="fx" y="b"/></a:ahXY>';
    rect = 'l="l" t="t" r="r" b="fy"';
    path = move('l', 't') + line('r', 't') + line('r', 'fy') + line('fx', 'b') + line('l', 'b');
    detail = move('r', 'fy') + line('fx', 'fy') + line('fx', 'b');
  } else if (preset === 'roundRect') {
    // Match the native radius, adjustable corner and text inset.
    adjustments = '<a:gd name="adj" fmla="val 16667"/>';
    guides.push('<a:gd name="radius" fmla="*/ ss adj 100000"/><a:gd name="rx" fmla="+- w 0 radius"/><a:gd name="ry" fmla="+- h 0 radius"/>',
      '<a:gd name="inset" fmla="*/ radius 29289 100000"/><a:gd name="ir" fmla="+- w 0 inset"/><a:gd name="ib" fmla="+- h 0 inset"/>');
    handles = '<a:ahXY gdRefX="adj" minX="0" maxX="50000"><a:pos x="radius" y="t"/></a:ahXY>';
    rect = 'l="inset" t="inset" r="ir" b="ib"';
    const arc = (start: number) => `<a:arcTo wR="radius" hR="radius" stAng="${start}" swAng="5400000"/>`;
    path = move('l', 'radius') + arc(10800000) + line('rx', 't') + arc(16200000) +
      line('r', 'ry') + arc(0) + line('radius', 'b') + arc(5400000);
  } else if (preset === 'diamond') {
    guides.push('<a:gd name="xRight" fmla="*/ w 3 4"/><a:gd name="yBottom" fmla="*/ h 3 4"/>');
    rect = 'l="wd4" t="hd4" r="xRight" b="yBottom"';
    path = move('hc', 't') + line('l', 'vc') + line('hc', 'b') + line('r', 'vc');
  } else {
    path = move('l', 't') + line('l', 'b') + line('r', 'b') + line('r', 't');
  }
  const lines = detail ? `<a:path fill="none">${detail}</a:path>` : '';
  return `<a:custGeom><a:avLst>${adjustments}</a:avLst><a:gdLst>${guides.join('')}</a:gdLst><a:ahLst>${handles}</a:ahLst><a:cxnLst>${standard}${extra}</a:cxnLst>
    <a:rect ${rect}/><a:pathLst><a:path>${path}<a:close/></a:path>${lines}</a:pathLst></a:custGeom>`;
}

export function connections(points: Pt[], from: Endpoint, to: Endpoint): string {
  const start = site(from, points[0]!, points[1]!);
  const end = site(to, points.at(-1)!, points.at(-2)!);
  return `<a:stCxn id="${from.id}" idx="${start}"/><a:endCxn id="${to.id}" idx="${end}"/>`;
}

interface Route {
  points: Pt[];
  box: Box;
  transform: string;
  geometry: string;
}

// Excel repairs custom geometry on connectors, even when the XML validates.
// Split only unrepresentable routes. A tiny, unfilled shape at each joint
// keeps both halves attached while preserving the original bends.
export function connectorRoutes(path: Pt[]): Route[] {
  const route = presetRoute(path);
  if (route) return [route];
  const i = Math.floor((path.length - 1) / 2);
  const a = path[i]!, b = path[i + 1]!;
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  if (path.length === 3) {
    return [...connectorRoutes(path.slice(0, 2)), ...connectorRoutes(path.slice(1))];
  }
  return [...connectorRoutes([...path.slice(0, i + 1), mid]), ...connectorRoutes([mid, ...path.slice(i + 1)])];
}

function presetRoute(path: Pt[]): Route | undefined {
  const a = path[0]!, b = path.at(-1)!;
  const dx = b.x - a.x, dy = b.y - a.y;
  // Excel for the web displaces rotated elbows inside one-cell anchors.
  // Keep the frame in sheet coordinates. A zero-length first leg lets
  // horizontal-first presets start vertically without rotating the frame.
  const points = path.length > 2 && path[1]!.x === a.x ? [a, ...path] : path;
  const segments = points.length - 1;
  if (segments > 5 || (segments > 1 && (!dx || !dy))) return undefined;
  const w = Math.abs(dx), h = Math.abs(dy);
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  const transform = (dx < 0 ? ' flipH="1"' : '') + (dy < 0 ? ' flipV="1"' : '');
  const preset = segments === 1 ? 'straightConnector1' : `bentConnector${segments}`;
  const guides: string[] = [];
  for (let i = 1; i <= segments - 2; i++) {
    const p = points[i]!;
    const fraction = i % 2 === 1 ? (p.x - a.x) / dx : (p.y - a.y) / dy;
    const value = Math.round(fraction * 100000);
    if (Math.abs(value) > 2147483647) return undefined;
    guides.push(`<a:gd name="adj${i}" fmla="val ${value}"/>`);
  }
  return {
    points: path, box: { x, y, w, h }, transform,
    geometry: `<a:prstGeom prst="${preset}"><a:avLst>${guides.join('')}</a:avLst></a:prstGeom>`,
  };
}
