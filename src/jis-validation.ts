import type { Diagnostic, Ir } from './types.ts';

// Restrict the presentation to constructs whose business meaning survives
// the symbol change. Never flatten an event or an inclusive join to a decision.
export function checkJis(ir: Ir): Diagnostic[] {
  const issues: Diagnostic[] = [];
  function unsupported(id: string, feature: string) {
    issues.push({ level: 'error', code: 'E-540',
      message: `${id}: ${feature} has no supported JIS-style mapping. Use -bpmn.` });
  }
  for (const n of ir.nodes) {
    const type = n.subtype ? `${n.kind}(${n.subtype})` : n.kind;
    if (n.loop || n.compensation || n.adhoc || n.collection) {
      unsupported(n.id, `${type} with ${n.loop || (n.collection ? 'collection' : n.adhoc ? 'ad hoc' : 'compensation')} marker`);
    } else if ((n.kind === 'start' || n.kind === 'end') && n.subtype === 'message' && n.label.trim()) {
      issues.push({ level: 'warning', code: 'W-541',
        message: `${n.id}: JIS terminal uses text only. Check that the label conveys the message event.` });
    } else if (n.kind === 'boundary' || n.kind === 'mid' ||
      ((n.kind === 'start' || n.kind === 'end') && n.subtype && n.subtype !== 'none') ||
      ((n.kind === 'and' || n.kind === 'xor') && n.subtype) ||
      (n.kind === 'task' && (n.subtype === 'transaction' || n.subtype === 'eventSub')) ||
      (n.kind === 'doc' && n.subtype === 'message')) {
      unsupported(n.id, type);
    }
  }
  return issues;
}
