import { FONT_SIZE, LINE_H, measureText, quant, wrapText } from './metrics.ts';
import type { NodeCell, NodeGeom, NormNode, PortSide } from './types.ts';

export const DATA_SLANT = 14;
export const DISK_RISE = 7;
export const WAVE_INSET = 6;
export const WAVE_CONTROL = 16;

// Avoid a lone kana or punctuation at the bottom of otherwise full labels.
function balancedLines(label: string, limit: number): string[] {
  const lines = wrapText(label, limit, FONT_SIZE);
  if (lines.length < 2 || measureText(lines.at(-1)!) >= limit / 2) return lines;
  const target = Math.ceil(measureText(label) / lines.length);
  for (let width = target; width < limit; width += FONT_SIZE / 2) {
    const candidate = wrapText(label, width, FONT_SIZE);
    if (candidate.length === lines.length) {
      // Do not move the break into a katakana word for the sake of balance.
      if (candidate.some((line, i) => /\p{Script=Katakana}$/u.test(line) &&
        /^\p{Script=Katakana}/u.test(candidate[i + 1] ?? ''))) continue;
      return candidate;
    }
  }
  return lines;
}

// Prefer a phrase boundary over an even split inside a Japanese term.
// Only wrap a single line when it saves space on a long row of tasks.
function phraseLines(label: string, lines: string[], decision: boolean): string[] {
  if (lines.length > 2 || (lines.length === 1 && (decision || measureText(label) <= 104))) return lines;
  const chars = Array.from(label);
  const limit = decision ? 126 : 168;
  let best = Infinity;
  let result = lines;
  for (let i = 3; i <= chars.length - 3; i++) {
    if (!/[をにでへがはしてい]/u.test(chars[i - 1]!) ||
        !/[\p{Script=Han}\p{Script=Katakana}0-9０-９]/u.test(chars[i]!)) continue;
    const pair = [chars.slice(0, i).join(''), chars.slice(i).join('')];
    const width = Math.max(...pair.map(line => measureText(line)));
    if (width <= limit && width < best) { best = width; result = pair; }
  }
  return result;
}

export function jisCell(n: NormNode, singleExit: boolean, entries: number, compact = false): NodeCell | undefined {
  const label = n.label || (n.kind === 'start' ? 'Start' : n.kind === 'end' ? 'End' : '');
  const normal = label ? balancedLines(label, n.kind === 'xor' ? 126 : 168) : [];
  const lines = compact && (n.kind === 'task' || n.kind === 'xor') ? phraseLines(label, normal, n.kind === 'xor') : normal;
  const labelW = Math.max(0, ...lines.map(line => measureText(line)));
  const labelH = lines.length * LINE_H;
  const cell = (width: number, height: number): NodeCell => {
    const shapeW = quant(width), shapeH = quant(height);
    return {
      id: n.id, shapeW, shapeH, labelLines: lines, labelW, labelH, labelSide: 'inside',
      leftExt: shapeW / 2, rightExt: shapeW / 2, topExt: shapeH / 2, bottomExt: shapeH / 2,
    };
  };
  switch (n.kind) {
    case 'start':
    case 'end': {
      const h = quant(Math.max(40, labelH + 18));
      return cell(Math.max(120, labelW + h), h);
    }
    case 'task':
      return cell(Math.max(compact ? 104 : 128, labelW + (n.subtype === 'call' || n.subtype === 'sub' ? 44 : 28)), Math.max(48, labelH + 20));
    case 'and':
      return cell(Math.max(88, labelW + 24), lines.length ? labelH + 16 : entries > 2 ? 32 : 8);
    case 'xor': {
      if (!label) {
        if (!singleExit) return cell(64, 48);
        // Crowded return tracks can land 14px off center. Leave room
        // on the curved outline for arrowheads and the vertical approach.
        const diameter = entries >= 4 ? 48 : entries === 3 ? 40 : 32;
        return cell(diameter, diameter);
      }
      // Every text corner must fit |dx| / halfWidth + |dy| / halfHeight < 1.
      const w = Math.max(136, labelW + 16 + 2 * (labelH + 4));
      return cell(w, w / 2);
    }
    case 'doc':
      return cell(Math.max(128, labelW + (n.subtype ? 2 * DATA_SLANT + 16 : 24)), Math.max(48, labelH + 28));
    case 'store':
      return cell(Math.max(128, labelW + 24), labelH + 40);
    default:
      return undefined;
  }
}

// Distance from the bounding box to the outline, measured along the arriving
// segment. During logical routing a vertical chart is still transposed.
export function jisInset(n: NodeGeom, side: PortSide, off: number, transposed = false): number {
  const w = transposed ? n.h : n.w, h = transposed ? n.w : n.h;
  if (transposed) side = ({ left: 'top', right: 'bottom', top: 'left', bottom: 'right' } as const)[side];
  const lateral = side === 'left' || side === 'right';
  const t = Math.max(0, Math.min(1, 0.5 + off / (lateral ? h : w)));
  switch (n.kind) {
    case 'start':
    case 'end': {
      const r = h / 2;
      const d = Math.max(0, Math.abs(off) - (lateral ? 0 : w / 2 - r));
      return r - Math.sqrt(Math.max(0, r * r - d * d));
    }
    case 'xor':
      if (isJisConnector(n)) return w / 2 - Math.sqrt(Math.max(0, (w / 2) ** 2 - off ** 2));
      return Math.abs(off) * (lateral ? w / h : h / w);
    case 'doc':
      if (n.subtype === 'input' || n.subtype === 'output') {
        if (lateral) return DATA_SLANT * (side === 'left' ? 1 - t : t);
        return h * Math.max(0, 1 - (side === 'top' ? t : 1 - t) * w / DATA_SLANT);
      }
      // The cubic's x control points divide the width into thirds, so x/w is t.
      return side === 'bottom' ? WAVE_INSET - 3 * WAVE_CONTROL * t * (1 - t) * (1 - 2 * t) : 0;
    case 'store':
      return lateral ? 0 : DISK_RISE * (1 - Math.sqrt(Math.max(0, 1 - (off * 2 / w) ** 2)));
    default:
      return 0;
  }
}

export function isJisConnector(n: NodeGeom): boolean {
  return n.kind === 'xor' && !n.label && n.w === n.h;
}
