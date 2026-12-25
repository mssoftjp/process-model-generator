// 公開 API。テキスト -> IR -> P0..P6 -> SVG。
// 同じテキストと同じオプションは同じ絵(C-82)。乱数・時刻・環境計測をどこにも持たない。

import { applyStrictSemantics } from './bpmn.ts';
import { buildPoolIndex } from './pools.ts';
import { crossMinusLabelEvents } from './message-labels.ts';
import { laneMetrics, laneOrderCandidate } from './lane-order.ts';
import { alignHandoffs, compactEmptyColumns, directReflow, shorterRuns } from './handoffs.ts';
import { alignJisBranchEnds } from './jis-placement.ts';
import { checkJis } from './jis-validation.ts';
import { parse } from './parse.ts';
import { normalize } from './normalize.ts';
import { measureNodes } from './measure.ts';
import { centerBranchRuns, faceMessagePartners, localPlacementCandidates, place } from './place.ts';
import { route } from './route.ts';
import { computeCoords, PAD, TITLE_H, transposeCells, VERT_GUTTER_LABEL_NEED } from './coords.ts';
import { EDGE_FONT_SIZE, measureText, TITLE_FONT_SIZE } from './metrics.ts';
import { computeHops, wire } from './wire.ts';
import { clearMessageCaptions, inspectEdgeLabels, placeEdgeLabels } from './edge-labels.ts';
import { checkNodeLabelRoutes, checkOracle } from './oracle.ts';
import { diagnosePageBudget } from './page-budget.ts';
import { improveRouting } from './sift-order.ts';
import { messageShortcuts } from './route/message-shortcuts.ts';
import { localSequenceCandidates, sameEntry } from './route/local-candidates.ts';
import { inspectNodeLabelRoutes } from './node-labels.ts';
import { rawHits } from './route-intersections.ts';
import { connectedRouteCandidates, improveDataAssociations, sharedPair, visualAppearancePenalty } from './oarsp.ts';
import { renderSvg } from './svg.ts';
import { isDocLike } from './types.ts';
import type { CompileOptions, CompileResult, Diagnostic, Geometry, NormGraph, Orientation, Placement, RoutePlan } from './types.ts';

export class CompileError extends Error {
  constructor(public diagnostics: Diagnostic[]) {
    super(
      'コンパイルエラー:\n' +
        diagnostics.filter((d) => d.level === 'error').map((d) =>
          `  ${d.code}${d.line === undefined ? '' : ' (line ' + d.line + ')'}: ${d.message}`).join('\n'),
    );
  }
}

export function compile(source: string, opts: CompileOptions = {}): CompileResult {
  const strict = opts.strict ?? false;
  const parsed = parse(source);
  const diagnostics = applyStrictSemantics(parsed.diagnostics, strict);
  const ir = parsed.ir;
  if (strict && diagnostics.some((d) => d.level === 'error')) {
    throw new CompileError(diagnostics);
  }

  if (opts.style === 'jis') {
    const issues = checkJis(ir);
    diagnostics.push(...issues);
    if (issues.some(d => d.level === 'error')) throw new CompileError(diagnostics);
  }

  const normalized = normalize(ir, strict);
  const diags = [...diagnostics, ...normalized.report];
  if (strict && normalized.report.some((d) => d.level === 'error')) {
    throw new CompileError(diags);
  }

  const result = draw(normalized, opts, diags);
  // Preserve the declared order. For a strict authoring pass, compare one
  // alternative with the same normalized graph and all routing checks.
  const candidate = strict && opts.optimizePlacement !== false && laneOrderCandidate(ir);
  if (candidate) {
    try {
      const preview = draw({ ...normalized, lanes: candidate.lanes }, opts, []);
      const before = laneMetrics(result.geometry), after = laneMetrics(preview.geometry);
      const keys = Object.keys(before) as (keyof typeof before)[];
      if (keys.every(key => after[key] <= before[key])) {
        diags.push({ level: 'info', code: 'N-542',
          message: `If lane order is flexible, compare ${candidate.changes.join('; ')}. Preview: crossings ${before.crossings} -> ${after.crossings}, bends ${before.bends} -> ${after.bends}, wire length ${before.length} -> ${after.length}.` });
      }
    } catch (error) {
      if (!(error instanceof CompileError)) throw error;
    }
  }
  return result;
}

