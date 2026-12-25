import { edgeLabelBox } from './edge-labels.ts';
import { isJisConnector } from './jis-shapes.ts';
import { measureText } from './metrics.ts';
import { externalNodeLabel, type Box } from './node-labels.ts';
import type { EdgeGeom, Geometry, NodeGeom } from './types.ts';
import { alignElbow, connections, connectorRoutes, emu, shapeGeometry, type Endpoint } from './xlsx-connectors.ts';

export type DrawingSection = { y: number; geometry: Geometry } | { y: number; text: string; size: number };

// The sheet's Normal style uses Arial 12 (9 px per digit at 96 dpi).
export const grid = { columnWidth: 10, digitPx: 9, rowPt: 15 };
export const columnPx = grid.columnWidth * grid.digitPx, rowPx = grid.rowPt * 96 / 72;

const main = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const sheet = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing';
const ink = '334155', amber = 'B45309';
function escape(s: string): string {
  return s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/gu, '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function fill(color?: string): string {
  return color ? `<a:solidFill><a:srgbClr val="${color}"/></a:solidFill>` : '<a:noFill/>';
}

function line(color?: string, width = 1, dash = 'solid', ends = ''): string {
  return `<a:ln w="${emu(width)}">${fill(color)}<a:prstDash val="${dash}"/>${ends}</a:ln>`;
}

interface Shape {
  name: string;
  box: Box;
  preset?: string;
  text?: string;
  size?: number;
  color?: string;
  background?: string;
  stroke?: string;
  weight?: number;
  dashed?: boolean;
  bold?: boolean;
  rotate?: boolean;
  left?: boolean;
  textInset?: number;
  caption?: string;
  description?: string;
}

function textBody(shape: Shape): string {
  if (!shape.text) return '';
  const size = Math.round((shape.size ?? 14) * 75);
  const font = `sz="${size}" b="${shape.bold ? 1 : 0}"`;
  const lines = shape.text.split('\n').map(s =>
    `<a:p><a:pPr algn="${shape.left ? 'l' : 'ctr'}"/><a:r><a:rPr ${font}>${fill(shape.color ?? '172033')}<a:latin typeface="Calibri"/><a:ea typeface="Yu Gothic"/></a:rPr><a:t>${escape(s)}</a:t></a:r><a:endParaRPr ${font}/></a:p>`);
  const inset = emu(shape.textInset ?? 0);
  return `<xdr:txBody><a:bodyPr vert="${shape.rotate ? 'vert270' : 'horz'}" wrap="${inset ? 'square' : 'none'}" lIns="${inset}" tIns="0" rIns="${inset}" bIns="0" anchor="ctr"><a:noAutofit/></a:bodyPr><a:lstStyle/>${lines.join('')}</xdr:txBody>`;
}

function anchor(box: Box, yOffset: number, transform: string, object: (xfrm: string) => string): string {
  // Round once so fractional text positions agree with the cell markers.
  const x = emu(box.x), y = emu(box.y + yOffset);
  const pos = `x="${x}" y="${y}"`;
  const extent = `cx="${emu(box.w)}" cy="${emu(box.h)}"`;
  const xfrm = `<a:xfrm${transform}><a:off ${pos}/><a:ext ${extent}/></a:xfrm>`;
  const col = Math.max(0, Math.floor(x / emu(columnPx)));
  const row = Math.max(0, Math.floor(y / emu(rowPx)));
  const origin = `<xdr:from><xdr:col>${col}</xdr:col><xdr:colOff>${x - emu(columnPx) * col}</xdr:colOff><xdr:row>${row}</xdr:row><xdr:rowOff>${y - emu(rowPx) * row}</xdr:rowOff></xdr:from>`;
  return `<xdr:oneCellAnchor>${origin}<xdr:ext ${extent}/>${object(xfrm)}<xdr:clientData/></xdr:oneCellAnchor>`;
}

