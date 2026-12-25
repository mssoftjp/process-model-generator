// イベント外置きラベルの退避規則(C-65 / S-62)。
// 交差軸プラス側(横図=下 / 縦図=右)のプールと通信するイベントは、ラベルをマイナス側へ
// 逃がす。逃がさないとラベルがポートを塞ぎ、線が図形の裏側へ回る。
// P1(計測)と P3(経路計画)が同じ集合を見る。片方だけ変えるとラベルとポートが衝突する。

import { isEventKind } from './bpmn.ts';
import { buildPoolIndex } from './pools.ts';
import type { NormGraph } from './types.ts';

/** 交差軸マイナス側へラベルを逃がすイベントの id 集合 */
export function crossMinusLabelEvents(g: NormGraph): Set<string> {
  const pools = buildPoolIndex(g);
  const nodeById = new Map(g.nodes.map((n) => [n.id, n]));
  const out = new Set<string>();
  const poolIdx = (id: string | undefined) => pools.indexOf(id);
  const nodePoolIdx = (id: string) => pools.indexOfNode(id);
  for (const e of g.edges) {
    // A local document directly under a start event needs the same free
    // port as an outgoing message. Keep external message routing dominant.
    if (e.kind === 'assoc') {
      const source = nodeById.get(e.from), target = nodeById.get(e.to);
      if (source?.kind === 'start' && source.label && target?.kind === 'doc' &&
          source.lane === target.lane && !g.edges.some(peer => peer.to === source.id ||
            (peer.from === source.id && peer !== e && peer.kind !== 'seq'))) out.add(source.id);
    }
    if (e.kind !== 'msg') continue;
    if (e.fromPool) {
      const fi = poolIdx(e.fromPool);
      const vi = nodePoolIdx(e.to);
      const v = nodeById.get(e.to);
      if (fi !== undefined && vi !== undefined && fi > vi && v && isEventKind(v.kind)) out.add(v.id);
      continue;
    }
    if (e.toPool) {
      const ui = nodePoolIdx(e.from);
      const ti = poolIdx(e.toPool);
      const u = nodeById.get(e.from);
      if (ui !== undefined && ti !== undefined && ti > ui && u && isEventKind(u.kind)) out.add(u.id);
      continue;
    }
    const u = nodeById.get(e.from);
    const v = nodeById.get(e.to);
    const ui = u ? pools.indexOf(pools.poolOfLane(u.lane)) : undefined;
    const vi = v ? pools.indexOf(pools.poolOfLane(v.lane)) : undefined;
    if (ui === undefined || vi === undefined || Math.abs(ui - vi) !== 1) continue;
    if (ui < vi && u && isEventKind(u.kind)) out.add(u.id);
    if (vi < ui && v && isEventKind(v.kind)) out.add(v.id);
  }
  return out;
}
