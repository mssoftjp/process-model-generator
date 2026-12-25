// 成果物一式の評価ゲート。
// 単一 .flow の意味を推測せず、コンパイラ証拠、レビュー台帳、ビュー集合の
// 機械的な契約だけを照合する。面談固有の claims は上位の評価フィクスチャが担う。

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';
import { compile, CompileError } from './compile.ts';
import { parse } from './parse.ts';
import type { Diagnostic, DiagramStyle, Ir } from './types.ts';

export type EvalLevel = 'error' | 'warning' | 'info';

export interface EvalFinding {
  level: EvalLevel;
  code: string;
  message: string;
}

export interface LedgerRow {
  claim: string;
  kind: string;
  source?: string;
  viewId: string;
  status: 'modeled' | '?' | 'excluded' | 'unresolved';
  reason: string;
  line: number;
}

export interface DeliveryEvalOptions {
  directory: string;
  reportPath: string;
  parentId?: string;
  version?: string;
  style?: DiagramStyle;
  consulting?: boolean;
}

export interface DeliveryEvalResult {
  findings: EvalFinding[];
  flowIds: string[];
  rows: LedgerRow[];
}

interface View {
  id: string;
  file: string;
  ir: Ir;
  diagnostics: Diagnostic[];
  svgHash: string;
  flowHash: string;
}

const HEADERS = ['claim', 'kind', 'view:id', 'status', 'reason'];
const CONSULTING_HEADERS = ['claim', 'kind', 'source', 'view:id', 'status', 'reason'];
const STATUSES = new Set<LedgerRow['status']>(['modeled', '?', 'excluded', 'unresolved']);
const CONSULTING_KINDS = new Set([
  'fact', 'assume', 'conflict', 'unknown-topology', 'unknown-label', 'proposal', 'view', 'diagnostic',
]);
const VIEW_BOUNDARIES = new Set(['outcome', 'handoff', 'subprocess', 'trigger', 'time', 'variant']);
const SEMANTIC_INVARIANTS = ['scope/trigger', 'participant/lane', 'entry/precondition', 'exit/continuation', 'exception/return/time', 'artifact/system/control'];