// A slightly narrower text area can preserve a Japanese phrase boundary
// without inserting a newline into copied text. Leave room for both lines.
function taskInset(n: NodeGeom): number {
  const spare = n.w - measureText(n.label);
  // Excel reserves space for the rounded corners in addition to the
  // text insets. Keep short labels from wrapping just their last kana.
  if (n.labelSide !== 'inside' && spare >= 10 && spare < 16) return 1;
  if (n.labelLines.length !== 2 || spare >= 8 ||
      !/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+$/u.test(n.label)) return 4;
  const parts = /^(.+[をでにへがとはて])([\p{Script=Han}\p{Script=Katakana}].{2,})$/u.exec(n.label);
  if (!parts || parts[1]!.length < parts[2]!.length) return 4;
  return Math.max(4, (n.w - measureText(parts[1]!) - 7) / 2);
}

function nodeShape(n: NodeGeom): Shape {
  const inside = n.labelSide === 'inside';
  const shape: Shape = {
    name: `node-${n.id}`, caption: n.label, box: n, background: 'FFFFFF', stroke: ink, weight: 1.3,
    description: [n.label, n.kind, n.subtype, n.loop, n.eventSubTrigger, n.callTaskType,
      n.eventThrow && 'throw', n.collection && 'collection', n.compensation && 'compensation',
      n.adhoc && 'ad-hoc', n.provisional && 'provisional'].filter(Boolean).join(' / '),
  };
  if (n.provisional) { shape.dashed = true; shape.stroke = amber; }
  if (inside || ['task', 'note', 'group'].includes(n.kind)) shape.text = n.labelLines.join('\n');
  switch (n.kind) {
    case 'task':
      // Let Excel reflow editable text. Only the marker row needs a hard break.
      shape.text = n.label;
      shape.textInset = taskInset(n);
      shape.preset = inside ? (['sub', 'call'].includes(n.subtype ?? '') ? 'flowChartPredefinedProcess' : 'rect') : 'roundRect';
      if (n.subtype === 'call') shape.weight = 3;
      if (!inside) {
        const markers = [
          (n.subtype === 'sub' || n.subtype === 'call' && n.callProcess !== false) && '⊞',
          n.loop && ({ loop: '↻', sequential: '≡', parallel: 'Ⅲ' })[n.loop],
          n.compensation && '◀◀', n.adhoc && '∼',
        ].filter(Boolean);
        if (markers.length) shape.text += '\n' + markers.join(' ');
      }
      break;
    case 'start': case 'end': case 'mid': case 'boundary':
      shape.preset = inside ? 'flowChartTerminator' : 'ellipse';
      if (!inside) {
        shape.weight = n.kind === 'end' ? 3.5 : n.kind === 'start' ? 1.3 : 2;
        if (n.interrupting === false) shape.dashed = true;
        const symbols: Record<string, string> = { message: '✉', timer: '◷', error: 'ϟ', signal: '△', terminate: '●',
          compensation: '◀◀', conditional: '▤', link: '→', escalation: '⌃', cancel: '×', multiple: '⬠', parallelMultiple: '+' };
        shape.text = symbols[n.subtype ?? ''];
        shape.size = n.subtype === 'compensation' ? 11 : 17;
      }
      break;
    case 'xor': case 'and':
      shape.preset = inside && n.kind === 'and' ? 'rect' : inside && isJisConnector(n) ? 'ellipse' : 'diamond';
      if (!inside) {
        shape.text = n.subtype === 'or' ? '○' : n.subtype === 'complex' ? '✳' :
          n.subtype === 'event' ? '⬠' : n.kind === 'and' ? '+' : '×';
        shape.size = 22;
        shape.bold = true;
      }
      break;
    case 'doc': shape.preset = inside ? (n.subtype ? 'flowChartInputOutput' : 'flowChartDocument') : 'foldedCorner'; break;
    case 'store': shape.preset = 'can'; break;
    case 'note': case 'group': shape.size = 12; shape.dashed = true; break;
  }
  return shape;
}

function heading(name: string, box: Box, label: string, side: boolean, pool = false): Shape {
  const stack = side && /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+$/u.test(label) &&
    Array.from(label).length * 16 <= box.h;
  return { name, box, caption: label, text: stack ? Array.from(label).join('\n') : label, rotate: side && !stack,
    size: 12, bold: true, background: pool ? 'DCE2E9' : 'EDF1F5', stroke: 'CBD2DB' };
}

