import type { Diagnostic, IrEdge, IrNode } from './types.ts';

// Review simple binary comparisons without evaluating user expressions.
// Keep decimals as strings so equality also works beyond Number.MAX_SAFE_INTEGER.
function comparison(text: string) {
  const m = /^([\p{L}_][\p{L}\p{N}_.]*)\s*(<=?|>=?)\s*(\d+)(?:\.(\d+))?$/u.exec(text.trim());
  if (!m) return;
  const fraction = m[4]?.replace(/0+$/, '');
  const value = m[3]!.replace(/^0+(?=\d)/, '') + (fraction ? '.' + fraction : '');
  return { field: m[1]!, op: m[2]!, value };
}

const opposite: Record<string, string> = { '>': '<=', '>=': '<', '<': '>=', '<=': '>' };

// Match a single explicit yen threshold only. A compound question or
// a differently scaled amount needs review by the author.
function yenQuestion(text: string) {
  const match = /^[^0-9?？]*?(\d{1,3}(?:,\d{3})+|\d+)(万|億)?円(以上|以下|未満|超|を超える|を上回る|を下回る)(?:です)?か?[?？]?$/u
    .exec(text.normalize('NFKC').replace(/\s/g, ''));
  if (!match) return;
  const zeros = match[2] === '万' ? 4 : match[2] === '億' ? 8 : 0;
  const value = (match[1]!.replace(/,/g, '') + '0'.repeat(zeros)).replace(/^0+(?=\d)/, '');
  const op = match[3] === '以上' ? '>=' : match[3] === '以下' ? '<=' :
    match[3] === '未満' || match[3] === 'を下回る' ? '<' : '>';
  return { value, op };
}

type Bound = { op: string; value: string };

function matches(a: Bound, b: Bound): boolean {
  return a.value === b.value && a.op === b.op;
}

function complementary(a: Bound, b: Bound): boolean {
  return a.value === b.value && a.op === opposite[b.op];
}

// Three or more simple one-sided tests on one field must overlap. A
// bounded middle band or a compound condition needs a manual check.
export function reviewThreshold(node: IrNode, branches: IrEdge[]): Diagnostic[] {
  if (branches.length < 2) return [];
  const guards = branches.map(e => comparison(e.condition ?? ''));
  const [a, b] = guards;
  const result: Diagnostic[] = [];
  const warn = (code: string, message: string) => result.push({
    level: 'warning', code, subject: node.id, message: `${node.id}: ${message}`,
  });
  const labels = branches.map(e => e.label?.trim().toLowerCase() ?? '');
  const ranges = labels.map(yenQuestion);
  const [first, second] = ranges;
  if (branches.length > 2) {
    if ((a && guards.every(g => g?.field === a.field)) || ranges.every(Boolean)) {
      warn('W-241', 'Multiple one-sided ranges overlap. Verify the lower and upper limits of each band.');
    }
    return result;
  }

  if (a && b && a.field === b.field && !complementary(a, b)) {
    if (a.value === b.value && a.op[0] !== b.op[0]) {
      warn('W-241', `at ${a.field} = ${a.value}, ${a.op.endsWith('=') ? 'both branches apply' : 'neither branch applies'}. Confirm which outcome includes equality.`);
    } else {
      warn('W-241', `check both ranges of ${a.field} for gaps or overlap. Verify the cutoffs and comparison directions.`);
    }
  } else if (first && second && !complementary(first, second)) {
    warn('W-241', 'Check the visible yen ranges for gaps or overlap.');
  }

  const question = yenQuestion(node.label);
  const mismatch = labels.some((label, i) => {
    const range = ranges[i], guard = guards[i];
    if (range && guard && !matches(range, guard)) return true;
    if (!question) return false;
    if (range && !matches(range, question) && !complementary(range, question)) return true;
    if (!guard) return false;
    if (label === 'はい' || label === 'yes') return !matches(guard, question);
    if (label === 'いいえ' || label === 'no') return !complementary(guard, question);
    return false;
  });
  if (mismatch) warn('W-242', 'Compare the visible yen question, branch labels and guards. Verify units, amounts and equality before delivery.');
  return result;
}