function draw(normalized: NormGraph, opts: CompileOptions, diags: Diagnostic[]): CompileResult {
  const strict = opts.strict ?? false;
  const orientation: Orientation = normalized.orientation ?? opts.orientation ?? (opts.style === 'jis' ? 'vertical' : 'horizontal');
  const vertical = orientation === 'vertical';

  // 交差軸プラス側(横図=下/縦図=右)からイベントへ着くメッセージは、ラベルを反対側へ逃がす。
  // 黒箱プール発も同じ。P3(route)も同じ集合でポートの空きを判定する。
  const labelCrossMinus = crossMinusLabelEvents(normalized);
  const cells = measureNodes(normalized.nodes, labelCrossMinus, orientation, opts.style, normalized.edges); // P1
  const placement = place(normalized); // P2
  // 縦図: P2/P3 は論理軸のまま使い(向き不変)、P4 へ渡すセルとラベル余白だけ論理軸へ写す
  const cellsL = vertical ? transposeCells(cells) : cells;
  const titleShift = vertical && normalized.title ? TITLE_H : 0;
  const assemble = (plan: RoutePlan, candidatePlacement: Placement, measured: typeof cellsL, compact: boolean) => {
    const planL = vertical
      ? {
        ...plan,
        gutterLabelNeed: new Map(
          [...plan.gutterLabelNeed].map(([gi, w]) => [gi, Math.min(w, VERT_GUTTER_LABEL_NEED)]),
        ),
      }
      : plan;
    const coords = computeCoords(normalized, candidatePlacement, measured, planL, !vertical, compact);
    const edges = wire(normalized, planL, coords, orientation, titleShift); // P5(実座標)
    const nodes = normalized.nodes.map((n) => {
      const lg = coords.nodeGeom.get(n.id)!;
      if (!vertical) return lg;
      // 論理→実の転置。shapeW/H はセル側で入れ替え済みなので、ここで実寸へ戻る
      return { ...lg, x: lg.y, y: lg.x + titleShift, w: lg.h, h: lg.w, cx: lg.cy, cy: lg.cx + titleShift };
    });
    const band = <T extends { x: number; y: number; w: number; h: number }>(b: T): T =>
      vertical ? { ...b, x: b.y, y: b.x + titleShift, w: b.h, h: b.w } : b;
    // タイトルは回転しない横書きなので、向きによらず実 x 方向の幅を要求する。
    // 縦図(幅=レーン軸)や小さな横図では帯より広くなり得るため、キャンバス幅だけを
    // 広げる(帯 bandRight はレーンの実体なので触らない)
    const titleNeed = normalized.title ? PAD + measureText(normalized.title, TITLE_FONT_SIZE) * 1.25 + PAD : 0;
    const geometry: Geometry = {
      title: normalized.title,
      orientation,
      width: Math.max(vertical ? coords.height : coords.width, titleNeed),
      height: vertical ? coords.width + titleShift : coords.height,
      headerW: coords.headerW,
      bandRight: vertical ? coords.height - PAD : coords.bandRight,
      bandBottom: vertical ? coords.bandRight + titleShift : coords.height - PAD,
      pools: coords.poolGeoms.map(band),
      lanes: coords.lanes.map(band),
      nodes,
      edges,
    };
    computeHops(edges);
    const labelReport = placeEdgeLabels(geometry);
    return { plan: planL, geometry, coords, titleShift, labelReport };
  };
  // 候補の選定: 基準経路から始め、後段の候補はそれぞれ「現在の採用より layoutScore が良いときだけ」
  // 置き換える。候補は前の採用結果を入力に作られるので順序は固定(改善経路 → 精錬 → データ関連)。
  interface Candidate {
    name: string;
    assembled: ReturnType<typeof assemble>;
    geometry: Geometry;
    violations: Diagnostic[];
    labelReport: ReturnType<typeof assemble>['labelReport'];
  }
  const candidateOf = (name: string, assembled: ReturnType<typeof assemble>): Candidate => ({
    name, assembled, geometry: assembled.geometry,
    violations: checkOracle(normalized, assembled.geometry), labelReport: assembled.labelReport,
  });
  const noNewInterference = (old: Candidate, next: Candidate) =>
    inspectNodeLabelRoutes(next.geometry).length <= inspectNodeLabelRoutes(old.geometry).length &&
    next.labelReport.nodeHits <= old.labelReport.nodeHits &&
    next.labelReport.edgeHits <= old.labelReport.edgeHits &&
    next.labelReport.labelHits <= old.labelReport.labelHits &&
    next.labelReport.stolen <= old.labelReport.stolen &&
    next.labelReport.ambiguous <= old.labelReport.ambiguous &&
    !next.geometry.edges.some((a, i) => next.geometry.edges.slice(i + 1).some((b, j) =>
      sharedPair(a, b) > sharedPair(old.geometry.edges[i]!, old.geometry.edges[i + 1 + j]!) + 0.01));
  const solvePlacement = (candidatePlacement: Placement, compact = false) => {
    const measured = compact
      ? measureNodes(normalized.nodes, labelCrossMinus, orientation, opts.style, normalized.edges, true)
      : cellsL;
    const materialize = (plan: RoutePlan) => assemble(plan, candidatePlacement, measured, compact);
    const adopted = new Set<string>();
    let selected = candidateOf('baseline', materialize(route(normalized, candidatePlacement, false)));
    const consider = (candidate: Candidate) => {
      if (inspectNodeLabelRoutes(candidate.geometry).length > inspectNodeLabelRoutes(selected.geometry).length) return;
      if (compareScore(layoutScore(candidate), layoutScore(selected)) < 0) {
        selected = candidate;
        adopted.add(candidate.name);
      }
    };
    consider(candidateOf('improved', materialize(route(normalized, candidatePlacement, true))));
    const readability = adopted.has('improved');
    // A late rejection can cross several approvals. Reserve a real track
    // above the receiving row so the arrow has room even in a shallow lane.
    if (!vertical && opts.style === 'jis') {
      const hits = rawHits(selected.geometry.edges);
      const crossed = new Set(hits.flatMap(h => [h.a, h.b]));
      const returns = selected.geometry.edges.filter(e => e.kind === 'seq' && e.isReturn && crossed.has(e.id));
      for (const e of returns.slice(0, 4)) {
        const old = selected.geometry;
        const trial = candidateOf('target-return', materialize(route(normalized, candidatePlacement, true, { targetReturn: e.id })));
        if (!trial.violations.length && rawHits(trial.geometry.edges).length < rawHits(old.edges).length &&
            trial.geometry.width <= old.width && trial.geometry.height <= old.height + 24 &&
            noNewInterference(selected, trial)) consider(trial);
      }
    }
    const refinedAssembled = improveRouting(normalized, candidatePlacement, readability, materialize, selected.assembled);
    if (refinedAssembled.geometry.edges !== selected.geometry.edges) consider(candidateOf('refined', refinedAssembled));
    const oarspGeometry = improveDataAssociations(selected.geometry);
    if (oarspGeometry !== selected.geometry) {
      computeHops(oarspGeometry.edges);
      const labelReport = placeEdgeLabels(oarspGeometry);
      consider(candidateOf('oarsp', { ...selected.assembled, geometry: oarspGeometry, labelReport }));
    }
    {
      const before = selected;
      function* candidates() {
        yield* connectedRouteCandidates(before.geometry);
        yield* messageShortcuts(before.geometry);
      }
      for (const connected of candidates()) {
        // Carry forward already adopted changes in independent groups. Every merged
        // world is checked again; old reservations and collisions are never assumed safe.
        const geometry = { ...connected, edges: connected.edges.map((e, i) =>
          e.points === before.geometry.edges[i]!.points ? { ...selected.geometry.edges[i]!, hops: undefined } : e) };
        if (rawHits(geometry.edges).length > rawHits(selected.geometry.edges).length) continue;
        if (checkOracle(normalized, geometry).length > 0) continue;
        if (geometry.edges.some((a, i) => geometry.edges.slice(i + 1).some((b, j) =>
          sharedPair(a, b) > sharedPair(before.geometry.edges[i]!, before.geometry.edges[i + 1 + j]!) + 0.01))) continue;
        computeHops(geometry.edges);
        const labelReport = placeEdgeLabels(geometry);
        if (labelReport.nodeHits > selected.labelReport.nodeHits ||
            labelReport.edgeHits > selected.labelReport.edgeHits ||
            labelReport.labelHits > selected.labelReport.labelHits ||
            labelReport.stolen > selected.labelReport.stolen ||
            labelReport.ambiguous > selected.labelReport.ambiguous) continue;
        consider(candidateOf('connected-routes', { ...selected.assembled, geometry, labelReport }));
      }
    }
    // Bounded sweeps let port ordering and independent shortcuts improve one another.
    for (let sweep = 0; sweep < 4; sweep++) {
      const before = selected;
      for (const geometry of localSequenceCandidates(before.geometry)) {
        const introducesSharing = geometry.edges.some((a, i) => geometry.edges.slice(i + 1).some((b, j) =>
          sharedPair(a, b) > sharedPair(before.geometry.edges[i]!, before.geometry.edges[i + 1 + j]!) + 0.01));
        if (introducesSharing) continue;
        const violations = checkOracle(normalized, geometry);
        if (violations.length > 0) continue;
        computeHops(geometry.edges);
        const labelReport = placeEdgeLabels(geometry);
        if (labelReport.nodeHits > selected.labelReport.nodeHits ||
            labelReport.edgeHits > selected.labelReport.edgeHits ||
            labelReport.labelHits > selected.labelReport.labelHits ||
            labelReport.stolen > selected.labelReport.stolen ||
            labelReport.ambiguous > selected.labelReport.ambiguous) continue;
        consider(candidateOf('local-sequence', { ...selected.assembled, geometry, labelReport }));
      }
      if (before === selected) break;
    }

    return { selected, adopted, placement: candidatePlacement };
  };
  let solution = solvePlacement(placement);
  if (opts.optimizePlacement !== false) {
    const original = solution;
    for (const proposed of localPlacementCandidates(normalized, original.placement, original.selected.geometry)) {
      const candidatePlacement = { ...solution.placement, row: new Map(proposed.row),
        reserved: new Map(solution.placement.reserved), laneRows: new Map(solution.placement.laneRows) };
      for (const [lane, runs] of proposed.reserved) {
        if (runs === original.placement.reserved.get(lane)) continue;
        candidatePlacement.reserved.set(lane, runs);
        candidatePlacement.laneRows.set(lane, proposed.laneRows.get(lane)!);
      }
      for (const [id, row] of original.placement.row) {
        if (proposed.row.get(id) === row) candidatePlacement.row.set(id, solution.placement.row.get(id)!);
      }
      const candidate = solvePlacement(candidatePlacement);
      const old = solution.selected, next = candidate.selected;
      // A placement change must remove actual crossings globally, not move them.
      if (rawHits(next.geometry.edges).length >= rawHits(old.geometry.edges).length ||
          !noNewInterference(old, next) ||
          next.geometry.width * next.geometry.height > old.geometry.width * old.geometry.height * 1.15) continue;
      if (compareScore(layoutScore(next), layoutScore(old)) < 0) solution = candidate;
    }
    const mirrored = faceMessagePartners(normalized, solution.placement, solution.selected.geometry);
    if (mirrored) {
      const candidate = solvePlacement(mirrored);
      const old = solution.selected, next = candidate.selected;
      if (!next.violations.length && noNewInterference(old, next) &&
          rawHits(next.geometry.edges).length < rawHits(old.geometry.edges).length &&
          compareScore(layoutScore(next), layoutScore(old)) < 0) solution = candidate;
    }
    const centered = centerBranchRuns(normalized, solution.placement);
    if (centered) {
      const candidate = solvePlacement(centered);
      const old = solution.selected, next = candidate.selected;
      if (!next.violations.length && noNewInterference(old, next) &&
          rawHits(next.geometry.edges).length <= rawHits(old.geometry.edges).length &&
          next.geometry.width * next.geometry.height <= old.geometry.width * old.geometry.height &&
          compareScore(layoutScore(next), layoutScore(old)) < 0) solution = candidate;
    }
    if (solution !== original && rawHits(solution.selected.geometry.edges).length <
        rawHits(original.selected.geometry.edges).length) solution.adopted.add('local-placement');
    const tryAlignment = (aligned: Placement | undefined, requireFewerTurns = true) => {
      if (!aligned) return;
      const candidate = solvePlacement(aligned);
      const old = solution.selected, next = candidate.selected;
      if (!next.violations.length && next.geometry.height <= old.geometry.height &&
          next.geometry.width <= old.geometry.width &&
          rawHits(next.geometry.edges).length <= rawHits(old.geometry.edges).length &&
          noNewInterference(old, next) && shorterRuns(old.geometry, next.geometry, requireFewerTurns)) {
        if (solution.adopted.has('local-placement')) candidate.adopted.add('local-placement');
        solution = candidate;
      }
    };
    if (opts.style === 'jis') {
      tryAlignment(alignHandoffs(normalized, solution.placement, 'jis'));
      tryAlignment(alignHandoffs(normalized, solution.placement, 'decisions'));
      tryAlignment(alignJisBranchEnds(normalized, solution.placement));
    } else {
      tryAlignment(alignHandoffs(normalized, solution.placement, 'joins'));
      if (normalized.pools.length > 1) tryAlignment(compactEmptyColumns(solution.placement), false);
    }
    if (!vertical) {
      const old = solution.selected;
      // Try one reflow on long, wide charts only. Keep the original type
      // size and require a real width saving without extra turns.
      const budget = diagnosePageBudget(old.geometry).metrics;
      if (old.geometry.width > 3 * old.geometry.height && budget.timeScreens > 1.25) {
        const trial = solvePlacement(solution.placement, true);
        const next = trial.selected;
        if (!next.violations.length && diagnosePageBudget(next.geometry).metrics.fitFont > budget.fitFont &&
            next.geometry.height <= old.geometry.height * 1.15 && noNewInterference(old, next) &&
            rawHits(next.geometry.edges).length <= rawHits(old.geometry.edges).length &&
            (shorterRuns(old.geometry, next.geometry, false) || directReflow(old.geometry, next.geometry))) {
          if (solution.adopted.has('local-placement')) trial.adopted.add('local-placement');
          solution = trial;
        }
      }
    }
  }
  const { selected, adopted } = solution;
  const geometry = selected.geometry;
  if (clearMessageCaptions(geometry)) Object.assign(selected.labelReport, inspectEdgeLabels(geometry));
  if (adopted.has('local-placement')) {
    diags.push({ level: 'info', code: 'N-438', message: '残存交差の周辺配置を再評価し、通路・ポート・ラベルを再生成' });
  }
  if (adopted.has('local-sequence')) {
    diags.push({ level: 'info', code: 'N-435', message: '全図検査により合流ポート交換・シーケンス短絡候補を採用' });
  }
  if (adopted.has('connected-routes')) {
    diags.push({ level: 'info', code: 'N-437', message: '全図検査により混在入線・分岐出線の接続面と経路を共同最適化' });
  }
  const edges = geometry.edges;
  diags.push(...checkNodeLabelRoutes(geometry));
  if (adopted.has('improved')) {
    diags.push({ level: 'info', code: 'N-431', message: '全体可読性スコアにより改善経路を採用' });
  }
  if (adopted.has('oarsp')) {
    diags.push({ level: 'info', code: 'N-434', message: 'Data Association の直交可視グラフ経路を採用' });
  }

  // 不変条件の安全網: DFS 後退辺の対象は祖先なので、列は必ず手前になるはず。
  // プールをまたぐ辺は対象外(各プールの時間軸は独立で、S-15 の時系列整列は
  // 受信側の列だけを送信側以降へ動かすため、プール間の関連は前後どちらにもなり得る)。
  const poolOfNode = buildPoolIndex(normalized).poolOfNode;
  // 文書類は状態であり時間軸を進めない(S-73)。書き手の列へ戻す配置(S-13)があるため、
  // 文書類を端点に持つ戻り辺は列の前後関係を約束しない。
  const kindOf = new Map(normalized.nodes.map((n) => [n.id, n.kind]));
  for (const e of normalized.edges) {
    if (e.fromPool || e.toPool || poolOfNode(e.from) !== poolOfNode(e.to)) continue;
    if (isDocLike(kindOf.get(e.from) ?? 'task') || isDocLike(kindOf.get(e.to) ?? 'task')) continue;
    if (e.isReturn && solution.placement.col.get(e.to)! >= solution.placement.col.get(e.from)!) {
      diags.push({
        level: strict ? 'error' : 'warning', code: 'W-252',
        message: `戻り辺 ${e.from} -> ${e.to} が時間軸の順方向に配置された（エンジン不変条件の破れの疑い）`,
      });
    }
  }

  diags.push(...selected.violations); // P6

  if (selected.labelReport.nodeHits > 0) {
    const nodeDetails = selected.labelReport.details.filter((detail) => detail.includes(':node:'));
    diags.push({
      level: 'warning', code: 'W-432',
      message: `辺ラベルとノードの重なり ${selected.labelReport.nodeHits} 箇所（${nodeDetails.slice(0, 3).join(', ')}）`,
    });
  }
  if (selected.labelReport.edgeHits > 0 || selected.labelReport.labelHits > 0) {
    diags.push({
      level: 'info', code: 'N-432',
      message: `辺ラベルの残存交差: 線 ${selected.labelReport.edgeHits}、ラベル ${selected.labelReport.labelHits}`,
    });
  }
  if (selected.labelReport.stolen > 0 || selected.labelReport.ambiguous > 0) {
    diags.push({
      level: 'info', code: 'N-433',
      message: `辺ラベルの所有不明: stolen ${selected.labelReport.stolen}、ambiguous ${selected.labelReport.ambiguous}`,
    });
  }

  // 可読性の代理指標(C-81): 残った交差ホップの数
  const hopCount = edges.reduce((n, e) => n + (e.hops?.length ?? 0), 0);
  if (hopCount > 0) {
    diags.push({ level: 'info', code: 'N-430', message: `交差ホップ ${hopCount} 箇所` });
  }

  const pageBudget = diagnosePageBudget(geometry, strict);
  diags.push(...pageBudget.diagnostics);
  if (strict && diags.some((d) => d.level === 'error')) {
    throw new CompileError(diags);
  }

  return {
    svg: renderSvg(geometry, opts.version, opts.style),
    geometry,
    normalized,
    diagnostics: diags,
    plan: selected.assembled.plan,
  };
}