function edgeLine(e: EdgeGeom, first: boolean, last: boolean): string {
  const head = e.kind === 'msg' ? 'oval' : e.assocKind === 'both' ? 'arrow' : e.isConditional ? 'diamond' : 'none';
  const tail = e.kind === 'seq' ? 'triangle' : e.assocKind === 'undirected' ? 'none' : 'arrow';
  const dash = e.provisional || e.kind === 'msg' ? 'dash' : e.kind === 'assoc' ? 'sysDot' : 'solid';
  return line(e.provisional ? amber : e.kind === 'msg' ? '236E91' : '475569', e.mainHint ? 2 : 1.3, dash,
    `<a:headEnd type="${first ? head : 'none'}"/><a:tailEnd type="${last ? tail : 'none'}"/>`);
}

function objectName(key: string, id: number, caption = ''): string {
  const label = Array.from(caption.replace(/\s+/g, ' ').trim()).slice(0, 36).join('');
  return escape(`${Array.from(key).slice(0, 80).join('')} (${id})${label ? ' ' + label : ''}`);
}

export function renderDrawing(sections: DrawingSection[]) {
  // Leave ID 1 for the drawing root. Excel for the web can renumber
  // shapes on edit without updating the connector IDs if we use it.
  let nextId = 2;
  let right = 0, bottom = 0;
  const printBoxes: Box[] = [];
  const objects: (string | (() => string))[] = [];
  for (const section of sections) {
    const offset = section.y;
    function add(shape: Shape): Endpoint {
      const id = nextId++, preset = shape.preset ?? 'rect';
      const name = objectName(shape.name, id, shape.caption ?? shape.text);
      right = Math.max(right, shape.box.x + shape.box.w);
      bottom = Math.max(bottom, offset + shape.box.y + shape.box.h);
      const desc = escape(shape.description ?? shape.text ?? '');
      const endpoint: Endpoint = { id, preset, box: shape.box };
      if (!/^(band|frame|pool|lane)-/.test(shape.name)) {
        const { x, y, w, h } = shape.box;
        printBoxes.push({ x, y: y + offset, w, h });
      }
      // Resolve shape geometry after all connectors have registered their sites.
      objects.push(() => anchor(shape.box, offset, '', xfrm =>
        `<xdr:sp><xdr:nvSpPr><xdr:cNvPr id="${id}" name="${name}" descr="${desc}"/><xdr:cNvSpPr/></xdr:nvSpPr>
        <xdr:spPr>${xfrm}${shapeGeometry(endpoint)}${fill(shape.background)}${line(shape.stroke, shape.weight, shape.dashed ? 'dash' : 'solid')}</xdr:spPr>${textBody(shape)}</xdr:sp>`));
      return endpoint;
    }
    function title(text: string, y: number, size: number) {
      add({ name: 'title', text, box: { x: 24, y, w: Math.max(80, measureText(text, size) * 1.15), h: 24 },
        size, bold: size >= 16, left: true });
    }
    if ('text' in section) { title(section.text, 12, section.size); continue; }
    const g = section.geometry;
    if (g.title) title(g.title, 30, 16);
    const vertical = g.orientation === 'vertical';
    const poolSize = g.pools.length ? 34 : 0;
    const header = (box: Box, size: number) => vertical ? { ...box, h: size } : { ...box, w: size };
    const pools = new Map<string, Endpoint>(), nodes = new Map<string, Endpoint>();
    const duplicate = new Set<string>();
    for (const p of g.pools) {
      const lanes = g.lanes.filter(l => vertical ? l.x >= p.x && l.x < p.x + p.w : l.y >= p.y && l.y < p.y + p.h);
      if (lanes.some(l => l.blackbox)) continue;
      if (lanes.length === 1 && lanes[0]!.label === p.label) duplicate.add(lanes[0]!.id);
      if (g.edges.some(e => e.fromPool === p.id || e.toPool === p.id)) {
        pools.set(p.id, add({ name: `frame-${p.id}`, box: p }));
      }
      add(heading(`pool-${p.id}`, header(p, poolSize), p.label, !vertical, true));
    }
    for (const [i, lane] of g.lanes.entries()) {
      if (lane.blackbox) {
        pools.set(lane.id, add(heading(`pool-${lane.id}`, lane, lane.label, vertical, true)));
        continue;
      }
      const box = vertical ? { ...lane, y: lane.y + poolSize, h: lane.h - poolSize } :
        { ...lane, x: lane.x + poolSize, w: lane.w - poolSize };
      add({ name: `band-${lane.id}`, box, background: i % 2 ? 'F8FAFC' : undefined, stroke: 'CBD2DB' });
      add(heading(`lane-${lane.id}`, header(box, g.headerW - poolSize), duplicate.has(lane.id) ? '' : lane.label, !vertical));
    }
    for (const n of g.nodes) nodes.set(n.id, add(nodeShape(n)));
    const routes = g.edges.slice();
    const labels = [...g.nodes.map(n => externalNodeLabel(n)?.box), ...g.edges.map(edgeLabelBox)]
      .filter((b): b is Box => !!b);
    for (const [i, e] of g.edges.entries()) {
      const from = e.fromPool ? pools.get(e.fromPool) : nodes.get(e.from);
      const to = e.toPool ? pools.get(e.toPool) : nodes.get(e.to);
      if (!from || !to || e.points.length < 2) throw new Error(`Missing Excel connection for ${e.id}`);
      const obstacles = e.points.length === 3 ?
        [...labels, ...g.nodes.filter(n => n.id !== e.from && n.id !== e.to)] : [];
      const aligned = alignElbow(e, from, to, obstacles, routes);
      for (const p of aligned.points) {
        right = Math.max(right, p.x);
        bottom = Math.max(bottom, offset + p.y);
      }
      routes[i] = aligned;
      let source = from;
      const parts = connectorRoutes(aligned.points);
      for (const [j, route] of parts.entries()) {
        const last = j === parts.length - 1;
        const end = route.points.at(-1)!;
        const target = last ? to : add({ name: `joint-${e.id}-${j}`,
          box: { x: end.x - 0.05, y: end.y - 0.05, w: 0.1, h: 0.1 } });
        const id = nextId++;
        const name = objectName('edge-' + e.id + (j ? '-part' + (j + 1) : ''), id, e.label);
        const refs = connections(route.points, source, target);
        objects.push(anchor(route.box, offset, route.transform, xfrm =>
          `<xdr:cxnSp><xdr:nvCxnSpPr><xdr:cNvPr id="${id}" name="${name}" descr="${escape(e.label ?? '')}"/>
          <xdr:cNvCxnSpPr>${refs}</xdr:cNvCxnSpPr></xdr:nvCxnSpPr>
          <xdr:spPr>${xfrm}${route.geometry}<a:noFill/>${edgeLine(e, j === 0, last)}</xdr:spPr></xdr:cxnSp>`));
        source = target;
      }
    }
    for (const n of g.nodes) {
      const label = externalNodeLabel(n);
      if (label) add({ name: `label-node-${n.id}`, text: n.labelLines.join('\n'), box: label.box, size: 12 });
    }
    for (const e of routes) {
      if (e.isDefault) {
        const [start, next] = e.points;
        const dx = next!.x - start!.x, dy = next!.y - start!.y;
        const t = Math.min(0.5, 10 / Math.hypot(dx, dy));
        add({ name: `default-${e.id}`, box: { x: start!.x + dx * t - 6, y: start!.y + dy * t - 9, w: 12, h: 18 },
          text: dx ? '/' : '＼', size: 14, bold: true });
      }
      const box = edgeLabelBox(e);
      if (box) add({ name: `label-edge-${e.id}`, text: e.label, box, size: 11 });
    }
  }
  const xml = objects.map(o => typeof o === 'string' ? o : o()).join('\n');
  return { right, bottom, printBoxes, xml: `<xdr:wsDr xmlns:xdr="${sheet}" xmlns:a="${main}">${xml}</xdr:wsDr>` };
}