function cells(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/u, '').replace(/\|$/u, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function separator(line: string, columns: number): boolean {
  const parts = cells(line);
  return parts.length === columns && parts.every((part) => /^:?-{3,}:?$/u.test(part));
}

export function parseLedger(markdown: string, consulting = false): { rows: LedgerRow[]; findings: EvalFinding[] } {
  const lines = markdown.split(/\r?\n/u);
  const findings: EvalFinding[] = [];
  const headers = consulting ? CONSULTING_HEADERS : HEADERS;
  // A correction may be in a later table. Keep original line numbers.
  const dataLines: number[] = [];
  let found = false;
  for (let i = 0; i + 1 < lines.length; i++) {
    const normalized = cells(lines[i]!).map((cell) => cell.toLowerCase());
    if (normalized.join('\u0000') === headers.join('\u0000') && separator(lines[i + 1]!, headers.length)) {
      found = true;
      i += 2;
      while (i < lines.length && lines[i]!.includes('|')) dataLines.push(i++);
      i--;
    } else if (consulting && normalized.join('\u0000') === HEADERS.join('\u0000') && separator(lines[i + 1]!, HEADERS.length)) {
      findings.push({ level: 'error', code: 'E-510', message: `Line ${i + 1}: include a source column in every consulting ledger.` });
    }
  }
  if (!found) {
    return {
      rows: [],
      findings: [{
        level: 'error', code: 'E-510',
        message: `レビュー台帳がない。列を ${headers.join(' | ')} の順で作成する`,
      }],
    };
  }

  const rows: LedgerRow[] = [];
  for (const i of dataLines) {
    const line = lines[i]!;
    const parts = cells(line);
    if (parts.length !== headers.length) {
      findings.push({
        level: 'error', code: 'E-510',
        message: `レビュー台帳 ${i + 1} 行目の列数が ${parts.length}。${headers.length} 列に固定する`,
      });
      continue;
    }
    const [claim, kind, source, viewId, statusRaw, reason] = consulting
      ? parts
      : [parts[0], parts[1], undefined, parts[2], parts[3], parts[4]];
    if (!claim || !kind || (consulting && !source) || !viewId || !statusRaw || !reason) {
      findings.push({
        level: 'error', code: 'E-510',
        message: `レビュー台帳 ${i + 1} 行目に空欄がある`,
      });
      continue;
    }
    if (!STATUSES.has(statusRaw as LedgerRow['status'])) {
      findings.push({
        level: 'error', code: 'E-510',
        message: `レビュー台帳 ${i + 1} 行目の status「${statusRaw}」は modeled / ? / excluded / unresolved のいずれでもない`,
      });
      continue;
    }
    if (consulting) {
      const locators = source!.split(';').map((value) => value.trim()).filter(Boolean);
      if (locators.length === 0 || locators.some((value) => !/^[a-z][a-z0-9-]*:\s*\S/u.test(value)) ||
          (kind === 'conflict' && new Set(locators).size < 2)) {
        findings.push({
          level: 'error', code: 'E-515',
          message: `レビュー台帳 ${i + 1} 行目の source は種別:位置形式${kind === 'conflict' ? 'を2件以上' : ''}で記録する`,
        });
        continue;
      }
      if ((kind === 'fact' || kind === 'conflict') &&
          new Set(locators.filter(value => !/^(generated|analysis|compiler|review):/u.test(value))).size <
          (kind === 'fact' ? 1 : 2)) {
        findings.push({ level: 'error', code: 'E-515',
          message: `Line ${i + 1}: cite original business sources for ${kind}. Generated diagrams and review records cannot substantiate the claim.` });
        continue;
      }
      if (!CONSULTING_KINDS.has(kind)) {
        findings.push({
          level: 'error', code: 'E-515',
          message: `レビュー台帳 ${i + 1} 行目の kind「${kind}」は consulting の固定語彙にない`,
        });
        continue;
      }
      if (kind === 'unknown-topology' && statusRaw !== 'unresolved') {
        findings.push({
          level: 'error', code: 'E-515',
          message: `レビュー台帳 ${i + 1} 行目の unknown-topology は unresolved にする。回答済みなら fact 等へ更新する`,
        });
        continue;
      }
      const asked = kind === 'unknown-topology' ? listValue(reason!, 'asked') : undefined;
      if (kind === 'unknown-topology' &&
          (asked?.length !== 1 || !/^(?:user-question:.+|unavailable:.+|no-channel)$/u.test(asked[0]!))) {
        findings.push({
          level: 'error', code: 'E-515',
          message: `レビュー台帳 ${i + 1} 行目の unknown-topology は reason に asked=user-question:<id> / unavailable:<locator> / no-channel のいずれかを記録する`,
        });
        continue;
      }
    }
    rows.push({ claim, kind, source, viewId, status: statusRaw as LedgerRow['status'], reason, line: i + 1 });
  }
  if (rows.length === 0) {
    findings.push({ level: 'error', code: 'E-510', message: 'レビュー台帳にデータ行がない' });
  }
  return { rows, findings };
}

function splitViewRef(ref: string): { view: string; target: string } | undefined {
  const index = ref.indexOf(':');
  if (index <= 0 || index === ref.length - 1) return undefined;
  return { view: ref.slice(0, index), target: ref.slice(index + 1) };
}

function listValue(reason: string, key: string): string[] | undefined {
  const matches = [...reason.matchAll(new RegExp(`(?:^|;)\\s*${key}=([^;]*)`, 'gu'))];
  if (matches.length !== 1) return undefined;
  const value = matches[0]![1]!.trim();
  if (!value) return undefined;
  if (value === '-' || value === 'none') return [];
  return value.split(',').map((item) => item.trim()).filter(Boolean);
}

function sameMembers(actual: string[], reported: string[]): boolean {
  return [...actual].sort().join('\u0000') === [...reported].sort().join('\u0000');
}

export function reviewHash(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

export function evaluateDelivery(options: DeliveryEvalOptions): DeliveryEvalResult {
  const findings: EvalFinding[] = [];
  let markdown = '';
  try {
    markdown = readFileSync(options.reportPath, 'utf8');
  } catch {
    findings.push({
      level: 'error', code: 'E-510',
      message: `レビュー報告を読めない: ${options.reportPath}`,
    });
  }
  const ledger = parseLedger(markdown, options.consulting);
  findings.push(...ledger.findings);
  const rows = ledger.rows;

  const flowFiles = readdirSync(options.directory)
    .filter((name) => name.endsWith('.flow'))
    .sort();
  if (flowFiles.length === 0) {
    findings.push({ level: 'error', code: 'E-500', message: '評価対象の .flow がない' });
    return { findings, flowIds: [], rows };
  }

  const views: View[] = [];
  for (const name of flowFiles) {
    const flowPath = join(options.directory, name);
    const source = readFileSync(flowPath, 'utf8');
    const parsed = parse(source);
    const id = parsed.ir.id;
    if (!id) {
      findings.push({
        level: 'error', code: 'E-501',
        message: `${name}: flow id[label] の安定 ID がない`,
      });
      continue;
    }
    if (views.some((view) => view.id === id)) {
      findings.push({ level: 'error', code: 'E-501', message: `flow id ${id} が重複している` });
      continue;
    }
    try {
      const svgPath = join(options.directory, `${basename(name, '.flow')}.svg`);
      const delivered = existsSync(svgPath) ? readFileSync(svgPath, 'utf8') : undefined;
      const result = compile(source, { strict: true, version: options.version, style: options.style });
      views.push({ id, file: name, ir: parsed.ir, diagnostics: result.diagnostics, svgHash: reviewHash(result.svg), flowHash: reviewHash(source) });
      if (delivered === undefined) {
        findings.push({ level: 'error', code: 'E-500', message: `${name}: 対応する SVG がない` });
      } else if (delivered !== result.svg) {
        findings.push({
          level: 'error', code: 'E-500',
          message: `${name}: 配布 SVG が同じ版の strict 再コンパイル結果と一致しない`,
        });
      }
    } catch (error) {
      if (error instanceof CompileError) {
        for (const diagnostic of error.diagnostics.filter((d) => d.level === 'error')) {
          findings.push({ level: 'error', code: diagnostic.code, message: `${name}: ${diagnostic.message}` });
        }
      } else {
        throw error;
      }
    }
  }

  const byView = new Map(views.map((view) => [view.id, view]));
  for (const row of rows) {
    const ref = splitViewRef(row.viewId);
    if (!ref || !byView.has(ref.view)) {
      findings.push({
        level: 'error', code: 'E-511',
        message: `レビュー台帳 ${row.line} 行目の view:id「${row.viewId}」が成果物に存在しない`,
      });
      continue;
    }
    if (row.status === 'unresolved' && (row.kind === 'unknown-topology' ||
        options.consulting && ['conflict', 'assume', 'fact', 'proposal'].includes(row.kind))) {
      // 自由文の意味を推測せず、成果物内を指す未確定 topology を合格させない。
      // スコープ外の未知事項は view:* と scope=outside の組で隔離する。
      const outside = ref.target === '*' && listValue(row.reason, 'scope')?.join() === 'outside';
      if (!outside) findings.push({
        level: 'error', code: 'E-520',
        message: `${row.viewId}: 未解決の業務接続・同期・完了条件が対象スコープに残っている。根拠を確認するか、支持された閉じた範囲へ縮小する`,
      });
    }
    const view = byView.get(ref.view)!;
    if (options.consulting && (row.status === '?' || (row.kind === 'assume' && row.status === 'modeled'))) {
      const marked = view.ir.nodes.some(n => n.id === ref.target && n.provisional) ||
        view.ir.edges.some(e => `${e.from}->${e.to}` === ref.target && e.provisional);
      if (!marked || row.status !== '?') findings.push({
        level: 'error', code: 'E-514',
        message: `${row.viewId}: use status ? only on a specific provisional node or edge. Mark modeled assumptions this way.`,
      });
    }
    if (ref.target === '*') continue;
    if (/^W-\d+$/u.test(ref.target)) {
      if (!view.diagnostics.some(d => d.code === ref.target && d.level === 'warning')) {
        findings.push({ level: 'error', code: 'E-511', message: `${row.viewId}: warning is absent from the current diagram.` });
      }
      continue;
    }
    const nodeExists = view.ir.nodes.some((node) => node.id === ref.target);
    const edgeExists = view.ir.edges.some((edge) => `${edge.from}->${edge.to}` === ref.target);
    if (options.consulting && row.status === 'excluded' && (nodeExists || edgeExists)) {
      findings.push({ level: 'error', code: 'E-520',
        message: `${row.viewId}: excluded work still points at a drawn element. Record the omission at ${view.id}:* and explain its scope.` });
    }
    if (!nodeExists && !edgeExists) {
      findings.push({
        level: 'error', code: 'E-511',
        message: `レビュー台帳 ${row.line} 行目の対象「${row.viewId}」が .flow に存在しない`,
      });
    }
  }

  for (const view of views) {
    const indexes = rows.filter((row) =>
      row.claim === 'view-index' && row.kind === 'view' && row.viewId === `${view.id}:*`,
    );
    const indexRow = indexes[0];
    if (indexes.length !== 1 || indexRow?.status !== 'modeled') {
      findings.push({
        level: 'error', code: 'E-512',
        message: `${view.id}: expected one modeled view-index row.`,
      });
    } else {
      const actualEntries = view.ir.nodes.filter((node) => node.kind === 'start').map((node) => node.id);
      const actualExits = view.ir.nodes.filter((node) => node.kind === 'end').map((node) => node.id);
      const entries = listValue(indexRow.reason, 'entry');
      const exits = listValue(indexRow.reason, 'exits');
      if (!entries || !exits || !sameMembers(actualEntries, entries) || !sameMembers(actualExits, exits)) {
        findings.push({
          level: 'error', code: 'E-512',
          message: `${view.id}: view-index の reason は entry=<id,...>; exits=<id,...> を実際の開始・終了と一致させる`,
        });
      }
    }

    const warningCodes = [...new Set(
      view.diagnostics.filter((diagnostic) => diagnostic.level === 'warning').map((diagnostic) => diagnostic.code),
    )];
    for (const code of warningCodes) {
      const dispositions = rows.filter((row) =>
        row.claim === code && row.kind === 'diagnostic' && row.viewId === `${view.id}:${code}`,
      );
      const subjects = view.diagnostics.filter(d => d.level === 'warning' && d.code === code && d.subject).map(d => d.subject!);
      if (options.consulting && subjects.length && (subjects.length > 1 || dispositions.some(row => /(?:^|;)\s*targets=/u.test(row.reason)))) {
        const reported = dispositions.flatMap(row => listValue(row.reason, 'targets') ?? []);
        if (!sameMembers(subjects, reported)) findings.push({
          level: 'error', code: 'E-513', message: `${view.id}: review each ${code} occurrence and record targets=${subjects.join(',')}.`,
        });
      }
      if (!dispositions.length) {
        findings.push({
          level: 'error', code: 'E-513',
          message: `${view.id}: 実際に発生した ${code} の処分行がレビュー台帳にない`,
        });
      } else if (dispositions.some(row => row.status === 'unresolved' || row.status === '?')) {
        findings.push({
          level: 'error', code: 'E-513',
          message: `${view.id}: ${code} still has an unresolved disposition.`,
        });
      }
    }

    for (const node of view.ir.nodes.filter((candidate) => candidate.provisional)) {
      const covered = rows.some((row) =>
        row.viewId === `${view.id}:${node.id}` && (row.status === '?' || (!options.consulting && row.status === 'unresolved')),
      );
      if (!covered) {
        findings.push({
          level: 'error', code: 'E-514',
          message: `${view.id}:${node.id} の ? をレビュー台帳が説明していない`,
        });
      }
    }
    for (const edge of view.ir.edges.filter((candidate) => candidate.provisional)) {
      const target = `${edge.from}->${edge.to}`;
      const covered = rows.some((row) =>
        row.viewId === `${view.id}:${target}` && (row.status === '?' || (!options.consulting && row.status === 'unresolved')),
      );
      if (!covered) {
        findings.push({
          level: 'error', code: 'E-514',
          message: `${view.id}:${target} の ->? をレビュー台帳が説明していない`,
        });
      }
    }
  }

  const children = new Map<string, string[]>();
  const referencedBy = new Map<string, Set<string>>();
  for (const owner of views) {
    const ids = owner.ir.nodes.filter(node => node.kind === 'task' && node.subtype === 'sub').map(node => node.id);
    children.set(owner.id, ids);
    for (const id of ids) {
      if (!byView.has(id)) {
        findings.push({ level: 'error', code: 'E-502', message: `${owner.id}:${id} の task(sub) に対応する子 .flow がない` });
        continue;
      }
      const owners = referencedBy.get(id) ?? new Set<string>();
      owners.add(owner.id);
      referencedBy.set(id, owners);
    }
  }
  if (views.length > 1 && !options.parentId) {
    findings.push({ level: 'error', code: 'E-501', message: '複数ビューの納品には --parent で概要図を指定する' });
  }
  const parentId = options.parentId ?? (views.length === 1 ? views[0]!.id : undefined);
  if (parentId) {
    const parent = byView.get(parentId);
    if (!parent) {
      findings.push({ level: 'error', code: 'E-501', message: `親ビュー ${parentId} が存在しない` });
    } else {
      const reachable = new Set<string>();
      const active = new Set<string>();
      const visit = (id: string): void => {
        if (active.has(id)) {
          findings.push({ level: 'error', code: 'E-501', message: `${id}: task(sub) の詳細参照が循環している` });
          return;
        }
        if (reachable.has(id) || !byView.has(id)) return;
        reachable.add(id);
        active.add(id);
        for (const child of children.get(id) ?? []) visit(child);
        active.delete(id);
      };
      visit(parent.id);
      for (const row of rows.filter(row => row.claim === 'independent-trigger' && row.kind === 'view' && row.status === 'modeled')) {
        const ref = splitViewRef(row.viewId);
        if (ref?.target === '*') visit(ref.view);
      }
      for (const child of views.filter((view) => view.id !== parent.id)) {
        let plan: LedgerRow | undefined;
        let boundary: string | undefined;
        if (options.consulting) {
          plan = rows.find((row) =>
            row.claim === 'view-plan' && row.kind === 'view' && row.viewId === `${child.id}:*`,
          );
          boundary = plan && listValue(plan.reason, 'boundary')?.[0];
          const level = plan && listValue(plan.reason, 'level')?.[0];
          const state = plan && listValue(plan.reason, 'state')?.[0];
          if (!plan || !boundary || !VIEW_BOUNDARIES.has(boundary) ||
              !['1', '2'].includes(level ?? '') || !['asis', 'tobe'].includes(state ?? '')) {
            findings.push({
              level: 'error', code: 'E-516',
              message: `${child.id}: consulting の view-plan は boundary=<outcome|handoff|subprocess|trigger|time|variant>; level=<1|2>; state=<asis|tobe> を要求する`,
            });
          }
        }
        const independent = rows.some((row) =>
          row.claim === 'independent-trigger' && row.kind === 'view' &&
          row.viewId === `${child.id}:*` && row.status === 'modeled',
        );
        const owners = referencedBy.get(child.id);
        if (independent && owners?.size) {
          findings.push({
            level: 'error', code: 'E-501',
            message: `${child.id}: task(sub) から参照される子ビューを independent-trigger として重複宣言できない`,
          });
        } else if (independent && options.consulting && !['trigger', 'time'].includes(boundary ?? '')) {
          findings.push({
            level: 'error', code: 'E-516',
            message: `${child.id}: independent-trigger の view-plan は boundary=trigger または time にする`,
          });
        } else if (!owners?.size && !independent) {
          findings.push({
            level: 'error', code: 'E-501',
            message: `${child.id}: どのビューにも同じ ID の task(sub) がなく、independent-trigger 行もない`,
          });
        } else if (!reachable.has(child.id)) {
          findings.push({ level: 'error', code: 'E-501', message: `${child.id}: 概要図 ${parent.id} または独立トリガーから到達できない子ビュー` });
        }
      }
    }
  }

  for (const [ownerId, ids] of children) {
    const owner = byView.get(ownerId)!;
    for (const id of ids) {
      const child = byView.get(id);
      if (!child) continue;
      for (const [outer, inner] of [[owner, child], [child, owner]] as const) {
        const pools = new Set(outer.ir.pools.flatMap(p => [p.id, p.label]));
        const lanes = new Set(outer.ir.lanes.flatMap(l => [l.id, l.label]));
        for (const pool of inner.ir.pools) {
          if (pools.has(pool.id) || pools.has(pool.label)) continue;
          if (!lanes.has(pool.id) && !lanes.has(pool.label)) continue;
          findings.push({ level: 'warning', code: 'W-503',
            message: `${pool.id} is a pool in ${inner.id} but a lane in ${outer.id}. Verify participant boundaries.` });
        }
      }
    }
  }

  if (options.consulting) {
    const futureViews = new Set<string>();
    const evidenceKinds = new Set(['fact', 'assume', 'conflict', 'proposal']);
    for (const view of views) {
      const evidence = rows.filter(row => evidenceKinds.has(row.kind) && row.viewId.startsWith(`${view.id}:`) && (row.status === 'modeled' || row.status === '?'));
      const targets = new Set(evidence.map(row => row.viewId.slice(view.id.length + 1)));
      const plans = rows.filter(row => row.kind === 'view' && row.claim === 'view-plan' && row.viewId === `${view.id}:*`);
      const plan = plans[0];
      const state = plan && listValue(plan.reason, 'state')?.join();
      if (plans.length > 1 || (plan && (plan.status !== 'modeled' || (state !== 'asis' && state !== 'tobe')))) {
        findings.push({ level: 'error', code: 'E-520', message: `${view.id}: use one modeled view-plan with state=asis or state=tobe.` });
      }
      if (state === 'tobe') futureViews.add(view.id);
      if (state !== 'tobe' && evidence.some(row => row.kind === 'proposal')) {
        findings.push({ level: 'error', code: 'E-520', message: `${view.id}: a modeled proposal requires a To-Be view with state=tobe.` });
      }
      if (view.diagnostics.some(d => d.code === 'W-220' || d.code === 'W-221')) {
        findings.push({ level: 'error', code: 'E-512',
          message: `${view.id}: declare the supported start and end explicitly before delivery.` });
      }
      for (const edge of view.ir.edges) {
        const id = `${edge.from}->${edge.to}`;
        if (edge.kind === 'msg' && !targets.has(id)) {
          findings.push({ level: 'error', code: 'E-518', message: `${view.id}:${id}: missing evidence for the message exchange.` });
        }
      }
      if (evidence.length === 0) findings.push({ level: 'error', code: 'E-518', message: `${view.id}: 業務の根拠行がない。ビュー管理行だけでは検証できない` });
      for (const node of view.ir.nodes) {
        const incoming = view.ir.edges.filter(edge => edge.kind === 'seq' && edge.to === node.id);
        if (node.kind === 'end' && !targets.has(node.id) &&
            (!incoming.length || !incoming.every(e => targets.has(`${e.from}->${node.id}`)))) {
          findings.push({ level: 'error', code: 'E-518',
            message: `${view.id}:${node.id}: cite the actual outcome at this end or on every incoming sequence.` });
        }
        if (node.kind === 'and' && incoming.length > 1 && !targets.has(node.id)) {
          findings.push({ level: 'error', code: 'E-518',
            message: `${view.id}:${node.id}: cite why all incoming paths must finish before continuing.` });
        }
        const branches = view.ir.edges.filter(edge => edge.kind === 'seq' && edge.from === node.id);
        if (branches.length < 2) continue;
        for (const edge of branches) {
          if (!targets.has(`${edge.from}->${edge.to}`)) {
            findings.push({ level: 'error', code: 'E-518', message: `${view.id}:${edge.from}->${edge.to}: 分岐の根拠行がない` });
          }
        }
      }
      const reviews = rows.filter(row => row.claim === 'delivery-review' && row.kind === 'view' && row.viewId === `${view.id}:*`);
      const review = reviews[0];
      if (reviews.length !== 1 || review?.status !== 'modeled' ||
          listValue(review.reason, 'semantic')?.join() !== 'pass' ||
          listValue(review.reason, 'visual')?.join() !== 'pass' ||
          listValue(review.reason, 'svg-sha256')?.join() !== view.svgHash) {
        findings.push({ level: 'error', code: 'E-519', message: `${view.id}: 現在の SVG に対する意味・目視レビューが未完了。delivery-review に semantic=pass; visual=pass; svg-sha256=<確認したSVGのSHA256> を記録する` });
      }
      // Guards and specialized JIS activities can change without a visible SVG change.
      if (!review || listValue(review.reason, 'flow-sha256')?.join() !== view.flowHash) {
        findings.push({ level: 'error', code: 'E-521',
          message: `${view.id}: review the current .flow and its conditions. Record flow-sha256 from --emit-normalized in delivery-review.` });
      }
    }

    // 意味そのものは推測しない。既存の6項目表の欠落・不合格・参照切れを閉じる。
    const reviewHeaders = ['child', 'invariant', 'parent claim', 'child evidence', 'verdict', 'action'];
    const lines = markdown.split(/\r?\n/u);
    const reviewed = new Map<string, number>();
    const tokens = (value: string) => value.split(/[\s;,]+/u).map(token => token.replace(/^`|`$/gu, ''));
    const cites = (value: string, view: View): boolean => {
      let found = false;
      for (const token of tokens(value)) {
        const ref = splitViewRef(token);
        if (!ref || !byView.has(ref.view)) continue;
        const cited = byView.get(ref.view)!;
        if (ref.target !== '*' && !cited.ir.nodes.some(n => n.id === ref.target) &&
            !cited.ir.edges.some(e => `${e.from}->${e.to}` === ref.target)) return false;
        if (cited === view) found = true;
      }
      return found;
    };
    for (let i = 0; i + 1 < lines.length; i++) {
      if (cells(lines[i]!).map(cell => cell.toLowerCase()).join('|') !== reviewHeaders.join('|') || !separator(lines[i + 1]!, 6)) continue;
      i += 2;
      for (; i < lines.length && lines[i]!.includes('|'); i++) {
        const parts = cells(lines[i]!);
        const [childId, invariant, parentClaim, childEvidence, verdict] = parts;
        const child = byView.get(childId ?? '');
        const owners = views.filter(view => (children.get(view.id) ?? []).includes(childId ?? '') && cites(parentClaim ?? '', view));
        const hasSource = tokens(childEvidence ?? '').some(token => /^[a-z][a-z0-9-]*:.+/u.test(token) && !byView.has(token.split(':')[0]!) && !/^(generated|compiler|analysis|review):/u.test(token));
        if (parts.length !== 6 || parts.some(cell => !cell) || !child || owners.length !== 1 ||
            !SEMANTIC_INVARIANTS.includes(invariant ?? '') || !cites(childEvidence ?? '', child) || !hasSource || verdict !== 'supported') {
          findings.push({ level: 'error', code: 'E-518', message: `意味レビュー ${i + 1} 行目が未完了または参照不正。親・子の view:id、原資料の出典、supported 判定と action が必要` });
          continue;
        }
        const key = `${owners[0]!.id}\u0000${childId}\u0000${invariant}`;
        reviewed.set(key, (reviewed.get(key) ?? 0) + 1);
      }
      i--;
    }
    for (const [owner, ids] of children) for (const child of ids) {
      if (!byView.has(child)) continue;
      if (!futureViews.has(owner) && futureViews.has(child)) findings.push({
        level: 'error', code: 'E-520', message: `${owner} calls a To-Be detail (${child}). Confirm the intended state of both views.`,
      });
      for (const invariant of SEMANTIC_INVARIANTS) {
        if (reviewed.get(`${owner}\u0000${child}\u0000${invariant}`) !== 1) findings.push({
          level: 'error', code: 'E-518', message: `${owner} → ${child}: ${invariant} の supported レビューが1行必要`,
        });
      }
    }
  }

  const labelIds = new Map<string, Set<string>>();
  for (const view of views) {
    for (const lane of view.ir.lanes) {
      const ids = labelIds.get(lane.label) ?? new Set<string>();
      ids.add(lane.id);
      labelIds.set(lane.label, ids);
    }
  }
  for (const [label, ids] of labelIds) {
    if (ids.size < 2) continue;
    findings.push({
      level: 'info', code: 'N-505',
      message: `同じレーン表示名「${label}」に複数 ID がある: ${[...ids].sort().join(', ')}`,
    });
  }

  return { findings, flowIds: views.map((view) => view.id), rows };
}