/** 図形違反 → 外部文字/辺ラベル衝突 → gateway 出口共有 → 幾何交差 → 所有/距離 → 外観。 */
function layoutScore(candidate: {
  geometry: Geometry;
  violations: Diagnostic[];
  labelReport: { nodeHits: number; edgeHits: number; labelHits: number; stolen: number; ambiguous: number };
}): number[] {
  const { geometry, violations, labelReport } = candidate;
  let sharedGatewayExits = 0;
  let sharedGatewayLength = 0;
  let hiddenReturns = 0;
  let hiddenEntries = 0;
  let hops = 0;
  let bends = 0;
  let length = 0;
  let farLabels = 0;
  for (const e of geometry.edges) {
    hops += e.hops?.length ?? 0;
    bends += Math.max(0, e.points.length - 2);
    for (let i = 0; i + 1 < e.points.length; i++) {
      const a = e.points[i]!;
      const b = e.points[i + 1]!;
      length += Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
    }
    if (e.label && e.labelPos) {
      const a = e.points[0]!;
      const x = e.labelPos.x + measureText(e.label, EDGE_FONT_SIZE) / 2;
      const y = e.labelPos.y + (EDGE_FONT_SIZE + 4) / 2;
      if (Math.abs(x - a.x) + Math.abs(y - a.y) > 160) farLabels++;
    }
  }
  for (const n of geometry.nodes) {
    if (n.kind !== 'xor' && n.kind !== 'and') continue; // ゲートウェイ出口共有の可読性スコア
    const ins = geometry.edges.filter(e => e.to === n.id && e.kind === 'seq');
    if (geometry.orientation === 'horizontal' && n.kind === 'xor' && ins.length === 2 &&
        ins.every(e => !e.isReturn) && sameEntry(ins[0]!, ins[1]!)) hiddenEntries++;
    if (ins.some(a => a.isReturn && ins.some(b => !b.isReturn && sameEntry(a, b)))) hiddenReturns++;
    const outs = geometry.edges.filter((e) => e.from === n.id && e.kind === 'seq');
    if (outs.length !== 2 && !(outs.length === 3 && outs.every(e => !e.mainHint && !e.label))) continue;
    for (let i = 0; i < outs.length; i++) for (const other of outs.slice(i + 1)) {
      const edge = outs[i]!;
      sharedGatewayLength += sharedPair(edge, other);
      if (edge.points[0]!.x === other.points[0]!.x && edge.points[0]!.y === other.points[0]!.y) sharedGatewayExits++;
    }
  }
  return [
    violations.filter((d) => d.level === 'error').length,
    inspectNodeLabelRoutes(geometry).length,
    labelReport.nodeHits,
    labelReport.edgeHits + labelReport.labelHits,
    sharedGatewayExits,
    sharedGatewayLength,
    rawHits(geometry.edges).length,
    hops,
    labelReport.stolen,
    labelReport.ambiguous,
    farLabels,
    hiddenReturns,
    hiddenEntries,
    visualAppearancePenalty(geometry),
    bends,
    length,
    geometry.width * geometry.height,
  ];
}

function compareScore(a: number[], b: number[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i]! - b[i]!;
  }
  return a.length - b.length;
}

export { parse } from './parse.ts';
export { normalize } from './normalize.ts';
export type * from './types.ts';
