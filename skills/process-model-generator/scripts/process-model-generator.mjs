#!/usr/bin/env node

// src/cli.ts
import { readFileSync as readFileSync3, writeFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { dirname } from "node:path";

// src/bpmn-kinds.ts
var EVENT_TRIGGERS = [
  "none",
  "message",
  "timer",
  "error",
  "escalation",
  "cancel",
  "compensation",
  "conditional",
  "link",
  "signal",
  "terminate",
  "multiple",
  "parallelMultiple"
];
var EVENT_TRIGGER_SET = new Set(EVENT_TRIGGERS);
var LEGAL_EVENT = {
  start: ["none", "message", "timer", "conditional", "signal", "multiple", "parallelMultiple"],
  catch: ["message", "timer", "conditional", "link", "signal", "multiple", "parallelMultiple"],
  throw: ["none", "message", "escalation", "compensation", "link", "signal", "multiple"],
  end: ["none", "message", "error", "escalation", "cancel", "compensation", "signal", "terminate", "multiple"],
  boundary: [
    "message",
    "timer",
    "error",
    "escalation",
    "cancel",
    "compensation",
    "conditional",
    "signal",
    "multiple",
    "parallelMultiple"
  ]
};
var LEGAL_BOUNDARY_NONINT = [
  "message",
  "timer",
  "escalation",
  "conditional",
  "signal",
  "multiple",
  "parallelMultiple"
];
var EVENT_SUB_START = [
  "message",
  "timer",
  "escalation",
  "error",
  "compensation",
  "conditional",
  "signal",
  "multiple",
  "parallelMultiple"
];
var EVENT_SUB_START_NONINT = [
  "message",
  "timer",
  "escalation",
  "conditional",
  "signal",
  "multiple",
  "parallelMultiple"
];
var TASK_TYPES = [
  "user",
  "service",
  "rule",
  "script",
  "send",
  "receive",
  "manual",
  "call",
  "sub",
  "transaction",
  "eventSub"
];
var GW_XOR_SUBTYPES = ["event", "or", "complex"];
var DOC_SUBTYPES = ["input", "output", "message"];
var GW_XOR_SET = new Set(GW_XOR_SUBTYPES);
var isEventKind = (k) => k === "start" || k === "end" || k === "mid" || k === "boundary";
var isGatewayKind = (k) => k === "xor" || k === "and";
var isActivityKind = (k) => k === "task";
var isAttachedBoundary = (n) => n.kind === "boundary" && !!n.attachedTo;
function eventSlotOf(n) {
  if (n.kind === "start") return "start";
  if (n.kind === "end") return "end";
  if (n.kind === "boundary") return "boundary";
  if (n.kind === "mid") return n.eventThrow ? "throw" : "catch";
  return void 0;
}
function eventTriggerOf(n) {
  if (!n.subtype) return "none";
  return EVENT_TRIGGER_SET.has(n.subtype) ? n.subtype : "none";
}
function isThrowEvent(n) {
  if (n.kind === "end") return true;
  if (n.kind === "start" || n.kind === "boundary") return false;
  if (n.kind === "mid") return n.eventThrow === true;
  return false;
}
function hasBottomActivityMarker(n) {
  if (n.loop || n.compensation || n.adhoc) return true;
  if (n.subtype === "sub" || n.subtype === "transaction" || n.subtype === "eventSub") return true;
  if (n.subtype === "call" && n.callProcess !== false) return true;
  return false;
}
function hasTopTaskIcon(n) {
  if (n.subtype === "call" && n.callProcess === false && n.callTaskType) return true;
  if (n.subtype === "eventSub" && n.eventSubTrigger) return true;
  const s = n.subtype;
  return s === "user" || s === "service" || s === "rule" || s === "script" || s === "send" || s === "receive" || s === "manual";
}

// src/bpmn-interpret.ts
var KIND_ALIASES = {
  task: "task",
  xor: "xor",
  and: "and",
  start: "start",
  end: "end",
  doc: "doc",
  mid: "mid",
  store: "store",
  note: "note",
  boundary: "boundary",
  group: "group"
};
function interpretNode(kindRaw, params) {
  const unknown = [];
  const notes = [];
  let kind = KIND_ALIASES[kindRaw] ?? "task";
  let eventThrow;
  let interrupting;
  let callProcess;
  let callTaskType;
  let eventSubTrigger;
  let eventSubInterrupting;
  let loop;
  let compensation;
  let adhoc;
  let collection;
  const tokens = [];
  if (params !== void 0 && params.trim() !== "") {
    for (const raw of params.split(",")) {
      const t = raw.trim().toLowerCase().replace(/-/g, "");
      if (t === "") continue;
      tokens.push(t);
    }
  }
  if (kindRaw === "or" || kindRaw === "complex") return finishGw("xor", kindRaw, tokens, unknown, notes);
  if (kindRaw === "catch") {
    kind = "mid";
    eventThrow = false;
  }
  if (kindRaw === "throw") {
    kind = "mid";
    eventThrow = true;
  }
  const take = (t) => {
    const i = tokens.indexOf(t);
    if (i < 0) return false;
    tokens.splice(i, 1);
    return true;
  };
  if (isEventKind(kind) || kindRaw === "catch" || kindRaw === "throw") {
    if (kind === "mid" && eventThrow === void 0) {
      if (take("throw")) eventThrow = true;
      else if (take("catch")) eventThrow = false;
    }
    if (kind === "boundary" || kind === "start") {
      if (take("nonint") || take("noninterrupting")) interrupting = false;
      else if (take("int") || take("interrupting")) interrupting = true;
    }
    let trigger;
    if (take("parallelmultiple") || take("parallel")) trigger = "parallelMultiple";
    for (const tr of EVENT_TRIGGERS) {
      if (tr === "parallelMultiple") continue;
      if (take(tr)) {
        if (trigger && trigger !== tr) unknown.push(tr);
        else trigger = tr;
      }
    }
    if (kind === "mid" && eventThrow === void 0) {
      eventThrow = trigger === void 0 || trigger === "none";
    }
    if (kind === "start" || kind === "boundary") eventThrow = void 0;
    if (kind === "end") eventThrow = void 0;
    if (kind === "boundary" && interrupting === void 0) interrupting = true;
    unknown.push(...tokens);
    let subtype = trigger && trigger !== "none" ? trigger : void 0;
    if (!subtype && unknown[0]) subtype = unknown[0];
    return { kind, subtype, eventThrow, interrupting, unknown, notes };
  }
  if (kind === "task") {
    const hasLoop = take("loop");
    const hasSequential = take("sequential") || take("seqmi");
    const hasParallel = take("parallel") || take("parmi");
    const loopCount = Number(hasLoop) + Number(hasSequential) + Number(hasParallel);
    if (loopCount > 1) notes.push("loop-mi-conflict");
    loop = hasParallel ? "parallel" : hasSequential ? "sequential" : hasLoop ? "loop" : void 0;
    if (take("compensation") || take("comp")) compensation = true;
    if (take("adhoc")) adhoc = true;
    if (take("expanded")) notes.push("expanded");
    const wantsEventSub = take("eventsub") || take("event");
    let subtype;
    if (wantsEventSub) {
      take("sub");
      subtype = "eventSub";
      if (take("nonint") || take("noninterrupting")) eventSubInterrupting = false;
      else if (take("int") || take("interrupting")) eventSubInterrupting = true;
      if (take("parallelmultiple")) eventSubTrigger = "parallelMultiple";
      for (const tr of EVENT_TRIGGERS) {
        if (tr === "none" || tr === "parallelMultiple") continue;
        if (take(tr)) {
          if (eventSubTrigger && eventSubTrigger !== tr) unknown.push(tr);
          else eventSubTrigger = tr;
        }
      }
      if (eventSubInterrupting === void 0) eventSubInterrupting = true;
    }
    if (!wantsEventSub && take("call")) {
      if (take("global")) callProcess = false;
      else if (take("process")) callProcess = true;
      subtype = "call";
      for (const t of ["user", "manual", "script", "rule"]) {
        if (take(t)) {
          if (callTaskType) unknown.push(t);
          else callTaskType = t;
        }
      }
    } else if (!wantsEventSub) {
      for (const t of TASK_TYPES) {
        if (t === "eventSub" || t === "call") continue;
        if (take(t)) {
          if (subtype && subtype !== t) unknown.push(t);
          else if (!subtype) subtype = t;
        }
      }
    }
    if (!subtype && take("sub")) subtype = "sub";
    unknown.push(...tokens);
    if (!subtype && unknown[0]) subtype = unknown[0];
    if (subtype === "call" && callProcess === void 0) callProcess = true;
    return {
      kind,
      subtype,
      callProcess,
      callTaskType,
      eventSubTrigger,
      eventSubInterrupting,
      loop,
      compensation,
      adhoc,
      unknown,
      notes
    };
  }
  if (kind === "xor") {
    if (take("event")) return finishGw("xor", "event", tokens, unknown, notes);
    if (take("or") || take("inclusive")) return finishGw("xor", "or", tokens, unknown, notes);
    if (take("complex")) return finishGw("xor", "complex", tokens, unknown, notes);
    if (take("parallel") || take("parallelevent")) {
      unknown.push(...tokens);
      return { kind: "and", subtype: "event", unknown, notes };
    }
    unknown.push(...tokens);
    if (unknown[0]) return { kind, subtype: unknown[0], unknown, notes };
    return { kind, unknown, notes };
  }
  if (kind === "and") {
    if (take("event") || take("parallel") || take("parallelevent")) {
      unknown.push(...tokens);
      return { kind: "and", subtype: "event", unknown, notes };
    }
    unknown.push(...tokens);
    if (unknown[0]) return { kind, subtype: unknown[0], unknown, notes };
    return { kind, unknown, notes };
  }
  if (kind === "doc") {
    if (take("collection")) collection = true;
    let subtype;
    for (const d of DOC_SUBTYPES) {
      if (take(d)) {
        subtype = d;
        break;
      }
    }
    unknown.push(...tokens);
    if (!subtype && unknown[0]) subtype = unknown[0];
    return { kind, subtype, collection, unknown, notes };
  }
  unknown.push(...tokens);
  return { kind, unknown, notes };
}
function finishGw(kind, subtype, tokens, unknown, notes) {
  unknown.push(...tokens);
  return { kind, subtype, unknown, notes };
}
function applyInterpretation(n, interp) {
  n.kind = interp.kind;
  n.subtype = interp.subtype;
  n.eventThrow = interp.eventThrow;
  n.interrupting = interp.interrupting;
  n.callProcess = interp.callProcess;
  n.callTaskType = interp.callTaskType;
  n.eventSubTrigger = interp.eventSubTrigger;
  n.eventSubInterrupting = interp.eventSubInterrupting;
  n.loop = interp.loop;
  n.compensation = interp.compensation;
  n.adhoc = interp.adhoc;
  n.collection = interp.collection;
}
function diagnoseInterpretation(interp, kindRaw, id, line2) {
  const out = [];
  const at = line2 !== void 0 ? { line: line2 } : {};
  for (const tok of interp.unknown) {
    out.push({
      level: "warning",
      code: "W-311",
      ...at,
      message: `${id}: \u672A\u77E5\u306E subtype \u30C8\u30FC\u30AF\u30F3\u300C${tok}\u300D\uFF08${kindRaw}\uFF09\u3002\u30DE\u30FC\u30AB\u30FC\u3092\u63CF\u304B\u305A\u8A3A\u65AD\u3059\u308B`
    });
  }
  if (interp.notes.includes("expanded")) {
    out.push({
      level: "warning",
      code: "W-315",
      ...at,
      message: `${id}: Expanded Sub-Process \u306F\u672A\u5BFE\u5FDC\u3002\u5D29\u3057\u305F\u5165\u308C\u5B50\u306B\u306F\u305B\u305A collapsed \u3068\u3057\u3066\u6271\u3046`
    });
  }
  if (interp.notes.includes("loop-mi-conflict")) {
    out.push({
      level: "warning",
      code: "W-312",
      ...at,
      message: `${id}: Loop \u3068 Multi-instance \u306F\u6392\u4ED6\u3002Multi-instance \u3092\u63A1\u7528`
    });
  }
  if (interp.kind === "task" && interp.adhoc && interp.subtype !== "sub" && interp.subtype !== "eventSub" && interp.subtype !== "transaction") {
    out.push({
      level: "warning",
      code: "W-312",
      ...at,
      message: `${id}: Ad-hoc \u30DE\u30FC\u30AB\u30FC\u306F Sub-Process \u5411\u3051\u3002task \u306B\u4ED8\u3051\u305F Ad-hoc \u306F\u8A3A\u65AD\u5BFE\u8C61`
    });
  }
  return out;
}
function legalEvent(slot, trigger, interrupting) {
  if (slot === "boundary" && interrupting === false) {
    return LEGAL_BOUNDARY_NONINT.includes(trigger);
  }
  return LEGAL_EVENT[slot].includes(trigger);
}

// src/types.ts
var isDocLike = (k) => k === "doc" || k === "store" || k === "note" || k === "group";

// src/pools.ts
function buildPoolIndex(g) {
  const poolOfLane = new Map(g.lanes.map((l) => [l.id, l.pool]));
  const index = new Map(g.pools.map((pl, i) => [pl.id, i]));
  const laneOfNode = new Map(g.nodes.map((n) => [n.id, n.lane]));
  const poolOfNode = (id) => {
    const lane = laneOfNode.get(id);
    return lane === void 0 ? void 0 : poolOfLane.get(lane);
  };
  const indexOf = (pool) => pool === void 0 ? void 0 : index.get(pool);
  return {
    poolOfLane: (laneId) => poolOfLane.get(laneId),
    poolOfNode,
    indexOf,
    indexOfNode: (id) => indexOf(poolOfNode(id)),
    adjacent: (a, b) => {
      const ia = indexOf(a);
      const ib = indexOf(b);
      return ia !== void 0 && ib !== void 0 && Math.abs(ia - ib) === 1;
    },
    size: g.pools.length
  };
}

// src/decision-review.ts
function comparison(text2) {
  const m = /^([\p{L}_][\p{L}\p{N}_.]*)\s*(<=?|>=?)\s*(\d+)(?:\.(\d+))?$/u.exec(text2.trim());
  if (!m) return;
  const fraction = m[4]?.replace(/0+$/, "");
  const value = m[3].replace(/^0+(?=\d)/, "") + (fraction ? "." + fraction : "");
  return { field: m[1], op: m[2], value };
}
var opposite = { ">": "<=", ">=": "<", "<": ">=", "<=": ">" };
function yenQuestion(text2) {
  const match = /^[^0-9?？]*?(\d{1,3}(?:,\d{3})+|\d+)(万|億)?円(以上|以下|未満|超|を超える|を上回る|を下回る)(?:です)?か?[?？]?$/u.exec(text2.normalize("NFKC").replace(/\s/g, ""));
  if (!match) return;
  const zeros = match[2] === "\u4E07" ? 4 : match[2] === "\u5104" ? 8 : 0;
  const value = (match[1].replace(/,/g, "") + "0".repeat(zeros)).replace(/^0+(?=\d)/, "");
  const op = match[3] === "\u4EE5\u4E0A" ? ">=" : match[3] === "\u4EE5\u4E0B" ? "<=" : match[3] === "\u672A\u6E80" || match[3] === "\u3092\u4E0B\u56DE\u308B" ? "<" : ">";
  return { value, op };
}
function matches(a, b) {
  return a.value === b.value && a.op === b.op;
}
function complementary(a, b) {
  return a.value === b.value && a.op === opposite[b.op];
}
function reviewThreshold(node, branches) {
  if (branches.length < 2) return [];
  const guards = branches.map((e) => comparison(e.condition ?? ""));
  const [a, b] = guards;
  const result = [];
  const warn = (code, message) => result.push({
    level: "warning",
    code,
    subject: node.id,
    message: `${node.id}: ${message}`
  });
  const labels = branches.map((e) => e.label?.trim().toLowerCase() ?? "");
  const ranges = labels.map(yenQuestion);
  const [first, second] = ranges;
  if (branches.length > 2) {
    if (a && guards.every((g) => g?.field === a.field) || ranges.every(Boolean)) {
      warn("W-241", "Multiple one-sided ranges overlap. Verify the lower and upper limits of each band.");
    }
    return result;
  }
  if (a && b && a.field === b.field && !complementary(a, b)) {
    if (a.value === b.value && a.op[0] !== b.op[0]) {
      warn("W-241", `at ${a.field} = ${a.value}, ${a.op.endsWith("=") ? "both branches apply" : "neither branch applies"}. Confirm which outcome includes equality.`);
    } else {
      warn("W-241", `check both ranges of ${a.field} for gaps or overlap. Verify the cutoffs and comparison directions.`);
    }
  } else if (first && second && !complementary(first, second)) {
    warn("W-241", "Check the visible yen ranges for gaps or overlap.");
  }
  const question = yenQuestion(node.label);
  const mismatch = labels.some((label, i) => {
    const range = ranges[i], guard = guards[i];
    if (range && guard && !matches(range, guard)) return true;
    if (!question) return false;
    if (range && !matches(range, question) && !complementary(range, question)) return true;
    if (!guard) return false;
    if (label === "\u306F\u3044" || label === "yes") return !matches(guard, question);
    if (label === "\u3044\u3044\u3048" || label === "no") return !complementary(guard, question);
    return false;
  });
  if (mismatch) warn("W-242", "Compare the visible yen question, branch labels and guards. Verify units, amounts and equality before delivery.");
  return result;
}

// src/validate-ir.ts
function validateIr(ir) {
  const out = [];
  const byId = new Map(ir.nodes.map((n) => [n.id, n]));
  const poolOfNode = buildPoolIndex(ir).poolOfNode;
  for (const lane of ir.lanes) {
    const match = /^(.*?)\s*[（(][^()（）]+[)）]\s*$/u.exec(lane.label);
    const base = match?.[1]?.trim();
    if (!base) continue;
    const sibling = ir.lanes.find(
      (candidate) => candidate.id !== lane.id && candidate.pool === lane.pool && candidate.label.trim() === base
    );
    if (!sibling) continue;
    out.push({
      level: "warning",
      code: "W-107",
      message: `${lane.id}\u300C${lane.label}\u300D\u306F ${sibling.id}\u300C${sibling.label}\u300D\u3068\u540C\u3058\u5F79\u5272\u306E\u7591\u4F3C\u30EC\u30FC\u30F3\u304B\u78BA\u8A8D\u3059\u308B\u3002\u5DE5\u7A0B\u3084\u7D50\u679C\u78BA\u8A8D\u306E\u305F\u3081\u3060\u3051\u306A\u3089\u4E00\u3064\u306E\u30EC\u30FC\u30F3\u3078\u623B\u3059`
    });
  }
  for (const n of ir.nodes) {
    if (isEventKind(n.kind)) {
      const slot = eventSlotOf(n);
      const trigger = eventTriggerOf(n);
      if (!n.subtype || EVENT_TRIGGER_SET.has(n.subtype)) {
        if (!legalEvent(slot, trigger, n.interrupting)) {
          if (n.kind === "start" && EVENT_SUB_START.includes(trigger)) {
            out.push({
              level: "warning",
              code: "W-310",
              message: `${n.id}: start(${trigger}) \u306F Event Sub-Process \u958B\u59CB\u5411\u3051\u3002\u5C55\u958B Event Sub-Process \u306F\u672A\u5BFE\u5FDC\u306E\u305F\u3081\u9055\u6CD5\u306A\u4F4D\u7F6E\u3068\u3057\u3066\u8A3A\u65AD\u3059\u308B`
            });
          } else {
            out.push({
              level: "warning",
              code: "W-310",
              message: `${n.id}: ${slot} \u4F4D\u7F6E\u306B ${trigger} \u30A4\u30D9\u30F3\u30C8\u306F BPMN 2.0.2 \u3067\u9055\u6CD5`
            });
          }
        }
      }
      if (n.kind === "start" && n.interrupting === false) {
        if (!EVENT_SUB_START_NONINT.includes(trigger)) {
          out.push({
            level: "warning",
            code: "W-310",
            message: `${n.id}: \u975E\u5272\u8FBC\u307F\u958B\u59CB\u306B ${trigger} \u306F\u9055\u6CD5`
          });
        } else {
          out.push({
            level: "warning",
            code: "W-310",
            message: `${n.id}: \u975E\u5272\u8FBC\u307F\u958B\u59CB\u306F Event Sub-Process \u5411\u3051\u3002\u5C55\u958B\u306F\u672A\u5BFE\u5FDC`
          });
        }
      }
      if (n.kind === "end" && trigger === "cancel") {
        out.push({
          level: "warning",
          code: "W-310",
          message: `${n.id}: Cancel End \u306F Transaction \u5185\u90E8\u5C02\u7528\u3002\u30D5\u30E9\u30C3\u30C8\u306A DSL \u3067\u306F\u305D\u306E\u6587\u8108\u3092\u8868\u73FE\u3067\u304D\u306A\u3044`
        });
      }
    }
    if (n.kind === "xor" && n.subtype && !GW_XOR_SET.has(n.subtype)) {
      out.push({
        level: "warning",
        code: "W-313",
        message: `${n.id}: \u672A\u77E5\u306E\u30B2\u30FC\u30C8\u30A6\u30A7\u30A4 subtype\u300C${n.subtype}\u300D`
      });
    }
    if (n.kind === "and" && n.subtype && n.subtype !== "event") {
      out.push({
        level: "warning",
        code: "W-313",
        message: `${n.id}: \u672A\u77E5\u306E\u30B2\u30FC\u30C8\u30A6\u30A7\u30A4 subtype\u300C${n.subtype}\u300D`
      });
    }
    if (n.kind === "task") {
      if (n.subtype === "call" && n.callTaskType && n.callProcess !== false) {
        out.push({
          level: "warning",
          code: "W-312",
          message: `${n.id}: \u30BF\u30B9\u30AF\u7A2E\u5225\u30DE\u30FC\u30AB\u30FC\u306F Global Task \u3092\u547C\u3076 Call Activity \u306B\u3060\u3051\u4ED8\u3051\u3089\u308C\u308B`
        });
      }
      if (n.subtype === "eventSub") {
        const tr = n.eventSubTrigger;
        if (!tr || !EVENT_SUB_START.includes(tr)) {
          out.push({
            level: "warning",
            code: "W-310",
            message: `${n.id}: collapsed Event Sub-Process \u306B\u306F\u5408\u6CD5\u306A Start Event trigger \u304C\u5FC5\u8981`
          });
        } else if (n.eventSubInterrupting === false && !EVENT_SUB_START_NONINT.includes(tr)) {
          out.push({
            level: "warning",
            code: "W-310",
            message: `${n.id}: \u975E\u5272\u8FBC\u307F Event Sub-Process \u958B\u59CB\u306B ${tr} \u306F\u9055\u6CD5`
          });
        }
      }
    }
    if (n.kind === "boundary") {
      if (!n.attachedTo) {
        out.push({
          level: "warning",
          code: "W-314",
          message: `${n.id}: \u5883\u754C\u30A4\u30D9\u30F3\u30C8\u306B @\u5BFE\u8C61 \u304C\u7121\u3044\u3002\u72EC\u7ACB\u3057\u305F\u4E2D\u9593\u30A4\u30D9\u30F3\u30C8\u3068\u3057\u3066\u306F\u63CF\u304B\u306A\u3044`
        });
      } else {
        const host = byId.get(n.attachedTo);
        if (!host) {
          out.push({
            level: "warning",
            code: "W-314",
            message: `${n.id}: \u5883\u754C\u30A4\u30D9\u30F3\u30C8\u306E\u5BFE\u8C61 ${n.attachedTo} \u304C\u5B58\u5728\u3057\u306A\u3044`
          });
        } else if (!isActivityKind(host.kind)) {
          out.push({
            level: "warning",
            code: "W-314",
            message: `${n.id}: \u5883\u754C\u30A4\u30D9\u30F3\u30C8\u306E\u5BFE\u8C61 ${n.attachedTo} \u306F Activity \u3067\u306F\u306A\u3044`
          });
        } else if (eventTriggerOf(n) === "cancel" && host.subtype !== "transaction") {
          out.push({
            level: "warning",
            code: "W-310",
            message: `${n.id}: Cancel Boundary \u306F Transaction \u306B\u3060\u3051\u4ED8\u3051\u3089\u308C\u308B\uFF08\u5BFE\u8C61: ${n.attachedTo}\uFF09`
          });
        }
      }
    }
  }
  const defaultCount = /* @__PURE__ */ new Map();
  for (const e of ir.edges) {
    if (e.kind !== "seq") continue;
    if (e.isDefault && (e.isConditional || e.condition !== void 0)) {
      out.push({
        level: "warning",
        code: "W-316",
        message: `\u8FBA ${e.from} -> ${e.to}: Default Flow \u306B\u6761\u4EF6\u3092\u4ED8\u3051\u3089\u308C\u306A\u3044`
      });
    }
    const src = byId.get(e.from);
    if (e.condition !== void 0 && src?.kind === "and" && !src.subtype) {
      out.push({
        level: "warning",
        code: "W-316",
        message: `${e.from} -> ${e.to}: parallel branches cannot depend on a condition. Check which paths must run.`
      });
    }
    if (e.isDefault) {
      defaultCount.set(e.from, (defaultCount.get(e.from) ?? 0) + 1);
      const legalSource = src?.kind === "task" || src?.kind === "xor" && (src.subtype === void 0 || src.subtype === "or" || src.subtype === "complex");
      if (!legalSource) {
        out.push({
          level: "warning",
          code: "W-316",
          message: `\u8FBA ${e.from} -> ${e.to}: \u3053\u306E\u59CB\u70B9\u306B Default Flow \u306F\u5B9A\u7FA9\u3067\u304D\u306A\u3044`
        });
      }
    }
    if (e.isConditional && src?.kind !== "task") {
      out.push({
        level: "warning",
        code: "W-316",
        message: `\u8FBA ${e.from} -> ${e.to}: Conditional Flow \u306F Activity \u8D77\u70B9\u3067\u306A\u3051\u308C\u3070\u306A\u3089\u306A\u3044`
      });
    }
  }
  for (const [source, count] of defaultCount) {
    if (count > 1) {
      out.push({
        level: "warning",
        code: "W-316",
        message: `${source}: Default Flow \u306F\u4E00\u3064\u3060\u3051\u5B9A\u7FA9\u3067\u304D\u308B\uFF08${count} \u672C\uFF09`
      });
    }
  }
  for (const edge of ir.edges) {
    if (edge.kind !== "assoc" || edge.assocKind !== void 0 && edge.assocKind !== "data") continue;
    const source = byId.get(edge.from);
    const target = byId.get(edge.to);
    if (source && target && (isGatewayKind(source.kind) || isGatewayKind(target.kind))) {
      out.push({
        level: "warning",
        code: "W-208",
        message: `\u30C7\u30FC\u30BF\u95A2\u9023 ${edge.from} -.-> ${edge.to} \u306E\u7AEF\u70B9\u306B\u30B2\u30FC\u30C8\u30A6\u30A7\u30A4\u304C\u3042\u308B\u3002\u30C7\u30FC\u30BF\u3092\u8AAD\u3080\u307E\u305F\u306F\u66F8\u304F\u6D3B\u52D5\u3078\u4ED8\u3051\u66FF\u3048\u308B`
      });
    }
    if (!source || !target) continue;
    if (source.kind === "store" || target.kind === "store") {
      if (poolOfNode(source.id) !== poolOfNode(target.id)) out.push({
        level: "warning",
        code: "W-240",
        message: `${edge.from} -> ${edge.to}: verify shared store access across participants and its owner. Use a message for an exchange.`
      });
      continue;
    }
    if (source.kind !== "doc" && target.kind !== "doc") continue;
    const sourcePool = poolOfNode(source.id);
    const targetPool = poolOfNode(target.id);
    if (sourcePool === void 0 || targetPool === void 0 || sourcePool === targetPool) continue;
    out.push({
      level: "warning",
      code: "W-209",
      message: `Data Object \u3092\u53C2\u52A0\u8005\u30D7\u30FC\u30EB\u8D8A\u3057\u306B\u95A2\u9023\u4ED8\u3051\u3066\u3044\u308B\uFF08${edge.from} -.-> ${edge.to}\uFF09\u3002\u4EA4\u63DB\u5185\u5BB9\u306F Message Flow \u306E\u30E9\u30D9\u30EB\u306B\u7F6E\u304D\u3001\u53D7\u9818\u5074\u3067\u7BA1\u7406\u3059\u308B doc \u3092\u5225\u306B\u5BA3\u8A00\u3059\u308B`
    });
  }
  for (const e of ir.edges) {
    if (e.kind !== "seq") continue;
    const source = byId.get(e.from);
    const target = byId.get(e.to);
    if (target?.kind === "start") {
      out.push({
        level: "warning",
        code: "W-225",
        message: `\u958B\u59CB\u30A4\u30D9\u30F3\u30C8 ${target.id} \u306B\u30B7\u30FC\u30B1\u30F3\u30B9 ${e.from} -> ${e.to} \u304C\u5165\u3063\u3066\u3044\u308B\u3002\u623B\u308A\u5148\u306F\u958B\u59CB\u5F8C\u306E\u6D3B\u52D5\u307E\u305F\u306F\u5408\u6D41\u70B9\u306B\u3059\u308B`
      });
    }
    if (source?.kind === "end") {
      out.push({
        level: "warning",
        code: "W-225",
        message: `\u7D42\u4E86\u30A4\u30D9\u30F3\u30C8 ${source.id} \u304B\u3089\u30B7\u30FC\u30B1\u30F3\u30B9 ${e.from} -> ${e.to} \u304C\u51FA\u3066\u3044\u308B\u3002\u7D42\u4E86\u524D\u306E\u6D3B\u52D5\u304B\u3089\u5206\u5C90\u3059\u308B`
      });
    }
  }
  for (const n of ir.nodes) {
    if (n.kind !== "mid" || n.subtype !== "message" || n.eventThrow === true) continue;
    if (ir.edges.some((e) => e.kind === "msg" && e.to === n.id)) continue;
    out.push({
      level: "warning",
      code: "W-235",
      message: `${n.id} \u306F catch(message) \u3060\u304C\u7740\u5730\u3059\u308B Message Flow \u304C\u306A\u3044\u3002\u5916\u90E8\u5FDC\u7B54\u306A\u3089\u76F8\u624B\u30D7\u30FC\u30EB\u304B\u3089 ~> \u3092\u63A5\u7D9A\u3057\u3001\u540C\u4E00\u30D7\u30FC\u30EB\u5185\u306E\u5F15\u7D99\u304E\u306A\u3089\u901A\u5E38\u306E task \u3068 sequence flow \u3092\u4F7F\u3046`
    });
  }
  for (const n of ir.nodes) {
    if (!isGatewayKind(n.kind)) continue;
    const outs = ir.edges.filter((e) => e.kind === "seq" && e.from === n.id);
    if (outs.length < 2 || new Set(outs.map((e) => e.to)).size !== 1) continue;
    out.push({
      level: "warning",
      code: "W-237",
      message: `${n.id} \u306E ${outs.length} \u5206\u5C90\u306F\u3059\u3079\u3066 ${outs[0].to} \u3078\u76F4\u7D50\u3057\u3001\u696D\u52D9\u4E0A\u306E\u6319\u52D5\u3092\u5206\u3051\u3066\u3044\u306A\u3044\u3002\u5DEE\u304C\u8AAC\u660E\u3060\u3051\u306A\u3089 note\u3001\u5F85\u6A5F\u3084\u51E6\u7406\u304C\u7570\u306A\u308B\u306A\u3089\u5404\u679D\u3078\u660E\u793A\u3059\u308B`
    });
  }
  const seqOut = /* @__PURE__ */ new Map();
  const seqIn = /* @__PURE__ */ new Map();
  for (const edge of ir.edges) {
    if (edge.kind !== "seq") continue;
    const list = seqOut.get(edge.from) ?? [];
    list.push(edge.to);
    seqOut.set(edge.from, list);
    const incoming = seqIn.get(edge.to) ?? [];
    incoming.push(edge.from);
    seqIn.set(edge.to, incoming);
  }
  for (const node of ir.nodes) {
    if (!isGatewayKind(node.kind)) continue;
    const branches = ir.edges.filter((e) => e.kind === "seq" && e.from === node.id);
    if (node.subtype === "event") {
      const targets = branches.map((e) => byId.get(e.to));
      const hasReceive = targets.some((n) => n?.kind === "task" && n.subtype === "receive");
      const invalid = targets.filter((n) => {
        if (!n || seqIn.get(n.id)?.length !== 1) return true;
        if (n.kind === "task" && n.subtype === "receive") return ir.nodes.some((b) => b.attachedTo === n.id);
        return n.kind !== "mid" || n.eventThrow || hasReceive && n.subtype === "message" || !["message", "timer", "signal", "conditional", "multiple"].includes(n.subtype ?? "");
      });
      if (branches.length < 2 || invalid.length || branches.some((e) => e.condition !== void 0)) {
        out.push({
          level: "warning",
          code: "W-318",
          message: `${node.id}: use at least two unconditional paths to dedicated catching events or receive tasks. Do not mix message catches with receive tasks. Check targets [${invalid.map((n) => n?.id).join(", ")}].`
        });
      }
      continue;
    }
    if (node.subtype) continue;
    if (node.kind === "xor") {
      const captions = branches.filter((e) => !e.isDefault || e.label).map((e) => e.label?.trim());
      const tests = branches.flatMap((e) => e.condition === void 0 ? [] : [e.condition.trim()]);
      out.push(...reviewThreshold(node, branches));
      const missingExit = branches.length < 2 && (seqIn.get(node.id)?.length ?? 0) <= 1;
      if (missingExit || branches.length > 1 && (captions.some((c) => !c) || new Set(captions).size < captions.length || new Set(tests).size < tests.length)) {
        out.push({
          level: "warning",
          code: "W-238",
          subject: node.id,
          message: `${node.id}: check for a missing outcome or indistinguishable branches. Verify each condition and destination, including equality at a threshold.`
        });
      }
    }
    if (branches.length < 2) continue;
    const joins = [];
    for (const branch of branches) {
      let id = branch.to;
      const seen = /* @__PURE__ */ new Set([node.id]);
      while (!seen.has(id) && seqIn.get(id)?.length === 1 && seqOut.get(id)?.length === 1) {
        seen.add(id);
        id = seqOut.get(id)[0];
      }
      if (!seen.has(id) && (seqIn.get(id)?.length ?? 0) > 1) joins.push(id);
    }
    if (joins.length !== branches.length || new Set(joins).size !== 1) continue;
    const join3 = byId.get(joins[0]);
    if (join3.subtype && join3.kind !== "task") continue;
    if (node.kind === "and" && join3.kind !== "and" && join3.kind !== "end" || node.kind === "xor" && join3.kind === "and") {
      out.push({
        level: "warning",
        code: "W-239",
        message: `${node.id} -> ${join3.id}: ${node.kind === "and" ? "parallel paths can trigger the next step more than once. Must all finish first?" : "the join waits for mutually exclusive paths. Check whether one result is sufficient."}`
      });
    }
  }
  const hasReplyCredit = (sourceId, sourcePool, targetPool) => {
    if (sourcePool === void 0) return false;
    const poolNodes = ir.nodes.filter((node) => poolOfNode(node.id) === sourcePool);
    const roots = poolNodes.filter(
      (node) => (seqIn.get(node.id) ?? []).every((from) => poolOfNode(from) !== sourcePool)
    );
    const relevantMessages = ir.edges.filter((candidate) => {
      if (candidate.kind !== "msg") return false;
      const fromPool = candidate.fromPool ? candidate.from : poolOfNode(candidate.from);
      const toPool = candidate.toPool ? candidate.to : poolOfNode(candidate.to);
      return fromPool === sourcePool && toPool === targetPool || !candidate.fromPool && fromPool === targetPool && toPool === sourcePool;
    });
    const bound = Math.max(1, relevantMessages.length + 1);
    const clamp2 = (value) => Math.max(-bound, Math.min(bound, value));
    const queue = roots.map((node) => ({ id: node.id, balance: 0 }));
    const seen = /* @__PURE__ */ new Set();
    while (queue.length > 0) {
      const state = queue.shift();
      const stateKey = `${state.id}\0${state.balance}`;
      if (seen.has(stateKey)) continue;
      seen.add(stateKey);
      const received = relevantMessages.filter(
        (candidate) => candidate.kind === "msg" && !candidate.fromPool && candidate.to === state.id && poolOfNode(candidate.from) === targetPool
      ).length;
      const available = clamp2(state.balance + received);
      if (state.id === sourceId && available > 0) return true;
      const sent = relevantMessages.filter(
        (candidate) => candidate.kind === "msg" && !candidate.fromPool && candidate.from === state.id && (candidate.toPool ? candidate.to : poolOfNode(candidate.to)) === targetPool
      ).length;
      const nextBalance = clamp2(available - sent);
      for (const next of seqOut.get(state.id) ?? []) {
        if (poolOfNode(next) === sourcePool) queue.push({ id: next, balance: nextBalance });
      }
    }
    return false;
  };
  const warnedMessages = /* @__PURE__ */ new Set();
  for (const edge of ir.edges) {
    if (edge.kind !== "msg" || edge.fromPool) continue;
    const sourcePool = poolOfNode(edge.from);
    const targetPool = edge.toPool ? edge.to : poolOfNode(edge.to);
    if (targetPool === void 0 || targetPool === sourcePool) continue;
    const key2 = `${edge.from}\0${targetPool}`;
    if (warnedMessages.has(key2)) continue;
    const reachable = /* @__PURE__ */ new Set();
    const queue = [edge.from];
    while (queue.length > 0) {
      const id = queue.shift();
      if (reachable.has(id) || poolOfNode(id) !== sourcePool) continue;
      reachable.add(id);
      queue.push(...seqOut.get(id) ?? []);
    }
    const hasReply = ir.edges.some((candidate) => {
      if (candidate.kind !== "msg" || candidate.toPool || !reachable.has(candidate.to)) return false;
      const replyPool = candidate.fromPool ? candidate.from : poolOfNode(candidate.from);
      return replyPool === targetPool;
    });
    const isReply = hasReplyCredit(edge.from, sourcePool, targetPool);
    if (hasReply || isReply) continue;
    warnedMessages.add(key2);
    out.push({
      level: "warning",
      code: "W-236",
      subject: `${edge.from}->${edge.to}`,
      message: `${edge.from} \u304B\u3089\u30D7\u30FC\u30EB ${targetPool} \u3078\u306E\u30E1\u30C3\u30BB\u30FC\u30B8\u306B\u3001\u9001\u4FE1\u6D3B\u52D5\u307E\u305F\u306F\u5F8C\u7D9A\u3078\u623B\u308B Message Flow \u304C\u306A\u3044\u3002\u4E00\u65B9\u5411\u901A\u77E5\u304B\u3001\u56DE\u7B54\u5F85\u3061\u306E\u6B20\u843D\u304B\u3092\u78BA\u8A8D\u3059\u308B`
    });
  }
  for (const artifact of ir.nodes.filter((n) => n.kind === "doc" || n.kind === "store")) {
    const related = ir.edges.filter((e) => e.kind === "assoc" && (e.from === artifact.id || e.to === artifact.id)).map((e) => byId.get(e.from === artifact.id ? e.to : e.from)).filter((n) => n !== void 0 && !isDocLike(n.kind));
    if (related.some((n) => n.lane === artifact.lane)) continue;
    out.push({
      level: "warning",
      code: "W-105",
      subject: artifact.id,
      message: `${artifact.id} \u306E\u5BA3\u8A00\u30EC\u30FC\u30F3\u306B\u95A2\u9023\u3059\u308B\u6D3B\u52D5\u304C\u306A\u3044\u3002\u4F5C\u6210\u30FB\u7DAD\u6301\u30FB\u7D71\u5236\u306E\u8CAC\u4EFB\u30EC\u30FC\u30F3\u3092\u78BA\u8A8D\u3059\u308B`
    });
  }
  return out;
}
var STRICT_CODES = /* @__PURE__ */ new Set([
  "W-001",
  "W-004",
  "W-007",
  "W-013",
  "W-014",
  "W-102",
  "W-103",
  "W-104",
  "W-106",
  "W-207",
  "W-225",
  "W-310",
  "W-311",
  "W-312",
  "W-313",
  "W-314",
  "W-315",
  "W-316",
  "W-317",
  "W-318"
]);
function applyStrictSemantics(diags, strict2) {
  if (!strict2) return diags;
  return diags.map((d) => {
    if (d.level === "warning" && STRICT_CODES.has(d.code)) {
      return { ...d, level: "error", code: `E-${d.code.slice(2)}` };
    }
    return d;
  });
}

// src/message-labels.ts
function crossMinusLabelEvents(g) {
  const pools = buildPoolIndex(g);
  const nodeById = new Map(g.nodes.map((n) => [n.id, n]));
  const out = /* @__PURE__ */ new Set();
  const poolIdx = (id) => pools.indexOf(id);
  const nodePoolIdx = (id) => pools.indexOfNode(id);
  for (const e of g.edges) {
    if (e.kind === "assoc") {
      const source = nodeById.get(e.from), target = nodeById.get(e.to);
      if (source?.kind === "start" && source.label && target?.kind === "doc" && source.lane === target.lane && !g.edges.some((peer) => peer.to === source.id || peer.from === source.id && peer !== e && peer.kind !== "seq")) out.add(source.id);
    }
    if (e.kind !== "msg") continue;
    if (e.fromPool) {
      const fi = poolIdx(e.fromPool);
      const vi2 = nodePoolIdx(e.to);
      const v2 = nodeById.get(e.to);
      if (fi !== void 0 && vi2 !== void 0 && fi > vi2 && v2 && isEventKind(v2.kind)) out.add(v2.id);
      continue;
    }
    if (e.toPool) {
      const ui2 = nodePoolIdx(e.from);
      const ti = poolIdx(e.toPool);
      const u2 = nodeById.get(e.from);
      if (ui2 !== void 0 && ti !== void 0 && ti > ui2 && u2 && isEventKind(u2.kind)) out.add(u2.id);
      continue;
    }
    const u = nodeById.get(e.from);
    const v = nodeById.get(e.to);
    const ui = u ? pools.indexOf(pools.poolOfLane(u.lane)) : void 0;
    const vi = v ? pools.indexOf(pools.poolOfLane(v.lane)) : void 0;
    if (ui === void 0 || vi === void 0 || Math.abs(ui - vi) !== 1) continue;
    if (ui < vi && u && isEventKind(u.kind)) out.add(u.id);
    if (vi < ui && v && isEventKind(v.kind)) out.add(v.id);
  }
  return out;
}

// src/metrics.ts
var GRID = 8;
var FONT_SIZE = 14;
var LINE_H = 20;
var EDGE_FONT_SIZE = 11;
var TITLE_FONT_SIZE = 16;
var ASCII_W = {
  " ": 278,
  "!": 278,
  '"': 355,
  "#": 556,
  $: 556,
  "%": 889,
  "&": 667,
  "'": 191,
  "(": 333,
  ")": 333,
  "*": 389,
  "+": 584,
  ",": 278,
  "-": 333,
  ".": 278,
  "/": 278,
  ":": 278,
  ";": 278,
  "<": 584,
  "=": 584,
  ">": 584,
  "?": 556,
  "@": 1015,
  "[": 278,
  "\\": 278,
  "]": 278,
  "^": 469,
  _: 556,
  "`": 333,
  "{": 334,
  "|": 260,
  "}": 334,
  "~": 584
};
var NARROW = new Set(`iljftrI.,;:!|'"()[]`);
var WIDE = new Set("mwMW@%&");
function charWidthEm(ch) {
  const cp = ch.codePointAt(0);
  if (cp < 128) {
    if (ASCII_W[ch] !== void 0) return ASCII_W[ch] / 1e3;
    if (cp >= 48 && cp <= 57) return 0.556;
    if (NARROW.has(ch)) return 0.24;
    if (WIDE.has(ch)) return 0.85;
    if (ch >= "A" && ch <= "Z") return 0.68;
    return 0.53;
  }
  if (cp >= 65377 && cp <= 65439) return 0.5;
  return 1;
}
function measureText(text2, fontSize = FONT_SIZE) {
  let w = 0;
  for (const ch of text2) w += charWidthEm(ch);
  return w * fontSize;
}
var KINSOKU_HEAD = new Set(
  "\u3001\u3002\uFF0C\uFF0E\uFF09\u300D\u300F\u3011\u3009\u300B\u3015\uFF5D\u201D\u2019!?\uFF01\uFF1F\u309D\u309E\u3005\u3041\u3043\u3045\u3047\u3049\u3063\u3083\u3085\u3087\u308E\u30A1\u30A3\u30A5\u30A7\u30A9\u30C3\u30E3\u30E5\u30E7\u30EE\u30FC\u30F5\u30F6\u30FB\u2026\u2025:;\uFF1A\uFF1B,.)]}\u301F"
);
var KINSOKU_TAIL = new Set("\uFF08\u300C\u300E\u3010\u3008\u300A\u3014\uFF5B\u201C\u2018([{\u301D");
function isCjk(ch) {
  const cp = ch.codePointAt(0);
  return cp >= 12288 && cp <= 40959 || cp >= 63744 && cp <= 64255 || cp >= 65280 && cp <= 65519;
}
function canBreakBefore(chars, i) {
  if (i <= 0 || i >= chars.length) return false;
  const prev = chars[i - 1];
  const next = chars[i];
  if (KINSOKU_HEAD.has(next)) return false;
  if (KINSOKU_TAIL.has(prev)) return false;
  if (prev === " ") return true;
  if (isCjk(prev) || isCjk(next)) return true;
  return false;
}
function wrapText(text2, maxWidth, fontSize = FONT_SIZE) {
  const chars = Array.from(text2);
  if (chars.length === 0) return [];
  const lines = [];
  let lineStart = 0;
  let lineW = 0;
  let lastBreak = -1;
  for (let i = 0; i < chars.length; i++) {
    const w = charWidthEm(chars[i]) * fontSize;
    if (canBreakBefore(chars, i)) lastBreak = i;
    if (lineW + w > maxWidth && lineW > 0 && lastBreak > lineStart) {
      lines.push(chars.slice(lineStart, lastBreak).join("").trimEnd());
      lineStart = lastBreak;
      lineW = 0;
      for (let j = lineStart; j <= i; j++) lineW += charWidthEm(chars[j]) * fontSize;
      lastBreak = -1;
      continue;
    }
    lineW += w;
  }
  lines.push(chars.slice(lineStart).join("").trimEnd());
  return lines.map((l) => l.replace(/^ +/, ""));
}
function quant(v) {
  return Math.ceil(v / GRID) * GRID;
}

// src/jis-shapes.ts
var DATA_SLANT = 14;
var DISK_RISE = 7;
var WAVE_INSET = 6;
var WAVE_CONTROL = 16;
function balancedLines(label, limit) {
  const lines = wrapText(label, limit, FONT_SIZE);
  if (lines.length < 2 || measureText(lines.at(-1)) >= limit / 2) return lines;
  const target = Math.ceil(measureText(label) / lines.length);
  for (let width = target; width < limit; width += FONT_SIZE / 2) {
    const candidate = wrapText(label, width, FONT_SIZE);
    if (candidate.length === lines.length) {
      if (candidate.some((line2, i) => new RegExp("\\p{Script=Katakana}$", "u").test(line2) && new RegExp("^\\p{Script=Katakana}", "u").test(candidate[i + 1] ?? ""))) continue;
      return candidate;
    }
  }
  return lines;
}
function phraseLines(label, lines, decision) {
  if (lines.length > 2 || lines.length === 1 && (decision || measureText(label) <= 104)) return lines;
  const chars = Array.from(label);
  const limit = decision ? 126 : 168;
  let best = Infinity;
  let result = lines;
  for (let i = 3; i <= chars.length - 3; i++) {
    if (!/[をにでへがはしてい]/u.test(chars[i - 1]) || !/[\p{Script=Han}\p{Script=Katakana}0-9０-９]/u.test(chars[i])) continue;
    const pair = [chars.slice(0, i).join(""), chars.slice(i).join("")];
    const width = Math.max(...pair.map((line2) => measureText(line2)));
    if (width <= limit && width < best) {
      best = width;
      result = pair;
    }
  }
  return result;
}
function jisCell(n, singleExit, entries, compact = false) {
  const label = n.label || (n.kind === "start" ? "Start" : n.kind === "end" ? "End" : "");
  const normal = label ? balancedLines(label, n.kind === "xor" ? 126 : 168) : [];
  const lines = compact && (n.kind === "task" || n.kind === "xor") ? phraseLines(label, normal, n.kind === "xor") : normal;
  const labelW = Math.max(0, ...lines.map((line2) => measureText(line2)));
  const labelH = lines.length * LINE_H;
  const cell = (width, height) => {
    const shapeW = quant(width), shapeH = quant(height);
    return {
      id: n.id,
      shapeW,
      shapeH,
      labelLines: lines,
      labelW,
      labelH,
      labelSide: "inside",
      leftExt: shapeW / 2,
      rightExt: shapeW / 2,
      topExt: shapeH / 2,
      bottomExt: shapeH / 2
    };
  };
  switch (n.kind) {
    case "start":
    case "end": {
      const h = quant(Math.max(40, labelH + 18));
      return cell(Math.max(120, labelW + h), h);
    }
    case "task":
      return cell(Math.max(compact ? 104 : 128, labelW + (n.subtype === "call" || n.subtype === "sub" ? 44 : 28)), Math.max(48, labelH + 20));
    case "and":
      return cell(Math.max(88, labelW + 24), lines.length ? labelH + 16 : entries > 2 ? 32 : 8);
    case "xor": {
      if (!label) {
        if (!singleExit) return cell(64, 48);
        const diameter = entries >= 4 ? 48 : entries === 3 ? 40 : 32;
        return cell(diameter, diameter);
      }
      const w = Math.max(136, labelW + 16 + 2 * (labelH + 4));
      return cell(w, w / 2);
    }
    case "doc":
      return cell(Math.max(128, labelW + (n.subtype ? 2 * DATA_SLANT + 16 : 24)), Math.max(48, labelH + 28));
    case "store":
      return cell(Math.max(128, labelW + 24), labelH + 40);
    default:
      return void 0;
  }
}
function jisInset(n, side, off, transposed = false) {
  const w = transposed ? n.h : n.w, h = transposed ? n.w : n.h;
  if (transposed) side = { left: "top", right: "bottom", top: "left", bottom: "right" }[side];
  const lateral = side === "left" || side === "right";
  const t = Math.max(0, Math.min(1, 0.5 + off / (lateral ? h : w)));
  switch (n.kind) {
    case "start":
    case "end": {
      const r = h / 2;
      const d = Math.max(0, Math.abs(off) - (lateral ? 0 : w / 2 - r));
      return r - Math.sqrt(Math.max(0, r * r - d * d));
    }
    case "xor":
      if (isJisConnector(n)) return w / 2 - Math.sqrt(Math.max(0, (w / 2) ** 2 - off ** 2));
      return Math.abs(off) * (lateral ? w / h : h / w);
    case "doc":
      if (n.subtype === "input" || n.subtype === "output") {
        if (lateral) return DATA_SLANT * (side === "left" ? 1 - t : t);
        return h * Math.max(0, 1 - (side === "top" ? t : 1 - t) * w / DATA_SLANT);
      }
      return side === "bottom" ? WAVE_INSET - 3 * WAVE_CONTROL * t * (1 - t) * (1 - 2 * t) : 0;
    case "store":
      return lateral ? 0 : DISK_RISE * (1 - Math.sqrt(Math.max(0, 1 - (off * 2 / w) ** 2)));
    default:
      return 0;
  }
}
function isJisConnector(n) {
  return n.kind === "xor" && !n.label && n.w === n.h;
}

// src/wire.ts
function wire(g, rp, co, orientation = "horizontal", titleShift = 0) {
  const vertical = orientation === "vertical";
  const edgeById = new Map(g.edges.map((e) => [e.id, e]));
  const nodeById = new Map(g.nodes.map((n) => [n.id, n]));
  const siblingIndex = /* @__PURE__ */ new Map();
  const siblingCount = /* @__PURE__ */ new Map();
  for (const plan of rp.plans) {
    const e = edgeById.get(plan.edgeId);
    if (!e.label) continue;
    const key2 = `${e.from}:${plan.fromSide}`;
    siblingIndex.set(e.id, siblingCount.get(key2) ?? 0);
    siblingCount.set(key2, (siblingCount.get(key2) ?? 0) + 1);
  }
  const out = [];
  for (const plan of rp.plans) {
    const e = edgeById.get(plan.edgeId);
    const resolved = plan.points.map((sp) => resolve(sp, co, rp));
    if (!e.fromPool && resolved.length > 1) {
      resolved[0] = clipToShape(resolved[0], co.nodeGeom.get(e.from), plan.fromSide, vertical);
    }
    if (!e.toPool && resolved.length > 1) {
      const last = resolved.length - 1;
      resolved[last] = clipToShape(resolved[last], co.nodeGeom.get(e.to), plan.toSide, vertical);
    }
    const logical = simplify(resolved);
    const pts = vertical ? logical.map((p) => ({ x: p.y, y: p.x + titleShift })) : logical;
    out.push({
      id: e.id,
      kind: e.kind,
      from: e.from,
      to: e.to,
      label: e.label,
      fromPool: e.fromPool,
      toPool: e.toPool,
      points: pts,
      labelPos: e.label ? labelPos(
        pts,
        e.label,
        e.isReturn,
        siblingIndex.get(e.id) ?? 0,
        isGatewayKind(nodeById.get(e.from)?.kind ?? "task") && !e.onSpine,
        vertical,
        e.kind === "msg"
      ) : void 0,
      onSpine: e.onSpine,
      isReturn: e.isReturn,
      provisional: e.provisional,
      mainHint: e.mainHint,
      returnHint: e.returnHint,
      isDefault: e.isDefault,
      isConditional: e.isConditional,
      assocKind: e.assocKind
    });
  }
  return out;
}
function clipToShape(p, n, side, vertical) {
  const dx = p.x - n.cx;
  const dy = p.y - n.cy;
  if (n.labelSide === "inside") {
    const lateral = side === "left" || side === "right";
    const inset = jisInset(n, side, lateral ? dy : dx, vertical);
    return lateral ? { x: n.cx + (side === "left" ? -1 : 1) * (n.w / 2 - inset), y: p.y } : { x: p.x, y: n.cy + (side === "top" ? -1 : 1) * (n.h / 2 - inset) };
  }
  if (isEventKind(n.kind)) {
    const rx = n.w / 2;
    const ry = n.h / 2;
    if (side === "left" || side === "right") {
      const x = rx * Math.sqrt(Math.max(0, 1 - dy * dy / (ry * ry)));
      return { x: n.cx + (side === "right" ? x : -x), y: p.y };
    }
    const y = ry * Math.sqrt(Math.max(0, 1 - dx * dx / (rx * rx)));
    return { x: p.x, y: n.cy + (side === "bottom" ? y : -y) };
  }
  if (isGatewayKind(n.kind)) {
    const hw = n.w / 2;
    const hh = n.h / 2;
    if (side === "left" || side === "right") {
      const x = hw * Math.max(0, 1 - Math.abs(dy) / hh);
      return { x: n.cx + (side === "right" ? x : -x), y: p.y };
    }
    const y = hh * Math.max(0, 1 - Math.abs(dx) / hw);
    return { x: p.x, y: n.cy + (side === "bottom" ? y : -y) };
  }
  return p;
}
function resolve(sp, co, rp) {
  const laneG = (id) => co.lanes.find((l) => l.id === id);
  let x;
  switch (sp.x.t) {
    case "portX":
      x = co.portPt(sp.x.id, sp.x.side).x;
      break;
    case "gutter":
      x = co.gutterX(sp.x.g, sp.x.side, rp.gutterRunTrack.get(sp.x.run) ?? 0);
      break;
    case "nodeCX":
      x = co.nodeGeom.get(sp.x.id).cx + (sp.x.offset ?? 0);
      break;
  }
  let y;
  switch (sp.y.t) {
    case "portY":
      y = co.portPt(sp.y.id, sp.y.side).y;
      break;
    case "nodeCY":
      y = co.nodeGeom.get(sp.y.id).cy + (sp.y.offset ?? 0);
      break;
    case "portStubY": {
      const py = co.portPt(sp.y.id, sp.y.side).y;
      y = py + (sp.y.side === "bottom" ? sp.y.offset : -sp.y.offset);
      break;
    }
    case "channel":
      y = co.channelY(sp.y.lane, sp.y.row, rp.channelRunTrack.get(sp.y.run) ?? 0);
      break;
    case "poolChannel":
      y = co.poolChannelY(sp.y.gap, rp.poolGapRunTrack.get(sp.y.run) ?? 0);
      break;
    case "rowMid":
      y = co.rowMid.get(`${sp.y.lane}:${sp.y.row}`);
      break;
    case "laneEdge": {
      const lg = laneG(sp.y.lane);
      y = sp.y.edge === "top" ? lg.y : lg.y + lg.h;
      break;
    }
  }
  return { x, y };
}
function simplify(pts) {
  const dedup = [];
  for (const p of pts) {
    const last = dedup[dedup.length - 1];
    if (last && Math.abs(last.x - p.x) < 0.01 && Math.abs(last.y - p.y) < 0.01) continue;
    dedup.push(p);
  }
  const out = [];
  for (let i = 0; i < dedup.length; i++) {
    const a = out[out.length - 1];
    const b = dedup[i];
    const c = dedup[i + 1];
    if (a && c && (a.x === b.x && b.x === c.x || a.y === b.y && b.y === c.y)) continue;
    out.push(b);
  }
  return out;
}
var HOP_MARGIN = 12;
var CROSS_EPS = 4;
function computeHops(edges) {
  const hits = [];
  for (let i = 0; i < edges.length; i++) {
    for (let j = i + 1; j < edges.length; j++) {
      const e1 = edges[i];
      const e2 = edges[j];
      for (let s1 = 0; s1 + 1 < e1.points.length; s1++) {
        for (let s2 = 0; s2 + 1 < e2.points.length; s2++) {
          const cross = segCross(e1.points[s1], e1.points[s1 + 1], e2.points[s2], e2.points[s2 + 1]);
          if (!cross) continue;
          const h1 = Math.abs(e1.points[s1].y - e1.points[s1 + 1].y) < 0.01;
          hits.push({ e: e1, seg: s1, horizontal: h1, a: e1.points[s1], b: e1.points[s1 + 1], x: cross.x, y: cross.y });
          hits.push({ e: e2, seg: s2, horizontal: !h1, a: e2.points[s2], b: e2.points[s2 + 1], x: cross.x, y: cross.y });
        }
      }
    }
  }
  const byPoint = /* @__PURE__ */ new Map();
  for (const hit of hits) {
    const key2 = `${hit.x},${hit.y}`;
    const list = byPoint.get(key2) ?? [];
    list.push(hit);
    byPoint.set(key2, list);
  }
  for (const group2 of byPoint.values()) {
    const x = group2[0].x;
    const y = group2[0].y;
    const bundles = /* @__PURE__ */ new Map();
    for (const hit of group2) {
      const bkey = `${hit.horizontal ? "h" : "v"}:${hit.horizontal ? hit.a.y : hit.a.x}`;
      const list = bundles.get(bkey) ?? [];
      if (!list.some((h) => h.e === hit.e && h.seg === hit.seg)) list.push(hit);
      bundles.set(bkey, list);
    }
    const all = [...bundles.values()];
    const hasSpine = (b) => b.some((h) => h.e.onSpine);
    const canHop = (b) => b.some((h) => !h.e.onSpine && hopEndClear(h, x, y));
    let hoppers;
    if (all.some(hasSpine)) hoppers = all.filter((b) => !hasSpine(b));
    else {
      const horiz = all.filter((b) => b[0].horizontal);
      hoppers = horiz.length > 0 ? horiz : all;
    }
    if (!hoppers.some(canHop)) {
      const other = all.filter((b) => !hoppers.includes(b));
      if (other.some(canHop)) hoppers = other;
      else continue;
    }
    const seen = /* @__PURE__ */ new Set();
    for (const bundle of hoppers) {
      for (const hit of bundle) {
        if (hit.e.onSpine || !hopEndClear(hit, x, y)) continue;
        const id = `${hit.e.id}:${hit.seg}:${x}:${y}`;
        if (seen.has(id)) continue;
        seen.add(id);
        (hit.e.hops ??= []).push({ seg: hit.seg, x, y });
      }
    }
  }
}
function hopEndClear(hit, x, y) {
  const dist = hit.horizontal ? Math.min(Math.abs(x - hit.a.x), Math.abs(x - hit.b.x)) : Math.min(Math.abs(y - hit.a.y), Math.abs(y - hit.b.y));
  return dist >= HOP_MARGIN;
}
function segCross(a1, a2, b1, b2) {
  const aH = Math.abs(a1.y - a2.y) < 0.01;
  const bH = Math.abs(b1.y - b2.y) < 0.01;
  if (aH === bH) return null;
  const [h1, h2, v1, v2] = aH ? [a1, a2, b1, b2] : [b1, b2, a1, a2];
  const x = v1.x;
  const y = h1.y;
  const [hx0, hx1] = h1.x < h2.x ? [h1.x, h2.x] : [h2.x, h1.x];
  const [vy0, vy1] = v1.y < v2.y ? [v1.y, v2.y] : [v2.y, v1.y];
  if (x < hx0 + CROSS_EPS || x > hx1 - CROSS_EPS) return null;
  if (y < vy0 + CROSS_EPS || y > vy1 - CROSS_EPS) return null;
  return { x, y };
}
function labelPos(pts, label, isReturn, sibling, preferBranchSeg, vertical = false, sourceFirst = false) {
  const w = measureText(label, EDGE_FONT_SIZE);
  const a = pts[0];
  const b = pts[1] ?? a;
  const stack = (base) => sibling === 0 ? base : { x: base.x, y: base.y + (EDGE_FONT_SIZE + 11) + (sibling - 1) * (EDGE_FONT_SIZE + 5) };
  const isV = (p, q) => Math.abs(p.x - q.x) < 0.01;
  const isH = (p, q) => Math.abs(p.y - q.y) < 0.01;
  if (vertical) {
    if (!isReturn && isV(a, b) && Math.abs(b.y - a.y) >= 24) {
      return stack({ x: a.x + 8, y: a.y + (b.y > a.y ? 10 : -10 - EDGE_FONT_SIZE) });
    }
    if (!isReturn && preferBranchSeg) {
      for (let i = 0; i + 1 < pts.length; i++) {
        const p = pts[i];
        const q = pts[i + 1];
        if (isH(p, q) && Math.abs(q.x - p.x) >= 16) {
          const x = q.x > p.x ? p.x + 6 : p.x - 6 - w;
          return { x, y: p.y - 6 - EDGE_FONT_SIZE };
        }
      }
    }
    if (!isReturn && sourceFirst && isH(a, b) && Math.abs(b.x - a.x) >= w + 12) {
      const x = b.x > a.x ? a.x + 6 : a.x - 6 - w;
      return stack({ x, y: a.y - 6 - EDGE_FONT_SIZE });
    }
    const minDy = isReturn ? 36 : 24;
    for (let i = 0; i + 1 < pts.length; i++) {
      const p = pts[i];
      const q = pts[i + 1];
      if (isV(p, q) && Math.abs(q.y - p.y) >= minDy) {
        return stack({ x: p.x + 8, y: p.y + (q.y > p.y ? 6 : -6 - EDGE_FONT_SIZE) });
      }
    }
    for (let i = 0; i + 1 < pts.length; i++) {
      const p = pts[i];
      const q = pts[i + 1];
      if (isH(p, q) && Math.abs(q.x - p.x) >= 16) {
        const x = q.x > p.x ? p.x + 6 : p.x - 6 - w;
        return stack({ x, y: p.y - 6 - EDGE_FONT_SIZE });
      }
    }
    return stack({ x: a.x + 6, y: Math.min(a.y, b.y) - 6 - EDGE_FONT_SIZE });
  }
  if (!isReturn && isV(a, b) && Math.abs(b.y - a.y) >= 24) {
    return stack({ x: a.x + 8, y: a.y + (b.y > a.y ? 10 : -10 - EDGE_FONT_SIZE) });
  }
  if (!isReturn && preferBranchSeg) {
    for (let i = 0; i + 1 < pts.length; i++) {
      const p = pts[i];
      const q = pts[i + 1];
      if (isV(p, q) && Math.abs(q.y - p.y) >= 16) {
        return { x: p.x + 8, y: p.y + Math.sign(q.y - p.y) * 10 - EDGE_FONT_SIZE / 2 };
      }
    }
  }
  const minDx = isReturn ? 36 : 16;
  for (let i = 0; i + 1 < pts.length; i++) {
    const p = pts[i];
    const q = pts[i + 1];
    if (isH(p, q) && Math.abs(q.x - p.x) >= minDx) {
      const x = q.x > p.x ? p.x + 6 : p.x - 6 - w;
      return stack({ x, y: p.y - 6 - EDGE_FONT_SIZE });
    }
  }
  return stack({ x: Math.min(a.x, b.x) + 6, y: a.y - 6 - EDGE_FONT_SIZE });
}

// src/route-intersections.ts
function rawHits(edges) {
  const hits = [];
  const seen = /* @__PURE__ */ new Set();
  for (let i = 0; i < edges.length; i++) {
    for (let j = i + 1; j < edges.length; j++) {
      const e1 = edges[i];
      const e2 = edges[j];
      for (let s1 = 0; s1 + 1 < e1.points.length; s1++) {
        for (let s2 = 0; s2 + 1 < e2.points.length; s2++) {
          const cross = segCross(
            e1.points[s1],
            e1.points[s1 + 1],
            e2.points[s2],
            e2.points[s2 + 1]
          );
          if (!cross) continue;
          const [a, b] = e1.id < e2.id ? [e1.id, e2.id] : [e2.id, e1.id];
          const key2 = `${a}|${b}|${cross.x}|${cross.y}`;
          if (seen.has(key2)) continue;
          seen.add(key2);
          hits.push({ a, b, x: cross.x, y: cross.y, spine: e1.onSpine || e2.onSpine });
        }
      }
    }
  }
  return hits;
}

// src/measure.ts
var TASK_MIN_W = 80;
var TASK_MAX_TEXT_W = 96;
var TASK_MIN_H = 56;
var TASK_PAD_X = 14;
var TASK_PAD_Y = 12;
var GW_SIZE = 44;
var EVENT_R = 16;
var OUT_LABEL_FONT = 12;
var OUT_LABEL_LINE_H = 16;
var OUT_LABEL_MAX_W = 152;
var OUT_LABEL_GAP = 6;
var BOUNDARY_LABEL_CLEAR = 8;
function boundaryExtent(n, orientation) {
  const lines = n.label === "" ? [] : wrapText(n.label, OUT_LABEL_MAX_W, OUT_LABEL_FONT);
  if (lines.length === 0) return { hang: EVENT_R + 4, reach: EVENT_R, shift: 0 };
  const labelW = Math.max(0, ...lines.map((l) => measureText(l, OUT_LABEL_FONT)));
  const labelH = lines.length * OUT_LABEL_LINE_H;
  const along = orientation === "vertical" ? labelH : labelW;
  const across = orientation === "vertical" ? labelW : labelH;
  return {
    hang: Math.max(EVENT_R + 4, BOUNDARY_LABEL_CLEAR + across),
    reach: EVENT_R + OUT_LABEL_GAP + along,
    shift: BOUNDARY_LABEL_CLEAR + across / 2
  };
}
function measureNodes(nodes, labelCrossMinus = /* @__PURE__ */ new Set(), orientation = "horizontal", style2 = "bpmn", edges = [], compact = false) {
  const hanging = /* @__PURE__ */ new Map();
  for (const n of nodes) {
    if (!isAttachedBoundary(n) || !n.attachedTo) continue;
    const h = hanging.get(n.attachedTo) ?? { minus: 0, plus: 0, reach: 0 };
    const ext = boundaryExtent(n, orientation);
    if (n.boundarySide === "top") h.minus = Math.max(h.minus, ext.hang);
    else h.plus = Math.max(h.plus, ext.hang);
    h.reach = Math.max(h.reach, ext.reach);
    hanging.set(n.attachedTo, h);
  }
  const outgoing = /* @__PURE__ */ new Map();
  const incoming = /* @__PURE__ */ new Map();
  if (style2 === "jis") {
    for (const e of edges) {
      if (e.kind !== "seq") continue;
      outgoing.set(e.from, (outgoing.get(e.from) ?? 0) + 1);
      incoming.set(e.to, (incoming.get(e.to) ?? 0) + 1);
    }
  }
  const cells2 = /* @__PURE__ */ new Map();
  for (const n of nodes) {
    const cell = (style2 === "jis" ? jisCell(n, outgoing.get(n.id) === 1, incoming.get(n.id) ?? 0, compact) : void 0) ?? measureNode(n, labelCrossMinus.has(n.id), orientation, hanging.get(n.id), compact);
    if (isAttachedBoundary(n)) {
      cell.labelSide = orientation === "vertical" ? "bottom" : "right";
      const { shift } = boundaryExtent(n, orientation);
      cell.labelShift = n.boundarySide === "top" ? -shift : shift;
    }
    cells2.set(n.id, cell);
  }
  return cells2;
}
function measureNode(n, labelCrossMinus, orientation, hang, compact = false) {
  if (n.kind === "task") {
    let lines2 = wrapText(n.label, TASK_MAX_TEXT_W, FONT_SIZE);
    const textW = Math.max(0, ...lines2.map((l) => measureText(l, FONT_SIZE)));
    if (lines2.length === 2 && /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+$/u.test(n.label)) {
      const parts = /^(.{1,5}[をでにへがと])([\p{Script=Han}\p{Script=Katakana}].{1,5})$/u.exec(n.label);
      if (parts && parts.slice(1).every((s) => measureText(s) <= textW)) lines2 = parts.slice(1);
    }
    let boxTextW = textW;
    if (compact && !hang && lines2.length === 1 && textW > 64 && /^[a-zA-Z]+(?: [a-zA-Z]+)+$/.test(n.label)) {
      const wrapped = wrapText(n.label, 64);
      if (wrapped.length === 2 && wrapped.every((l) => measureText(l) >= 24 && measureText(l) <= 72)) {
        lines2 = wrapped;
        boxTextW = Math.max(...lines2.map((l) => measureText(l)));
      }
    }
    const labelW2 = Math.max(0, ...lines2.map((l) => measureText(l)));
    const topPad = hasTopTaskIcon(n) ? 12 : 0;
    const bottomPad = hasBottomActivityMarker(n) ? 14 : 0;
    const shapeW = quant(Math.max(TASK_MIN_W, boxTextW + TASK_PAD_X * 2));
    const shapeH = quant(Math.max(TASK_MIN_H, lines2.length * LINE_H + TASK_PAD_Y * 2 + topPad + bottomPad));
    let topExt = shapeH / 2;
    let bottomExt = shapeH / 2;
    let leftExt = shapeW / 2;
    let rightExt = shapeW / 2;
    if (hang) {
      if (orientation === "vertical") {
        rightExt += hang.plus;
        leftExt += hang.minus;
        bottomExt = Math.max(bottomExt, shapeH / 2 + hang.reach);
      } else {
        bottomExt += hang.plus;
        topExt += hang.minus;
        rightExt = Math.max(rightExt, shapeW / 2 + hang.reach);
      }
    }
    return {
      id: n.id,
      shapeW,
      shapeH,
      topExt,
      bottomExt,
      leftExt,
      rightExt,
      labelLines: lines2,
      labelW: labelW2,
      labelH: lines2.length * LINE_H
    };
  }
  let lines = n.label === "" ? [] : wrapText(n.label, OUT_LABEL_MAX_W, OUT_LABEL_FONT);
  if (compact && !isAttachedBoundary(n) && (isGatewayKind(n.kind) || n.kind === "mid" || n.kind === "start" || n.kind === "end") && /^[A-Za-z0-9 ?-]+$/.test(n.label)) {
    const candidate = wrapText(n.label, TASK_MAX_TEXT_W, OUT_LABEL_FONT);
    if (candidate.length === 2 && candidate.every((line2) => measureText(line2, OUT_LABEL_FONT) >= 24)) lines = candidate;
  }
  if (isGatewayKind(n.kind) && lines.length > 1 && orientation === "horizontal") {
    const target = Math.ceil(measureText(n.label, OUT_LABEL_FONT) / lines.length);
    for (let limit = target; limit < OUT_LABEL_MAX_W; limit += OUT_LABEL_FONT / 2) {
      const candidate = wrapText(n.label, limit, OUT_LABEL_FONT);
      if (candidate.length === lines.length) {
        lines = candidate;
        break;
      }
    }
  }
  const labelW = Math.max(0, ...lines.map((l) => measureText(l, OUT_LABEL_FONT)));
  const labelH = lines.length * OUT_LABEL_LINE_H;
  if (n.kind === "store") {
    const w = 44;
    const h = 44;
    return {
      id: n.id,
      shapeW: w,
      shapeH: h,
      topExt: h / 2,
      bottomExt: h / 2 + (lines.length ? labelH + OUT_LABEL_GAP : 0),
      leftExt: w / 2,
      rightExt: Math.max(w / 2, 6 + labelW),
      labelLines: lines,
      labelW,
      labelH
    };
  }
  if (n.kind === "note") {
    let noteLines = wrapText(n.label, 140, OUT_LABEL_FONT);
    if (orientation === "horizontal" && noteLines.length > 1 && noteLines.at(-1).length === 1 && n.label.includes("\u3001")) {
      const grouped = [];
      for (const part of n.label.split(/(?<=、)/u)) {
        const last = grouped.at(-1);
        if (last && measureText(last + part, OUT_LABEL_FONT) <= 140) grouped[grouped.length - 1] += part;
        else grouped.push(part);
      }
      if (grouped.length === noteLines.length && grouped.every((s) => measureText(s, OUT_LABEL_FONT) <= 140)) noteLines = grouped;
    }
    const w = Math.max(48, 10 + Math.max(0, ...noteLines.map((l) => measureText(l, OUT_LABEL_FONT))));
    const h = Math.max(28, noteLines.length * OUT_LABEL_LINE_H + 8);
    return {
      id: n.id,
      shapeW: quant(w),
      shapeH: quant(h),
      topExt: quant(h) / 2,
      bottomExt: quant(h) / 2,
      leftExt: quant(w) / 2,
      rightExt: quant(w) / 2,
      labelLines: noteLines,
      labelW: w - 10,
      labelH: noteLines.length * OUT_LABEL_LINE_H
    };
  }
  if (n.kind === "group") {
    const groupLines = wrapText(n.label, 140, OUT_LABEL_FONT);
    const w = Math.max(72, 16 + Math.max(0, ...groupLines.map((l) => measureText(l, OUT_LABEL_FONT))));
    const h = Math.max(40, groupLines.length * OUT_LABEL_LINE_H + 16);
    return {
      id: n.id,
      shapeW: quant(w),
      shapeH: quant(h),
      topExt: quant(h) / 2,
      bottomExt: quant(h) / 2,
      leftExt: quant(w) / 2,
      rightExt: quant(w) / 2,
      labelLines: groupLines,
      labelW: w - 16,
      labelH: groupLines.length * OUT_LABEL_LINE_H
    };
  }
  if (n.kind === "doc") {
    const w = n.subtype === "message" ? 36 : 40;
    const h = n.subtype === "message" ? 28 : 48;
    const extraBottom = n.collection ? 8 : 0;
    return {
      id: n.id,
      shapeW: w,
      shapeH: h + extraBottom,
      topExt: (h + extraBottom) / 2,
      bottomExt: (h + extraBottom) / 2 + (lines.length ? labelH + OUT_LABEL_GAP : 0),
      leftExt: w / 2,
      rightExt: Math.max(w / 2, 6 + labelW),
      labelLines: lines,
      labelW,
      labelH
    };
  }
  if (isGatewayKind(n.kind)) {
    const half = GW_SIZE / 2;
    return {
      id: n.id,
      shapeW: GW_SIZE,
      shapeH: GW_SIZE,
      topExt: half + (lines.length ? labelH + OUT_LABEL_GAP : 0),
      bottomExt: half,
      leftExt: Math.max(half, 8 + labelW),
      rightExt: half,
      labelLines: lines,
      labelW,
      labelH
    };
  }
  if (orientation === "vertical") {
    const sideExt = lines.length ? labelW + OUT_LABEL_GAP : 0;
    return {
      id: n.id,
      shapeW: EVENT_R * 2,
      shapeH: EVENT_R * 2,
      topExt: Math.max(EVENT_R, labelH / 2),
      bottomExt: Math.max(EVENT_R, labelH / 2),
      leftExt: EVENT_R + (labelCrossMinus ? sideExt : 0),
      rightExt: EVENT_R + (labelCrossMinus ? 0 : sideExt),
      labelLines: lines,
      labelW,
      labelH,
      labelSide: labelCrossMinus ? "left" : "right"
    };
  }
  const labelExt = lines.length ? labelH + OUT_LABEL_GAP : 0;
  return {
    id: n.id,
    shapeW: EVENT_R * 2,
    shapeH: EVENT_R * 2,
    topExt: EVENT_R + (labelCrossMinus ? labelExt : 0),
    bottomExt: EVENT_R + (labelCrossMinus ? 0 : labelExt),
    leftExt: Math.max(EVENT_R, labelW / 2),
    rightExt: Math.max(EVENT_R, labelW / 2),
    labelLines: lines,
    labelW,
    labelH,
    labelSide: labelCrossMinus ? "top" : "bottom"
  };
}

// src/node-labels.ts
function externalNodeLabel(n) {
  if (n.labelSide === "inside" || ["task", "note", "group"].includes(n.kind) || n.labelLines.length === 0) return void 0;
  const w = Math.max(...n.labelLines.map((line2) => measureText(line2, OUT_LABEL_FONT)));
  const h = n.labelLines.length * OUT_LABEL_LINE_H;
  let x, y, anchor2;
  if (n.kind === "xor" || n.kind === "and") {
    x = n.cx - 8;
    y = n.y - 6 - h;
    anchor2 = "end";
  } else if (n.kind === "doc" || n.kind === "store") {
    x = n.cx + 6;
    y = n.y + n.h + 4;
    anchor2 = "start";
  } else if (n.labelSide === "left" || n.labelSide === "right") {
    x = n.labelSide === "left" ? n.x - 6 : n.x + n.w + 6;
    y = n.cy + (n.labelShift ?? 0) - h / 2;
    anchor2 = n.labelSide === "left" ? "end" : "start";
  } else {
    x = n.cx + (n.attachedTo ? 0 : n.labelShift ?? 0);
    y = n.labelSide === "top" ? n.y - 6 - h : n.y + n.h + 6;
    anchor2 = "middle";
  }
  return { x, anchor: anchor2, box: { x: x - (anchor2 === "end" ? w : anchor2 === "middle" ? w / 2 : 0), y, w, h } };
}
function nodeObstacles(n) {
  const label = externalNodeLabel(n);
  return [{ x: n.x, y: n.y, w: n.w, h: n.h }, ...label ? [label.box] : []];
}
function segmentLabelHit(a, b, box) {
  const loX = Math.max(Math.min(a.x, b.x), box.x), hiX = Math.min(Math.max(a.x, b.x), box.x + box.w);
  const loY = Math.max(Math.min(a.y, b.y), box.y), hiY = Math.min(Math.max(a.y, b.y), box.y + box.h);
  if (a.y === b.y && a.y > box.y && a.y < box.y + box.h && hiX > loX) return { x: (loX + hiX) / 2, y: a.y };
  if (a.x === b.x && a.x > box.x && a.x < box.x + box.w && hiY > loY) return { x: a.x, y: (loY + hiY) / 2 };
  return void 0;
}
function inspectNodeLabelRoutes(g) {
  const labels = g.nodes.flatMap((n) => {
    const label = externalNodeLabel(n);
    return label ? [{ id: n.id, box: label.box }] : [];
  });
  const hits = [];
  for (const edge of g.edges) for (const label of labels) {
    for (let i = 0; i + 1 < edge.points.length; i++) {
      const point = segmentLabelHit(edge.points[i], edge.points[i + 1], label.box);
      if (point) {
        hits.push({ edgeId: edge.id, nodeId: label.id, segment: i, point });
        break;
      }
    }
  }
  return hits;
}

// src/edge-labels.ts
var LABEL_H = EDGE_FONT_SIZE + 4;
var EDGE_CLEARANCE = 1;
var AMBIG_GAP = 8;
var START_ALONG_BAND = 80;
function currentLabelScore([outside, node, label, sequence, other], ambiguity2, ownHits, farBand) {
  return [outside, node, label, ambiguity2, sequence, other, ownHits, farBand, 0, 0, 0, 0, 0];
}
function edgeLabelBox(e) {
  if (!e.label || !e.labelPos) return void 0;
  return {
    x: e.labelPos.x,
    y: e.labelPos.y,
    w: measureText(e.label, EDGE_FONT_SIZE),
    h: LABEL_H
  };
}
function placeEdgeLabels(geometry) {
  const obstacles = geometry.nodes.flatMap(nodeObstacles);
  const vertical = geometry.orientation === "vertical";
  const dividers = [...new Set(geometry.lanes.flatMap((lane) => vertical ? [lane.x, lane.x + lane.w] : [lane.y, lane.y + lane.h]))];
  const onDivider = (box) => {
    const start = vertical ? box.x : box.y;
    const end = start + (vertical ? box.w : box.h);
    return dividers.some((value) => start < value + 3 && end > value - 3);
  };
  const distanceBand = (e, box) => Math.floor(startDist(e, box) / START_ALONG_BAND) + (onDivider(box) ? 0.5 : 0);
  const placed = [];
  const rank = (e) => e.kind === "seq" ? 0 : e.kind === "assoc" ? 1 : 2;
  const labels = geometry.edges.filter((e) => e.label && e.labelPos).map((e, index) => ({ e, index })).sort((a, b) => rank(a.e) - rank(b.e) || a.index - b.index);
  let moved = 0;
  let kept = 0;
  let fallback = 0;
  for (const { e } of labels) {
    const current = edgeLabelBox(e);
    const curExternal = externalHits(geometry, e, current, obstacles, placed);
    const curAmb = ambiguity(geometry, e, current);
    const detached = !vertical && e.kind === "seq" && ownDist(e, current) > 12;
    if (!detached && curExternal.every((n) => n === 0) && curAmb === 0 && startDist(e, current) <= 160 && !onDivider(current)) {
      placed.push(current);
      kept++;
      continue;
    }
    const selectBest = (cands) => {
      let best2;
      for (const candidate of cands) {
        const box = { x: candidate.pos.x, y: candidate.pos.y, w: current.w, h: LABEL_H };
        const [outside, node, labelHit, sequence, other] = externalHits(geometry, e, box, obstacles, placed);
        let ownHits = 0;
        for (let i = 0; i + 1 < e.points.length; i++) {
          if (i === candidate.segment) continue;
          if (intersects(box, segmentBox(e.points[i], e.points[i + 1]), EDGE_CLEARANCE)) ownHits++;
        }
        const score2 = [
          outside,
          node,
          labelHit,
          ambiguity(geometry, e, box),
          sequence,
          other,
          ownHits,
          distanceBand(e, box),
          Math.floor(candidate.along / START_ALONG_BAND),
          candidate.segment,
          candidate.overflow,
          candidate.offsetRank,
          candidate.order
        ];
        if (!best2 || compareScore(score2, best2.score) < 0) best2 = { score: score2, pos: candidate.pos };
      }
      return best2;
    };
    let best = selectBest(labelCandidates(e, current.w, geometry));
    if (best && (best.score.slice(0, 7).some((n) => n > 0) || (best.score[10] ?? 0) > 0)) {
      const wide = selectBest(labelCandidates(e, current.w, geometry, true));
      if (wide && compareScore(wide.score, best.score) < 0) best = wide;
    }
    let curOwnHits = 0;
    for (let i = 0; i + 1 < e.points.length; i++) {
      if (intersects(current, segmentBox(e.points[i], e.points[i + 1]), EDGE_CLEARANCE)) curOwnHits++;
    }
    const currentScore = currentLabelScore(
      curExternal,
      curAmb,
      curOwnHits,
      detached ? Infinity : distanceBand(e, current)
    );
    if (best && compareScore(best.score, currentScore) < 0) {
      e.labelPos = best.pos;
      placed.push(edgeLabelBox(e));
      moved++;
    } else {
      placed.push(current);
      fallback++;
    }
  }
  return { moved, kept, fallback, ...inspectEdgeLabels(geometry) };
}
function inspectEdgeLabels(geometry) {
  const obstacles = geometry.nodes.flatMap((n) => nodeObstacles(n).map((box) => ({ id: n.id, box })));
  const labels = geometry.edges.flatMap((e) => {
    const box = edgeLabelBox(e);
    return box ? [{ e, box }] : [];
  });
  let nodeHits = 0;
  let edgeHits = 0;
  let labelHits = 0;
  let stolen = 0;
  let ambiguous = 0;
  const details = [];
  for (let li = 0; li < labels.length; li++) {
    const current = labels[li];
    for (const obstacle of obstacles) {
      if (!intersects(current.box, obstacle.box)) continue;
      nodeHits++;
      details.push(`${current.e.id}:node:${obstacle.id}`);
    }
    for (const other2 of geometry.edges) {
      if (other2.id === current.e.id) continue;
      if (!edgeIntersectsBox(other2, current.box)) continue;
      edgeHits++;
      details.push(`${current.e.id}:edge:${other2.id}`);
    }
    for (let mi = li + 1; mi < labels.length; mi++) {
      const other2 = labels[mi];
      if (!intersects(current.box, other2.box)) continue;
      labelHits++;
      details.push(`${current.e.id}:label:${other2.e.id}`);
    }
    const own = ownDist(current.e, current.box);
    const other = otherDist(geometry, current.e, current.box);
    if (other < own) stolen++;
    if (other < own + AMBIG_GAP) ambiguous++;
  }
  return { nodeHits, edgeHits, labelHits, stolen, ambiguous, details };
}
function prefixLength(pts, seg) {
  let n = 0;
  for (let i = 0; i < seg; i++) {
    const a = pts[i], b = pts[i + 1];
    n += Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
  }
  return n;
}
function alongAnchors(p, q, pad, box, minOff) {
  const len = Math.abs(q - p);
  const dir = q >= p ? 1 : -1;
  const at = (off) => dir > 0 ? p + off : p - off - box;
  const out = [];
  for (let off = minOff; off <= 96 && off < len; off += 8) out.push(at(off));
  if (len >= 120) out.push(at(0.15 * len), at(0.3 * len));
  out.push((p + q) / 2 - box / 2);
  out.push(dir > 0 ? q - pad - box : q + pad);
  const seen = /* @__PURE__ */ new Set();
  return out.filter((v) => {
    const k = Math.round(v * 2);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
function labelCandidates(e, width, geometry, full = false) {
  const candidates = [];
  const source = geometry.nodes.find((n) => n.id === e.from);
  const restrictGatewayBranch = !e.isReturn && e.kind === "seq" && !e.onSpine && (source?.kind === "xor" || source?.kind === "and");
  let order = 0;
  const extra = e.kind === "msg" && /[a-z]/i.test(e.label ?? "") ? Math.ceil(width * 0.2) : 0;
  const hOffsets = [[6, 0], [2, 1], [20, 2], [34, 3]];
  const vOffsets = [[8, 0], [2, 1], [22, 2], [36, 3]];
  for (let i = 0; i + 1 < e.points.length; i++) {
    if (restrictGatewayBranch && !full && i > 3) break;
    const a = e.points[i];
    const b = e.points[i + 1];
    const spans = full ? [{ p: a, q: b }] : uniqueSubsegments(e, i, geometry.edges);
    const base = prefixLength(e.points, i);
    for (const { p, q } of spans) {
      const horizontal = Math.abs(p.y - q.y) < 0.01;
      if (horizontal) {
        const lo = Math.min(p.x, q.x);
        const hi = Math.max(p.x, q.x);
        const anchors = alongAnchors(p.x, q.x, 6, width, 6);
        for (const [offset, offsetRank] of hOffsets) {
          for (const x of anchors) {
            const overflow = Math.max(0, lo - x) + Math.max(0, x + width - hi);
            const along = base + Math.abs(x + width / 2 - a.x);
            candidates.push({ pos: { x, y: p.y - offset - LABEL_H }, segment: i, overflow, offsetRank, order: order++, along });
            candidates.push({ pos: { x, y: p.y + offset }, segment: i, overflow, offsetRank, order: order++, along });
          }
        }
      } else {
        const lo = Math.min(p.y, q.y);
        const hi = Math.max(p.y, q.y);
        const anchors = alongAnchors(p.y, q.y, 10, LABEL_H, 10);
        for (const [offset, offsetRank] of vOffsets) {
          for (const y of anchors) {
            const overflow = Math.max(0, lo - y) + Math.max(0, y + LABEL_H - hi);
            const along = base + Math.abs(y + LABEL_H / 2 - a.y);
            candidates.push({ pos: { x: p.x + offset, y }, segment: i, overflow, offsetRank, order: order++, along });
            candidates.push({ pos: { x: p.x - offset - width - extra, y }, segment: i, overflow, offsetRank, order: order++, along });
          }
        }
      }
    }
  }
  return candidates;
}
function externalHits(geometry, e, box, obstacles, placed) {
  const outside = box.x < 0 || box.y < 0 || box.x + box.w > geometry.width || box.y + box.h > geometry.height ? 1 : 0;
  const node = obstacles.reduce((n, obstacle) => n + Number(intersects(box, obstacle)), 0);
  const label = placed.reduce((n, other2) => n + Number(intersects(box, other2)), 0);
  let sequence = 0;
  let other = 0;
  for (const edge of geometry.edges) {
    if (edge.id === e.id || !edgeIntersectsBox(edge, box)) continue;
    if (edge.kind === "seq") sequence++;
    else other++;
  }
  return [outside, node, label, sequence, other];
}
function ambiguity(geometry, e, box) {
  return otherDist(geometry, e, box) < ownDist(e, box) + AMBIG_GAP ? 1 : 0;
}
function startDist(e, box) {
  const start = e.points[0];
  return Math.abs(box.x + box.w / 2 - start.x) + Math.abs(box.y + box.h / 2 - start.y);
}
function uniqueSubsegments(e, i, edges) {
  const a = e.points[i];
  const b = e.points[i + 1];
  const horizontal = Math.abs(a.y - b.y) < 0.01;
  const lo = horizontal ? Math.min(a.x, b.x) : Math.min(a.y, b.y);
  const hi = horizontal ? Math.max(a.x, b.x) : Math.max(a.y, b.y);
  if (hi - lo < 12) return [];
  const line2 = horizontal ? a.y : a.x;
  const cuts = [];
  for (const other of edges) {
    if (other.id === e.id) continue;
    for (let j = 0; j + 1 < other.points.length; j++) {
      const p = other.points[j];
      const q = other.points[j + 1];
      const otherH = Math.abs(p.y - q.y) < 0.01;
      if (otherH !== horizontal) continue;
      if (Math.abs((otherH ? p.y : p.x) - line2) > 0.5) continue;
      const oLo = otherH ? Math.min(p.x, q.x) : Math.min(p.y, q.y);
      const oHi = otherH ? Math.max(p.x, q.x) : Math.max(p.y, q.y);
      const cLo = Math.max(lo, oLo);
      const cHi = Math.min(hi, oHi);
      if (cHi - cLo > 4) cuts.push({ lo: cLo, hi: cHi });
    }
  }
  const forward = horizontal ? b.x >= a.x : b.y >= a.y;
  return subtractRanges(lo, hi, cuts).map((range) => {
    if (horizontal) {
      return forward ? { p: { x: range.lo, y: line2 }, q: { x: range.hi, y: line2 } } : { p: { x: range.hi, y: line2 }, q: { x: range.lo, y: line2 } };
    }
    return forward ? { p: { x: line2, y: range.lo }, q: { x: line2, y: range.hi } } : { p: { x: line2, y: range.hi }, q: { x: line2, y: range.lo } };
  });
}
function subtractRanges(lo, hi, cuts) {
  const sorted = cuts.map((c) => ({ lo: Math.max(lo, c.lo), hi: Math.min(hi, c.hi) })).filter((c) => c.hi > c.lo).sort((a, b) => a.lo - b.lo || a.hi - b.hi);
  const out = [];
  let cur = lo;
  for (const cut of sorted) {
    if (cut.lo > cur) out.push({ lo: cur, hi: cut.lo });
    cur = Math.max(cur, cut.hi);
  }
  if (cur < hi) out.push({ lo: cur, hi });
  return out.filter((range) => range.hi - range.lo >= 12);
}
function ownDist(e, box) {
  let own = Number.POSITIVE_INFINITY;
  for (let i = 0; i + 1 < e.points.length; i++) {
    own = Math.min(own, boxSegDist(box, e.points[i], e.points[i + 1]));
  }
  return own;
}
function otherDist(geometry, e, box) {
  let other = Number.POSITIVE_INFINITY;
  for (const o of geometry.edges) {
    if (o.id === e.id) continue;
    for (let i = 0; i + 1 < o.points.length; i++) {
      other = Math.min(other, boxSegDist(box, o.points[i], o.points[i + 1]));
      if (other === 0) return 0;
    }
  }
  return other;
}
function boxSegDist(box, a, b) {
  const sb = segmentBox(a, b);
  const dx = Math.max(sb.x - (box.x + box.w), box.x - (sb.x + sb.w), 0);
  const dy = Math.max(sb.y - (box.y + box.h), box.y - (sb.y + sb.h), 0);
  return Math.hypot(dx, dy);
}
function edgeIntersectsBox(edge, box, pad = EDGE_CLEARANCE) {
  for (let i = 0; i + 1 < edge.points.length; i++) {
    if (intersects(box, segmentBox(edge.points[i], edge.points[i + 1]), pad)) return true;
  }
  return false;
}
function segmentBox(a, b) {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}
function intersects(a, b, pad = 0) {
  return a.x < b.x + b.w + pad && a.x + a.w + pad > b.x && a.y < b.y + b.h + pad && a.y + a.h + pad > b.y;
}
function clearMessageCaptions(g) {
  const messages = g.edges.filter((e) => e.kind === "msg");
  if (!messages.length) return false;
  let changed = false;
  for (const n of g.nodes) {
    if (n.kind !== "mid" || n.attachedTo || n.labelShift) continue;
    const box = externalNodeLabel(n)?.box;
    if (!box || !messages.some((e) => edgeIntersectsBox(e, box, 8))) continue;
    const lane = g.lanes.find((l) => l.id === n.lane);
    const vertical = g.orientation === "vertical";
    const obstacles = g.nodes.filter((other) => other !== n).flatMap(nodeObstacles);
    for (const labelShift of [8, -8, 12, -12]) {
      const next = externalNodeLabel({ ...n, labelShift }).box;
      if (next.x < lane.x + (vertical ? 0 : g.headerW) + 4 || next.x + next.w > lane.x + lane.w - 4 || next.y < lane.y + (vertical ? g.headerW : 0) + 4 || next.y + next.h > lane.y + lane.h - 4 || obstacles.some((obstacle) => intersects(next, obstacle, 6))) continue;
      if (g.edges.some((e) => {
        const label = edgeLabelBox(e);
        return label && intersects(next, label, 6) || edgeIntersectsBox(e, next, e.kind === "msg" ? 10 : 4);
      })) continue;
      n.labelShift = labelShift;
      changed = true;
      break;
    }
  }
  return changed;
}
function compareScore(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

// src/lane-order.ts
function minimumOrder(weights) {
  const n = weights.length;
  const full = (1 << n) - 1;
  const cuts = new Float64Array(full + 1);
  const count = new Uint8Array(full + 1);
  const degree = weights.map((row) => row.reduce((a, b) => a + b, 0));
  for (let mask = 1; mask <= full; mask++) {
    const bit = mask & -mask, added = 31 - Math.clz32(bit);
    const smaller = mask ^ bit;
    count[mask] = count[smaller] + 1;
    let cut = cuts[smaller] + degree[added];
    for (let rest = smaller; rest; rest &= rest - 1) {
      cut -= 2 * weights[added][31 - Math.clz32(rest & -rest)];
    }
    cuts[mask] = cut;
  }
  const cost = new Float64Array(full + 1);
  const next = new Uint8Array(full);
  const scale = n * (n - 1) / 2 + 1;
  for (let mask = full - 1; mask >= 0; mask--) {
    let best = Infinity;
    for (let rest = full ^ mask; rest; rest &= rest - 1) {
      const bit = rest & -rest;
      const index = 31 - Math.clz32(bit);
      const inversions = count[mask >>> index + 1];
      const total = cost[mask | bit] + inversions;
      if (total < best) {
        best = total;
        next[mask] = index;
      }
    }
    cost[mask] = best + scale * cuts[mask];
  }
  const result = [];
  for (let mask = 0; mask !== full; mask |= 1 << next[mask]) result.push(next[mask]);
  return result;
}
function laneOrderCandidate(ir) {
  const lanes = ir.lanes.slice();
  const changes = [];
  const roles = new Map(ir.nodes.map((n) => [n.id, n.lane]));
  for (const pool of new Set(ir.lanes.map((l) => l.pool))) {
    const order = ir.lanes.filter((l) => l.pool === pool && !l.blackbox).map((l) => l.id);
    if (order.length < 3 || order.length > 16) continue;
    const index = new Map(order.map((id, i) => [id, i]));
    const weights = order.map(() => order.map(() => 0));
    const pairs = [];
    for (const edge of ir.edges) {
      if (edge.kind !== "seq") continue;
      const a = index.get(roles.get(edge.from));
      const b = index.get(roles.get(edge.to));
      if (a === void 0 || b === void 0 || a === b) continue;
      weights[a][b]++;
      weights[b][a]++;
      pairs.push([a, b]);
    }
    const initial = pairs.reduce((sum, [a, b]) => sum + Math.abs(a - b) - 1, 0);
    if (!initial) continue;
    const best = minimumOrder(weights);
    const reduced = pairs.reduce((sum, [a, b]) => sum + Math.abs(best.indexOf(a) - best.indexOf(b)) - 1, 0);
    if (reduced >= initial) continue;
    const positions = order.map((id) => ir.lanes.findIndex((lane) => lane.id === id));
    best.forEach((i, j) => {
      lanes[positions[j]] = ir.lanes[positions[i]];
    });
    changes.push(`${best.map((i) => order[i]).join(" / ")} (intervening lanes on handoffs: ${initial} -> ${reduced})`);
  }
  return changes.length ? { lanes, changes } : void 0;
}
function laneMetrics(g) {
  let length = 0, bends = 0;
  for (const edge of g.edges) {
    for (let i = 1; i < edge.points.length; i++) {
      const a = edge.points[i - 1], b = edge.points[i];
      length += Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
      if (i > 1 && edge.points[i - 2].x === a.x !== (a.x === b.x)) bends++;
    }
  }
  const labels = inspectEdgeLabels(g);
  return {
    crossings: rawHits(g.edges).length,
    bends,
    length: Math.round(length),
    nodeLabels: inspectNodeLabelRoutes(g).length,
    nodeHits: labels.nodeHits,
    edgeHits: labels.edgeHits,
    labelHits: labels.labelHits,
    stolen: labels.stolen,
    ambiguous: labels.ambiguous
  };
}

// src/handoffs.ts
function alignHandoffs(g, p, mode) {
  const rank = new Map(g.lanes.map((lane, i) => [lane.id, i]));
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const occupancy = Array(p.maxCol + 1).fill(0);
  for (const c of p.col.values()) occupancy[c]++;
  const aligned = /* @__PURE__ */ new Set();
  for (const e of g.edges) {
    if (e.kind !== "seq" || e.isReturn || mode !== "decisions" && e.label || e.condition || e.isConditional || e.isDefault) continue;
    const a = byId.get(e.from), b = byId.get(e.to);
    if (!a || !b) continue;
    const i = rank.get(a.lane), j = rank.get(b.lane);
    if (Math.abs(i - j) !== 1 || g.lanes[i].pool !== g.lanes[j].pool) continue;
    const left = p.col.get(a.id), right = p.col.get(b.id);
    if (right !== left + 1 || occupancy[left] !== 1 || occupancy[right] !== 1 || aligned.has(left) || aligned.has(right + 1)) continue;
    if (mode === "decisions") {
      if (a.kind !== "xor" || b.kind !== "xor" || !a.label || !b.label || g.edges.some((peer) => peer !== e && peer.to === b.id)) continue;
      const alternate = g.edges.filter((peer) => peer !== e && peer.from === a.id);
      const approval = g.edges.filter((peer) => peer.from === b.id);
      if (alternate.length !== 1 || approval.length !== 2 || alternate[0].kind !== "seq" || alternate[0].isReturn || !approval.some((peer) => peer.kind === "seq" && peer.isReturn) || !approval.some((peer) => peer.kind === "seq" && !peer.isReturn && peer.to === alternate[0].to)) continue;
    } else if (mode === "joins") {
      if (a.kind !== "xor" || b.kind !== "and" || a.label || b.label || g.edges.some((peer) => peer !== e && peer.from === a.id) || ![a, b].every((n) => g.edges.filter((peer) => peer.to === n.id && peer.kind === "seq" && !peer.isReturn).length >= 2)) continue;
    } else {
      if (a.kind !== "start" && a.kind !== "task" || b.kind !== "task" && b.kind !== "end" && b.kind !== "xor") continue;
      const incoming = g.edges.filter((peer) => peer.to === b.id && peer !== e);
      if (incoming.length) {
        const bypass = incoming[0], split = byId.get(bypass.from);
        if (incoming.length !== 1 || a.kind !== "task" || b.kind !== "xor" || b.label || bypass.kind !== "seq" || bypass.isReturn || split?.kind !== "xor" || split.lane !== b.lane || !g.edges.some((side) => side.from === split.id && side.to === a.id && side.kind === "seq" && !side.isReturn)) continue;
      }
      if (g.edges.some((peer) => peer !== e && (peer.from === a.id || peer.kind !== "seq" && (peer.to === a.id || peer.from === b.id)))) continue;
    }
    aligned.add(right);
  }
  return mergeColumns(p, aligned);
}
function compactEmptyColumns(p) {
  const used = new Set(p.col.values());
  const empty = /* @__PURE__ */ new Set();
  for (let i = 1; i < p.maxCol; i++) if (!used.has(i)) empty.add(i);
  return mergeColumns(p, empty);
}
function mergeColumns(p, aligned) {
  if (!aligned.size) return;
  let removed = 0;
  const remap = Array.from({ length: p.maxCol + 1 }, (_, i) => {
    if (aligned.has(i)) removed++;
    return i - removed;
  });
  const col = new Map([...p.col].map(([id, c]) => [id, remap[c]]));
  const reserved = new Map([...p.reserved].map(([lane, intervals]) => [
    lane,
    intervals.map((r) => ({ row: r.row, c0: remap[r.c0], c1: remap[r.c1] }))
  ]));
  return { ...p, col, reserved, maxCol: p.maxCol - removed };
}
function shorterRuns(before, after, requireFewerTurns = true) {
  let saved = 0;
  let fewerTurns = false;
  for (const [i, e] of after.edges.entries()) {
    const old = before.edges[i];
    if (e.points.length > old.points.length) return false;
    if (e.points.length < old.points.length) fewerTurns = true;
    saved += distance(old.points) - distance(e.points);
  }
  return (!requireFewerTurns || fewerTurns) && saved > 0;
}
function directReflow(before, after) {
  const detour = (p) => distance(p) - distance([p[0], p.at(-1)]);
  return after.edges.every((edge, i) => {
    const old = before.edges[i];
    return edge.points.length <= old.points.length && detour(edge.points) <= detour(old.points) + 0.01;
  });
}
function distance(points) {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    total += Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
  }
  return total;
}

// src/jis-placement.ts
function alignJisBranchEnds(g, p) {
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const rank = new Map(g.lanes.map((lane, i) => [lane.id, i]));
  const col = new Map(p.col);
  const reserved = new Map(p.reserved);
  let changed = false;
  for (const a of g.nodes) {
    if (a.kind !== "xor") continue;
    const outgoing = g.edges.filter((e) => e.from === a.id);
    if (outgoing.length !== 2 || outgoing.some((e) => e.kind !== "seq" || e.isReturn)) continue;
    const side = outgoing.find((e) => byId.get(e.to)?.lane !== a.lane);
    if (!side || !outgoing.some((e) => byId.get(e.to)?.lane === a.lane)) continue;
    const b = byId.get(side.to);
    if (b.kind !== "task" || Math.abs(rank.get(a.lane) - rank.get(b.lane)) !== 1) continue;
    const following = g.edges.find((e) => e.from === b.id && e.kind === "seq" && !e.isReturn);
    const end = following && byId.get(following.to);
    if (!end || end.kind !== "end" || b.lane !== end.lane || g.edges.some((e) => e !== side && e !== following && (e.from === b.id || e.to === b.id || e.from === end.id || e.to === end.id))) continue;
    const start = col.get(a.id), row = p.row.get(b.id);
    if (col.get(b.id) !== start + 1 || col.get(end.id) !== start + 2 || p.row.get(end.id) !== row) continue;
    const tracks = reserved.get(b.lane);
    const run = tracks.find((t) => t.row === row && t.c0 === start + 1 && t.c1 === start + 2);
    if (!run || tracks.some((t) => t.c0 <= start && t.c1 >= start)) continue;
    col.set(b.id, start);
    col.set(end.id, start + 1);
    reserved.set(b.lane, tracks.map((t) => t === run ? { row, c0: start, c1: start + 1 } : t));
    changed = true;
  }
  if (!changed) return;
  return { ...p, col, reserved, maxCol: Math.max(...col.values()) };
}

// src/jis-validation.ts
function checkJis(ir) {
  const issues = [];
  function unsupported(id, feature) {
    issues.push({
      level: "error",
      code: "E-540",
      message: `${id}: ${feature} has no supported JIS-style mapping. Use -bpmn.`
    });
  }
  for (const n of ir.nodes) {
    const type = n.subtype ? `${n.kind}(${n.subtype})` : n.kind;
    if (n.loop || n.compensation || n.adhoc || n.collection) {
      unsupported(n.id, `${type} with ${n.loop || (n.collection ? "collection" : n.adhoc ? "ad hoc" : "compensation")} marker`);
    } else if ((n.kind === "start" || n.kind === "end") && n.subtype === "message" && n.label.trim()) {
      issues.push({
        level: "warning",
        code: "W-541",
        message: `${n.id}: JIS terminal uses text only. Check that the label conveys the message event.`
      });
    } else if (n.kind === "boundary" || n.kind === "mid" || (n.kind === "start" || n.kind === "end") && n.subtype && n.subtype !== "none" || (n.kind === "and" || n.kind === "xor") && n.subtype || n.kind === "task" && (n.subtype === "transaction" || n.subtype === "eventSub") || n.kind === "doc" && n.subtype === "message") {
      unsupported(n.id, type);
    }
  }
  return issues;
}

// src/parse.ts
var ID = String.raw`[\p{L}\p{N}_][\p{L}\p{N}_]*`;
var NODE_KINDS = "task|xor|and|start|end|doc|mid|store|note|boundary|group|or|complex|catch|throw";
var RE_EDGE = new RegExp(
  `^(${ID})(?:\\[([^\\]]*)\\])?\\s*(<\\.\\.>|-\\.->|-\\.-|\\.\\.>|->\\/|->>|=>|~>|->)(\\?)?\\s*(${ID})(?:\\[([^\\]]*)\\])?\\s*(?::\\s*(.*))?$`,
  "u"
);
var RE_NODE = new RegExp(
  `^(?:(${NODE_KINDS})(?:\\(([^)]*)\\))?(\\?)?\\s+)?(${ID})\\s*(?:\\[(.*)\\])?(?:\\s+@(${ID}))?$`,
  "u"
);
function parse(source) {
  const diags = [];
  const pools = [];
  const lanes = [];
  const nodes = [];
  const edges = [];
  let flowId;
  let title;
  let orientation;
  let currentPool;
  let currentLane = null;
  let declIndex = 0;
  const laneByKey = /* @__PURE__ */ new Map();
  const laneById = /* @__PURE__ */ new Map();
  const nodeById = /* @__PURE__ */ new Map();
  const ensureLane = (declaredId, label, line2) => {
    const key2 = JSON.stringify([currentPool ?? null, declaredId]);
    const found = laneByKey.get(key2);
    if (found) return found;
    const id = laneById.has(declaredId) ? uniqueId(declaredId, laneById) : declaredId;
    const lane = { id, label, pool: currentPool, declIndex: declIndex++ };
    lanes.push(lane);
    laneByKey.set(key2, lane);
    laneById.set(id, lane);
    return lane;
  };
  const inlineLabels = /* @__PURE__ */ new Map();
  const rememberLabel = (id, label, line2) => {
    if (label === void 0) return;
    const previous = inlineLabels.get(id);
    if (previous && previous.label !== label) {
      diags.push({
        level: "warning",
        code: "W-104",
        line: line2,
        message: `Conflicting inline labels for ${id} on lines ${previous.line} and ${line2}. Declare the node once.`
      });
    }
    inlineLabels.set(id, { label, line: line2 });
  };
  const lines = source.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const text2 = stripComment(lines[i]).trim();
    if (text2 === "") continue;
    if (/^flow(?:\s|$)/u.test(text2)) {
      const t = text2.slice(4).trim();
      if (title !== void 0) {
        diags.push({ level: "warning", code: "W-001", message: "flow \u884C\u304C\u91CD\u8907\u3002\u5F8C\u306E\u884C\u3092\u7121\u8996", line: lineNo });
      } else {
        const parsed = parseScopedName(t);
        flowId = parsed.hasExplicitLabel ? parsed.id : void 0;
        title = parsed.label || void 0;
      }
      continue;
    }
    if (/^orientation(?:\s|$)/u.test(text2)) {
      const v = text2.slice("orientation".length).trim();
      if (v === "vertical" || v === "horizontal") {
        if (orientation !== void 0) {
          diags.push({ level: "warning", code: "W-014", message: "orientation \u884C\u304C\u91CD\u8907\u3002\u5F8C\u306E\u884C\u3092\u7121\u8996", line: lineNo });
        } else {
          orientation = v;
        }
        continue;
      }
      const nm0 = RE_NODE.exec(text2);
      const parsesAsEdgeOrNode = RE_EDGE.test(text2) || nm0 !== null && (nm0[1] !== void 0 || nm0[5] !== void 0);
      if (!parsesAsEdgeOrNode) {
        diags.push({
          level: "warning",
          code: "W-013",
          line: lineNo,
          message: `orientation \u306E\u5024\u300C${v}\u300D\u306F vertical / horizontal \u306E\u3069\u3061\u3089\u3067\u3082\u306A\u3044\u3002\u7121\u8996`
        });
        continue;
      }
    }
    if (text2.startsWith("pool ")) {
      const rest = text2.slice(5).trim();
      const { id, label } = parseScopedName(rest);
      if (id === "") {
        diags.push({ level: "error", code: "E-009", message: "pool \u306B\u30E9\u30D9\u30EB\u304C\u306A\u3044", line: lineNo });
        continue;
      }
      const previous = pools.find((pl) => pl.id === id);
      if (!previous) {
        pools.push({ id, label, declIndex: declIndex++ });
      } else if (rest !== id && previous.label !== label) {
        diags.push({
          level: "warning",
          code: "W-106",
          line: lineNo,
          message: `Pool ${id} already names [${previous.label}]. Use a separate ID for [${label}].`
        });
      } else {
        diags.push({ level: "warning", code: "W-010", message: `pool ${id} \u304C\u518D\u5BA3\u8A00\u3002\u7D9A\u304D\u3068\u3057\u3066\u6271\u3046`, line: lineNo });
      }
      currentPool = id;
      currentLane = null;
      continue;
    }
    if (text2.startsWith("lane ")) {
      const rest = text2.slice(5).trim();
      const { id, label } = parseScopedName(rest);
      if (label === "") {
        diags.push({ level: "error", code: "E-002", message: "lane \u306B\u30E9\u30D9\u30EB\u304C\u306A\u3044", line: lineNo });
        continue;
      }
      const key2 = JSON.stringify([currentPool ?? null, id]);
      const previous = laneByKey.get(key2);
      if (previous && rest !== id && previous.label !== label) {
        diags.push({
          level: "warning",
          code: "W-106",
          line: lineNo,
          message: `Lane ${id} already names [${previous.label}]. Use a separate ID for [${label}].`
        });
      } else if (previous) {
        diags.push({ level: "warning", code: "W-003", message: `lane ${label} \u304C\u91CD\u8907\u5BA3\u8A00\u3002\u540C\u4E00\u30EC\u30FC\u30F3\u306B\u5408\u6D41`, line: lineNo });
      }
      currentLane = ensureLane(id, label, lineNo).id;
      continue;
    }
    const em = RE_EDGE.exec(text2);
    if (em) {
      const [, from, fromLabel, arrow, prov, to, toLabel, label] = em;
      if (from === to) {
        diags.push({ level: "warning", code: "W-004", message: `\u81EA\u5DF1\u30EB\u30FC\u30D7 ${from} -> ${from} \u306F v1 \u975E\u5BFE\u5FDC\u3002\u7121\u8996`, line: lineNo });
        continue;
      }
      rememberLabel(from, fromLabel, lineNo);
      rememberLabel(to, toLabel, lineNo);
      const { kind, mainHint, isDefault, returnHint, assocKind } = classifyArrow(arrow);
      edges.push({
        id: `e${edges.length}_${from}_${to}`,
        kind,
        from,
        to,
        label: label?.trim() || void 0,
        mainHint,
        isDefault,
        returnHint,
        assocKind,
        declIndex: declIndex++,
        provisional: prov === "?",
        synthetic: false
      });
      continue;
    }
    const nm = RE_NODE.exec(text2);
    if (nm && (nm[1] !== void 0 || nm[5] !== void 0)) {
      const kindRaw = nm[1] ?? "task";
      const params = nm[2];
      const interp = interpretNode(kindRaw, params);
      const provisional = nm[3] === "?";
      let id = nm[4];
      const attachedTo = nm[6];
      const kind = interp.kind;
      const label = nm[5] ?? (kind === "start" || kind === "end" || kind === "boundary" ? "" : id);
      if (nodeById.has(id)) {
        const renamed = uniqueId(id, nodeById);
        diags.push({
          level: "error",
          code: "E-005",
          line: lineNo,
          message: `\u30CE\u30FC\u30C9 ID ${id} \u304C\u91CD\u8907\u3002lax \u3067\u306F ${renamed} \u306B\u8AAD\u307F\u66FF\u3048`
        });
        id = renamed;
      }
      let lane = currentLane;
      if (lane === null) {
        diags.push({
          level: "error",
          code: "E-006",
          line: lineNo,
          message: `\u30CE\u30FC\u30C9 ${id} \u304C lane \u306E\u5916\u3067\u5BA3\u8A00\u3002lax \u3067\u306F\u30EC\u30FC\u30F3\u300C\uFF1F\u300D\u306B\u53CE\u5BB9`
        });
        lane = ensureLane("\uFF1F", "\uFF1F", lineNo).id;
        currentLane = null;
      }
      const node = { id, kind, label, lane, declIndex: declIndex++, provisional, synthetic: false };
      applyInterpretation(node, interp);
      if (attachedTo) {
        if (kind === "boundary") node.attachedTo = attachedTo;
        else {
          diags.push({
            level: "warning",
            code: "W-314",
            line: lineNo,
            message: `${id}: @\u5BFE\u8C61 \u306F\u5883\u754C\u30A4\u30D9\u30F3\u30C8\u5C02\u7528\u3002\u7121\u8996`
          });
        }
      }
      diags.push(...diagnoseInterpretation(interp, kindRaw, id, lineNo));
      nodes.push(node);
      nodeById.set(id, node);
      continue;
    }
    diags.push({ level: "warning", code: "W-007", message: "Unrecognized statement. Write one declaration or one edge per line.", line: lineNo });
  }
  const poolIds = new Set(pools.map((pl) => pl.id));
  for (const e of edges) {
    for (const ref of [e.from, e.to]) {
      if (!nodeById.has(ref) && poolIds.has(ref)) {
        if (ref === e.from) e.fromPool = ref;
        else e.toPool = ref;
        if (e.kind !== "msg") {
          diags.push({
            level: "error",
            code: "E-206",
            message: `\u30D7\u30FC\u30EB ${ref} \u306B\u7E4B\u3052\u3089\u308C\u308B\u306E\u306F\u30E1\u30C3\u30BB\u30FC\u30B8 ~> \u3060\u3051\u3002lax \u3067\u306F\u8AAD\u307F\u66FF\u3048`
          });
          e.kind = "msg";
          e.mainHint = false;
          e.returnHint = false;
          e.isDefault = false;
          e.isConditional = false;
        }
        continue;
      }
      if (!nodeById.has(ref)) {
        const other = ref === e.from ? e.to : e.from;
        const anchor2 = nodeById.get(other);
        const lane = anchor2?.lane ?? lanes[0]?.id ?? ensureLane("\uFF1F", "\uFF1F", 0).id;
        const kind = e.kind === "assoc" ? "doc" : "task";
        const inline = inlineLabels.get(ref);
        diags.push({
          level: "warning",
          code: inline ? "W-103" : "W-102",
          message: inline ? `\u8FBA\u5185\u5BA3\u8A00 ${ref}[${inline.label}] \u3092 ${kind} \u3068\u3057\u3066\u30EC\u30FC\u30F3 ${lane} \u306B\u5B9F\u4F53\u5316\uFF08\u30EC\u30FC\u30F3\u63A8\u5B9A\u30FB\u8981\u78BA\u8A8D\uFF09` : `\u672A\u5BA3\u8A00\u30CE\u30FC\u30C9 ${ref} \u3092 ${kind} \u3068\u3057\u3066\u30EC\u30FC\u30F3 ${lane} \u306B\u81EA\u52D5\u5B9F\u4F53\u5316\uFF08\u8981\u78BA\u8A8D\uFF09`,
          line: inline?.line
        });
        const node = {
          id: ref,
          kind,
          label: inline?.label ?? ref,
          lane,
          declIndex: declIndex++,
          provisional: true,
          synthetic: false
        };
        nodes.push(node);
        nodeById.set(ref, node);
      }
    }
  }
  for (const [ref, inline] of inlineLabels) {
    const n = nodeById.get(ref);
    if (n && n.label !== inline.label) {
      diags.push({
        level: "warning",
        code: "W-104",
        line: inline.line,
        message: `\u8FBA\u5185\u30E9\u30D9\u30EB ${ref}[${inline.label}] \u306F\u5BA3\u8A00 [${n.label}] \u3068\u4E0D\u4E00\u81F4\u3002\u5BA3\u8A00\u3092\u512A\u5148`
      });
    }
  }
  for (const e of edges) {
    if (e.kind !== "seq") continue;
    const fk = nodeById.get(e.from)?.kind;
    const tk = nodeById.get(e.to)?.kind;
    const touchesDoc = fk !== void 0 && isDocLike(fk) || tk !== void 0 && isDocLike(tk);
    if (touchesDoc) {
      diags.push({
        level: "error",
        code: "E-203",
        message: `\u30B7\u30FC\u30B1\u30F3\u30B9 ${e.from} -> ${e.to} \u304C doc \u306B\u63A5\u7D9A\u3002lax \u3067\u306F\u30C7\u30FC\u30BF\u95A2\u9023 -.-> \u306B\u8AAD\u307F\u66FF\u3048`
      });
      e.kind = "assoc";
      e.mainHint = false;
      e.returnHint = false;
      e.isDefault = false;
      e.isConditional = false;
      e.assocKind = e.assocKind ?? "data";
    }
  }
  {
    const poolOf = (nid) => {
      if (poolIds.has(nid)) return nid;
      const n = nodeById.get(nid);
      return n ? laneById.get(n.lane)?.pool : void 0;
    };
    for (const e of edges) {
      if (e.fromPool || e.toPool) continue;
      if (e.kind === "seq" && poolOf(e.from) !== poolOf(e.to)) {
        diags.push({
          level: "error",
          code: "E-204",
          message: `\u30B7\u30FC\u30B1\u30F3\u30B9 ${e.from} -> ${e.to} \u304C\u30D7\u30FC\u30EB\u3092\u8D8A\u3048\u3066\u3044\u308B\u3002lax \u3067\u306F\u30E1\u30C3\u30BB\u30FC\u30B8 ~> \u306B\u8AAD\u307F\u66FF\u3048`
        });
        e.kind = "msg";
        e.mainHint = false;
        e.returnHint = false;
        e.isDefault = false;
        e.isConditional = false;
      } else if (e.kind === "msg" && poolOf(e.from) === poolOf(e.to)) {
        diags.push({
          level: "error",
          code: "E-205",
          message: `\u30E1\u30C3\u30BB\u30FC\u30B8 ${e.from} ~> ${e.to} \u304C\u540C\u4E00\u30D7\u30FC\u30EB\u5185\u3002lax \u3067\u306F\u30B7\u30FC\u30B1\u30F3\u30B9 -> \u306B\u8AAD\u307F\u66FF\u3048`
        });
        e.kind = "seq";
      }
    }
    for (const e of edges) {
      if (e.kind !== "msg") continue;
      const fromNode = e.fromPool ? void 0 : nodeById.get(e.from);
      const toNode = e.toPool ? void 0 : nodeById.get(e.to);
      const invalidFrom = fromNode !== void 0 && (isGatewayKind(fromNode.kind) || isDocLike(fromNode.kind) || isEventKind(fromNode.kind) && !isMessageEventEndpoint(fromNode, "send"));
      const invalidTo = toNode !== void 0 && (isGatewayKind(toNode.kind) || isDocLike(toNode.kind) || isEventKind(toNode.kind) && !isMessageEventEndpoint(toNode, "receive"));
      if (!invalidFrom && !invalidTo) continue;
      const endpoints = [invalidFrom ? e.from : void 0, invalidTo ? e.to : void 0].filter((id) => id !== void 0).join(", ");
      diags.push({
        level: "warning",
        code: "W-207",
        message: `\u30E1\u30C3\u30BB\u30FC\u30B8 ${e.from} ~> ${e.to} \u306E\u7AEF\u70B9 ${endpoints} \u306F\u9001\u53D7\u4FE1\u4E3B\u4F53\u3067\u306A\u3044\u3002task \u307E\u305F\u306F message event \u3067\u9001\u53D7\u4FE1\u3092\u8868\u3059`
      });
    }
    if (pools.length > 0) {
      const poolOrder = /* @__PURE__ */ new Map();
      for (const l of lanes) {
        if (!poolOrder.has(l.pool)) poolOrder.set(l.pool, poolOrder.size);
      }
      lanes.sort((a, b) => poolOrder.get(a.pool) - poolOrder.get(b.pool) || a.declIndex - b.declIndex);
    }
  }
  for (const pl of pools) {
    if (!lanes.some((l) => l.pool === pl.id)) {
      const id = laneById.has(pl.id) ? uniqueId(pl.id, laneById) : pl.id;
      const lane = { id, label: pl.label, pool: pl.id, blackbox: true, declIndex: pl.declIndex };
      lanes.push(lane);
      laneById.set(id, lane);
    }
  }
  if (pools.length > 0) {
    const poolOrder2 = /* @__PURE__ */ new Map();
    for (const l of lanes.slice().sort((a, b) => a.declIndex - b.declIndex)) {
      if (!poolOrder2.has(l.pool)) poolOrder2.set(l.pool, poolOrder2.size);
    }
    lanes.sort((a, b) => poolOrder2.get(a.pool) - poolOrder2.get(b.pool) || a.declIndex - b.declIndex);
  }
  if (lanes.length === 0) {
    diags.push({ level: "error", code: "E-008", message: "\u30EC\u30FC\u30F3\u304C\u4E00\u3064\u3082\u306A\u3044\u3002lax \u3067\u306F\u30EC\u30FC\u30F3\u300C\uFF1F\u300D\u3092\u88DC\u3046" });
    ensureLane("\uFF1F", "\uFF1F", 0);
  }
  for (const e of edges) {
    if (!e.label) continue;
    const condition = /^\[if\s+("(?:[^"\\]|\\.)*"|[^\]]+)\]\s*(.*)$/u.exec(e.label);
    if (/^\[if(?:\s|\]|$)/u.test(e.label) && (!condition || e.kind !== "seq")) {
      diags.push({
        level: "warning",
        code: "W-317",
        message: `${e.from} -> ${e.to}: use [if expression] on a sequence flow only.`
      });
      continue;
    }
    if (condition && e.kind === "seq") {
      e.condition = condition[1].trim();
      if (e.condition.startsWith('"')) {
        try {
          e.condition = JSON.parse(e.condition);
        } catch {
          diags.push({ level: "error", code: "E-209", message: `${e.id}: \u6761\u4EF6\u306E\u5F15\u7528\u6587\u5B57\u5217\u304C\u4E0D\u6B63` });
        }
      }
      if (!e.condition.trim()) diags.push({
        level: "warning",
        code: "W-317",
        message: `${e.from} -> ${e.to}: the condition is empty.`
      });
      e.label = condition[2].trim() || e.condition;
      e.isConditional = !isGatewayKind(nodeById.get(e.from).kind);
      continue;
    }
    const src = nodeById.get(e.from);
    if (e.kind === "seq" && src && !isGatewayKind(src.kind)) {
      diags.push({ level: "info", code: "N-208", message: `${e.from} -> ${e.to}: \u30E9\u30D9\u30EB\u306F\u8868\u793A\u540D\u3068\u3057\u3066\u6271\u3046\u3002\u6210\u7ACB\u6761\u4EF6\u306A\u3089 : [if \u6761\u4EF6] \u8868\u793A\u540D \u3092\u660E\u793A\u3059\u308B` });
    }
  }
  const ir = { id: flowId, title, orientation, pools, lanes, nodes, edges };
  diags.push(...validateIr(ir));
  return { ir, diagnostics: diags };
}
function parseScopedName(text2) {
  const match = /^([^\s\[\]]+)\[(.*)\]$/u.exec(text2);
  return match ? { id: match[1], label: match[2], hasExplicitLabel: true } : { id: text2, label: text2, hasExplicitLabel: false };
}
function isMessageEventEndpoint(node, direction2) {
  const messageTrigger = node.subtype === "message" || node.subtype === "multiple" || node.subtype === "parallelMultiple";
  if (!messageTrigger) return false;
  if (direction2 === "receive") {
    return node.kind === "start" || node.kind === "boundary" || node.kind === "mid" && node.eventThrow !== true;
  }
  return node.kind === "end" || node.kind === "mid" && node.eventThrow === true;
}
function classifyArrow(arrow) {
  switch (arrow) {
    case "-.->":
      return { kind: "assoc", mainHint: false, assocKind: "data" };
    case "-.-":
      return { kind: "assoc", mainHint: false, assocKind: "undirected" };
    case "..>":
      return { kind: "assoc", mainHint: false, assocKind: "directed" };
    case "<..>":
      return { kind: "assoc", mainHint: false, assocKind: "both" };
    case "->/":
      return { kind: "seq", mainHint: false, isDefault: true };
    case "->>":
      return { kind: "seq", mainHint: false, returnHint: true };
    case "=>":
      return { kind: "seq", mainHint: true };
    case "~>":
      return { kind: "msg", mainHint: false };
    default:
      return { kind: "seq", mainHint: false };
  }
}
function uniqueId(base, taken) {
  let n = 2;
  while (taken.has(`${base}_${n}`)) n++;
  return `${base}_${n}`;
}
function stripComment(line2) {
  let bracketDepth = 0;
  for (let i = 0; i < line2.length; i++) {
    const ch = line2[i];
    if (ch === "[") bracketDepth++;
    else if (ch === "]" && bracketDepth > 0) bracketDepth--;
    else if (ch === "#" && bracketDepth === 0) {
      if (i === 0 || !line2.slice(0, i).trim()) return line2.slice(0, i);
      if (line2[i - 1] === "\\") {
        line2 = line2.slice(0, i - 1) + line2.slice(i);
        i--;
      } else if (!new RegExp("\\p{N}", "u").test(line2[i + 1] ?? "") || !line2.slice(0, i).includes(":")) {
        return line2.slice(0, i);
      }
    }
  }
  return line2;
}

// src/normalize.ts
function normalize(ir, strict2 = false) {
  const report = [];
  let seq = 0;
  const nodes = ir.nodes.map((n) => ({ ...n, onSpine: false }));
  let edges = ir.edges.map((e) => ({ ...e, isReturn: false, onSpine: false }));
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const allocateNodeId = (base) => {
    if (!nodeById.has(base)) return base;
    let n = 2;
    while (nodeById.has(`${base}_${n}`)) n++;
    return `${base}_${n}`;
  };
  const declOf = (id) => nodeById.get(id).declIndex;
  let nextDecl = Math.max(0, ...nodes.map((n) => n.declIndex + 1), ...edges.map((e) => e.declIndex + 1));
  repeatDistantDocuments(nodes, edges, ir, nodeById, allocateNodeId, () => nextDecl++, report);
  electReturns(nodes, edges, report, strict2);
  for (const n of [...nodes]) {
    if (isGatewayKind(n.kind) || isDocLike(n.kind) || isAttachedBoundary(n)) continue;
    const outs = edges.filter((e) => e.from === n.id && e.kind === "seq");
    if (outs.length <= 1) continue;
    const msg = `${n.id} \u306B\u8907\u6570\u51FA\u8FBA\u3002\u5206\u5C90\u7A2E\u5225\u304C\u672A\u6307\u5B9A\uFF08C-13\uFF09`;
    if (strict2) {
      report.push({ level: "error", code: "E-130", message: `${msg}\u3002xor / and \u3092\u660E\u793A\u305B\u3088` });
      continue;
    }
    const gwId = allocateNodeId(`x_s_${n.id}`);
    const gw = {
      id: gwId,
      kind: "xor",
      label: "",
      lane: n.lane,
      declIndex: nextDecl++,
      provisional: true,
      synthetic: true,
      onSpine: false
    };
    nodes.push(gw);
    nodeById.set(gw.id, gw);
    for (const e of outs) e.from = gw.id;
    edges.push({
      id: `e_syn_${gw.id}`,
      kind: "seq",
      from: n.id,
      to: gw.id,
      mainHint: false,
      declIndex: nextDecl++,
      provisional: true,
      synthetic: true,
      isReturn: false,
      onSpine: false
    });
    report.push({ level: "warning", code: "N-130", message: `${msg}\u3002XOR split ${gw.id} \u3092\u4EEE\u633F\u5165\uFF08\u51FA\u6240\u5370\u3064\u304D\u30FB\u8981\u78BA\u8A8D\uFF09` });
  }
  for (const n of [...nodes]) {
    if (isGatewayKind(n.kind) || isDocLike(n.kind) || isAttachedBoundary(n)) continue;
    const ins = edges.filter((e) => e.to === n.id && e.kind === "seq");
    if (ins.length <= 1) continue;
    const gwId = allocateNodeId(`x_j_${n.id}`);
    const gw = {
      id: gwId,
      kind: "xor",
      label: "",
      lane: n.lane,
      declIndex: nextDecl++,
      provisional: false,
      synthetic: true,
      onSpine: false
    };
    nodes.push(gw);
    nodeById.set(gw.id, gw);
    for (const e of ins) e.to = gw.id;
    edges.push({
      id: `e_syn_${gw.id}`,
      kind: "seq",
      from: gw.id,
      to: n.id,
      mainHint: false,
      declIndex: nextDecl++,
      provisional: false,
      synthetic: true,
      isReturn: false,
      onSpine: false
    });
    report.push({ level: "info", code: "N-210", message: `${n.id} \u306E\u6697\u9ED9\u5408\u6D41\u3092 XOR join ${gw.id} \u306B\u6607\u683C\uFF08\u610F\u5473\u4FDD\u5B58\uFF09` });
  }
  for (const n of [...nodes]) {
    if (n.kind !== "xor" && n.kind !== "and") continue;
    const ins = edges.filter((e) => e.to === n.id && e.kind === "seq");
    const outs = edges.filter((e) => e.from === n.id && e.kind === "seq");
    if (ins.length <= 1 || outs.length <= 1) continue;
    const joinId = allocateNodeId(`x_j_${n.id}`);
    const join3 = {
      // event-based gateway は分岐専用なので、合流側は通常 XOR merge とする。
      id: joinId,
      kind: n.kind,
      subtype: n.subtype === "event" ? void 0 : n.subtype,
      label: "",
      lane: n.lane,
      declIndex: nextDecl++,
      provisional: false,
      synthetic: true,
      onSpine: false
    };
    nodes.push(join3);
    nodeById.set(join3.id, join3);
    for (const e of ins) e.to = join3.id;
    edges.push({
      id: `e_syn_${join3.id}`,
      kind: "seq",
      from: join3.id,
      to: n.id,
      mainHint: false,
      declIndex: nextDecl++,
      provisional: false,
      synthetic: true,
      isReturn: false,
      onSpine: false
    });
    report.push({ level: "info", code: "N-211", message: `\u5408\u6D41\u30FB\u5206\u5C90\u517C\u52D9 ${n.id} \u3092 ${join3.id} + ${n.id} \u306B\u5206\u96E2` });
  }
  const pools = buildPoolIndex(ir);
  const processPools = [];
  for (const n of nodes) {
    if (isDocLike(n.kind)) continue;
    const pool = pools.poolOfLane(n.lane);
    if (!processPools.includes(pool)) processPools.push(pool);
  }
  const inPool = (n, pool) => pools.poolOfLane(n.lane) === pool;
  for (const pool of processPools) {
    const processNodes = nodes.filter((n) => !isDocLike(n.kind) && !isAttachedBoundary(n) && inPool(n, pool));
    const hasExplicitStart = processNodes.some((n) => n.kind === "start" && !n.synthetic);
    const hasExplicitEnd = processNodes.some((n) => n.kind === "end" && !n.synthetic);
    const isOutOfBandHandler = (n) => n.kind === "task" && n.subtype === "eventSub" || n.compensation === true || n.kind === "mid" && n.subtype === "link";
    if (hasExplicitStart) {
      const extraSources = processNodes.filter(
        (n) => n.kind !== "start" && !isOutOfBandHandler(n) && !edges.some((e) => e.to === n.id && e.kind === "seq")
      );
      for (const source of extraSources) {
        report.push({
          level: strict2 ? "error" : "warning",
          code: strict2 ? "E-223" : "W-223",
          message: `${source.id} \u306F\u660E\u793A\u3057\u305F\u958B\u59CB\u30A4\u30D9\u30F3\u30C8\u3068\u306F\u5225\u306E\u3001\u30B7\u30FC\u30B1\u30F3\u30B9\u5165\u8FBA\u3092\u6301\u305F\u306A\u3044\u5165\u53E3\u3002\u958B\u59CB\u6761\u4EF6\u307E\u305F\u306F\u524D\u6BB5\u306E\u30B7\u30FC\u30B1\u30F3\u30B9\u3092\u660E\u793A\u305B\u3088`
        });
      }
    }
    if (!hasExplicitStart) {
      const sources = processNodes.filter(
        (n) => !edges.some((e) => e.to === n.id && e.kind === "seq")
      );
      for (const s of sources) {
        if (edges.some((e) => e.to === s.id && e.kind === "msg")) {
          report.push({
            level: "warning",
            code: "W-234",
            message: `${s.id} \u306F\u5916\u90E8\u30E1\u30C3\u30BB\u30FC\u30B8\u3060\u3051\u3092\u5165\u53E3\u306B\u3059\u308B\u305F\u3081\u7121\u5370 start \u3092\u88DC\u5B8C\u3059\u308B\u3002\u958B\u59CB\u53D7\u4FE1\u306A\u3089 start(message)\u3001\u9014\u4E2D\u306E\u5FDC\u7B54\u5F85\u3061\u306A\u3089 catch(message) \u307E\u305F\u306F task(receive) \u3092\u660E\u793A\u3059\u308B`
          });
        }
        const stId = allocateNodeId(`s_a_${s.id}`);
        const st = {
          id: stId,
          kind: "start",
          label: "",
          lane: s.lane,
          declIndex: -1,
          provisional: false,
          synthetic: true,
          onSpine: false
        };
        nodes.push(st);
        nodeById.set(st.id, st);
        edges.push({
          id: `e_syn_${st.id}`,
          kind: "seq",
          from: st.id,
          to: s.id,
          mainHint: false,
          declIndex: nextDecl++,
          provisional: false,
          synthetic: true,
          isReturn: false,
          onSpine: false
        });
        report.push({ level: "warning", code: "W-220", message: `\u958B\u59CB\u30A4\u30D9\u30F3\u30C8 ${st.id} \u3092 ${s.id} \u306E\u524D\u306B\u88DC\u5B8C\u3002\u958B\u59CB\u6761\u4EF6\u3092\u78BA\u8A8D\u3059\u308B` });
      }
    }
    const updatedProcessNodes = nodes.filter((n) => !isDocLike(n.kind) && !isAttachedBoundary(n) && inPool(n, pool));
    if (hasExplicitEnd) {
      const extraSinks = updatedProcessNodes.filter(
        (n) => n.kind !== "end" && !isOutOfBandHandler(n) && !edges.some((e) => e.from === n.id && e.kind === "seq")
      );
      for (const sink of extraSinks) {
        report.push({
          level: strict2 ? "error" : "warning",
          code: strict2 ? "E-224" : "W-224",
          message: `${sink.id} \u306F\u660E\u793A\u3057\u305F\u7D42\u4E86\u30A4\u30D9\u30F3\u30C8\u3068\u306F\u5225\u306E\u3001\u30B7\u30FC\u30B1\u30F3\u30B9\u51FA\u8FBA\u3092\u6301\u305F\u306A\u3044\u51FA\u53E3\u3002\u7D42\u4E86\u7D50\u679C\u307E\u305F\u306F\u5F8C\u6BB5\u306E\u30B7\u30FC\u30B1\u30F3\u30B9\u3092\u660E\u793A\u305B\u3088`
        });
      }
    }
    if (!hasExplicitEnd) {
      const sinks = updatedProcessNodes.filter(
        (n) => n.kind !== "start" && !edges.some((e) => e.from === n.id && e.kind === "seq")
      );
      for (const t of sinks) {
        const enId = allocateNodeId(`e_a_${t.id}`);
        const en = {
          id: enId,
          kind: "end",
          label: "",
          lane: t.lane,
          declIndex: nextDecl++,
          provisional: false,
          synthetic: true,
          onSpine: false
        };
        nodes.push(en);
        nodeById.set(en.id, en);
        edges.push({
          id: `e_syn_${en.id}`,
          kind: "seq",
          from: t.id,
          to: en.id,
          mainHint: false,
          declIndex: nextDecl++,
          provisional: false,
          synthetic: true,
          isReturn: false,
          onSpine: false
        });
        report.push({ level: "warning", code: "W-221", message: `\u7D42\u4E86\u30A4\u30D9\u30F3\u30C8 ${en.id} \u3092 ${t.id} \u306E\u5F8C\u306B\u88DC\u5B8C\u3002\u7D42\u4E86\u7D50\u679C\u3092\u78BA\u8A8D\u3059\u308B` });
      }
    }
    const members = nodes.filter((n) => !isDocLike(n.kind) && inPool(n, pool));
    const ids = new Set(members.map((n) => n.id));
    const links = edges.filter((e) => e.kind === "seq" && ids.has(e.from) && ids.has(e.to)).map((e) => [e.from, e.to]);
    for (const n of members) if (isAttachedBoundary(n) && ids.has(n.attachedTo)) links.push([n.attachedTo, n.id]);
    const reachable = (reverse) => {
      const adjacency = /* @__PURE__ */ new Map();
      for (const [a, b] of links) {
        const from = reverse ? b : a;
        const to = reverse ? a : b;
        const next = adjacency.get(from) ?? [];
        next.push(to);
        adjacency.set(from, next);
      }
      const seen = new Set(members.filter((n) => n.kind === (reverse ? "end" : "start") || isOutOfBandHandler(n)).map((n) => n.id));
      for (const id of seen) for (const next of adjacency.get(id) ?? []) seen.add(next);
      return seen;
    };
    const fromStart = reachable(false);
    const toEnd = reachable(true);
    const cancelled = /* @__PURE__ */ new Set();
    const successors = (id) => links.filter(([a]) => a === id).map(([, b]) => b);
    const terminates = (id, seen = /* @__PURE__ */ new Set()) => {
      if (seen.has(id) || links.filter(([, b]) => b === id).length > 1) return false;
      seen.add(id);
      const n = nodeById.get(id);
      if (n?.kind === "end") return n.subtype === "terminate";
      const next = successors(id);
      return next.length === 1 && terminates(next[0], seen);
    };
    for (const fork of members.filter((n) => n.kind === "and" && !n.subtype && fromStart.has(n.id))) {
      const branches = successors(fork.id);
      if (branches.length < 2 || !branches.some((id) => terminates(id))) continue;
      const seen = new Set(branches);
      for (const id of seen) {
        cancelled.add(id);
        for (const next of successors(id)) if (next !== fork.id) seen.add(next);
      }
    }
    for (const n of members) {
      if (n.synthetic || isOutOfBandHandler(n)) continue;
      const code = !fromStart.has(n.id) ? "226" : !toEnd.has(n.id) && !cancelled.has(n.id) ? "227" : void 0;
      if (code) report.push({
        level: strict2 ? "error" : "warning",
        code: `${strict2 ? "E" : "W"}-${code}`,
        message: code === "226" ? `${n.id} \u306F\u958B\u59CB\u30FB\u72EC\u7ACB\u30CF\u30F3\u30C9\u30E9\u304B\u3089\u5230\u9054\u3067\u304D\u306A\u3044\u3002\u5FAA\u74B0\u3092\u542B\u3080\u5B64\u7ACB\u90E8\u5206\u306E\u5165\u53E3\u3092\u78BA\u8A8D\u3059\u308B` : `${n.id} \u304B\u3089\u7D42\u4E86\u30FB\u72EC\u7ACB\u30CF\u30F3\u30C9\u30E9\u3078\u5230\u9054\u3067\u304D\u306A\u3044\u3002\u7D42\u4E86\u7D50\u679C\u307E\u305F\u306F\u7D99\u7D9A\u5148\u3092\u78BA\u8A8D\u3059\u308B`
      });
    }
  }
  const starts = nodes.filter((n) => n.kind === "start").sort((a, b) => a.declIndex - b.declIndex);
  const reachesEnd = nodesReachingEnd(nodes, edges);
  const firstByPool = /* @__PURE__ */ new Map();
  for (const start of starts) {
    const pool = pools.poolOfLane(start.lane) ?? "";
    if (!firstByPool.has(pool)) firstByPool.set(pool, start);
  }
  for (const [pool, first] of firstByPool) {
    let cur = first;
    const visited = /* @__PURE__ */ new Set();
    const path = [];
    const choices = [];
    while (!visited.has(cur.id)) {
      visited.add(cur.id);
      path.push(cur.id);
      cur.onSpine = true;
      const outs = edges.filter((e) => e.from === cur.id && !e.isReturn && e.kind === "seq").sort((a, b) => a.declIndex - b.declIndex);
      if (outs.length === 0) break;
      const completing = outs.filter((e) => reachesEnd.has(e.to));
      const candidates = completing.length > 0 ? completing : outs;
      const chosen = outs.find((e) => e.mainHint) ?? candidates.find((e) => e.label === void 0) ?? candidates.find((e) => nodeById.get(e.to)?.lane === cur.lane) ?? candidates[0];
      chosen.onSpine = true;
      if (outs.length > 1) choices.push(`${cur.id}->${chosen.to}=${chosen.mainHint ? "explicit-hint" : chosen.label === void 0 ? "unlabeled" : nodeById.get(chosen.to)?.lane === cur.lane ? "same-lane" : "declaration-order"}`);
      cur = nodeById.get(chosen.to);
    }
    report.push({
      level: "info",
      code: "N-222",
      message: `\u63CF\u753B\u7528\u9AA8\u683C\u3092\u9078\u629E(${pool || "default"}): ${path.join(" -> ")}; reasons=${choices.join(",") || "single-path"}; \u81EA\u52D5\u9078\u629E\u306F\u696D\u52D9\u4E0A\u306E\u901A\u5E38\u7D4C\u8DEF\u30FB\u6210\u529F\u7D50\u679C\u3092\u4FDD\u8A3C\u3057\u306A\u3044`
    });
  }
  assignBoundarySides(nodes, edges, ir);
  return { id: ir.id, title: ir.title, orientation: ir.orientation, pools: ir.pools, lanes: ir.lanes, nodes, edges, report };
}
var REPEAT_COL_GAP = 5;
var REPEAT_LANE_GAP = 2;
function repeatDistantDocuments(nodes, edges, ir, nodeById, allocateNodeId, nextDecl, report) {
  const laneIndex = new Map(ir.lanes.map((l, i) => [l.id, i]));
  const { poolOfLane } = buildPoolIndex(ir);
  const col = provisionalColumns(nodes, edges);
  for (const d of [...nodes]) {
    if (d.kind !== "doc" && d.kind !== "store") continue;
    const touching = edges.filter((e) => e.from === d.id || e.to === d.id);
    if (touching.some((e) => e.kind !== "assoc" || e.fromPool || e.toPool)) continue;
    const refs = touching.map((e) => ({ e, p: nodeById.get(e.from === d.id ? e.to : e.from) }));
    if (refs.length < 2 || refs.some((r) => !r.p || isDocLike(r.p.kind) || poolOfLane(r.p.lane) !== poolOfLane(d.lane))) continue;
    const at = (r) => col.get(r.p.id) ?? 0;
    const laneOf = (r) => laneIndex.get(r.p.lane) ?? 0;
    refs.sort((a, b) => at(a) - at(b) || a.e.declIndex - b.e.declIndex);
    const clusters = [];
    for (const r of refs) {
      const last = clusters.at(-1);
      if (last) {
        const maxCol = Math.max(...last.map(at));
        const anchorLane = laneOf(last[0]);
        if (at(r) - maxCol <= REPEAT_COL_GAP && Math.abs(laneOf(r) - anchorLane) <= REPEAT_LANE_GAP) {
          last.push(r);
          continue;
        }
      }
      clusters.push([r]);
    }
    if (clusters.length < 2) continue;
    const primary = Math.max(0, clusters.findIndex((cluster) => cluster.some((r) => r.p.lane === d.lane)));
    let copyIndex = 1;
    clusters.forEach((cluster, i) => {
      if (i === primary) return;
      const anchor2 = cluster.find((r) => r.e.to === d.id)?.p ?? cluster[0].p;
      const id = allocateNodeId(`${d.id}__${++copyIndex}`);
      const copy = {
        ...d,
        id,
        lane: anchor2.lane,
        declIndex: nextDecl(),
        synthetic: true,
        repeatOf: d.id,
        onSpine: false
      };
      nodes.push(copy);
      nodeById.set(id, copy);
      for (const { e } of cluster) {
        if (e.from === d.id) e.from = id;
        else e.to = id;
      }
    });
    report.push({
      level: "info",
      code: "N-260",
      message: `\u6587\u66F8 ${d.id} \u3092 ${clusters.length} \u7B87\u6240\u306B\u518D\u63B2\uFF08\u53C2\u7167\u306E\u584A\u3054\u3068\u306E\u56F3\u5F62\u3002\u610F\u5473\u306F\u4E00\u3064\u306E\u6587\u66F8\u3002C-66\uFF09`
    });
  }
}
function provisionalColumns(nodes, edges) {
  const trial = edges.map((e) => ({ ...e }));
  electReturns(nodes, trial, [], false);
  const docIds = new Set(nodes.filter((n) => isDocLike(n.kind)).map((n) => n.id));
  const fwd = trial.filter((e) => !e.isReturn && isLayeringSeq(e, docIds));
  const col = /* @__PURE__ */ new Map();
  const indeg = new Map(nodes.map((n) => [n.id, 0]));
  for (const e of fwd) if (indeg.has(e.to)) indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  const queue = nodes.filter((n) => (indeg.get(n.id) ?? 0) === 0).sort((a, b) => a.declIndex - b.declIndex);
  for (const n of queue) col.set(n.id, 0);
  for (let qi = 0; qi < queue.length; qi++) {
    const n = queue[qi];
    for (const e of fwd) {
      if (e.from !== n.id) continue;
      col.set(e.to, Math.max(col.get(e.to) ?? 0, (col.get(n.id) ?? 0) + 1));
      const d = (indeg.get(e.to) ?? 0) - 1;
      indeg.set(e.to, d);
      if (d === 0) {
        const next = nodes.find((x) => x.id === e.to);
        if (next) queue.push(next);
      }
    }
  }
  const nodeIds = new Set(nodes.map((n) => n.id));
  const messages = trial.filter((e) => e.kind === "msg" && !e.fromPool && !e.toPool && nodeIds.has(e.from) && nodeIds.has(e.to));
  if (messages.length === 0) return col;
  const before = new Map(col);
  const limit = nodes.length + edges.length + 2;
  for (let iter = 0; ; iter++) {
    let changed = false;
    for (const e of messages) {
      if ((col.get(e.to) ?? 0) < (col.get(e.from) ?? 0)) {
        col.set(e.to, col.get(e.from));
        changed = true;
      }
    }
    for (const e of fwd) {
      if ((col.get(e.to) ?? 0) < (col.get(e.from) ?? 0) + 1) {
        col.set(e.to, (col.get(e.from) ?? 0) + 1);
        changed = true;
      }
    }
    if (!changed) return col;
    if (iter > limit) return before;
  }
}
function nodesReachingEnd(nodes, edges) {
  const incoming = /* @__PURE__ */ new Map();
  for (const edge of edges) {
    if (edge.kind !== "seq" || edge.isReturn || edge.fromPool || edge.toPool) continue;
    const sources = incoming.get(edge.to) ?? [];
    sources.push(edge.from);
    incoming.set(edge.to, sources);
  }
  const reachable = new Set(nodes.filter((node) => node.kind === "end").map((node) => node.id));
  const queue = [...reachable];
  for (let i = 0; i < queue.length; i++) {
    for (const source of incoming.get(queue[i]) ?? []) {
      if (reachable.has(source)) continue;
      reachable.add(source);
      queue.push(source);
    }
  }
  return reachable;
}
function isLayeringSeq(e, docIds) {
  if (e.fromPool || e.toPool) return false;
  if (e.kind === "msg" || e.kind === "assoc" && !docIds.has(e.to)) return false;
  return true;
}
function reaches(from, to, outAdj) {
  const seen = /* @__PURE__ */ new Set([from]);
  const queue = [from];
  for (let i = 0; i < queue.length; i++) {
    for (const e of outAdj.get(queue[i]) ?? []) {
      if (seen.has(e.to)) continue;
      if (e.to === to) return true;
      seen.add(e.to);
      queue.push(e.to);
    }
  }
  return false;
}
function assignBoundarySides(nodes, edges, ir) {
  const pools = buildPoolIndex({ pools: ir.pools, lanes: ir.lanes, nodes });
  for (const n of nodes) {
    if (!isAttachedBoundary(n)) continue;
    const own = pools.indexOfNode(n.id);
    if (own === void 0) {
      n.boundarySide = "bottom";
      continue;
    }
    const fromAbove = edges.some((e) => {
      if (e.kind !== "msg" || e.to !== n.id) return false;
      const from = e.fromPool ? pools.indexOf(e.fromPool) : pools.indexOfNode(e.from);
      return from !== void 0 && from < own;
    });
    n.boundarySide = fromAbove ? "top" : "bottom";
  }
}
function electReturns(nodes, edges, report, strict2) {
  const docIds = new Set(nodes.filter((n) => isDocLike(n.kind)).map((n) => n.id));
  const layering = edges.filter((e) => isLayeringSeq(e, docIds) && nodes.some((n) => n.id === e.from) && nodes.some((n) => n.id === e.to));
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const sourceOf = (id) => {
    const n = nodeById.get(id);
    return n && isAttachedBoundary(n) && n.attachedTo && nodeById.has(n.attachedTo) ? n.attachedTo : id;
  };
  const fullAdj = /* @__PURE__ */ new Map();
  for (const n of nodes) fullAdj.set(n.id, []);
  for (const e of layering.slice().sort((a, b) => a.declIndex - b.declIndex)) {
    fullAdj.get(sourceOf(e.from))?.push(e);
  }
  for (const e of edges) {
    if (!e.returnHint) continue;
    const ok = e.kind === "seq" && !e.fromPool && !e.toPool && fullAdj.has(e.from) && reaches(e.to, sourceOf(e.from), fullAdj);
    if (!ok) {
      report.push({
        level: strict2 ? "error" : "warning",
        code: strict2 ? "E-254" : "W-254",
        message: `\u623B\u308A\u30D2\u30F3\u30C8 ->> \u306F\u5FAA\u74B0\u3092\u4F5C\u308B\u30B7\u30FC\u30B1\u30F3\u30B9\u306B\u3060\u3051\u4F7F\u3048\u308B: ${e.from} -> ${e.to}`
      });
      continue;
    }
    e.isReturn = true;
    report.push({ level: "info", code: "N-251", message: `\u8FBA ${e.from} -> ${e.to} \u3092\u623B\u308A\u8FBA\u3068\u56FA\u5B9A\uFF08->> \u30D2\u30F3\u30C8\uFF09` });
  }
  const outAdj = /* @__PURE__ */ new Map();
  for (const n of nodes) outAdj.set(n.id, []);
  for (const e of layering.slice().sort((a, b) => a.declIndex - b.declIndex)) {
    if (e.isReturn) continue;
    outAdj.get(sourceOf(e.from))?.push(e);
  }
  const hasIn = new Set(layering.map((e) => e.to));
  const roots = [
    ...nodes.filter((n) => !hasIn.has(n.id)).sort((a, b) => a.declIndex - b.declIndex),
    ...nodes.filter((n) => hasIn.has(n.id)).sort((a, b) => a.declIndex - b.declIndex)
  ];
  const color = /* @__PURE__ */ new Map();
  for (const root of roots) {
    if (color.has(root.id)) continue;
    const stack = [{ id: root.id, i: 0 }];
    color.set(root.id, "gray");
    while (stack.length > 0) {
      const frame = stack[stack.length - 1];
      const outs = outAdj.get(frame.id);
      if (frame.i >= outs.length) {
        color.set(frame.id, "black");
        stack.pop();
        continue;
      }
      const e = outs[frame.i++];
      const c = color.get(e.to);
      if (c === "gray") {
        e.isReturn = true;
        report.push({ level: "info", code: "N-250", message: `\u8FBA ${e.from} -> ${e.to} \u3092\u623B\u308A\u8FBA\u3068\u9078\u6319\uFF08\u5FAA\u74B0\u3092\u4F5C\u308B\u8FBA\uFF09` });
      } else if (c === void 0) {
        color.set(e.to, "gray");
        stack.push({ id: e.to, i: 0 });
      }
    }
  }
}

// src/place.ts
function isLayeringEdge(e, docIds) {
  if (e.fromPool || e.toPool) return false;
  return !e.isReturn && (e.kind === "seq" || e.kind === "assoc" && docIds.has(e.to));
}
var COLUMN_PASSES = [
  pinBoundaryColumns,
  alignMessageTiming,
  pullReadableDocColumns,
  keepDocsOffForeignSpine,
  snapStoresToLaneWriter,
  keepDocsOffMessageCorridors,
  pullStartsToSuccessor
];
function place(g) {
  const docIds = new Set(g.nodes.filter((n) => isDocLike(n.kind)).map((n) => n.id));
  const ctx = {
    g,
    col: layerColumns(g, docIds),
    docIds,
    nodeById: new Map(g.nodes.map((n) => [n.id, n])),
    pools: buildPoolIndex(g)
  };
  for (const pass of COLUMN_PASSES) pass(ctx);
  const { row, laneRows, reserved } = assignRows(ctx);
  const maxCol = Math.max(0, ...[...ctx.col.values()]);
  return { col: ctx.col, row, laneRows, maxCol, reserved };
}
function pinBoundaryColumns({ g, col, docIds, nodeById }) {
  const fwd = g.edges.filter((e) => isLayeringEdge(e, docIds));
  for (let iter = 0; iter < g.nodes.length + 2; iter++) {
    let changed = false;
    for (const n of g.nodes) {
      if (!isAttachedBoundary(n)) continue;
      const hc = col.get(n.attachedTo);
      if (hc === void 0) continue;
      if (col.get(n.id) !== hc) {
        col.set(n.id, hc);
        changed = true;
      }
    }
    for (const e of fwd) {
      const to = nodeById.get(e.to);
      if (to && isAttachedBoundary(to)) continue;
      const next = (col.get(e.from) ?? 0) + 1;
      if (next > (col.get(e.to) ?? 0)) {
        col.set(e.to, next);
        changed = true;
      }
    }
    if (!changed) break;
  }
}
function pullReadableDocColumns({ g, col, docIds }) {
  for (const n of g.nodes) {
    if (!docIds.has(n.id)) continue;
    if (g.edges.some((e) => e.kind !== "assoc" && (e.from === n.id || e.to === n.id))) continue;
    const readerCols = g.edges.filter((e) => e.kind === "assoc" && e.from === n.id).flatMap((e) => col.has(e.to) ? [col.get(e.to)] : []);
    const writerCols = g.edges.filter((e) => e.kind === "assoc" && e.to === n.id).flatMap((e) => col.has(e.from) ? [col.get(e.from)] : []);
    if (readerCols.length === 0) continue;
    const target = writerCols.length === 0 ? Math.max(0, Math.min(...readerCols) - 1) : writerCols.length === 1 && readerCols.length === 1 && readerCols[0] > writerCols[0] + 1 ? readerCols[0] - 1 : void 0;
    if (target !== void 0 && target > (col.get(n.id) ?? 0)) col.set(n.id, target);
  }
}
function keepDocsOffForeignSpine({ g, col, docIds }) {
  const writersOf = (id) => new Set(g.edges.filter((e) => e.kind === "assoc" && e.to === id).map((e) => e.from));
  const foreignSpine = (lane, c, ignore) => g.nodes.some((n) => n.onSpine && n.lane === lane && col.get(n.id) === c && !ignore.has(n.id) && !isDocLike(n.kind) && n.kind !== "start" && n.kind !== "end");
  const nodeCol = (id) => col.get(id) ?? -1;
  const communicates = (id) => g.edges.some((e) => e.kind === "msg" && !e.fromPool && !e.toPool && (e.from === id || e.to === id) && nodeCol(e.from === id ? e.to : e.from) === nodeCol(id));
  for (const n of g.nodes) {
    if (n.kind !== "doc" || !docIds.has(n.id)) continue;
    const writers = writersOf(n.id);
    if (writers.size === 0) continue;
    if (g.edges.some((e) => e.kind === "assoc" && e.from === n.id)) continue;
    if ([...writers].some(communicates)) continue;
    const here = col.get(n.id);
    const crowded = g.nodes.filter((m) => m.lane === n.lane && nodeCol(m.id) === here && !isDocLike(m.kind));
    if (!foreignSpine(n.lane, here, writers) && (writers.size !== 1 || crowded.length < 2)) continue;
    const home = Math.max(...[...writers].map((id) => col.get(id) ?? 0));
    if (home !== here) col.set(n.id, home);
  }
}
function snapStoresToLaneWriter({ g, col, nodeById }) {
  for (const n of g.nodes) {
    if (n.kind !== "store") continue;
    if (g.edges.some(
      (e) => e.kind === "assoc" && e.from === n.id && !isDocLike(nodeById.get(e.to)?.kind ?? "doc")
    )) continue;
    const sameLane = g.edges.filter((e) => e.kind === "assoc" && e.to === n.id).map((e) => nodeById.get(e.from)).filter((w) => w !== void 0 && w.lane === n.lane && !isDocLike(w.kind));
    if (sameLane.length === 0) continue;
    const home = Math.max(...sameLane.map((w) => col.get(w.id) ?? 0));
    const here = col.get(n.id) ?? 0;
    if (home < here) col.set(n.id, home);
  }
}
function alignMessageTiming(ctx) {
  const { g, col, docIds, nodeById } = ctx;
  const messages = g.edges.filter((e) => e.kind === "msg" && !e.fromPool && !e.toPool && nodeById.has(e.from) && nodeById.has(e.to)).sort((a, b) => a.declIndex - b.declIndex);
  if (messages.length === 0) return;
  const fwd = g.edges.filter((e) => isLayeringEdge(e, docIds) && !isAttachedBoundary(nodeById.get(e.to)));
  const limit = g.nodes.length + g.edges.length + 2;
  const anchor2 = (id) => {
    const n = nodeById.get(id);
    return n && isAttachedBoundary(n) && n.attachedTo ? n.attachedTo : id;
  };
  const floors = /* @__PURE__ */ new Map();
  const relax = (active2) => {
    for (let iter = 0; ; iter++) {
      let changed = false;
      for (const [id, floor] of floors) {
        if ((col.get(id) ?? 0) < floor) {
          col.set(id, floor);
          changed = true;
        }
      }
      for (const e of active2) {
        const to = anchor2(e.to);
        const need = col.get(anchor2(e.from)) ?? 0;
        if ((col.get(to) ?? 0) < need) {
          col.set(to, need);
          changed = true;
        }
      }
      for (const e of fwd) {
        const need = (col.get(e.from) ?? 0) + 1;
        if ((col.get(e.to) ?? 0) < need) {
          col.set(e.to, need);
          changed = true;
        }
      }
      for (const n of g.nodes) {
        if (!isAttachedBoundary(n)) continue;
        const hc = col.get(n.attachedTo);
        if (hc !== void 0 && col.get(n.id) !== hc) {
          col.set(n.id, hc);
          changed = true;
        }
      }
      if (!changed) return true;
      if (iter > limit) return false;
    }
  };
  const active = [];
  for (const m of messages) {
    const snapshot = new Map(col);
    active.push(m);
    if (!relax(active)) {
      active.pop();
      for (const [id, c] of snapshot) col.set(id, c);
    }
  }
  separateStackedCorridors(ctx, active, floors, relax, anchor2);
}
function separateStackedCorridors({ col, nodeById, pools }, active, floors, relax, anchor2) {
  const poolIdx = (id) => pools.indexOfNode(id);
  const spine = (id) => nodeById.get(id)?.onSpine === true;
  const sameNodes = (a, b) => a.from === b.from && a.to === b.to || a.from === b.to && a.to === b.from;
  const tried = /* @__PURE__ */ new Set();
  const maxRounds = active.length * active.length + 1;
  for (let round = 0; round < maxRounds; round++) {
    let bumped = false;
    const seen = /* @__PURE__ */ new Map();
    for (const m of active) {
      const pu = poolIdx(m.from);
      const pv = poolIdx(m.to);
      if (pu === void 0 || pv === void 0 || Math.abs(pu - pv) !== 1) continue;
      const c = col.get(m.from);
      if (c === void 0 || col.get(m.to) !== c) continue;
      const key2 = `${Math.min(pu, pv)}-${Math.max(pu, pv)}:${c}`;
      const earlier = seen.get(key2) ?? [];
      seen.set(key2, [...earlier, m]);
      const first = earlier.find((o) => !sameNodes(o, m) && !tried.has(`${o.id}|${m.id}`));
      if (!first) continue;
      tried.add(`${first.id}|${m.id}`);
      const loser = spine(m.from) && !spine(first.from) ? first : m;
      const snapshot = new Map(col);
      const mover = anchor2(loser.from);
      floors.set(mover, c + 1);
      if (!relax(active)) {
        floors.delete(mover);
        for (const [id, v] of snapshot) col.set(id, v);
        continue;
      }
      bumped = true;
      break;
    }
    if (!bumped) return;
  }
}
function keepDocsOffMessageCorridors({ g, col, docIds, nodeById, pools }) {
  const laneIndex = new Map(g.lanes.map((l, i) => [l.id, i]));
  const corridors = /* @__PURE__ */ new Set();
  for (const e of g.edges) {
    if (e.kind !== "msg" || e.fromPool || e.toPool) continue;
    const u = nodeById.get(e.from);
    const v = nodeById.get(e.to);
    if (!u || !v || col.get(u.id) !== col.get(v.id)) continue;
    const pu = pools.indexOf(pools.poolOfLane(u.lane));
    const pv = pools.indexOf(pools.poolOfLane(v.lane));
    if (pu === void 0 || pv === void 0 || Math.abs(pu - pv) !== 1) continue;
    const c = col.get(u.id);
    const down = pu < pv;
    for (const [end, towardGap] of [[u, down], [v, !down]]) {
      const li = laneIndex.get(end.lane);
      for (const lane of g.lanes) {
        if (pools.poolOfLane(lane.id) !== pools.poolOfLane(end.lane)) continue;
        const i = laneIndex.get(lane.id);
        if (towardGap ? i >= li : i <= li) corridors.add(`${lane.id}:${c}`);
      }
    }
  }
  if (corridors.size === 0) return;
  for (const n of g.nodes) {
    if (!docIds.has(n.id)) continue;
    if (g.edges.some((e) => e.from === n.id || e.kind !== "assoc" && e.to === n.id)) continue;
    let c = col.get(n.id);
    for (let guard = 0; guard < g.nodes.length && corridors.has(`${n.lane}:${c}`); guard++) c++;
    if (c !== col.get(n.id)) col.set(n.id, c);
  }
}
function pullStartsToSuccessor({ g, col }) {
  for (const n of g.nodes) {
    if (n.kind !== "start") continue;
    const succ = g.edges.filter((e) => e.kind === "seq" && e.from === n.id).map((e) => col.get(e.to) ?? 0);
    if (succ.length === 0) continue;
    let target = Math.min(...succ) - 1;
    for (const e of g.edges) {
      if (e.kind === "msg" && e.from === n.id && !e.toPool && col.has(e.to)) target = Math.min(target, col.get(e.to));
    }
    if (target > (col.get(n.id) ?? 0)) col.set(n.id, target);
  }
}
function layerColumns(g, docIds) {
  const col = /* @__PURE__ */ new Map();
  const fwd = g.edges.filter((e) => isLayeringEdge(e, docIds));
  const indeg = new Map(g.nodes.map((n) => [n.id, 0]));
  for (const e of fwd) indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  const queue = g.nodes.filter((n) => (indeg.get(n.id) ?? 0) === 0).sort((a, b) => a.declIndex - b.declIndex);
  for (const n of queue) col.set(n.id, 0);
  let qi = 0;
  while (qi < queue.length) {
    const n = queue[qi++];
    for (const e of fwd) {
      if (e.from !== n.id) continue;
      const c = Math.max(col.get(e.to) ?? 0, col.get(n.id) + 1);
      col.set(e.to, c);
      const d = indeg.get(e.to) - 1;
      indeg.set(e.to, d);
      if (d === 0) queue.push(g.nodes.find((x) => x.id === e.to));
    }
  }
  for (const n of g.nodes) if (!col.has(n.id)) col.set(n.id, 0);
  return col;
}
function assignRows({ g, col, docIds, nodeById }) {
  const row = /* @__PURE__ */ new Map();
  const laneRows = /* @__PURE__ */ new Map();
  const reserved = /* @__PURE__ */ new Map();
  for (const lane of g.lanes) reserved.set(lane.id, []);
  const outsOf = (id) => g.edges.filter((e) => e.from === id && isLayeringEdge(e, docIds));
  const insOf = (id) => g.edges.filter((e) => e.to === id && isLayeringEdge(e, docIds));
  const spineNodes = g.nodes.filter((n) => n.onSpine).sort((a, b) => col.get(a.id) - col.get(b.id));
  const spineHasLane = new Set(spineNodes.map((n) => n.lane));
  let run = [];
  const flushRun = () => {
    if (run.length === 0) return;
    const lane = run[0].lane;
    const c0 = col.get(run[0].id);
    const c1 = col.get(run[run.length - 1].id);
    reserved.get(lane).push({ row: 0, c0, c1 });
    for (const n of run) row.set(n.id, 0);
    run = [];
  };
  for (const n of spineNodes) {
    if (run.length > 0 && run[run.length - 1].lane !== n.lane) flushRun();
    run.push(n);
  }
  flushRun();
  const chainable = (e) => {
    const u = nodeById.get(e.from);
    const v = nodeById.get(e.to);
    return u.lane === v.lane && !u.onSpine && !v.onSpine && col.get(u.id) !== col.get(v.id) && outsOf(u.id).length === 1 && insOf(v.id).length === 1;
  };
  const nextIn = /* @__PURE__ */ new Map();
  const prevIn = /* @__PURE__ */ new Map();
  for (const e of g.edges) {
    if (isLayeringEdge(e, docIds) && chainable(e)) {
      nextIn.set(e.from, e.to);
      prevIn.set(e.to, e.from);
    }
  }
  const seen = /* @__PURE__ */ new Set();
  const chains = [];
  for (const n of g.nodes.slice().sort((a, b) => a.declIndex - b.declIndex)) {
    if (n.onSpine || seen.has(n.id) || isAttachedBoundary(n)) continue;
    let head = n;
    while (prevIn.has(head.id)) head = nodeById.get(prevIn.get(head.id));
    const members = [];
    let cur = head;
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      members.push(cur);
      cur = nextIn.has(cur.id) ? nodeById.get(nextIn.get(cur.id)) : void 0;
    }
    chains.push({
      nodes: members,
      lane: head.lane,
      c0: Math.min(...members.map((m) => col.get(m.id))),
      c1: Math.max(...members.map((m) => col.get(m.id))),
      firstDecl: Math.min(...members.map((m) => m.declIndex))
    });
  }
  chains.sort((a, b) => a.c0 - b.c0 || a.firstDecl - b.firstDecl);
  const idsOf = (ch) => new Set(ch.nodes.map((m) => m.id));
  const promotedDoc = (ch) => {
    if (!ch.nodes.every((m) => m.kind === "doc")) return false;
    const ids = idsOf(ch);
    return g.edges.filter((e) => e.kind === "assoc" && (ids.has(e.from) || ids.has(e.to))).length >= 2;
  };
  const overlaps = (a, b) => a.lane === b.lane && a.c0 <= b.c1 && b.c0 <= a.c1;
  const joinOrReturn = (ch) => ch.nodes.some((m) => {
    const seqIns = g.edges.filter((e) => e.kind === "seq" && e.to === m.id);
    return seqIns.length >= 2 || seqIns.some((e) => e.isReturn);
  });
  for (const doc of chains.filter(promotedDoc).sort((a, b) => a.c0 - b.c0 || a.firstDecl - b.firstDecl)) {
    const docAt = chains.indexOf(doc);
    const processAt = chains.findIndex((ch) => ch !== doc && joinOrReturn(ch) && overlaps(ch, doc));
    if (processAt >= 0 && docAt > processAt) {
      chains.splice(docAt, 1);
      chains.splice(processAt, 0, doc);
    }
  }
  const writeOnlyDoc = (ch) => ch.nodes.every((m) => m.kind === "doc") && !g.edges.some((e) => e.kind !== "assoc" && ch.nodes.some((m) => m.id === e.from || m.id === e.to)) && !g.edges.some((e) => e.kind === "assoc" && ch.nodes.some((m) => m.id === e.from));
  const writersOf = (ch) => [...new Set(
    g.edges.filter((e) => e.kind === "assoc" && ch.nodes.some((m) => m.id === e.to)).map((e) => e.from)
  )];
  const lastWriterOf = (ch) => {
    const writers = writersOf(ch);
    if (writers.length === 0) return "";
    return writers.sort((a, b) => col.get(b) - col.get(a) || a.localeCompare(b))[0];
  };
  const laneHasProcess = new Set(g.nodes.filter((n) => !isDocLike(n.kind)).map((n) => n.lane));
  const readOnlyDoc = (ch) => ch.nodes.every((m) => isDocLike(m.kind)) && laneHasProcess.has(ch.lane) && !g.edges.some((e) => ch.nodes.some((m) => m.id === e.to));
  const packed = /* @__PURE__ */ new Set();
  const placeChain = (ch) => {
    const res = reserved.get(ch.lane);
    const startRow = spineHasLane.has(ch.lane) || readOnlyDoc(ch) ? 1 : 0;
    let r = startRow;
    while (res.some((iv) => iv.row === r && iv.c0 <= ch.c1 && ch.c0 <= iv.c1)) r++;
    res.push({ row: r, c0: ch.c0, c1: ch.c1 });
    for (const m of ch.nodes) row.set(m.id, r);
  };
  for (const ch of chains) {
    if (packed.has(ch)) continue;
    const siblings = writeOnlyDoc(ch) ? chains.filter((other) => writeOnlyDoc(other) && other.lane === ch.lane && other.c0 === ch.c0 && other.c1 === ch.c1 && lastWriterOf(other) === lastWriterOf(ch)) : [ch];
    const ordered = siblings.length > 1 ? siblings.slice().sort((a, b) => b.firstDecl - a.firstDecl) : siblings;
    for (const one of ordered) {
      if (packed.has(one)) continue;
      packed.add(one);
      placeChain(one);
    }
  }
  const laneWritersOf = (ch) => writersOf(ch).filter((id) => nodeById.get(id)?.lane === ch.lane);
  const outputStore = (ch) => spineHasLane.has(ch.lane) && ch.nodes.length === 1 && ch.nodes.every((m) => m.kind === "store" && g.edges.some((e) => e.kind === "assoc" && e.to === m.id) && !g.edges.some((e) => e.from === m.id || e.kind !== "assoc" && e.to === m.id)) && laneWritersOf(ch).some((id) => g.edges.some((e) => e.kind === "seq" && !e.synthetic && (e.from === id || e.to === id)));
  const outputStoreGroups = /* @__PURE__ */ new Map();
  for (const ch of chains.filter(outputStore)) {
    const writers = laneWritersOf(ch).sort();
    if (writers.length === 0) continue;
    const key2 = `${ch.lane}:${writers.join(",")}`;
    outputStoreGroups.set(key2, [...outputStoreGroups.get(key2) ?? [], ch]);
  }
  for (const group2 of [...outputStoreGroups.values()].sort((a, b) => a[0].c0 - b[0].c0)) {
    const lane = group2[0].lane;
    const targetRow = spineHasLane.has(lane) ? 1 : 0;
    if (group2.every((ch) => row.get(ch.nodes[0].id) === targetRow)) continue;
    const res = reserved.get(lane);
    for (const ch of group2) {
      const oldRow = row.get(ch.nodes[0].id);
      const at = res.findIndex((iv) => iv.row === oldRow && iv.c0 === ch.c0 && iv.c1 === ch.c1);
      if (at >= 0) res.splice(at, 1);
    }
    const writers = laneWritersOf(group2[0]);
    let start = Math.max(...writers.map((id) => col.get(id) ?? 0)) + 1;
    for (; ; ) {
      const overlap2 = res.filter((iv) => iv.row === targetRow && iv.c0 <= start + group2.length - 1 && start <= iv.c1);
      if (overlap2.length === 0) break;
      start = Math.max(...overlap2.map((iv) => iv.c1)) + 1;
    }
    group2.sort((a, b) => a.firstDecl - b.firstDecl).forEach((ch, i) => {
      const node = ch.nodes[0];
      col.set(node.id, start + i);
      row.set(node.id, targetRow);
      res.push({ row: targetRow, c0: start + i, c1: start + i });
    });
  }
  for (const n of g.nodes) {
    if (!isAttachedBoundary(n)) continue;
    const hostRow = n.attachedTo !== void 0 ? row.get(n.attachedTo) : void 0;
    row.set(n.id, hostRow ?? 0);
  }
  for (const lane of g.lanes) {
    const rows = g.nodes.filter((n) => n.lane === lane.id).map((n) => row.get(n.id) ?? 0);
    laneRows.set(lane.id, Math.max(0, ...rows) + 1);
  }
  return { row, laneRows, reserved };
}
function* localPlacementCandidates(g, p, geometry) {
  const nodes = new Map(g.nodes.map((n) => [n.id, n]));
  const edges = new Map(geometry.edges.map((e) => [e.id, e]));
  const hits = rawHits(geometry.edges);
  const swappedLanes = /* @__PURE__ */ new Set();
  let count = 0;
  for (const hit of hits) {
    const a = edges.get(hit.a), b = edges.get(hit.b);
    if (a.from !== b.from || [a, b].some((e) => e.kind !== "seq" || e.isReturn)) continue;
    const gate = nodes.get(a.from);
    if (gate.kind !== "xor" || swappedLanes.has(gate.lane)) continue;
    const targets = [nodes.get(a.to), nodes.get(b.to)].filter((n) => n.lane === gate.lane);
    const task = targets[0];
    if (targets.length !== 1 || task?.kind !== "task" || g.nodes.some((n) => n.attachedTo === task.id)) continue;
    const dest = p.row.get(gate.id), col = p.col.get(task.id);
    const intervals = p.reserved.get(gate.lane);
    const run = intervals.find((t) => t.row === p.row.get(task.id) && t.c0 === col && t.c1 === col);
    if (!run || col !== p.col.get(gate.id) + 1 || intervals.some((t) => t.row === dest && t.c0 <= col && t.c1 >= col)) continue;
    const row = new Map(p.row), reserved = new Map(p.reserved), laneRows = new Map(p.laneRows);
    row.set(task.id, dest);
    const updated = intervals.map((t) => t === run ? { ...t, row: dest } : t);
    reserved.set(gate.lane, updated);
    laneRows.set(gate.lane, Math.max(...updated.map((t) => t.row)) + 1);
    swappedLanes.add(gate.lane);
    yield { ...p, row, reserved, laneRows };
    if (++count >= 2) return;
  }
  if (geometry.orientation === "horizontal") {
    for (const hit of hits) {
      const pair = [edges.get(hit.a), edges.get(hit.b)];
      if (pair.some((e) => e.kind !== "seq" || e.isReturn)) continue;
      const run = pair.find((e) => e.points.length === 2 && e.points[0].y === e.points[1].y);
      const branch = pair.find((e) => e !== run);
      if (!run || !branch) continue;
      const gate = nodes.get(branch.from);
      if (gate.kind !== "xor" || swappedLanes.has(gate.lane) || [run.from, run.to, branch.to].some((id) => nodes.get(id)?.lane !== gate.lane)) continue;
      const start = p.row.get(gate.id), middle = p.row.get(run.from), end = p.row.get(branch.to);
      if (!middle || !end || (middle - start) * (middle - end) >= 0 || Math.abs(middle - end) !== 1) continue;
      const swap = (r) => r === middle ? end : r === end ? middle : r;
      const row = new Map(p.row), reserved = new Map(p.reserved);
      for (const n of g.nodes) if (n.lane === gate.lane) row.set(n.id, swap(row.get(n.id)));
      reserved.set(gate.lane, reserved.get(gate.lane).map((t) => ({ ...t, row: swap(t.row) })));
      swappedLanes.add(gate.lane);
      yield { ...p, row, reserved };
      if (++count >= 2) return;
    }
  }
  for (const hit of hits) {
    const a = edges.get(hit.a), b = edges.get(hit.b);
    const u = nodes.get(a.from), v = nodes.get(b.from);
    if (a.kind !== "seq" || b.kind !== "seq" || !u || !v || u.lane !== v.lane || u.id === v.id || swappedLanes.has(u.lane)) continue;
    const parents = new Set(g.edges.filter((e) => e.kind === "seq" && e.to === u.id).map((e) => e.from));
    if (!g.edges.some((e) => e.kind === "seq" && e.to === v.id && parents.has(e.from))) continue;
    if (p.col.get(u.id) !== p.col.get(v.id) || p.row.get(u.id) === p.row.get(v.id) || [u, v].some((n) => isAttachedBoundary(n) || g.nodes.some((other) => other.attachedTo === n.id))) continue;
    swappedLanes.add(u.lane);
    const row = new Map(p.row);
    row.set(u.id, p.row.get(v.id));
    row.set(v.id, p.row.get(u.id));
    yield { ...p, row };
    if (++count >= 2) return;
  }
  const swapped = /* @__PURE__ */ new Set();
  for (const hit of hits) {
    const a = edges.get(hit.a), b = edges.get(hit.b);
    if (a.kind !== "assoc" || b.kind !== "assoc") continue;
    const docs = [a, b].map((e) => [nodes.get(e.from), nodes.get(e.to)].find((n) => n?.kind === "doc"));
    const [u, v] = docs;
    if (!u || !v || u.id === v.id || u.lane !== v.lane || p.col.get(u.id) !== p.col.get(v.id) || p.row.get(u.id) === p.row.get(v.id)) continue;
    const key2 = [u.id, v.id].sort().join(":");
    if (swapped.has(key2)) continue;
    const col = p.col.get(u.id);
    if (![u, v].every((n) => p.reserved.get(n.lane)?.some((r) => r.row === p.row.get(n.id) && r.c0 === col && r.c1 === col))) continue;
    swapped.add(key2);
    const row = new Map(p.row);
    row.set(u.id, p.row.get(v.id));
    row.set(v.id, p.row.get(u.id));
    yield { ...p, row };
    if (++count >= 2) return;
  }
}
function faceMessagePartners(g, p, geometry) {
  if (!g.edges.some((e) => e.kind === "msg")) return;
  const lanes = /* @__PURE__ */ new Set();
  const nodes = new Map(g.nodes.map((n) => [n.id, n]));
  const edges = new Map(geometry.edges.map((e) => [e.id, e]));
  for (const hit of rawHits(geometry.edges)) {
    const pair = [edges.get(hit.a), edges.get(hit.b)];
    const seq = pair.find((e) => e.kind === "seq");
    const msg = pair.find((e) => e.kind === "msg");
    if (!seq || !msg || seq.isReturn || seq.points.length !== 2) continue;
    if (nodes.get(seq.from)?.kind !== "xor" || nodes.get(seq.to)?.kind !== "xor") continue;
    const lane = nodes.get(seq.from).lane;
    if (nodes.get(seq.to).lane !== lane || p.laneRows.get(lane) !== 2) continue;
    if (!msg.fromPool && nodes.get(msg.from)?.lane === lane || !msg.toPool && nodes.get(msg.to)?.lane === lane) lanes.add(lane);
  }
  if (!lanes.size) return;
  const row = new Map(p.row), reserved = new Map(p.reserved);
  for (const node of g.nodes) if (lanes.has(node.lane)) row.set(node.id, 1 - row.get(node.id));
  for (const lane of lanes) reserved.set(lane, reserved.get(lane).map((r) => ({ ...r, row: 1 - r.row })));
  return { ...p, row, reserved };
}
function centerBranchRuns(g, p) {
  const row = new Map(p.row);
  const reserved = new Map(p.reserved);
  const nodes = new Map(g.nodes.map((n) => [n.id, n]));
  let changed = false;
  for (const gate of g.nodes) {
    if (gate.kind !== "xor" && gate.kind !== "and") continue;
    const outs = g.edges.filter((e) => e.kind === "seq" && e.from === gate.id);
    if (outs.length !== 3 || outs.some((e) => e.isReturn || e.mainHint || e.label || nodes.get(e.to)?.lane !== gate.lane)) continue;
    const tracks = outs.map((e) => row.get(e.to)).sort((a, b) => a - b);
    if (new Set(tracks).size !== 3) continue;
    const middle = tracks[1], from = row.get(gate.id);
    if (middle === from) continue;
    const intervals = reserved.get(gate.lane);
    const run = intervals.find((r) => r.row === from && r.c1 === p.col.get(gate.id));
    if (!run || intervals.some((r) => r.row === middle && r.c0 <= run.c1 && r.c1 >= run.c0)) continue;
    const members = g.nodes.filter((n) => n.lane === gate.lane && row.get(n.id) === from && p.col.get(n.id) >= run.c0 && p.col.get(n.id) <= run.c1);
    if (members.some((n) => n.attachedTo)) continue;
    for (const n of members) row.set(n.id, middle);
    let updated = intervals.map((r) => r === run ? { ...r, row: middle } : r);
    const high = tracks[0];
    const early = intervals.find((r) => r.row === high - 1 && r.c1 < run.c1);
    if (early && !updated.some((r) => r.row === high && r.c0 <= early.c1)) {
      for (const n of g.nodes) {
        if (n.lane === gate.lane && row.get(n.id) === early.row && p.col.get(n.id) >= early.c0 && p.col.get(n.id) <= early.c1) row.set(n.id, high);
      }
      updated = updated.map((r) => r === early ? { ...r, row: high } : r);
    }
    reserved.set(gate.lane, updated);
    changed = true;
  }
  if (!changed) return;
  const laneRows = new Map(p.laneRows);
  for (const [lane, intervals] of reserved) {
    if (intervals === p.reserved.get(lane)) continue;
    const used = [...new Set(intervals.map((r) => r.row))].sort((a, b) => a - b);
    for (const n of g.nodes) if (n.lane === lane) row.set(n.id, used.indexOf(row.get(n.id)));
    reserved.set(lane, intervals.map((r) => ({ ...r, row: used.indexOf(r.row) })));
    laneRows.set(lane, used.length);
  }
  return { ...p, row, reserved, laneRows };
}

// src/route/context.ts
function buildContext(g, p, optimizeReadability = false, options) {
  const nodeById = new Map(g.nodes.map((n) => [n.id, n]));
  const occupied = /* @__PURE__ */ new Map();
  for (const n of g.nodes) {
    if (isAttachedBoundary(n)) continue;
    occupied.set(cellKey(n.lane, p.row.get(n.id), p.col.get(n.id)), n.id);
  }
  const rows = [];
  const globalRow = /* @__PURE__ */ new Map();
  const globalChannel = /* @__PURE__ */ new Map();
  const globalPoolGap = /* @__PURE__ */ new Map();
  const pools = buildPoolIndex(g);
  let pos = 0;
  let prevPool = null;
  for (const lane of g.lanes) {
    if (prevPool !== null && lane.pool !== prevPool) {
      const pi = pools.indexOf(prevPool);
      if (pi !== void 0) globalPoolGap.set(pi, pos++);
    }
    prevPool = lane.pool;
    const laneRowCount = p.laneRows.get(lane.id) ?? 1;
    for (let r = 0; r < laneRowCount; r++) {
      globalChannel.set(rowKey(lane.id, r), pos++);
      globalRow.set(rowKey(lane.id, r), pos);
      rows.push({ lane: lane.id, row: r, pos: pos++ });
    }
    if (optimizeReadability) globalChannel.set(rowKey(lane.id, laneRowCount), pos++);
  }
  return {
    g,
    p,
    nodeById,
    occupied,
    rows,
    globalRow,
    globalChannel,
    globalPoolGap,
    laneRows: p.laneRows,
    gutterRuns: /* @__PURE__ */ new Map(),
    channelRuns: /* @__PURE__ */ new Map(),
    runSeq: { n: 0 },
    gutterLabelNeed: /* @__PURE__ */ new Map(),
    poolGapRuns: /* @__PURE__ */ new Map(),
    colRuns: /* @__PURE__ */ new Map(),
    rowRuns: /* @__PURE__ */ new Map(),
    stubRuns: /* @__PURE__ */ new Map(),
    pools,
    labelCrossMinus: crossMinusLabelEvents(g),
    planned: /* @__PURE__ */ new Map(),
    optimizeReadability,
    gapDestFlip: options?.gapDestFlip ?? /* @__PURE__ */ new Set()
  };
}
var rowKey = (lane, row) => `${lane}:${row}`;
var cellKey = (lane, row, col) => `${lane}:${row}:${col}`;
function occupantAt(ctx, lane, row, col) {
  return ctx.occupied.get(cellKey(lane, row, col));
}
function cellOccupied(ctx, lane, row, col) {
  return ctx.occupied.has(cellKey(lane, row, col));
}
function nodeBetweenOnRow(ctx, lane, row, c0, c1) {
  for (let c = c0; c <= c1; c++) if (cellOccupied(ctx, lane, row, c)) return true;
  return false;
}
function railClear(ctx, col, a, b) {
  const [lo, hi] = a < b ? [a, b] : [b, a];
  for (const r of ctx.rows) {
    if (r.pos <= lo || r.pos >= hi) continue;
    const occ = occupantAt(ctx, r.lane, r.row, col);
    if (occ !== void 0 && ctx.nodeById.get(occ)?.kind !== "doc") return false;
  }
  return true;
}
function columnClear(ctx, col, a, b) {
  const [lo, hi] = a < b ? [a, b] : [b, a];
  for (const r of ctx.rows) {
    if (r.pos <= lo || r.pos >= hi) continue;
    if (cellOccupied(ctx, r.lane, r.row, col)) return false;
  }
  return true;
}
function colRunEnd(e, side) {
  if (side === "from") return e.fromPool ? `#pool:${e.fromPool}` : e.from;
  return e.toPool ? `#pool:${e.toPool}` : e.to;
}
function reserveColRun(ctx, col, a, b, e, from = colRunEnd(e, "from"), shareFace, pairEdge) {
  const to = colRunEnd(e, "to");
  if (!canReserveColRun(ctx, col, a, b, from, to, shareFace, pairEdge)) return false;
  const [lo, hi] = a < b ? [a, b] : [b, a];
  const runs = ctx.colRuns.get(col) ?? [];
  runs.push({ a: lo, b: hi, from, to, edge: e.id });
  ctx.colRuns.set(col, runs);
  return true;
}
function canReserveColRun(ctx, col, a, b, from, to, shareFace, pairEdge) {
  if (!columnClear(ctx, col, a, b)) return false;
  const [lo, hi] = a < b ? [a, b] : [b, a];
  return !(ctx.colRuns.get(col) ?? []).some(
    (r) => r.from !== from && r.to !== to && r.a < hi && lo < r.b && r.edge !== pairEdge && !(shareFace !== void 0 && !r.exclusive && (r.from === shareFace || r.to === shareFace))
  );
}
function markExclusiveColRun(ctx, col) {
  const runs = ctx.colRuns.get(col);
  const last = runs?.at(-1);
  if (last) last.exclusive = true;
}
function canReserveRowRun(ctx, lane, row, a, b, from, to) {
  const [lo, hi] = a < b ? [a, b] : [b, a];
  return !(ctx.rowRuns.get(rowKey(lane, row)) ?? []).some(
    (r) => r.from !== from && r.to !== to && r.a < hi && lo < r.b
  );
}
function noteRowRun(ctx, lane, row, a, b, e) {
  const key2 = rowKey(lane, row);
  const runs = ctx.rowRuns.get(key2) ?? [];
  const [lo, hi] = a < b ? [a, b] : [b, a];
  runs.push({ a: lo, b: hi, from: colRunEnd(e, "from"), to: colRunEnd(e, "to") });
  ctx.rowRuns.set(key2, runs);
}
var gutterScale = (g) => g - 0.5;
function reserveStubRun(ctx, lane, row, yOffset, a, b, e) {
  const key2 = `${rowKey(lane, row)}@${yOffset}`;
  const [lo, hi] = a < b ? [a, b] : [b, a];
  const from = colRunEnd(e, "from");
  const to = colRunEnd(e, "to");
  const runs = ctx.stubRuns.get(key2) ?? [];
  if (runs.some((r) => r.from !== from && r.to !== to && r.a <= hi && lo <= r.b)) return false;
  runs.push({ a: lo, b: hi, from, to });
  ctx.stubRuns.set(key2, runs);
  return true;
}
function noteStubRun(ctx, lane, row, yOffset, a, b, e) {
  const key2 = `${rowKey(lane, row)}@${yOffset}`;
  const [lo, hi] = a < b ? [a, b] : [b, a];
  const runs = ctx.stubRuns.get(key2) ?? [];
  runs.push({ a: lo, b: hi, from: colRunEnd(e, "from"), to: colRunEnd(e, "to") });
  ctx.stubRuns.set(key2, runs);
}
var fallbackOffset = (e) => e.kind === "seq" ? 0 : e.kind === "msg" ? 8 : 10;
function allocGutter(ctx, gi, side, a, b) {
  const key2 = `${gi}:${side}`;
  const runs = ctx.gutterRuns.get(key2) ?? [];
  ctx.gutterRuns.set(key2, runs);
  const [lo, hi] = a < b ? [a, b] : [b, a];
  const runId = ctx.runSeq.n++;
  runs.push({ a: lo, b: hi, runId });
  return runId;
}
function allocChannel(ctx, lane, row, cA, cB, side, depth, entryX) {
  const key2 = rowKey(lane, row);
  const runs = ctx.channelRuns.get(key2) ?? [];
  ctx.channelRuns.set(key2, runs);
  const [lo, hi] = cA < cB ? [cA, cB] : [cB, cA];
  const runId = ctx.runSeq.n++;
  runs.push({ a: lo, b: hi, side, depth, entryX, runId });
  return runId;
}
function allocPoolGap(ctx, gap, upperX, lowerX) {
  const runs = ctx.poolGapRuns.get(gap) ?? [];
  ctx.poolGapRuns.set(gap, runs);
  const [a, b] = upperX < lowerX ? [upperX, lowerX] : [lowerX, upperX];
  const runId = ctx.runSeq.n++;
  runs.push({ a, b, upperX, lowerX, runId });
  return runId;
}
function cellOf(ctx, id) {
  const n = ctx.nodeById.get(id);
  return { lane: n.lane, row: ctx.p.row.get(id), col: ctx.p.col.get(id), node: n };
}
function gapOrderConsistent(ctx, col, mine) {
  for (const r of ctx.colRuns.get(col) ?? []) {
    if (!r.gap || r.gap.upperSide === mine.upperSide) continue;
    const P = mine.upperSide ? mine : r.gap;
    const Q = mine.upperSide ? r.gap : mine;
    const reverse = Q.upperX >= P.a && Q.upperX <= P.b || P.lowerX >= Q.a && P.lowerX <= Q.b;
    if (reverse) return false;
  }
  return true;
}
function noteLabelNeed(ctx, e, gi) {
  if (!e.label) return;
  const w = measureText(e.label, EDGE_FONT_SIZE) + 12;
  ctx.gutterLabelNeed.set(gi, Math.max(ctx.gutterLabelNeed.get(gi) ?? 0, w));
}

// src/route/symbols.ts
var portX = (id, side) => ({ t: "portX", id, side });
var portY = (id, side) => ({ t: "portY", id, side });
var portStubY = (id, side, offset = 16) => ({ t: "portStubY", id, side, offset });
var gutterX = (gi, side, run) => ({ t: "gutter", g: gi, side, run });
var nodeCX = (id, offset = 0) => ({ t: "nodeCX", id, offset });
var nodeCY = (id, offset = 0) => ({ t: "nodeCY", id, offset });
var channelY = (lane, row, run) => ({ t: "channel", lane, row, run });
var poolChannelY = (gap, run) => ({ t: "poolChannel", gap, run });
var rowMidY = (lane, row) => ({ t: "rowMid", lane, row });
var verticalLine = (from, fromSide, to, toSide, off = 0) => [
  { x: nodeCX(from, off), y: portY(from, fromSide) },
  { x: nodeCX(to, off), y: portY(to, toSide) }
];
var verticalZ = (from, fromSide, y, to, toSide) => [
  { x: nodeCX(from), y: portY(from, fromSide) },
  { x: nodeCX(from), y },
  { x: nodeCX(to), y },
  { x: nodeCX(to), y: portY(to, toSide) }
];

// src/route/predicates.ts
var isGw = (n) => isGatewayKind(n.kind);
var hasSequenceOut = (ctx, id) => ctx.g.edges.some((e) => e.from === id && e.kind === "seq");
var needsBottomMessagePort = (ctx, id) => hasSequenceOut(ctx, id) && ctx.g.edges.some((e) => e.from === id && e.kind === "msg" && !e.toPool);
var blackboxLane = (ctx, pool) => ctx.g.lanes.find((lane) => lane.pool === pool && lane.blackbox)?.id;
function poolMessageCanLeaveBottom(ctx, e) {
  const source = ctx.nodeById.get(e.from);
  const lane = e.toPool && blackboxLane(ctx, e.toPool);
  if (!source || !lane || !bottomFree(source)) return false;
  const start = ctx.globalRow.get(rowKey(source.lane, ctx.p.row.get(source.id)));
  const end = ctx.globalRow.get(rowKey(lane, 0));
  return end > start && columnClear(ctx, ctx.p.col.get(source.id), start, end);
}
var bottomFree = (n) => !(isEventKind(n.kind) && n.label !== "");
function poolMessageFacesBottom(ctx, nodeId) {
  const ni = ctx.pools.indexOfNode(nodeId);
  if (ni === void 0) return false;
  return ctx.g.edges.some((e) => {
    if (e.kind !== "msg" || e.to !== nodeId || !e.fromPool) return false;
    const fi = ctx.pools.indexOf(e.fromPool);
    return fi !== void 0 && fi > ni;
  });
}
function eventLabelMovedUp(ctx, nodeId) {
  return ctx.labelCrossMinus.has(nodeId);
}
function eventHasBottomOut(ctx, id) {
  return ctx.g.edges.some((e) => e.from === id && (e.kind === "assoc" || e.kind === "msg" && !e.toPool));
}
function eventBottomOpen(ctx, n) {
  if (eventHasBottomOut(ctx, n.id)) return false;
  return bottomFree(n) || poolMessageFacesBottom(ctx, n.id);
}
function topFree(ctx, u) {
  for (const e2 of ctx.g.edges) {
    if (e2.to !== u.node.id) continue;
    if (e2.isReturn || e2.kind !== "seq" || e2.fromPool) return false;
    if (isGw(u.node)) {
      const s = ctx.nodeById.get(e2.from);
      if (!s) return false;
      if (s.lane !== u.lane || ctx.p.row.get(s.id) !== u.row) return false;
    }
  }
  return true;
}
function westFree(ctx, v, e) {
  let crossRow = 0;
  for (const o of ctx.g.edges) {
    if (o.to !== v.node.id || o.kind !== "seq" || o.isReturn || o.fromPool) continue;
    if (sameRowSource(ctx, o, v)) return false;
    crossRow++;
  }
  return crossRow === 1 && ctx.g.edges.some((o) => o.id === e.id && o.kind === "seq");
}
function faceQuiet(ctx, nodeId, face, e, ignore, skip) {
  return !ctx.g.edges.some((o) => {
    if (o.id === e.id || o.id === ignore || o.from !== nodeId && o.to !== nodeId) return false;
    if (skip?.(o)) return false;
    if (face === "bottom" && o.from === nodeId && o.toPool && !poolMessageCanLeaveBottom(ctx, o)) return false;
    const done = ctx.planned.get(o.id);
    if (done) {
      return o.from === nodeId && done.fromSide === face || o.to === nodeId && done.toSide === face;
    }
    return o.to === nodeId && (o.kind !== "seq" || o.isReturn || !!o.fromPool) || o.from === nodeId && o.kind !== "seq";
  });
}
function topUsersSlottable(ctx, u) {
  for (const e2 of ctx.g.edges) {
    if (e2.to !== u.node.id) continue;
    if (e2.kind === "seq" && (e2.isReturn || isGw(u.node) && !sameRowSource(ctx, e2, u))) return false;
  }
  return true;
}
function sameRowSource(ctx, e2, u) {
  const s = ctx.nodeById.get(e2.from);
  return !!s && s.lane === u.lane && ctx.p.row.get(s.id) === u.row;
}
function fallbackRightY(e, fromId) {
  if (e.kind === "seq") return portY(fromId, "right");
  return nodeCY(fromId, e.kind === "msg" ? 8 : 10);
}
function adjacentPoolGap(ctx, u, v) {
  const pair = poolPairIndices(ctx, u, v);
  if (!pair) return void 0;
  const [ui, vi] = pair;
  return Math.abs(ui - vi) === 1 ? Math.min(ui, vi) : void 0;
}
function poolPairIndices(ctx, u, v) {
  const ui = ctx.pools.indexOf(ctx.pools.poolOfLane(u.lane));
  const vi = ctx.pools.indexOf(ctx.pools.poolOfLane(v.lane));
  return ui !== void 0 && vi !== void 0 ? [ui, vi] : void 0;
}
function alternativeBelow(ctx, u) {
  const ownPool = ctx.pools.poolOfLane(u.lane);
  const ownIndex = ctx.pools.indexOf(ownPool);
  if (ownIndex === void 0) return true;
  const nodePool = (id) => ctx.pools.poolOfNode(id);
  let above = 0;
  let below = 0;
  for (const e of ctx.g.edges) {
    if (e.kind !== "msg") continue;
    const fromPool = e.fromPool ?? nodePool(e.from);
    const toPool = e.toPool ?? nodePool(e.to);
    if (fromPool !== ownPool && toPool !== ownPool) continue;
    const other = fromPool === ownPool ? toPool : fromPool;
    const oi = ctx.pools.indexOf(other);
    if (oi === void 0) continue;
    if (oi < ownIndex) above++;
    if (oi > ownIndex) below++;
  }
  return above >= below;
}
function noDownwardOut(ctx, v, vRowPos) {
  for (const e2 of ctx.g.edges) {
    if (e2.from !== v.node.id || e2.isReturn) continue;
    if (e2.toPool) {
      const lane = blackboxLane(ctx, e2.toPool);
      const bandPos = lane === void 0 ? void 0 : ctx.globalRow.get(rowKey(lane, 0));
      if (bandPos !== void 0 && bandPos > vRowPos && poolMessageCanLeaveBottom(ctx, e2)) return false;
      continue;
    }
    const t = ctx.nodeById.get(e2.to);
    if (!t) continue;
    const tPos = ctx.globalRow.get(rowKey(t.lane, ctx.p.row.get(t.id)));
    if (tPos > vRowPos) return false;
  }
  return true;
}
function bottomOutFree(ctx, v, vRowPos) {
  for (const e2 of ctx.g.edges) {
    if (e2.from !== v.node.id || e2.isReturn) continue;
    if (e2.toPool) {
      const lane = blackboxLane(ctx, e2.toPool);
      const bandPos = lane === void 0 ? void 0 : ctx.globalRow.get(rowKey(lane, 0));
      if (bandPos !== void 0 && bandPos > vRowPos && poolMessageCanLeaveBottom(ctx, e2)) return false;
      continue;
    }
    const t = ctx.nodeById.get(e2.to);
    if (!t) continue;
    const tPos = ctx.globalRow.get(rowKey(t.lane, ctx.p.row.get(t.id)));
    if (tPos <= vRowPos) continue;
    if (e2.kind === "assoc" || e2.kind === "msg") {
      if (v.node.kind === "task") continue;
      return false;
    }
    if (e2.kind === "seq" && isGw(v.node) && !e2.onSpine) return false;
  }
  return true;
}

// src/route/patterns-message.ts
function planAcrossPoolGap(ctx, e, u, v, gap) {
  const ui = ctx.pools.indexOf(ctx.pools.poolOfLane(u.lane));
  const down = ui === gap;
  const gapPos = ctx.globalPoolGap.get(gap);
  const gU = ctx.globalRow.get(rowKey(u.lane, u.row));
  const gV = ctx.globalRow.get(rowKey(v.lane, v.row));
  const z = planAcrossPoolGapZ(ctx, e, u, v, gap, gapPos, gU, gV, down);
  if (z) return z;
  const rightward = v.col > u.col;
  const sameCol = v.col === u.col;
  let fromSide = sameCol ? "right" : rightward ? "left" : "right";
  let toSide = sameCol ? "left" : rightward ? "left" : "right";
  let srcG = fromSide === "left" ? u.col : u.col + 1;
  let dstG = toSide === "left" ? v.col : v.col + 1;
  if (ctx.gapDestFlip.has(e.id)) {
    toSide = toSide === "left" ? "right" : "left";
    dstG = toSide === "left" ? v.col : v.col + 1;
  }
  const srcYOffset = down ? 8 : -8;
  const stub = (side, c, g) => side === "left" ? [gutterScale(g), c] : [c, gutterScale(g)];
  if (!reserveStubRun(ctx, u.lane, u.row, srcYOffset, ...stub(fromSide, u.col, srcG), e)) {
    const altSide = fromSide === "left" ? "right" : "left";
    const altG = altSide === "left" ? u.col : u.col + 1;
    if (reserveStubRun(ctx, u.lane, u.row, srcYOffset, ...stub(altSide, u.col, altG), e)) {
      fromSide = altSide;
      srcG = altG;
    }
  }
  let dstMagnitude = toSide === "left" ? 12 : 14;
  let dstYOffset = down ? -dstMagnitude : dstMagnitude;
  if (!reserveStubRun(ctx, v.lane, v.row, dstYOffset, ...stub(toSide, v.col, dstG), e)) {
    const altSide = toSide === "left" ? "right" : "left";
    const altG = altSide === "left" ? v.col : v.col + 1;
    const altMag = altSide === "left" ? 12 : 14;
    const altOffset = down ? -altMag : altMag;
    if (reserveStubRun(ctx, v.lane, v.row, altOffset, ...stub(altSide, v.col, altG), e)) {
      toSide = altSide;
      dstG = altG;
      dstMagnitude = altMag;
      dstYOffset = altOffset;
    }
  }
  const srcRun = allocGutter(ctx, srcG, "exit", gU, gapPos);
  const dstRun = allocGutter(ctx, dstG, "entry", gapPos, gV);
  const srcScale = srcG - 0.5;
  const dstScale = dstG - 0.5;
  const run = allocPoolGap(ctx, gap, down ? srcScale : dstScale, down ? dstScale : srcScale);
  return {
    edgeId: e.id,
    fromSide,
    toSide,
    pattern: "channel-approach",
    points: [
      { x: portX(e.from, fromSide), y: nodeCY(e.from, srcYOffset) },
      { x: gutterX(srcG, "exit", srcRun), y: nodeCY(e.from, srcYOffset) },
      { x: gutterX(srcG, "exit", srcRun), y: poolChannelY(gap, run) },
      { x: gutterX(dstG, "entry", dstRun), y: poolChannelY(gap, run) },
      { x: gutterX(dstG, "entry", dstRun), y: nodeCY(e.to, dstYOffset) },
      { x: portX(e.to, toSide), y: nodeCY(e.to, dstYOffset) }
    ]
  };
}
function planAcrossPoolGapZ(ctx, e, u, v, gap, gapPos, gU, gV, down) {
  if (isAttachedBoundary(u.node) || isAttachedBoundary(v.node)) return void 0;
  const otherMsg = (id) => ctx.g.edges.some((o) => o.id !== e.id && o.kind === "msg" && (o.from === id || o.to === id));
  if (isGw(u.node) && otherMsg(u.node.id) || isGw(v.node) && otherMsg(v.node.id)) return void 0;
  const bottomLabelFree = (n) => bottomFree(n) || eventLabelMovedUp(ctx, n.id);
  const slotted = (n) => n.kind === "task";
  const fromSide = down ? "bottom" : "top";
  const toSide = down ? "top" : "bottom";
  if (down) {
    if (!bottomLabelFree(u.node)) return void 0;
    if (isGw(u.node) && !bottomOutFree(ctx, u, gU)) return void 0;
    if (eventLabelMovedUp(ctx, v.node.id)) return void 0;
  } else {
    if (!topFree(ctx, u) && !(slotted(u.node) && topUsersSlottable(ctx, u))) return void 0;
    if (isEventKind(u.node.kind) && eventLabelMovedUp(ctx, u.node.id)) return void 0;
    if (!bottomLabelFree(v.node)) return void 0;
    if (v.node.kind !== "task" && eventHasBottomOut(ctx, v.node.id) && !isEventKind(v.node.kind)) return void 0;
    if (isGw(v.node) && !bottomOutFree(ctx, v, gV)) return void 0;
  }
  const straight = u.col === v.col;
  const pair = straight ? ctx.g.edges.find((o) => o.kind === "msg" && o.from === e.to && o.to === e.from) : void 0;
  const pairPlan = pair ? ctx.planned.get(pair.id) : void 0;
  const pairId = pair?.id;
  const sameSourceMsg = (o) => o.kind === "msg" && o.from === u.node.id;
  const sameTargetMsg = (o) => o.kind === "msg" && o.to === v.node.id;
  if (straight && !(faceQuiet(ctx, u.node.id, fromSide, e, pairId, sameSourceMsg) && faceQuiet(ctx, v.node.id, toSide, e, pairId, sameTargetMsg))) return void 0;
  const returnExitsFace = ctx.g.edges.some((o) => {
    if (o.from !== u.node.id || o.kind !== "seq" || !o.isReturn) return false;
    const done = ctx.planned.get(o.id);
    return done ? done.fromSide === fromSide : true;
  });
  if (returnExitsFace) return void 0;
  const shareU = !straight && slotted(u.node) ? u.node.id : void 0;
  const shareV = !straight && slotted(v.node) ? v.node.id : void 0;
  const gapRun = {
    a: Math.min(u.col, v.col),
    b: Math.max(u.col, v.col),
    upperX: down ? u.col : v.col,
    lowerX: down ? v.col : u.col
  };
  if (!straight) {
    if (!gapOrderConsistent(ctx, u.col, { ...gapRun, upperSide: down })) return void 0;
    if (!gapOrderConsistent(ctx, v.col, { ...gapRun, upperSide: !down })) return void 0;
  }
  if (!canReserveColRun(ctx, u.col, gU, gapPos, e.from, e.to, shareU, pairId)) return void 0;
  if (!canReserveColRun(ctx, v.col, gapPos, gV, e.from, e.to, shareV, pairId)) return void 0;
  reserveColRun(ctx, u.col, gU, gapPos, e, e.from, shareU, pairId);
  if (straight) markExclusiveColRun(ctx, u.col);
  else ctx.colRuns.get(u.col).at(-1).gap = { ...gapRun, upperSide: down };
  reserveColRun(ctx, v.col, gapPos, gV, e, e.from, shareV, pairId);
  if (straight) markExclusiveColRun(ctx, v.col);
  else ctx.colRuns.get(v.col).at(-1).gap = { ...gapRun, upperSide: !down };
  if (straight) {
    const PAIR = 6;
    const off = pair === void 0 ? 0 : pairPlan ? PAIR : -PAIR;
    return {
      edgeId: e.id,
      fromSide,
      toSide,
      pattern: "drop",
      points: verticalLine(e.from, fromSide, e.to, toSide, off)
    };
  }
  const run = allocPoolGap(ctx, gap, down ? u.col : v.col, down ? v.col : u.col);
  return {
    edgeId: e.id,
    fromSide,
    toSide,
    pattern: "channel-approach",
    points: verticalZ(e.from, fromSide, poolChannelY(gap, run), e.to, toSide)
  };
}
function planIntoBoundary(ctx, e, u, v, gU, gV) {
  if (isAttachedBoundary(u.node)) return void 0;
  const hostId = v.node.attachedTo;
  const onTop = v.node.boundarySide === "top";
  const toSide = onTop ? "top" : "bottom";
  const gap = adjacentPoolGap(ctx, u, v);
  const pair = poolPairIndices(ctx, u, v);
  if (gap === void 0 && pair && pair[0] !== pair[1]) return void 0;
  const down = gap !== void 0 ? ctx.pools.indexOf(ctx.pools.poolOfLane(u.lane)) === gap : gU < gV;
  const gx = v.col + 1;
  const straightIn = () => {
    if (down !== onTop) return void 0;
    if (isGw(u.node)) return void 0;
    const fromSide = down ? "bottom" : "top";
    if (down) {
      if (!(bottomFree(u.node) || eventLabelMovedUp(ctx, u.node.id))) return void 0;
    } else {
      if (!topFree(ctx, u) && !(u.node.kind === "task" && topUsersSlottable(ctx, u))) return void 0;
      if (isEventKind(u.node.kind) && eventLabelMovedUp(ctx, u.node.id)) return void 0;
    }
    const shareU = u.node.kind === "task" ? u.node.id : void 0;
    if (shareU === void 0 && !faceQuiet(ctx, u.node.id, fromSide, e)) return void 0;
    const returnExitsFace = ctx.g.edges.some((o) => {
      if (o.from !== u.node.id || o.kind !== "seq" || !o.isReturn) return false;
      const done = ctx.planned.get(o.id);
      return done ? done.fromSide === fromSide : true;
    });
    if (returnExitsFace) return void 0;
    if (gap !== void 0) {
      const gapPos = ctx.globalPoolGap.get(gap);
      if (!canReserveColRun(ctx, u.col, gU, gapPos, e.from, e.to, shareU)) return void 0;
      if (!canReserveColRun(ctx, v.col, gapPos, gV, e.from, e.to, hostId)) return void 0;
      reserveColRun(ctx, u.col, gU, gapPos, e, e.from, shareU);
      reserveColRun(ctx, v.col, gapPos, gV, e, e.from, hostId);
      const run = allocPoolGap(ctx, gap, down ? u.col : v.col, down ? v.col : u.col);
      return {
        edgeId: e.id,
        fromSide,
        toSide,
        pattern: "channel-approach",
        points: verticalZ(e.from, fromSide, poolChannelY(gap, run), e.to, toSide)
      };
    }
    if (!down) return void 0;
    const chPos2 = ctx.globalChannel.get(rowKey(v.lane, v.row));
    if (!(gU < chPos2)) return void 0;
    if (!canReserveColRun(ctx, u.col, gU, chPos2, e.from, e.to, shareU)) return void 0;
    reserveColRun(ctx, u.col, gU, chPos2, e, e.from, shareU);
    const tCh2 = allocChannel(ctx, v.lane, v.row, u.col, v.col, "above", gU, u.col);
    return {
      edgeId: e.id,
      fromSide,
      toSide,
      pattern: "channel-approach",
      points: verticalZ(e.from, fromSide, channelY(v.lane, v.row, tCh2), e.to, toSide)
    };
  };
  const z = straightIn();
  if (z) return z;
  const stubY = portStubY(e.to, toSide);
  const tail = (dstX) => [
    { x: dstX, y: stubY },
    { x: nodeCX(e.to), y: stubY },
    { x: nodeCX(e.to), y: portY(e.to, toSide) }
  ];
  const pickSource = (yOffset) => {
    const right = { side: "right", g: u.col + 1 };
    if (reserveStubRun(ctx, u.lane, u.row, yOffset, u.col, gutterScale(right.g), e)) return right;
    const left = { side: "left", g: u.col };
    if (reserveStubRun(ctx, u.lane, u.row, yOffset, gutterScale(left.g), u.col, e)) return left;
    return right;
  };
  if (gap !== void 0) {
    const gapPos = ctx.globalPoolGap.get(gap);
    const srcYOffset = down ? 8 : -8;
    const src2 = pickSource(srcYOffset);
    const srcRun = allocGutter(ctx, src2.g, "exit", gU, gapPos);
    const dstRun = allocGutter(ctx, gx, "entry", gapPos, gV);
    const run = allocPoolGap(ctx, gap, down ? gutterScale(src2.g) : gutterScale(gx), down ? gutterScale(gx) : gutterScale(src2.g));
    return {
      edgeId: e.id,
      fromSide: src2.side,
      toSide,
      pattern: "channel-approach",
      points: [
        { x: portX(e.from, src2.side), y: nodeCY(e.from, srcYOffset) },
        { x: gutterX(src2.g, "exit", srcRun), y: nodeCY(e.from, srcYOffset) },
        { x: gutterX(src2.g, "exit", srcRun), y: poolChannelY(gap, run) },
        { x: gutterX(gx, "entry", dstRun), y: poolChannelY(gap, run) },
        ...tail(gutterX(gx, "entry", dstRun))
      ]
    };
  }
  const chPos = ctx.globalChannel.get(rowKey(v.lane, v.row));
  const src = pickSource(fallbackOffset(e));
  const srcY = nodeCY(e.from, fallbackOffset(e));
  const r1 = allocGutter(ctx, src.g, "exit", gU, chPos);
  const tCh = allocChannel(
    ctx,
    v.lane,
    v.row,
    gutterScale(src.g),
    gutterScale(gx),
    gU < chPos ? "above" : "below",
    gU,
    gutterScale(src.g)
  );
  const r2 = allocGutter(ctx, gx, "entry", chPos, gV);
  return {
    edgeId: e.id,
    fromSide: src.side,
    toSide,
    pattern: "channel-approach",
    points: [
      { x: portX(e.from, src.side), y: srcY },
      { x: gutterX(src.g, "exit", r1), y: srcY },
      { x: gutterX(src.g, "exit", r1), y: channelY(v.lane, v.row, tCh) },
      { x: gutterX(gx, "entry", r2), y: channelY(v.lane, v.row, tCh) },
      ...tail(gutterX(gx, "entry", r2))
    ]
  };
}
function planAcrossPoolExterior(ctx, e, u, v, ui, vi) {
  const down = ui < vi;
  const srcGap = down ? ui : ui - 1;
  const dstGap = down ? vi - 1 : vi;
  const srcGapPos = ctx.globalPoolGap.get(srcGap);
  const dstGapPos = ctx.globalPoolGap.get(dstGap);
  const gU = ctx.globalRow.get(rowKey(u.lane, u.row));
  const gV = ctx.globalRow.get(rowKey(v.lane, v.row));
  const srcG = u.col + 1;
  const dstG = v.col + 1;
  const outerG = ctx.p.maxCol + 2;
  ctx.poolExteriorGutter = outerG;
  const srcRun = allocGutter(ctx, srcG, "exit", gU, srcGapPos);
  const dstRun = allocGutter(ctx, dstG, "entry", dstGapPos, gV);
  const outerRun = allocGutter(ctx, outerG, "exit", srcGapPos, dstGapPos);
  const srcPoolRun = allocPoolGap(ctx, srcGap, srcG - 0.5, outerG + 0.5);
  const dstPoolRun = allocPoolGap(ctx, dstGap, outerG + 0.5, dstG - 0.5);
  const srcYOffset = down ? 8 : -8;
  const dstYOffset = down ? -14 : 14;
  noteStubRun(ctx, u.lane, u.row, srcYOffset, u.col, gutterScale(srcG), e);
  noteStubRun(ctx, v.lane, v.row, dstYOffset, v.col, gutterScale(dstG), e);
  return {
    edgeId: e.id,
    fromSide: "right",
    toSide: "right",
    pattern: "channel-approach",
    points: [
      { x: portX(e.from, "right"), y: nodeCY(e.from, srcYOffset) },
      { x: gutterX(srcG, "exit", srcRun), y: nodeCY(e.from, srcYOffset) },
      { x: gutterX(srcG, "exit", srcRun), y: poolChannelY(srcGap, srcPoolRun) },
      { x: gutterX(outerG, "exit", outerRun), y: poolChannelY(srcGap, srcPoolRun) },
      { x: gutterX(outerG, "exit", outerRun), y: poolChannelY(dstGap, dstPoolRun) },
      { x: gutterX(dstG, "entry", dstRun), y: poolChannelY(dstGap, dstPoolRun) },
      { x: gutterX(dstG, "entry", dstRun), y: nodeCY(e.to, dstYOffset) },
      { x: portX(e.to, "right"), y: nodeCY(e.to, dstYOffset) }
    ]
  };
}
function planMessageFromTopViaGutter(ctx, e, u, v, gU, chV) {
  const chU = ctx.globalChannel.get(rowKey(u.lane, u.row));
  if (chU === void 0 || !reserveColRun(ctx, u.col, chU, gU, e)) return void 0;
  const g1 = u.col + 1;
  noteLabelNeed(ctx, e, g1);
  const tSrc = allocChannel(ctx, u.lane, u.row, u.col, g1 - 0.5, "below", gU, u.col);
  const rGutter = allocGutter(ctx, g1, "exit", chU, chV);
  const tDst = allocChannel(
    ctx,
    v.lane,
    v.row,
    g1 - 0.5,
    v.col,
    chU < chV ? "above" : "below",
    chU,
    g1 - 0.5
  );
  return {
    edgeId: e.id,
    fromSide: "top",
    toSide: "top",
    pattern: "channel-approach",
    points: [
      { x: nodeCX(e.from), y: portY(e.from, "top") },
      { x: nodeCX(e.from), y: channelY(u.lane, u.row, tSrc) },
      { x: gutterX(g1, "exit", rGutter), y: channelY(u.lane, u.row, tSrc) },
      { x: gutterX(g1, "exit", rGutter), y: channelY(v.lane, v.row, tDst) },
      { x: nodeCX(e.to), y: channelY(v.lane, v.row, tDst) },
      { x: nodeCX(e.to), y: portY(e.to, "top") }
    ]
  };
}
function planPoolMsg(ctx, e) {
  if (e.toPool) {
    const u = cellOf(ctx, e.from);
    const lane2 = blackboxLane(ctx, e.toPool);
    const bandPos2 = ctx.globalRow.get(rowKey(lane2, 0));
    const gU = ctx.globalRow.get(rowKey(u.lane, u.row));
    const below = bandPos2 > gU;
    if (below && bottomFree(u.node) && reserveColRun(ctx, u.col, gU, bandPos2, e)) {
      return {
        edgeId: e.id,
        fromSide: "bottom",
        toSide: "top",
        pattern: "drop",
        points: [
          { x: nodeCX(e.from), y: portY(e.from, "bottom") },
          { x: nodeCX(e.from), y: { t: "laneEdge", lane: lane2, edge: "top" } }
        ]
      };
    }
    const g1 = u.col + 1;
    const run2 = allocGutter(ctx, g1, "exit", gU, bandPos2);
    const srcY = fallbackRightY(e, e.from);
    noteStubRun(ctx, u.lane, u.row, fallbackOffset(e), u.col, gutterScale(g1), e);
    return {
      edgeId: e.id,
      fromSide: "right",
      toSide: below ? "top" : "bottom",
      pattern: "channel-approach",
      points: [
        { x: portX(e.from, "right"), y: srcY },
        { x: gutterX(g1, "exit", run2), y: srcY },
        { x: gutterX(g1, "exit", run2), y: { t: "laneEdge", lane: lane2, edge: below ? "top" : "bottom" } }
      ]
    };
  }
  const v = cellOf(ctx, e.to);
  const lane = blackboxLane(ctx, e.fromPool);
  const bandPos = ctx.globalRow.get(rowKey(lane, 0));
  const gV = ctx.globalRow.get(rowKey(v.lane, v.row));
  const above = bandPos < gV;
  if (!isEventKind(v.node.kind)) {
    if (above && reserveColRun(ctx, v.col, bandPos, gV, e, `#pool:${lane}`)) {
      return {
        edgeId: e.id,
        fromSide: "bottom",
        toSide: "top",
        pattern: "drop",
        points: [
          { x: nodeCX(e.to), y: { t: "laneEdge", lane, edge: "bottom" } },
          { x: nodeCX(e.to), y: portY(e.to, "top") }
        ]
      };
    }
    const chPos2 = ctx.globalChannel.get(rowKey(v.lane, v.row));
    const gx2 = v.col + 1;
    const run2 = allocGutter(ctx, gx2, "exit", bandPos, chPos2);
    const tCh2 = allocChannel(ctx, v.lane, v.row, gx2 - 0.5, v.col, bandPos < chPos2 ? "above" : "below", bandPos, gx2 - 0.5);
    return {
      edgeId: e.id,
      fromSide: above ? "bottom" : "top",
      toSide: "top",
      pattern: "channel-approach",
      points: [
        { x: gutterX(gx2, "exit", run2), y: { t: "laneEdge", lane, edge: above ? "bottom" : "top" } },
        { x: gutterX(gx2, "exit", run2), y: channelY(v.lane, v.row, tCh2) },
        { x: nodeCX(e.to), y: channelY(v.lane, v.row, tCh2) },
        { x: nodeCX(e.to), y: portY(e.to, "top") }
      ]
    };
  }
  const face = above ? "top" : "bottom";
  const poolEdge = above ? "bottom" : "top";
  const belowClear = !cellOccupied(ctx, v.lane, v.row + 1, v.col);
  const faceOpen = face === "top" || eventBottomOpen(ctx, v.node) && belowClear;
  const enter = faceOpen ? face : "top";
  if ((enter === "top" ? above : !above) && reserveColRun(ctx, v.col, bandPos, gV, e, `#pool:${lane}`)) {
    return {
      edgeId: e.id,
      fromSide: poolEdge,
      toSide: enter,
      pattern: "drop",
      points: [
        { x: nodeCX(e.to), y: { t: "laneEdge", lane, edge: poolEdge } },
        { x: nodeCX(e.to), y: portY(e.to, enter) }
      ]
    };
  }
  const gx = v.col + 1;
  if (enter === "bottom") {
    const belowRow = v.row + 1;
    const belowCh = ctx.globalChannel.get(rowKey(v.lane, belowRow));
    if (belowCh !== void 0) {
      const run3 = allocGutter(ctx, gx, "exit", bandPos, belowCh);
      const tCh2 = allocChannel(ctx, v.lane, belowRow, gx - 0.5, v.col, "below", bandPos, gx - 0.5);
      return {
        edgeId: e.id,
        fromSide: poolEdge,
        toSide: "bottom",
        pattern: "channel-approach",
        points: [
          { x: gutterX(gx, "exit", run3), y: { t: "laneEdge", lane, edge: poolEdge } },
          { x: gutterX(gx, "exit", run3), y: channelY(v.lane, belowRow, tCh2) },
          { x: nodeCX(e.to), y: channelY(v.lane, belowRow, tCh2) },
          { x: nodeCX(e.to), y: portY(e.to, "bottom") }
        ]
      };
    }
    const run2 = allocGutter(ctx, gx, "exit", bandPos, gV);
    return {
      edgeId: e.id,
      fromSide: poolEdge,
      toSide: "bottom",
      pattern: "channel-approach",
      points: [
        { x: gutterX(gx, "exit", run2), y: { t: "laneEdge", lane, edge: poolEdge } },
        { x: gutterX(gx, "exit", run2), y: portStubY(e.to, "bottom") },
        { x: nodeCX(e.to), y: portStubY(e.to, "bottom") },
        { x: nodeCX(e.to), y: portY(e.to, "bottom") }
      ]
    };
  }
  const chPos = ctx.globalChannel.get(rowKey(v.lane, v.row));
  const run = allocGutter(ctx, gx, "exit", bandPos, chPos);
  const tCh = allocChannel(ctx, v.lane, v.row, gx - 0.5, v.col, bandPos < chPos ? "above" : "below", bandPos, gx - 0.5);
  return {
    edgeId: e.id,
    fromSide: poolEdge,
    toSide: "top",
    pattern: "channel-approach",
    points: [
      { x: gutterX(gx, "exit", run), y: { t: "laneEdge", lane, edge: poolEdge } },
      { x: gutterX(gx, "exit", run), y: channelY(v.lane, v.row, tCh) },
      { x: nodeCX(e.to), y: channelY(v.lane, v.row, tCh) },
      { x: nodeCX(e.to), y: portY(e.to, "top") }
    ]
  };
}

// src/route/patterns-forward.ts
function planForward(ctx, e) {
  const u = cellOf(ctx, e.from);
  const v = cellOf(ctx, e.to);
  const sameRow = u.lane === v.lane && u.row === v.row;
  const gU = ctx.globalRow.get(rowKey(u.lane, u.row));
  const gV = ctx.globalRow.get(rowKey(v.lane, v.row));
  const rowFree = !nodeBetweenOnRow(ctx, v.lane, v.row, u.col + 1, v.col - 1);
  const rowFreeWide = rowFree && !cellOccupied(ctx, v.lane, v.row, u.col);
  const k = { ctx, e, u, v, sameRow, gU, gV, rowFree, rowFreeWide };
  for (const pattern of FORWARD_PATTERNS) {
    const plan = pattern(k);
    if (plan) return plan;
  }
  return channelApproach(k);
}
function assocDropStraight({ ctx, e, u, v, gU, gV }) {
  if (e.kind !== "assoc") return void 0;
  if (!(u.col === v.col && gV > gU && !isAttachedBoundary(u.node) && reserveColRun(ctx, u.col, gU, gV, e))) return void 0;
  markExclusiveColRun(ctx, u.col);
  return {
    edgeId: e.id,
    fromSide: "bottom",
    toSide: "top",
    pattern: "drop",
    points: verticalLine(e.from, "bottom", e.to, "top")
  };
}
function assocSameColumnSide({ ctx, e, u, v, gU, gV }) {
  if (e.kind !== "assoc" || isDocLike(u.node.kind) || !isDocLike(v.node.kind) || u.col !== v.col || gU === gV) return void 0;
  const outputs = ctx.g.edges.filter((o) => o.kind === "assoc" && o.from === e.from);
  if (!outputs.every((o) => {
    const target = ctx.nodeById.get(o.to);
    return target !== void 0 && isDocLike(target.kind) && target.lane === u.lane && ctx.p.col.get(target.id) === u.col && !ctx.g.edges.some(
      (peer) => peer.id !== o.id && (peer.from === target.id || peer.to === target.id)
    );
  })) return void 0;
  const g1 = u.col + 1;
  noteLabelNeed(ctx, e, g1);
  noteStubRun(ctx, u.lane, u.row, fallbackOffset(e), u.col, gutterScale(g1), e);
  noteRowRun(ctx, v.lane, v.row, v.col, gutterScale(g1), e);
  const run = allocGutter(ctx, g1, "exit", gU, gV);
  const srcY = fallbackRightY(e, e.from);
  return {
    edgeId: e.id,
    fromSide: "right",
    toSide: "right",
    pattern: "row-approach",
    points: [
      { x: portX(e.from, "right"), y: srcY },
      { x: gutterX(g1, "exit", run), y: srcY },
      { x: gutterX(g1, "exit", run), y: portY(e.to, "right") },
      { x: portX(e.to, "right"), y: portY(e.to, "right") }
    ]
  };
}
function assocRiseStraight({ ctx, e, u, v, gU, gV }) {
  if (e.kind !== "assoc") return void 0;
  if (!(u.col === v.col && gV < gU && isDocLike(u.node.kind) && !isDocLike(v.node.kind) && faceQuiet(ctx, v.node.id, "bottom", e) && bottomOutFree(ctx, v, gV) && (bottomFree(v.node) || eventBottomOpen(ctx, v.node)) && // 文書の上辺は行違いの書き手(drop / チャネル降下)が使い得る。計画済みなら入口面で判定し、
  // 未計画なら同一行の書き手(左入り)だけを許す
  !ctx.g.edges.some((o) => {
    if (o.id === e.id || o.kind !== "assoc" || o.to !== u.node.id) return false;
    const done = ctx.planned.get(o.id);
    if (done) return done.toSide === "top";
    const w = ctx.nodeById.get(o.from);
    return !w || w.lane !== u.lane || ctx.p.row.get(w.id) !== u.row;
  }) && reserveColRun(ctx, u.col, gV, gU, e))) return void 0;
  markExclusiveColRun(ctx, u.col);
  return {
    edgeId: e.id,
    fromSide: "top",
    toSide: "bottom",
    pattern: "drop",
    points: verticalLine(e.from, "top", e.to, "bottom")
  };
}
function assocIntoNonDoc({ ctx, e, u, v, gU, gV }) {
  if (e.kind !== "assoc" || isDocLike(v.node.kind)) return void 0;
  return planRowThenColumn(ctx, e, u, v, gU, gV) ?? planIntoTop(ctx, e, u, v, gU);
}
function assocDropToDoc({ ctx, e, u, v, gU, gV, rowFree }) {
  if (e.kind !== "assoc") return void 0;
  const otherAssoc = ctx.g.edges.some(
    (o) => o.kind === "assoc" && o.id !== e.id && o.to === e.from
  );
  if (!(gV > gU && v.col > u.col && otherAssoc && !cellOccupied(ctx, v.lane, v.row, u.col) && rowFree && reserveColRun(ctx, u.col, gU, gV, e))) return void 0;
  noteRowRun(ctx, v.lane, v.row, u.col, v.col, e);
  return {
    edgeId: e.id,
    fromSide: "bottom",
    toSide: "left",
    pattern: "drop",
    points: [
      { x: nodeCX(e.from), y: portY(e.from, "bottom") },
      { x: nodeCX(e.from), y: rowMidY(v.lane, v.row) },
      { x: portX(e.to, "left"), y: portY(e.to, "left") }
    ]
  };
}
function assocRailBelow({ ctx, e, u, v, gU, gV }) {
  if (e.kind !== "assoc") return void 0;
  if (!(v.node.kind === "doc" && u.col === v.col && gV > gU && u.node.kind === "task" && railClear(ctx, u.col, gU, gV) && !ctx.g.edges.some((o) => o.id !== e.id && o.to === u.node.id && o.kind !== "seq"))) return void 0;
  const rail = nodeCX(e.from, 28);
  return {
    edgeId: e.id,
    fromSide: "bottom",
    toSide: "right",
    pattern: "row-approach",
    points: [
      { x: nodeCX(e.from), y: portY(e.from, "bottom") },
      { x: nodeCX(e.from), y: portStubY(e.from, "bottom") },
      { x: rail, y: portStubY(e.from, "bottom") },
      { x: rail, y: portY(e.to, "right") },
      { x: portX(e.to, "right"), y: portY(e.to, "right") }
    ]
  };
}
function assocRailCoWriter({ ctx, e, u, v, gU, gV }) {
  if (e.kind !== "assoc") return void 0;
  const coWriterHere = ctx.g.edges.some(
    (other) => other.kind === "assoc" && other.to === e.to && other.from !== e.from && ctx.p.col.get(other.from) === v.col
  );
  const adjacentPeer = occupantAt(ctx, v.lane, v.row, u.col);
  const adjacentFour = v.col === u.col + 1 && adjacentPeer !== void 0 && ctx.g.edges.some((other) => other.from === adjacentPeer && other.to === e.to);
  if (!(v.node.kind === "doc" && gV > gU && u.lane === v.lane && u.col < v.col && v.col - u.col <= 2 && coWriterHere && !adjacentFour && railClear(ctx, v.col, gU, gV))) return void 0;
  const rail = nodeCX(e.to, 48);
  return {
    edgeId: e.id,
    fromSide: "bottom",
    toSide: "right",
    pattern: "row-approach",
    points: [
      { x: nodeCX(e.from), y: portY(e.from, "bottom") },
      { x: nodeCX(e.from), y: portStubY(e.from, "bottom") },
      { x: rail, y: portStubY(e.from, "bottom") },
      { x: rail, y: portY(e.to, "right") },
      { x: portX(e.to, "right"), y: portY(e.to, "right") }
    ]
  };
}
function assocRowThenColumn({ ctx, e, u, v, gU, gV, sameRow }) {
  if (e.kind !== "assoc" || sameRow) return void 0;
  return planRowThenColumn(ctx, e, u, v, gU, gV);
}
function messageIntoBoundary({ ctx, e, u, v, gU, gV }) {
  if (e.kind !== "msg" || !isAttachedBoundary(v.node)) return void 0;
  return planIntoBoundary(ctx, e, u, v, gU, gV);
}
function messageAcrossPools({ ctx, e, u, v }) {
  if (e.kind !== "msg") return void 0;
  const poolPair = poolPairIndices(ctx, u, v);
  if (poolPair && Math.abs(poolPair[0] - poolPair[1]) > 1) {
    return planAcrossPoolExterior(ctx, e, u, v, poolPair[0], poolPair[1]);
  }
  const poolGap = adjacentPoolGap(ctx, u, v);
  if (poolGap !== void 0) return planAcrossPoolGap(ctx, e, u, v, poolGap);
  return void 0;
}
function messageDownward({ ctx, e, u, v, gU, gV }) {
  if (e.kind !== "msg" || !(gV > gU && bottomFree(u.node))) return void 0;
  const chV = ctx.globalChannel.get(rowKey(v.lane, v.row));
  if (u.col === v.col && !isAttachedBoundary(u.node) && reserveColRun(ctx, u.col, gU, gV, e)) {
    markExclusiveColRun(ctx, u.col);
    return {
      edgeId: e.id,
      fromSide: "bottom",
      toSide: "top",
      pattern: "drop",
      points: verticalLine(e.from, "bottom", e.to, "top")
    };
  }
  if (!cellOccupied(ctx, v.lane, v.row, u.col) && reserveColRun(ctx, u.col, gU, chV, e)) {
    const tCh = allocChannel(ctx, v.lane, v.row, u.col, v.col, "above", gU, u.col);
    return {
      edgeId: e.id,
      fromSide: "bottom",
      toSide: "top",
      pattern: "channel-approach",
      points: verticalZ(e.from, "bottom", channelY(v.lane, v.row, tCh), e.to, "top")
    };
  }
  if (hasSequenceOut(ctx, e.from)) return planFromBottomViaGutter(ctx, e, u, v, gU, chV);
  return void 0;
}
function messageUpward({ ctx, e, u, v, gU, gV }) {
  if (e.kind !== "msg" || !(gV < gU && topFree(ctx, u))) return void 0;
  const chV = ctx.globalChannel.get(rowKey(v.lane, v.row));
  if (!cellOccupied(ctx, v.lane, v.row, u.col) && !(v.row > 0 && cellOccupied(ctx, v.lane, v.row - 1, u.col)) && reserveColRun(ctx, u.col, chV, gU, e)) {
    const tCh = allocChannel(ctx, v.lane, v.row, u.col, v.col, "below", gU, u.col);
    return {
      edgeId: e.id,
      fromSide: "top",
      toSide: "top",
      pattern: "channel-approach",
      points: verticalZ(e.from, "top", channelY(v.lane, v.row, tCh), e.to, "top")
    };
  }
  return planMessageFromTopViaGutter(ctx, e, u, v, gU, chV);
}
function messageBottomStub({ ctx, e, u, v, gU }) {
  if (e.kind !== "msg" || !(bottomFree(u.node) && hasSequenceOut(ctx, e.from))) return void 0;
  const chV = ctx.globalChannel.get(rowKey(v.lane, v.row));
  return planFromBottomViaGutter(ctx, e, u, v, gU, chV);
}
function messageIntoTop({ ctx, e, u, v, gU }) {
  if (e.kind !== "msg") return void 0;
  return planIntoTop(ctx, e, u, v, gU);
}
function boundarySameRow({ ctx, e, u, v, gU, gV, sameRow, rowFree }) {
  if (!(sameRow && rowFree && isAttachedBoundary(u.node) && u.col < v.col && (e.kind === "seq" || e.kind === "assoc"))) return void 0;
  const gx = v.col;
  const run = allocGutter(ctx, gx, "entry", gU, gV);
  const dstY = e.kind === "seq" ? portY(e.to, "left") : nodeCY(e.to, -10);
  noteLabelNeed(ctx, e, u.col + 1);
  noteRowRun(ctx, v.lane, v.row, gutterScale(gx), v.col, e);
  return {
    edgeId: e.id,
    fromSide: "right",
    toSide: "left",
    pattern: "row-approach",
    points: [
      { x: portX(e.from, "right"), y: portY(e.from, "right") },
      { x: gutterX(gx, "entry", run), y: portY(e.from, "right") },
      { x: gutterX(gx, "entry", run), y: dstY },
      { x: portX(e.to, "left"), y: dstY }
    ]
  };
}
function directSequence({ ctx, e, u, v, sameRow, rowFree }) {
  if (!(sameRow && rowFree && e.kind === "seq")) return void 0;
  noteLabelNeed(ctx, e, u.col + 1);
  noteRowRun(ctx, u.lane, u.row, u.col, v.col, e);
  return {
    edgeId: e.id,
    fromSide: "right",
    toSide: "left",
    pattern: "direct",
    points: [
      { x: portX(e.from, "right"), y: portY(e.from, "right") },
      { x: portX(e.to, "left"), y: portY(e.to, "left") }
    ]
  };
}
function directAssoc({ ctx, e, u, v, sameRow, rowFree }) {
  if (!(sameRow && rowFree && e.kind === "assoc" && u.col < v.col)) return void 0;
  noteLabelNeed(ctx, e, u.col + 1);
  return {
    edgeId: e.id,
    fromSide: "right",
    toSide: "left",
    pattern: "direct",
    points: [
      { x: portX(e.from, "right"), y: nodeCY(e.from, -10) },
      { x: portX(e.to, "left"), y: nodeCY(e.to, -10) }
    ]
  };
}
function gatewayDetourSameRow({ ctx, e, u, v, gU, gV, sameRow, rowFree }) {
  if (!(ctx.optimizeReadability && e.kind === "seq" && isGw(u.node) && !e.onSpine && sameRow && v.col > u.col && !rowFree)) return void 0;
  const useBelow = alternativeBelow(ctx, u);
  const channelRow = useBelow ? u.row + 1 : u.row;
  const channelPos = ctx.globalChannel.get(rowKey(u.lane, channelRow));
  const sourceFree = useBelow ? true : topFree(ctx, u);
  const targetFree = useBelow ? bottomFree(v.node) && noDownwardOut(ctx, v, gV) && !needsBottomMessagePort(ctx, v.node.id) : true;
  if (!(channelPos !== void 0 && sourceFree && targetFree && reserveColRun(ctx, u.col, gU, channelPos, e) && reserveColRun(ctx, v.col, gV, channelPos, e))) return void 0;
  const side = useBelow ? "bottom" : "top";
  const tCh = allocChannel(
    ctx,
    u.lane,
    channelRow,
    u.col,
    v.col,
    useBelow ? "above" : "below",
    gU,
    u.col
  );
  return {
    edgeId: e.id,
    fromSide: side,
    toSide: side,
    pattern: "channel-approach",
    points: verticalZ(e.from, side, channelY(u.lane, channelRow, tCh), e.to, side)
  };
}
function rise({ ctx, e, u, v, gU, gV, rowFree }) {
  if (!(ctx.optimizeReadability && isGw(u.node) && !e.onSpine && gV < gU && !isGw(v.node) && topFree(ctx, u) && rowFree && !cellOccupied(ctx, v.lane, v.row, u.col) && canReserveRowRun(ctx, v.lane, v.row, u.col, v.col, e.from, e.to) && reserveColRun(ctx, u.col, gV, gU, e))) return void 0;
  noteRowRun(ctx, v.lane, v.row, u.col, v.col, e);
  return {
    edgeId: e.id,
    fromSide: "top",
    toSide: "left",
    pattern: "rise",
    points: [
      { x: nodeCX(e.from), y: portY(e.from, "top") },
      { x: nodeCX(e.from), y: rowMidY(v.lane, v.row) },
      { x: portX(e.to, "left"), y: portY(e.to, "left") }
    ]
  };
}
function gatewayNorthRowApproach({ ctx, e, u, v, gU, gV, rowFreeWide }) {
  if (!(ctx.optimizeReadability && isGw(u.node) && !e.onSpine && gV < gU && topFree(ctx, u) && rowFreeWide)) return void 0;
  const chU = ctx.globalChannel.get(rowKey(u.lane, u.row));
  if (!(canReserveRowRun(ctx, v.lane, v.row, gutterScale(u.col + 1), v.col, e.from, e.to) && reserveColRun(ctx, u.col, chU, gU, e))) return void 0;
  const g1 = u.col + 1;
  noteLabelNeed(ctx, e, g1);
  noteRowRun(ctx, v.lane, v.row, gutterScale(g1), v.col, e);
  const tSrc = allocChannel(ctx, u.lane, u.row, u.col, g1 - 0.5, "below", gU, u.col);
  const r1 = allocGutter(ctx, g1, "exit", chU, gV);
  return {
    edgeId: e.id,
    fromSide: "top",
    toSide: "left",
    pattern: "row-approach",
    points: [
      { x: nodeCX(e.from), y: portY(e.from, "top") },
      { x: nodeCX(e.from), y: channelY(u.lane, u.row, tSrc) },
      { x: gutterX(g1, "exit", r1), y: channelY(u.lane, u.row, tSrc) },
      { x: gutterX(g1, "exit", r1), y: rowMidY(v.lane, v.row) },
      { x: portX(e.to, "left"), y: portY(e.to, "left") }
    ]
  };
}
function gatewayDownward({ ctx, e, u, v, gU, gV, rowFree }) {
  if (!(isGw(u.node) && !e.onSpine && gV > gU)) return void 0;
  if (!isGw(v.node) && !cellOccupied(ctx, v.lane, v.row, u.col) && rowFree && reserveColRun(ctx, u.col, gU, gV, e)) {
    noteRowRun(ctx, v.lane, v.row, u.col, v.col, e);
    return {
      edgeId: e.id,
      fromSide: "bottom",
      toSide: "left",
      pattern: "drop",
      points: [
        { x: nodeCX(e.from), y: portY(e.from, "bottom") },
        { x: nodeCX(e.from), y: rowMidY(v.lane, v.row) },
        { x: portX(e.to, "left"), y: portY(e.to, "left") }
      ]
    };
  }
  const chV = ctx.globalChannel.get(rowKey(v.lane, v.row));
  if (!cellOccupied(ctx, v.lane, v.row, u.col) && reserveColRun(ctx, u.col, gU, chV, e)) {
    const tCh = allocChannel(ctx, v.lane, v.row, u.col, v.col, "above", gU, u.col);
    return {
      edgeId: e.id,
      fromSide: "bottom",
      toSide: "top",
      pattern: "channel-approach",
      points: verticalZ(e.from, "bottom", channelY(v.lane, v.row, tCh), e.to, "top")
    };
  }
  return planFromBottomViaGutter(ctx, e, u, v, gU, chV);
}
function intoGatewayFromOtherRow({ ctx, e, u, v, gU, gV, sameRow }) {
  if (!(!sameRow && isGw(v.node))) return void 0;
  const l = planRowThenColumn(ctx, e, u, v, gU, gV);
  if (l) return l;
  if (!westFree(ctx, v, e)) return planIntoTop(ctx, e, u, v, gU);
  return void 0;
}
function intoEventFromBelow({ ctx, e, u, v, gU, gV, sameRow }) {
  if (!(!sameRow && isEventKind(v.node.kind) && gU > gV && eventBottomOpen(ctx, v.node))) return void 0;
  return planRowThenColumn(ctx, e, u, v, gU, gV) ?? planIntoTop(ctx, e, u, v, gU);
}
function noteExitLabel({ ctx, e, u }) {
  noteLabelNeed(ctx, e, u.col + 1);
  return void 0;
}
function rowApproach({ ctx, e, u, v, gU, gV, sameRow, rowFreeWide }) {
  const g1 = u.col + 1;
  const boundaryExit = e.kind === "seq" && isAttachedBoundary(u.node);
  const boundaryOffset = u.node.boundarySide === "top" ? -100 : 100;
  if (!(rowFreeWide && !sameRow && u.col < v.col && canReserveRowRun(ctx, v.lane, v.row, gutterScale(g1), v.col, e.from, e.to) && (e.kind !== "seq" || boundaryExit || canReserveRowRun(ctx, u.lane, u.row, u.col, gutterScale(g1), e.from, e.to)) && (!boundaryExit || reserveStubRun(ctx, u.lane, u.row, boundaryOffset, u.col, gutterScale(g1), e)))) return void 0;
  if (boundaryExit) {
  } else if (e.kind === "seq") noteRowRun(ctx, u.lane, u.row, u.col, gutterScale(g1), e);
  else noteStubRun(ctx, u.lane, u.row, fallbackOffset(e), u.col, gutterScale(g1), e);
  noteRowRun(ctx, v.lane, v.row, gutterScale(g1), v.col, e);
  const run = allocGutter(ctx, g1, "exit", gU, gV);
  const srcY = fallbackRightY(e, e.from);
  return {
    edgeId: e.id,
    fromSide: "right",
    toSide: "left",
    pattern: "row-approach",
    points: [
      { x: portX(e.from, "right"), y: srcY },
      { x: gutterX(g1, "exit", run), y: srcY },
      { x: gutterX(g1, "exit", run), y: rowMidY(v.lane, v.row) },
      { x: portX(e.to, "left"), y: portY(e.to, "left") }
    ]
  };
}
function adjacentConvergingAssoc({ ctx, e, u, v, gU, gV, sameRow }) {
  const g1 = u.col + 1;
  const adjacentPeer = occupantAt(ctx, v.lane, v.row, u.col);
  if (!(e.kind === "assoc" && !isDocLike(u.node.kind) && v.node.kind === "doc" && u.lane === v.lane && !sameRow && v.col === g1 && adjacentPeer !== void 0 && ctx.g.edges.some((other) => other.from === adjacentPeer && other.to === e.to))) return void 0;
  noteRowRun(ctx, v.lane, v.row, gutterScale(v.col), v.col, e);
  noteStubRun(ctx, u.lane, u.row, fallbackOffset(e), u.col, gutterScale(v.col), e);
  const run = allocGutter(ctx, v.col, "entry", gU, gV);
  const srcY = fallbackRightY(e, e.from);
  return {
    edgeId: e.id,
    fromSide: "right",
    toSide: "left",
    pattern: "row-approach",
    points: [
      { x: portX(e.from, "right"), y: srcY },
      { x: gutterX(v.col, "entry", run), y: srcY },
      { x: gutterX(v.col, "entry", run), y: rowMidY(v.lane, v.row) },
      { x: portX(e.to, "left"), y: portY(e.to, "left") }
    ]
  };
}
function channelApproach({ ctx, e, u, v, gU, gV }) {
  const g1 = u.col + 1;
  const chPos = ctx.globalChannel.get(rowKey(v.lane, v.row));
  const r1 = allocGutter(ctx, g1, "exit", gU, chPos);
  const tCh = allocChannel(ctx, v.lane, v.row, g1 - 0.5, v.col - 0.5, gU < chPos ? "above" : "below", gU, g1 - 0.5);
  const gv = v.col;
  const r2 = allocGutter(ctx, gv, "entry", chPos, gV);
  if (e.kind === "seq") noteRowRun(ctx, u.lane, u.row, u.col, gutterScale(g1), e);
  else noteStubRun(ctx, u.lane, u.row, fallbackOffset(e), u.col, gutterScale(g1), e);
  noteRowRun(ctx, v.lane, v.row, gutterScale(gv), v.col, e);
  const srcY = fallbackRightY(e, e.from);
  return {
    edgeId: e.id,
    fromSide: "right",
    toSide: "left",
    pattern: "channel-approach",
    points: [
      { x: portX(e.from, "right"), y: srcY },
      { x: gutterX(g1, "exit", r1), y: srcY },
      { x: gutterX(g1, "exit", r1), y: channelY(v.lane, v.row, tCh) },
      { x: gutterX(gv, "entry", r2), y: channelY(v.lane, v.row, tCh) },
      { x: gutterX(gv, "entry", r2), y: rowMidY(v.lane, v.row) },
      { x: portX(e.to, "left"), y: portY(e.to, "left") }
    ]
  };
}
var FORWARD_PATTERNS = [
  alignedHandoff,
  assocDropStraight,
  assocSameColumnSide,
  assocRiseStraight,
  assocIntoNonDoc,
  assocDropToDoc,
  assocRailBelow,
  assocRailCoWriter,
  assocRowThenColumn,
  messageIntoBoundary,
  messageAcrossPools,
  messageDownward,
  messageUpward,
  messageBottomStub,
  messageIntoTop,
  boundarySameRow,
  directSequence,
  directAssoc,
  gatewayDetourSameRow,
  rise,
  gatewayNorthRowApproach,
  gatewayDownward,
  intoGatewayFromOtherRow,
  intoEventFromBelow,
  noteExitLabel,
  rowApproach,
  adjacentConvergingAssoc
];
function planFromBottomViaGutter(ctx, e, u, v, gU, chV) {
  const g1 = u.col + 1;
  noteLabelNeed(ctx, e, g1);
  const rGutter = allocGutter(ctx, g1, "exit", gU, chV);
  const tDst = allocChannel(
    ctx,
    v.lane,
    v.row,
    g1 - 0.5,
    v.col,
    gU < chV ? "above" : "below",
    gU,
    g1 - 0.5
  );
  return {
    edgeId: e.id,
    fromSide: "bottom",
    toSide: "top",
    pattern: "channel-approach",
    points: [
      { x: nodeCX(e.from), y: portY(e.from, "bottom") },
      { x: nodeCX(e.from), y: portStubY(e.from, "bottom") },
      { x: gutterX(g1, "exit", rGutter), y: portStubY(e.from, "bottom") },
      { x: gutterX(g1, "exit", rGutter), y: channelY(v.lane, v.row, tDst) },
      { x: nodeCX(e.to), y: channelY(v.lane, v.row, tDst) },
      { x: nodeCX(e.to), y: portY(e.to, "top") }
    ]
  };
}
function planIntoTop(ctx, e, u, v, gU) {
  const vRowPos = ctx.globalRow.get(rowKey(v.lane, v.row));
  const fromBelow = gU > vRowPos;
  const chBelowKey = rowKey(v.lane, v.row + 1);
  const canEnterBottom = fromBelow && ctx.globalChannel.has(chBelowKey) && bottomOutFree(ctx, v, vRowPos) && !cellOccupied(ctx, v.lane, v.row + 1, v.col) && (bottomFree(v.node) || eventBottomOpen(ctx, v.node)) && !needsBottomMessagePort(ctx, v.node.id);
  const farTargetGutter = ctx.optimizeReadability && fromBelow && !canEnterBottom && u.lane === v.lane && u.col < v.col && !nodeBetweenOnRow(ctx, u.lane, u.row, u.col + 1, v.col);
  const g1 = farTargetGutter ? v.col + 1 : u.col + 1;
  noteLabelNeed(ctx, e, g1);
  if (e.kind === "seq") noteRowRun(ctx, u.lane, u.row, u.col, gutterScale(g1), e);
  else noteStubRun(ctx, u.lane, u.row, fallbackOffset(e), u.col, gutterScale(g1), e);
  if (canEnterBottom) {
    const chB = ctx.globalChannel.get(chBelowKey);
    const r12 = allocGutter(ctx, g1, farTargetGutter ? "entry" : "exit", gU, chB);
    const tCh2 = allocChannel(ctx, v.lane, v.row + 1, g1 - 0.5, v.col, "below", gU, g1 - 0.5);
    const srcY2 = fallbackRightY(e, e.from);
    return {
      edgeId: e.id,
      fromSide: "right",
      toSide: "bottom",
      pattern: "channel-approach",
      points: [
        { x: portX(e.from, "right"), y: srcY2 },
        { x: gutterX(g1, farTargetGutter ? "entry" : "exit", r12), y: srcY2 },
        { x: gutterX(g1, farTargetGutter ? "entry" : "exit", r12), y: channelY(v.lane, v.row + 1, tCh2) },
        { x: nodeCX(e.to), y: channelY(v.lane, v.row + 1, tCh2) },
        { x: nodeCX(e.to), y: portY(e.to, "bottom") }
      ]
    };
  }
  if (fromBelow && isEventKind(v.node.kind) && eventBottomOpen(ctx, v.node) && !needsBottomMessagePort(ctx, v.node.id)) {
    const side = farTargetGutter ? "entry" : "exit";
    const run = allocGutter(ctx, g1, side, gU, vRowPos);
    const srcY2 = fallbackRightY(e, e.from);
    return {
      edgeId: e.id,
      fromSide: "right",
      toSide: "bottom",
      pattern: "channel-approach",
      points: [
        { x: portX(e.from, "right"), y: srcY2 },
        { x: gutterX(g1, side, run), y: srcY2 },
        { x: gutterX(g1, side, run), y: portStubY(e.to, "bottom") },
        { x: nodeCX(e.to), y: portStubY(e.to, "bottom") },
        { x: nodeCX(e.to), y: portY(e.to, "bottom") }
      ]
    };
  }
  const chPos = ctx.globalChannel.get(rowKey(v.lane, v.row));
  const gutterSide = farTargetGutter ? "entry" : "exit";
  const r1 = allocGutter(ctx, g1, gutterSide, gU, chPos);
  const tCh = allocChannel(ctx, v.lane, v.row, g1 - 0.5, v.col, gU < chPos ? "above" : "below", gU, g1 - 0.5);
  const srcY = fallbackRightY(e, e.from);
  return {
    edgeId: e.id,
    fromSide: "right",
    toSide: "top",
    pattern: "channel-approach",
    points: [
      { x: portX(e.from, "right"), y: srcY },
      { x: gutterX(g1, gutterSide, r1), y: srcY },
      { x: gutterX(g1, gutterSide, r1), y: channelY(v.lane, v.row, tCh) },
      { x: nodeCX(e.to), y: channelY(v.lane, v.row, tCh) },
      { x: nodeCX(e.to), y: portY(e.to, "top") }
    ]
  };
}
function planRowThenColumn(ctx, e, u, v, gU, gV) {
  if (gU === gV || v.col <= u.col) return void 0;
  if (isGw(u.node) && !e.onSpine) return void 0;
  if (isAttachedBoundary(u.node) || isAttachedBoundary(v.node)) return void 0;
  if (isDocLike(v.node.kind) && e.kind !== "assoc") return void 0;
  if (nodeBetweenOnRow(ctx, u.lane, u.row, u.col + 1, v.col)) return void 0;
  const fromBelow = gU > gV;
  const side = fromBelow ? "bottom" : "top";
  if (fromBelow) {
    if (!bottomOutFree(ctx, v, gV) || needsBottomMessagePort(ctx, v.node.id)) return void 0;
    if (!(bottomFree(v.node) || eventBottomOpen(ctx, v.node))) return void 0;
    if (v.node.kind !== "task" && !isDocLike(v.node.kind) && eventHasBottomOut(ctx, v.node.id)) return void 0;
  } else if (isEventKind(v.node.kind) && e.kind === "seq") {
    return void 0;
  }
  if (!canReserveRowRun(ctx, u.lane, u.row, u.col, v.col, e.from, e.to)) return void 0;
  if (!reserveColRun(ctx, v.col, gU, gV, e)) return void 0;
  noteRowRun(ctx, u.lane, u.row, u.col, v.col, e);
  noteLabelNeed(ctx, e, u.col + 1);
  const srcY = fallbackRightY(e, e.from);
  return {
    edgeId: e.id,
    fromSide: "right",
    toSide: side,
    pattern: "row-column",
    points: [
      { x: portX(e.from, "right"), y: srcY },
      { x: nodeCX(e.to), y: srcY },
      { x: nodeCX(e.to), y: portY(e.to, side) }
    ]
  };
}
function alignedHandoff({ ctx, e, u, v, gU, gV }) {
  if (e.kind !== "seq" || u.lane === v.lane || u.col !== v.col || !reserveColRun(ctx, u.col, gU, gV, e)) return void 0;
  markExclusiveColRun(ctx, u.col);
  const fromSide = gU < gV ? "bottom" : "top";
  const toSide = gU < gV ? "top" : "bottom";
  return {
    edgeId: e.id,
    fromSide,
    toSide,
    pattern: gU < gV ? "drop" : "rise",
    points: verticalLine(e.from, fromSide, e.to, toSide)
  };
}

// src/route/patterns-return.ts
function planReturn(ctx, e, preferTarget = false) {
  const u = cellOf(ctx, e.from);
  const v = cellOf(ctx, e.to);
  const gU = ctx.globalRow.get(rowKey(u.lane, u.row));
  const gV = ctx.globalRow.get(rowKey(v.lane, v.row));
  if (ctx.optimizeReadability && !preferTarget) {
    const outerRow = gV < gU ? u.row + 1 : gV > gU ? u.row : u.row + 1;
    const outer = ctx.globalChannel.get(rowKey(u.lane, outerRow));
    const targetSide = outer !== void 0 && outer < gV ? "top" : "bottom";
    const targetDirect = targetSide === "top" || bottomFree(v.node) && noDownwardOut(ctx, v, gV) && !needsBottomMessagePort(ctx, v.node.id);
    if (outer !== void 0 && targetDirect && reserveColRun(ctx, v.col, outer, gV, e)) {
      const gup2 = u.col + 1;
      const sourceSide = outer < gU ? "top" : "bottom";
      const sourceDirect = !isAttachedBoundary(u.node) && (sourceSide === "top" ? topFree(ctx, u) : bottomFree(u.node));
      if (sourceDirect && reserveColRun(ctx, u.col, outer, gU, e)) {
        const t3 = allocChannel(
          ctx,
          u.lane,
          outerRow,
          v.col,
          u.col,
          outer < gU ? "below" : "above",
          gU,
          u.col
        );
        return {
          edgeId: e.id,
          fromSide: sourceSide,
          toSide: targetSide,
          pattern: "return",
          points: verticalZ(e.from, sourceSide, channelY(u.lane, outerRow, t3), e.to, targetSide)
        };
      }
      const rUp2 = allocGutter(ctx, gup2, "exit", gU, outer);
      const t2 = allocChannel(
        ctx,
        u.lane,
        outerRow,
        v.col,
        gup2 - 0.5,
        outer < gU ? "below" : "above",
        gU,
        gup2 - 0.5
      );
      const srcY2 = fallbackRightY(e, e.from);
      if (e.kind === "seq") noteRowRun(ctx, u.lane, u.row, u.col, gutterScale(gup2), e);
      else noteStubRun(ctx, u.lane, u.row, fallbackOffset(e), u.col, gutterScale(gup2), e);
      return {
        edgeId: e.id,
        fromSide: "right",
        toSide: targetSide,
        pattern: "return",
        points: [
          { x: portX(e.from, "right"), y: srcY2 },
          { x: gutterX(gup2, "exit", rUp2), y: srcY2 },
          { x: gutterX(gup2, "exit", rUp2), y: channelY(u.lane, outerRow, t2) },
          { x: nodeCX(e.to), y: channelY(u.lane, outerRow, t2) },
          { x: nodeCX(e.to), y: portY(e.to, targetSide) }
        ]
      };
    }
  }
  const chV = ctx.globalChannel.get(rowKey(v.lane, v.row));
  if (chV === gU - 1 && !isAttachedBoundary(u.node) && topFree(ctx, u) && reserveColRun(ctx, u.col, chV, gU, e)) {
    const t2 = allocChannel(ctx, v.lane, v.row, v.col, u.col, "below", gU, u.col);
    return {
      edgeId: e.id,
      fromSide: "top",
      toSide: "top",
      pattern: "return",
      points: verticalZ(e.from, "top", channelY(v.lane, v.row, t2), e.to, "top")
    };
  }
  if ((ctx.optimizeReadability || !isGw(u.node)) && e.kind === "seq" && chV < gU && !isAttachedBoundary(u.node) && topFree(ctx, u) && !cellOccupied(ctx, v.lane, v.row, u.col) && !(v.row > 0 && cellOccupied(ctx, v.lane, v.row - 1, u.col)) && reserveColRun(ctx, u.col, chV, gU, e)) {
    const t2 = allocChannel(ctx, v.lane, v.row, v.col, u.col, "below", gU, u.col);
    return {
      edgeId: e.id,
      fromSide: "top",
      toSide: "top",
      pattern: "return",
      points: verticalZ(e.from, "top", channelY(v.lane, v.row, t2), e.to, "top")
    };
  }
  const gup = u.col + 1;
  const rUp = allocGutter(ctx, gup, "exit", gU, chV);
  const t = allocChannel(ctx, v.lane, v.row, v.col, gup - 0.5, gU < chV ? "above" : "below", gU, gup - 0.5);
  const srcY = fallbackRightY(e, e.from);
  if (e.kind === "seq") noteRowRun(ctx, u.lane, u.row, u.col, gutterScale(gup), e);
  else noteStubRun(ctx, u.lane, u.row, fallbackOffset(e), u.col, gutterScale(gup), e);
  return {
    edgeId: e.id,
    fromSide: "right",
    toSide: "top",
    pattern: "return",
    points: [
      { x: portX(e.from, "right"), y: srcY },
      { x: gutterX(gup, "exit", rUp), y: srcY },
      { x: gutterX(gup, "exit", rUp), y: channelY(v.lane, v.row, t) },
      { x: nodeCX(e.to), y: channelY(v.lane, v.row, t) },
      { x: nodeCX(e.to), y: portY(e.to, "top") }
    ]
  };
}

// src/route/tracks.ts
function separateSharedEntries(ctx, plans, poolGapRunTrack) {
  const edgeById = new Map(ctx.g.edges.map((e) => [e.id, e]));
  const ladderRank = (plan, ownId, peerCol) => {
    const pt = plan.points.find((q) => q.y.t === "poolChannel");
    if (!pt || pt.y.t !== "poolChannel") return 0;
    const t = poolGapRunTrack.get(pt.y.run) ?? 0;
    const ownPool = ctx.pools.indexOfNode(ownId);
    if (ownPool === void 0) return 0;
    const isUpper = ownPool === pt.y.gap;
    const dir = Math.sign(peerCol - (ctx.p.col.get(ownId) ?? 0));
    const closeness = isUpper ? -t : t;
    return dir * closeness;
  };
  const hasCorridorRun = (plan) => plan.points.some((q) => q.y.t === "poolChannel");
  const groups = /* @__PURE__ */ new Map();
  const add2 = (nodeId, side, axis, slot) => {
    const key2 = `${nodeId}:${side}`;
    const group2 = groups.get(key2) ?? { axis, nodeId, slots: [] };
    group2.slots.push(slot);
    groups.set(key2, group2);
  };
  for (const plan of plans) {
    const e = edgeById.get(plan.edgeId);
    if (!e) continue;
    const toKind = ctx.nodeById.get(e.to)?.kind;
    if (e.kind !== "seq") {
      const boxLike = toKind === "task" || toKind === "doc" || toKind === "store" || toKind === "note";
      if (boxLike && (plan.toSide === "top" || plan.toSide === "bottom")) {
        const a = plan.points.at(-2)?.x, b = plan.points.at(-1)?.x;
        if (a?.t === "nodeCX" && b?.t === "nodeCX" && a.id === e.to && b.id === e.to) {
          add2(e.to, plan.toSide, "x", { plan, end: "to" });
        }
      } else if ((toKind === "doc" || toKind === "store" || toKind === "note") && (plan.toSide === "left" || plan.toSide === "right")) {
        const b = plan.points.at(-1)?.y;
        if (plan.points.length >= 3 && b?.t === "portY" && b.id === e.to && b.side === plan.toSide) {
          add2(e.to, plan.toSide, "y", { plan, end: "to" });
        }
      }
      if (ctx.nodeById.get(e.from)?.kind === "task" && (plan.fromSide === "bottom" || plan.fromSide === "top")) {
        const a = plan.points[0]?.x, b = plan.points[1]?.x;
        if (a?.t === "nodeCX" && b?.t === "nodeCX" && a.id === e.from && b.id === e.from) {
          add2(e.from, plan.fromSide, "x", { plan, end: "from" });
        }
      }
    }
    if (toKind && (isGatewayKind(toKind) || isEventKind(toKind))) {
      if (plan.toSide === "top" || plan.toSide === "bottom") {
        const a = plan.points.at(-2)?.x, b = plan.points.at(-1)?.x;
        const stub = a?.t === "nodeCX" && b?.t === "nodeCX" && a.id === e.to && b.id === e.to;
        const eventFace = isEventKind(toKind);
        if (stub && (eventFace || e.kind === "seq" && plan.points.length >= 4)) {
          add2(e.to, plan.toSide, "x", { plan, end: "to" });
        }
      } else if (e.kind === "seq" && plan.points.length >= 4 && (plan.toSide === "left" || plan.toSide === "right")) {
        add2(e.to, plan.toSide, "y", { plan, end: "to" });
      }
    }
  }
  for (const { axis, nodeId, slots: group2 } of groups.values()) {
    if (group2.length < 2) continue;
    group2.sort((a, b) => {
      const ea = edgeById.get(a.plan.edgeId), eb = edgeById.get(b.plan.edgeId);
      const na = ctx.nodeById.get(a.end === "to" ? ea.from : ea.to);
      const nb = ctx.nodeById.get(b.end === "to" ? eb.from : eb.to);
      const ca = na ? axis === "x" ? ctx.p.col.get(na.id) : ctx.globalRow.get(rowKey(na.lane, ctx.p.row.get(na.id))) : ea.declIndex;
      const cb = nb ? axis === "x" ? ctx.p.col.get(nb.id) : ctx.globalRow.get(rowKey(nb.lane, ctx.p.row.get(nb.id))) : eb.declIndex;
      if (axis === "x" && na && nb && hasCorridorRun(a.plan) && hasCorridorRun(b.plan)) {
        const ra = ladderRank(a.plan, nodeId, ca);
        const rb = ladderRank(b.plan, nodeId, cb);
        if (ra !== rb) return ra - rb;
      }
      if (ca !== cb) return ca - cb;
      return ea.declIndex - eb.declIndex;
    });
    const kind = ctx.nodeById.get(nodeId)?.kind;
    const gw = kind !== void 0 && isGatewayKind(kind);
    const limit = gw ? 14 : axis === "x" ? 10 : 8;
    const stepMax = gw ? 24 : 12;
    const step = Math.min(stepMax, 2 * limit / (group2.length - 1));
    group2.forEach(({ plan, end }, i) => {
      const offset = (i - (group2.length - 1) / 2) * step;
      if (axis === "x") {
        const a = end === "to" ? plan.points.length - 2 : 0;
        plan.points[a].x = nodeCX(nodeId, offset);
        plan.points[a + 1].x = nodeCX(nodeId, offset);
      } else if (end === "from") {
        const base = plan.points[0]?.y.t === "nodeCY" ? plan.points[0].y.offset ?? 0 : 0;
        plan.points[0].y = nodeCY(nodeId, base + offset);
        if (plan.points[1]?.y.t === "nodeCY") plan.points[1].y = nodeCY(nodeId, base + offset);
      } else {
        plan.points.at(-2).y = nodeCY(nodeId, offset);
        plan.points.at(-1).y = nodeCY(nodeId, offset);
      }
    });
  }
}
function bundleSameOrigin(ctx, plans) {
  const edgeById = new Map(ctx.g.edges.map((e) => [e.id, e]));
  const groups = /* @__PURE__ */ new Map();
  for (const plan of plans) {
    const e = edgeById.get(plan.edgeId);
    if (!e || e.kind !== "assoc") continue;
    const src = ctx.nodeById.get(e.from);
    if (!src || isGw(src)) continue;
    const key2 = `${e.from}|${e.kind}|${plan.fromSide}`;
    const list = groups.get(key2) ?? [];
    list.push(plan);
    groups.set(key2, list);
  }
  for (const raw of groups.values()) {
    const group2 = raw.filter((plan) => plan.points.length >= 3);
    if (group2.length < 2) continue;
    if (group2[0]?.fromSide !== "right") continue;
    if (!group2.every((plan) => ctx.nodeById.get(edgeById.get(plan.edgeId).to)?.kind === "store")) continue;
    group2.sort((a, b) => a.edgeId.localeCompare(b.edgeId));
    offsetOriginStubs(group2);
    shareOriginTrunk(group2);
  }
}
function offsetOriginStubs(group2) {
  if (group2[0]?.fromSide !== "right") return;
  const n = group2.length;
  const step = Math.min(12, 16 / (n - 1));
  group2.forEach((plan, i) => {
    const offset = (i - (n - 1) / 2) * step;
    const p0 = plan.points[0];
    const p1 = plan.points[1];
    if (!p0 || p0.y.t !== "nodeCY") return;
    const base = p0.y.offset ?? 0;
    const id = p0.y.id;
    p0.y = nodeCY(id, base + offset);
    if (p1?.y.t === "nodeCY" && p1.y.id === id) p1.y = nodeCY(id, base + offset);
  });
}
function shareOriginTrunk(group2) {
  const donor = group2.find((plan) => plan.points.some((pt) => pt.x.t === "gutter" || pt.y.t === "channel"));
  if (!donor) return;
  const donorGutterPoint = donor.points.find((pt) => pt.x.t === "gutter" && pt.x.side === "exit");
  const donorGutter = donorGutterPoint?.x.t === "gutter" ? donorGutterPoint.x : void 0;
  const donorTrunkY = donor.points.find((pt, i) => i >= 2 && (pt.y.t === "channel" || pt.y.t === "rowMid"))?.y;
  if (!donorGutter && !donorTrunkY) return;
  const sameY = (a, b) => a.t === b.t && JSON.stringify(a) === JSON.stringify(b);
  for (const plan of group2) {
    if (plan === donor) continue;
    if (donorGutter) {
      for (const pt of plan.points) {
        if (pt.x.t === "gutter" && pt.x.side === "exit" && pt.x.g === donorGutter.g) pt.x = donorGutter;
      }
    }
    if (!donorTrunkY) continue;
    for (let i = 1; i + 1 < plan.points.length; i++) {
      const a = plan.points[i];
      const b = plan.points[i + 1];
      if (!sameY(a.y, b.y)) continue;
      if (a.y.t !== "channel" && a.y.t !== "rowMid") continue;
      a.y = donorTrunkY;
      b.y = donorTrunkY;
      break;
    }
  }
}
function assignPoolGapTracks(ctx) {
  const poolGapTracks = /* @__PURE__ */ new Map();
  const poolGapRunTrack = /* @__PURE__ */ new Map();
  for (const [gap, runs] of ctx.poolGapRuns) {
    const placed = [];
    const score2 = (r) => {
      let n = 0;
      for (const other of runs) {
        if (other.runId === r.runId) continue;
        if (r.upperX >= other.a && r.upperX <= other.b) n--;
        if (r.lowerX >= other.a && r.lowerX <= other.b) n++;
      }
      return n;
    };
    const before = (p, r) => p.runId !== r.runId && (p.upperX >= r.a && p.upperX <= r.b || r.lowerX >= p.a && r.lowerX <= p.b);
    const preds = /* @__PURE__ */ new Map();
    for (const r of runs) {
      preds.set(r.runId, runs.filter((p) => before(p, r) && !before(r, p)));
    }
    const remaining = runs.slice().sort((a, b) => score2(a) - score2(b) || a.runId - b.runId);
    const done = /* @__PURE__ */ new Set();
    const place2 = (r) => {
      let t = Math.max(0, ...(preds.get(r.runId) ?? []).filter((p) => done.has(p.runId)).map((p) => poolGapRunTrack.get(p.runId) + 1));
      while (placed.some((p) => p.t === t && p.run.a <= r.b && r.a <= p.run.b)) t++;
      placed.push({ run: r, t });
      poolGapRunTrack.set(r.runId, t);
      done.add(r.runId);
      poolGapTracks.set(gap, Math.max(poolGapTracks.get(gap) ?? 0, t + 1));
    };
    while (remaining.length > 0) {
      const i = remaining.findIndex((r2) => (preds.get(r2.runId) ?? []).every((p) => done.has(p.runId)));
      const r = remaining.splice(i >= 0 ? i : 0, 1)[0];
      place2(r);
    }
  }
  return { poolGapTracks, poolGapRunTrack };
}
function gutterRunEnds(ctx) {
  const rowPosOf = (id) => {
    const n = ctx.nodeById.get(id);
    const host = n && isAttachedBoundary(n) && n.attachedTo ? ctx.nodeById.get(n.attachedTo) ?? n : n;
    if (!host) return 0;
    return ctx.globalRow.get(rowKey(host.lane, ctx.p.row.get(host.id) ?? 0)) ?? 0;
  };
  const rank = (y) => {
    switch (y.t) {
      case "rowMid":
        return ctx.globalRow.get(rowKey(y.lane, y.row)) ?? 0;
      case "nodeCY":
        return rowPosOf(y.id) + (y.offset ?? 0) / 1e3;
      case "portY": {
        const n = ctx.nodeById.get(y.id);
        const edge = n && isAttachedBoundary(n) ? n.boundarySide === "top" ? -0.1 : 0.1 : 0;
        const face = y.side === "top" ? -0.05 : y.side === "bottom" ? 0.05 : 0;
        return rowPosOf(y.id) + edge + face;
      }
      case "portStubY":
        return rowPosOf(y.id) + (y.side === "top" ? -1 : 1) * (0.05 + y.offset / 1e3);
      case "channel":
        return ctx.globalChannel.get(rowKey(y.lane, y.row)) ?? 0;
      case "poolChannel":
        return ctx.globalPoolGap.get(y.gap) ?? 0;
      case "laneEdge":
        return (ctx.globalRow.get(rowKey(y.lane, 0)) ?? 0) + (y.edge === "top" ? -0.5 : 0.5);
    }
  };
  const colOf = (id) => {
    const n = ctx.nodeById.get(id);
    const host = n && isAttachedBoundary(n) && n.attachedTo ? n.attachedTo : id;
    return ctx.p.col.get(host) ?? 0;
  };
  const sideOf = (x, g, side) => {
    if (x.t === "gutter") {
      if (x.g !== g) return x.g < g ? "left" : "right";
      if (x.side === side) return "same";
      return x.side === "exit" ? "left" : "right";
    }
    return colOf(x.id) < g ? "left" : "right";
  };
  const out = /* @__PURE__ */ new Map();
  for (const plan of ctx.planned.values()) {
    const pts = plan.points;
    for (let i = 0; i + 1 < pts.length; i++) {
      const x0 = pts[i].x;
      const x1 = pts[i + 1].x;
      if (x0.t !== "gutter" || x1.t !== "gutter" || x0.run !== x1.run) continue;
      const y0 = rank(pts[i].y);
      const y1 = rank(pts[i + 1].y);
      const ends = { lo: Math.min(y0, y1), hi: Math.max(y0, y1), left: [], right: [] };
      const prev = pts[i - 1];
      const next = pts[i + 2];
      if (prev) {
        const s = sideOf(prev.x, x0.g, x0.side);
        if (s !== "same") ends[s].push(y0);
      }
      if (next) {
        const s = sideOf(next.x, x0.g, x0.side);
        if (s !== "same") ends[s].push(y1);
      }
      out.set(x0.run, ends);
    }
  }
  return out;
}
function assignGutterTracks(ctx) {
  const gutterTracks = /* @__PURE__ */ new Map();
  const gutterRunTrack = /* @__PURE__ */ new Map();
  const ends = gutterRunEnds(ctx);
  const inside2 = (y, r) => y > r.lo && y < r.hi;
  const crossLeftOf = (p, q) => {
    const P = ends.get(p);
    const Q = ends.get(q);
    if (!P || !Q) return 0;
    let n = 0;
    for (const y of Q.left) if (inside2(y, P)) n++;
    for (const y of P.right) if (inside2(y, Q)) n++;
    return n;
  };
  for (const [key2, runs] of ctx.gutterRuns) {
    const i = key2.lastIndexOf(":");
    const gi = Number(key2.slice(0, i));
    const side = key2.slice(i + 1);
    const score2 = /* @__PURE__ */ new Map();
    for (const r of runs) {
      let s = 0;
      for (const o of runs) {
        if (o.runId === r.runId) continue;
        s += crossLeftOf(r.runId, o.runId) - crossLeftOf(o.runId, r.runId);
      }
      score2.set(r.runId, s);
    }
    const sorted = runs.slice().sort((x, y) => score2.get(x.runId) - score2.get(y.runId) || x.b - x.a - (y.b - y.a) || x.runId - y.runId);
    const placed = [];
    let count = 0;
    for (const r of sorted) {
      let t = 0;
      while (placed.some((p) => p.t === t && p.a <= r.b && r.a <= p.b)) t++;
      placed.push({ a: r.a, b: r.b, t });
      gutterRunTrack.set(r.runId, t);
      count = Math.max(count, t + 1);
    }
    const cur = gutterTracks.get(gi) ?? { exit: 0, entry: 0 };
    cur[side] = Math.max(cur[side], count);
    gutterTracks.set(gi, cur);
  }
  return { gutterTracks, gutterRunTrack };
}
function assignChannelTracks(ctx) {
  const channelTracks = /* @__PURE__ */ new Map();
  const channelRunTrack = /* @__PURE__ */ new Map();
  for (const [key2, runs] of ctx.channelRuns) {
    const contains = (list) => (r) => list.filter((o) => o.runId !== r.runId && o.entryX > r.a && o.entryX < r.b).length;
    const aboveList = runs.filter((r) => r.side === "above");
    const belowList = runs.filter((r) => r.side === "below");
    const cAbove = contains(aboveList);
    const cBelow = contains(belowList);
    const above = aboveList.sort((x, y) => cAbove(x) - cAbove(y) || x.depth - y.depth || x.runId - y.runId);
    const below = belowList.sort((x, y) => cBelow(x) - cBelow(y) || y.depth - x.depth || x.runId - y.runId);
    const firstFit = (list) => {
      const placed = [];
      const out = /* @__PURE__ */ new Map();
      for (const r of list) {
        let t = 0;
        while (placed.some((p) => p.t === t && p.a <= r.b && r.a <= p.b)) t++;
        placed.push({ a: r.a, b: r.b, t });
        out.set(r.runId, t);
      }
      return out;
    };
    const aboveT = firstFit(above);
    const belowT = firstFit(below);
    const topCount = Math.max(0, ...[...aboveT.values()].map((t) => t + 1));
    const bottomCount = Math.max(0, ...[...belowT.values()].map((t) => t + 1));
    const total = topCount + bottomCount;
    for (const [runId, t] of aboveT) channelRunTrack.set(runId, t);
    for (const [runId, t] of belowT) channelRunTrack.set(runId, total - 1 - t);
    channelTracks.set(key2, total);
  }
  return { channelTracks, channelRunTrack };
}

// src/route.ts
function route(g, p, optimizeReadability = false, options) {
  const ctx = buildContext(g, p, optimizeReadability, options);
  const plans = [];
  for (const e of g.edges.slice().sort((a, b) => a.declIndex - b.declIndex)) {
    const plan = e.fromPool || e.toPool ? planPoolMsg(ctx, e) : e.isReturn ? planReturn(ctx, e, options?.targetReturn === e.id) : planForward(ctx, e);
    plans.push(plan);
    ctx.planned.set(e.id, plan);
  }
  const { poolGapTracks, poolGapRunTrack } = assignPoolGapTracks(ctx);
  separateSharedEntries(ctx, plans, poolGapRunTrack);
  bundleSameOrigin(ctx, plans);
  const { gutterTracks, gutterRunTrack } = assignGutterTracks(ctx);
  const { channelTracks, channelRunTrack } = assignChannelTracks(ctx);
  return {
    plans,
    gutterTracks,
    channelTracks,
    channelRunTrack,
    gutterRunTrack,
    poolGapTracks,
    poolGapRunTrack,
    gutterLabelNeed: ctx.gutterLabelNeed,
    poolExteriorGutter: ctx.poolExteriorGutter
  };
}

// src/coords.ts
var GUTTER_BASE = 28;
var TRACK_PITCH = 14;
var GUTTER_PAD = 10;
var CH_BASE = 16;
var CH_PAD = 10;
var LANE_PAD = 10;
var HEADER_W = 34;
var POOL_HEADER_W = 34;
var POOL_GAP_BASE = 48;
var POOL_GAP_PAD = 10;
var PAD = 24;
var TITLE_H = 44;
var ROW_MIN_EXT = 20;
function transposeCells(cells2) {
  const out = /* @__PURE__ */ new Map();
  for (const [id, c] of cells2) {
    out.set(id, {
      ...c,
      shapeW: c.shapeH,
      shapeH: c.shapeW,
      leftExt: c.topExt,
      rightExt: c.bottomExt,
      topExt: c.leftExt,
      bottomExt: c.rightExt
    });
  }
  return out;
}
var VERT_GUTTER_LABEL_NEED = 32;
function computeCoords(g, p, cells2, rp, includeTitle = true, compact = false) {
  const maxCol = p.maxCol;
  const leftW = [];
  const rightW = [];
  for (let c = 0; c <= maxCol; c++) {
    let lw = 20;
    let rw = 20;
    for (const n of g.nodes) {
      if (p.col.get(n.id) !== c) continue;
      const cell = cells2.get(n.id);
      lw = Math.max(lw, cell.leftExt);
      rw = Math.max(rw, cell.rightExt);
    }
    leftW.push(quant(lw));
    rightW.push(quant(rw));
  }
  const gutterCenter = [];
  const gutterLeft = [];
  const gutterExit = [];
  const gutterTotal = [];
  const colCenterX = [];
  const hasPools = g.pools.length > 0;
  const totalHeader = (hasPools ? POOL_HEADER_W : 0) + HEADER_W;
  let x = PAD + totalHeader;
  const lastGutter = rp.poolExteriorGutter ?? maxCol + 1;
  for (let gi = 0; gi <= lastGutter; gi++) {
    const t = rp.gutterTracks.get(gi) ?? { exit: 0, entry: 0 };
    const total = t.exit + t.entry;
    const label = rp.gutterLabelNeed.get(gi) ?? 0;
    const plain = compact && !total && !label && gi > 0 && gi <= maxCol;
    const w = plain ? 3 * GRID : quant(Math.max(GUTTER_BASE, total * TRACK_PITCH + 2 * GUTTER_PAD, label + GRID));
    gutterLeft.push(x);
    gutterExit.push(t.exit);
    gutterTotal.push(total);
    gutterCenter.push(x + w / 2);
    x += w;
    if (gi <= maxCol) {
      colCenterX.push(x + leftW[gi]);
      x += leftW[gi] + rightW[gi];
    }
  }
  const width = x + PAD;
  const bandRight = rp.poolExteriorGutter === void 0 ? width - PAD : gutterLeft[rp.poolExteriorGutter];
  const gutterX2 = (gi, side, track) => {
    const total = Math.max(1, gutterTotal[gi] ?? 1);
    const k = side === "exit" ? track : (gutterExit[gi] ?? 0) + track;
    return gutterCenter[gi] - (total - 1) * TRACK_PITCH / 2 + k * TRACK_PITCH;
  };
  const rowMid = /* @__PURE__ */ new Map();
  const channelTop = /* @__PURE__ */ new Map();
  const channelH = /* @__PURE__ */ new Map();
  const lanes = [];
  const poolGapTop = /* @__PURE__ */ new Map();
  const poolGapH = /* @__PURE__ */ new Map();
  const titleH = includeTitle && g.title ? TITLE_H : 0;
  let y = PAD + titleH;
  let prevPool = null;
  const poolSpan = /* @__PURE__ */ new Map();
  const pools = buildPoolIndex(g);
  for (let li = 0; li < g.lanes.length; li++) {
    const lane = g.lanes[li];
    const myPool = pools.poolOfLane(lane.id);
    if (prevPool !== null && myPool !== prevPool) {
      const gap = pools.indexOf(prevPool);
      if (gap !== void 0) {
        const tracks = rp.poolGapTracks.get(gap) ?? 0;
        const h = quant(Math.max(POOL_GAP_BASE, tracks * TRACK_PITCH + (tracks > 0 ? 2 * POOL_GAP_PAD : 0)));
        poolGapTop.set(gap, y);
        poolGapH.set(gap, h);
        y += h;
      }
    }
    prevPool = myPool;
    const laneTop = y;
    if (lane.blackbox) {
      y = laneTop + 56;
      lanes.push({ id: lane.id, label: lane.label, blackbox: true, x: PAD, w: bandRight - PAD, y: laneTop, h: 56 });
      if (myPool !== void 0) poolSpan.set(myPool, { y0: laneTop, y1: y });
      continue;
    }
    y += LANE_PAD;
    const rows = p.laneRows.get(lane.id) ?? 1;
    for (let r = 0; r < rows; r++) {
      const key2 = `${lane.id}:${r}`;
      const tracks = rp.channelTracks.get(key2) ?? 0;
      const ch = quant(Math.max(CH_BASE, tracks * TRACK_PITCH + 2 * CH_PAD * Math.sign(tracks)));
      channelTop.set(key2, y);
      channelH.set(key2, ch);
      y += ch;
      let topExt = ROW_MIN_EXT;
      let bottomExt = ROW_MIN_EXT;
      for (const n of g.nodes) {
        if (n.lane !== lane.id || p.row.get(n.id) !== r) continue;
        const cell = cells2.get(n.id);
        topExt = Math.max(topExt, cell.topExt);
        bottomExt = Math.max(bottomExt, cell.bottomExt);
      }
      rowMid.set(key2, y + quant(topExt));
      y += quant(topExt) + quant(bottomExt);
    }
    const terminalKey = `${lane.id}:${rows}`;
    const terminalTracks = rp.channelTracks.get(terminalKey) ?? 0;
    if (terminalTracks > 0) {
      const ch = quant(Math.max(CH_BASE, terminalTracks * TRACK_PITCH + 2 * CH_PAD));
      channelTop.set(terminalKey, y);
      channelH.set(terminalKey, ch);
      y += ch;
    }
    y += LANE_PAD;
    const headerNeed = quant(measureText(lane.label, 12) + 28);
    if (y - laneTop < headerNeed) y = laneTop + headerNeed;
    if (myPool !== void 0 && pools.poolOfLane(g.lanes[li + 1]?.id ?? "") !== myPool) {
      const pl = g.pools.find((p2) => p2.id === myPool);
      if (pl) {
        const poolStart = poolSpan.get(myPool)?.y0 ?? laneTop;
        const poolNeed = quant(measureText(pl.label, 12) + 28);
        if (y - poolStart < poolNeed) y = poolStart + poolNeed;
      }
    }
    lanes.push({ id: lane.id, label: lane.label, blackbox: lane.blackbox, x: PAD, w: bandRight - PAD, y: laneTop, h: y - laneTop });
    if (myPool !== void 0) {
      const span = poolSpan.get(myPool) ?? { y0: laneTop, y1: y };
      span.y1 = y;
      if (!poolSpan.has(myPool)) poolSpan.set(myPool, span);
      else poolSpan.get(myPool).y1 = y;
    }
  }
  const height = y + PAD;
  const poolGeoms = g.pools.filter((pl) => poolSpan.has(pl.id)).map((pl) => {
    const sp = poolSpan.get(pl.id);
    return { id: pl.id, label: pl.label, x: PAD, w: bandRight - PAD, y: sp.y0, h: sp.y1 - sp.y0 };
  });
  const channelY2 = (lane, row, track) => {
    const key2 = `${lane}:${row}`;
    const tracks = Math.max(1, rp.channelTracks.get(key2) ?? 1);
    const mid = channelTop.get(key2) + channelH.get(key2) / 2;
    return mid - (tracks - 1) * TRACK_PITCH / 2 + track * TRACK_PITCH;
  };
  const poolChannelY2 = (gap, track) => {
    const tracks = Math.max(1, rp.poolGapTracks.get(gap) ?? 1);
    const mid = poolGapTop.get(gap) + poolGapH.get(gap) / 2;
    return mid - (tracks - 1) * TRACK_PITCH / 2 + track * TRACK_PITCH;
  };
  const nodeGeom = /* @__PURE__ */ new Map();
  for (const n of g.nodes) {
    const cell = cells2.get(n.id);
    const cx = colCenterX[p.col.get(n.id)];
    const cy = rowMid.get(`${n.lane}:${p.row.get(n.id)}`);
    nodeGeom.set(n.id, {
      id: n.id,
      kind: n.kind,
      subtype: n.subtype,
      label: n.label,
      labelLines: cell.labelLines,
      lane: n.lane,
      x: cx - cell.shapeW / 2,
      y: cy - cell.shapeH / 2,
      w: cell.shapeW,
      h: cell.shapeH,
      cx,
      cy,
      onSpine: n.onSpine,
      provisional: n.provisional,
      synthetic: n.synthetic,
      labelSide: cell.labelSide,
      labelShift: cell.labelShift,
      eventThrow: n.eventThrow,
      interrupting: n.interrupting,
      attachedTo: n.attachedTo,
      callProcess: n.callProcess,
      callTaskType: n.callTaskType,
      eventSubTrigger: n.eventSubTrigger,
      eventSubInterrupting: n.eventSubInterrupting,
      loop: n.loop,
      compensation: n.compensation,
      adhoc: n.adhoc,
      collection: n.collection
    });
  }
  overlayBoundaryEvents(g, nodeGeom);
  const portPt = (id, side) => {
    const ng = nodeGeom.get(id);
    switch (side) {
      case "left":
        return { x: ng.x, y: ng.cy };
      case "right":
        return { x: ng.x + ng.w, y: ng.cy };
      case "top":
        return { x: ng.cx, y: ng.y };
      case "bottom":
        return { x: ng.cx, y: ng.y + ng.h };
    }
  };
  return { colCenterX, gutterX: gutterX2, rowMid, channelY: channelY2, poolChannelY: poolChannelY2, nodeGeom, lanes, poolGeoms, width, height, bandRight, headerW: totalHeader, titleH, portPt };
}
function overlayBoundaryEvents(g, nodeGeom) {
  const groups = /* @__PURE__ */ new Map();
  for (const n of g.nodes) {
    if (!isAttachedBoundary(n) || !n.attachedTo || !nodeGeom.has(n.attachedTo)) continue;
    const group2 = groups.get(n.attachedTo) ?? { top: [], bottom: [] };
    (n.boundarySide === "top" ? group2.top : group2.bottom).push(n.id);
    groups.set(n.attachedTo, group2);
  }
  for (const [hostId, group2] of groups) {
    const host = nodeGeom.get(hostId);
    const r = EVENT_R;
    const place2 = (ids, onTop) => ids.forEach((id, i) => {
      const ng = nodeGeom.get(id);
      if (!ng) return;
      const cx = host.x + host.w * (0.5 + (i + 1) / (2 * (ids.length + 1)));
      const cy = onTop ? host.y : host.y + host.h;
      ng.cx = cx;
      ng.cy = cy;
      ng.w = r * 2;
      ng.h = r * 2;
      ng.x = cx - r;
      ng.y = cy - r;
    });
    place2(group2.top, true);
    place2(group2.bottom, false);
  }
}

// src/oracle.ts
var EPS = 0.5;
function checkNodeLabelRoutes(geometry) {
  return inspectNodeLabelRoutes(geometry).map((hit) => ({
    level: "warning",
    code: "W-436",
    message: `\u8FBA ${hit.edgeId} \u304C\u5916\u90E8\u30E9\u30D9\u30EB ${hit.nodeId} \u3092\u6A2A\u5207\u308B (segment=${hit.segment}, x=${hit.point.x}, y=${hit.point.y})`
  }));
}
function checkOracle(g, geo) {
  const out = [];
  const vertical = geo.orientation === "vertical";
  const nodeById = new Map(geo.nodes.map((n) => [n.id, n]));
  const laneById = new Map(geo.lanes.map((l) => [l.id, l]));
  const normNode = new Map(g.nodes.map((n) => [n.id, n]));
  const blackboxLaneByPool = new Map(g.lanes.filter((l) => l.blackbox).map((l) => [l.pool, l.id]));
  const laneEdgeOk = (poolId, pt) => {
    const lane = laneById.get(blackboxLaneByPool.get(poolId) ?? poolId);
    if (!lane) return false;
    return vertical ? Math.abs(pt.x - lane.x) < EPS || Math.abs(pt.x - lane.x - lane.w) < EPS : Math.abs(pt.y - lane.y) < EPS || Math.abs(pt.y - lane.y - lane.h) < EPS;
  };
  for (const e of geo.edges) {
    for (let i = 0; i + 1 < e.points.length; i++) {
      const a = e.points[i];
      const b = e.points[i + 1];
      if (Math.abs(a.x - b.x) > EPS && Math.abs(a.y - b.y) > EPS) {
        out.push(viol("O-1", `\u8FBA ${e.id} \u306E\u533A\u9593 ${i} \u304C\u659C\u3081 (${fmt(a)} -> ${fmt(b)})`));
      }
    }
    if (e.fromPool) {
      if (!laneEdgeOk(e.fromPool, e.points[0])) out.push(viol("O-2", `\u8FBA ${e.id} \u306E\u59CB\u70B9\u304C\u30D7\u30FC\u30EB\u5E2F ${e.fromPool} \u306E\u7E01\u306B\u306A\u3044`));
    } else {
      checkEndpoint(out, e, e.points[0], e.points[1] ?? e.points[0], nodeById.get(e.from), "\u59CB\u70B9");
    }
    if (e.toPool) {
      if (!laneEdgeOk(e.toPool, e.points[e.points.length - 1])) out.push(viol("O-2", `\u8FBA ${e.id} \u306E\u7D42\u70B9\u304C\u30D7\u30FC\u30EB\u5E2F ${e.toPool} \u306E\u7E01\u306B\u306A\u3044`));
    } else {
      checkEndpoint(out, e, e.points[e.points.length - 1], e.points[e.points.length - 2] ?? e.points[0], nodeById.get(e.to), "\u7D42\u70B9");
    }
    for (let i = 0; i + 1 < e.points.length; i++) {
      const a = e.points[i];
      const b = e.points[i + 1];
      for (const n of geo.nodes) {
        if (i === 0 && !e.fromPool && n.id === e.from) continue;
        if (i === e.points.length - 2 && !e.toPool && n.id === e.to) continue;
        const fromN = nodeById.get(e.from);
        const toN = nodeById.get(e.to);
        if (fromN && isAttachedBoundary(fromN) && n.id === fromN.attachedTo) continue;
        if (toN && isAttachedBoundary(toN) && n.id === toN.attachedTo) continue;
        if (n.kind === "boundary" && n.attachedTo && (e.from === n.attachedTo || e.to === n.attachedTo)) continue;
        if (segIntersectsRect(a, b, n.x + 2, n.y + 2, n.w - 4, n.h - 4)) {
          out.push(viol("O-3", `\u8FBA ${e.id} \u306E\u533A\u9593 ${i} \u304C\u30CE\u30FC\u30C9 ${n.id} \u306E\u5185\u90E8\u3092\u901A\u904E`));
        }
      }
    }
    if (e.fromPool || e.toPool) continue;
    const uLane = normNode.get(e.from).lane;
    const vLane = normNode.get(e.to).lane;
    if (uLane === vLane) {
      const lane = laneById.get(uLane);
      for (const p of e.points) {
        const [lo, hi, v] = vertical ? [lane.x, lane.x + lane.w, p.x] : [lane.y, lane.y + lane.h, p.y];
        if (v < lo - EPS || v > hi + EPS) {
          out.push(viol("O-5", `\u540C\u4E00\u30EC\u30FC\u30F3\u8FBA ${e.id} \u304C\u30EC\u30FC\u30F3 ${uLane} \u306E\u5E2F\u3092\u51FA\u305F (${vertical ? "x" : "y"}=${v})`));
        }
      }
    }
  }
  const pools = buildPoolIndex(g);
  const poolGeom = new Map(geo.pools.map((pl) => [pl.id, pl]));
  const poolOfNode = (id) => normNode.has(id) ? pools.poolOfNode(id) : id;
  for (const e of geo.edges) {
    if (e.kind === "msg" && poolOfNode(e.from) === poolOfNode(e.to)) {
      out.push(viol("O-7", `\u30E1\u30C3\u30BB\u30FC\u30B8 ${e.id} \u304C\u540C\u4E00\u30D7\u30FC\u30EB\u5185\u3092\u6D41\u308C\u3066\u3044\u308B`));
    }
    if (e.kind === "seq" && poolOfNode(e.from) !== poolOfNode(e.to)) {
      out.push(viol("O-7", `\u30B7\u30FC\u30B1\u30F3\u30B9 ${e.id} \u304C\u30D7\u30FC\u30EB\u3092\u8D8A\u3048\u3066\u3044\u308B`));
    }
  }
  for (const e of geo.edges) {
    if (e.kind !== "msg" || e.fromPool || e.toPool) continue;
    const up = poolOfNode(e.from);
    const vp = poolOfNode(e.to);
    const ui = pools.indexOf(up);
    const vi = pools.indexOf(vp);
    if (ui === void 0 || vi === void 0) continue;
    if (Math.abs(ui - vi) > 1) {
      const lo = Math.min(ui, vi);
      const hi = Math.max(ui, vi);
      for (let pi = lo + 1; pi < hi; pi++) {
        const middle = poolGeom.get(g.pools[pi].id);
        const crossesInterior = e.points.some((p, i) => {
          const q = e.points[i + 1];
          return !!q && segIntersectsRect(p, q, middle.x, middle.y, middle.w, middle.h);
        });
        if (crossesInterior) {
          out.push(viol("O-10", `\u975E\u96A3\u63A5\u30D7\u30FC\u30EB\u9593\u30E1\u30C3\u30BB\u30FC\u30B8 ${e.id} \u304C\u4E2D\u9593\u30D7\u30FC\u30EB ${g.pools[pi].id} \u306E\u5185\u90E8\u3092\u901A\u904E`));
        }
      }
      continue;
    }
    const firstId = ui < vi ? up : vp;
    const secondId = ui < vi ? vp : up;
    const first = poolGeom.get(firstId);
    const second = poolGeom.get(secondId);
    if (e.points.length === 2) continue;
    if (vertical) {
      const x0 = first.x + first.w;
      const x1 = second.x;
      const hasGapRun = e.points.some((p, i) => {
        const q = e.points[i + 1];
        return !!q && Math.abs(p.x - q.x) < EPS && Math.abs(p.y - q.y) > EPS && p.x > x0 + EPS && p.x < x1 - EPS;
      });
      if (!hasGapRun) out.push(viol("O-10", `\u96A3\u63A5\u30D7\u30FC\u30EB\u9593\u30E1\u30C3\u30BB\u30FC\u30B8 ${e.id} \u306B\u30D7\u30FC\u30EB\u9593\u5782\u76F4\u8D70\u884C\u304C\u306A\u3044`));
    } else {
      const y0 = first.y + first.h;
      const y1 = second.y;
      const hasGapRun = e.points.some((p, i) => {
        const q = e.points[i + 1];
        return !!q && Math.abs(p.y - q.y) < EPS && Math.abs(p.x - q.x) > EPS && p.y > y0 + EPS && p.y < y1 - EPS;
      });
      if (!hasGapRun) out.push(viol("O-10", `\u96A3\u63A5\u30D7\u30FC\u30EB\u9593\u30E1\u30C3\u30BB\u30FC\u30B8 ${e.id} \u306B\u30D7\u30FC\u30EB\u9593\u6C34\u5E73\u8D70\u884C\u304C\u306A\u3044`));
    }
  }
  for (const n of geo.nodes) {
    const outgoing = geo.edges.filter((e) => e.kind === "msg" && !e.fromPool && e.from === n.id);
    const incoming = geo.edges.filter((e) => e.kind === "msg" && !e.toPool && e.to === n.id);
    for (const outEdge of outgoing) {
      for (const inEdge of incoming) {
        if (samePoint(outEdge.points[0], inEdge.points.at(-1))) {
          out.push(viol("O-11", `\u30CE\u30FC\u30C9 ${n.id} \u306E\u30E1\u30C3\u30BB\u30FC\u30B8\u5165\u53E3 ${inEdge.id} \u3068\u51FA\u53E3 ${outEdge.id} \u304C\u540C\u4E00\u70B9\u3092\u5171\u6709`));
        }
      }
    }
  }
  for (const n of geo.nodes) {
    const lane = laneById.get(n.lane);
    if (n.x < lane.x - EPS || n.x + n.w > lane.x + lane.w + EPS || n.y < lane.y - EPS || n.y + n.h > lane.y + lane.h + EPS) {
      out.push(viol("O-4", `\u30CE\u30FC\u30C9 ${n.id} \u304C\u30EC\u30FC\u30F3 ${n.lane} \u306E\u5E2F\u304B\u3089\u306F\u307F\u51FA\u3059`));
    }
  }
  for (let i = 0; i < geo.edges.length; i++) {
    for (let j = i + 1; j < geo.edges.length; j++) {
      const e1 = geo.edges[i];
      const e2 = geo.edges[j];
      if (e1.from !== e2.from || normNode.get(e1.from)?.kind !== "task") continue;
      const mixed = e1.kind === "seq" !== (e2.kind === "seq");
      if (!mixed) continue;
      if (samePoint(e1.points[0], e2.points[0])) {
        const seq = e1.kind === "seq" ? e1 : e2;
        const other = e1.kind === "seq" ? e2 : e1;
        out.push(viol("O-8", `\u30BF\u30B9\u30AF ${e1.from} \u306E\u540C\u4E00\u51FA\u53E3\u3092\u30B7\u30FC\u30B1\u30F3\u30B9 ${seq.id} \u3068 ${other.kind} ${other.id} \u304C\u5171\u6709`));
      }
    }
  }
  for (const e of geo.edges) {
    const from = nodeById.get(e.from);
    const to = nodeById.get(e.to);
    if (!from || !to || from.kind !== "xor" && from.kind !== "and") continue;
    if (e.kind !== "seq" || e.onSpine || e.isReturn) continue;
    if (vertical) {
      if (to.cx <= from.cx) continue;
      if (!samePoint(e.points[0], { x: from.x + from.w, y: from.cy })) {
        out.push(viol("O-9", `\u30B2\u30FC\u30C8\u30A6\u30A7\u30A4 ${from.id} \u306E\u53F3\u65B9\u5411\u5206\u5C90 ${e.id} \u304C east \u9802\u70B9\u304B\u3089\u51FA\u3066\u3044\u306A\u3044`));
      }
    } else {
      if (to.cy <= from.cy) continue;
      if (!samePoint(e.points[0], { x: from.cx, y: from.y + from.h })) {
        out.push(viol("O-9", `\u30B2\u30FC\u30C8\u30A6\u30A7\u30A4 ${from.id} \u306E\u4E0B\u964D\u5206\u5C90 ${e.id} \u304C south \u9802\u70B9\u304B\u3089\u51FA\u3066\u3044\u306A\u3044`));
      }
    }
  }
  for (let i = 0; i < geo.edges.length; i++) {
    for (let j = i + 1; j < geo.edges.length; j++) {
      const e1 = geo.edges[i];
      const e2 = geo.edges[j];
      if (e1.from === e2.from || e1.to === e2.to) continue;
      const seg = findOverlap(e1, e2);
      if (seg) out.push(viol("O-6", `\u8FBA ${e1.id} \u3068 ${e2.id} \u306E\u533A\u9593\u304C\u91CD\u306A\u308B (${seg})`));
    }
  }
  return out;
}
function viol(code, message) {
  return { level: "error", code, message: `[oracle] ${message}` };
}
var fmt = (p) => `(${Math.round(p.x)},${Math.round(p.y)})`;
var samePoint = (a, b) => Math.abs(a.x - b.x) < EPS && Math.abs(a.y - b.y) < EPS;
function checkEndpoint(out, e, end, prev, n, which) {
  if (n.labelSide === "inside") {
    const lateral = Math.abs(prev.y - end.y) < EPS;
    const side = lateral ? prev.x < n.cx ? "left" : "right" : prev.y < n.cy ? "top" : "bottom";
    const off = lateral ? end.y - n.cy : end.x - n.cx;
    const inset = jisInset(n, side, off);
    const distance2 = lateral ? side === "left" ? end.x - n.x : n.x + n.w - end.x : side === "top" ? end.y - n.y : n.y + n.h - end.y;
    if (Math.abs(off) > (lateral ? n.h : n.w) / 2 + EPS || Math.abs(distance2 - inset) > EPS) {
      out.push(viol("O-2", `Edge ${e.id} misses the outline of ${n.id} at ${fmt(end)}`));
      return;
    }
    checkApproach(out, e, end, prev, n, which);
    return;
  }
  if (isEventKind(n.kind)) {
    const metric = Math.hypot((end.x - n.cx) / (n.w / 2), (end.y - n.cy) / (n.h / 2));
    if (Math.abs(metric - 1) > EPS / Math.min(n.w / 2, n.h / 2)) {
      out.push(viol("O-2", `\u8FBA ${e.id} \u306E${which}\u304C\u5186 ${n.id} \u306E\u5883\u754C\u4E0A\u306B\u306A\u3044 ${fmt(end)}`));
      return;
    }
    checkApproach(out, e, end, prev, n, which);
    return;
  }
  if (isGatewayKind(n.kind)) {
    const metric = Math.abs(end.x - n.cx) / (n.w / 2) + Math.abs(end.y - n.cy) / (n.h / 2);
    if (Math.abs(metric - 1) > EPS / Math.min(n.w / 2, n.h / 2)) {
      out.push(viol("O-2", `\u8FBA ${e.id} \u306E${which}\u304C\u83F1\u5F62 ${n.id} \u306E\u5883\u754C\u4E0A\u306B\u306A\u3044 ${fmt(end)}`));
      return;
    }
    checkApproach(out, e, end, prev, n, which);
    return;
  }
  const onV = (Math.abs(end.x - n.x) < EPS || Math.abs(end.x - n.x - n.w) < EPS) && end.y > n.y - EPS && end.y < n.y + n.h + EPS;
  const onH = (Math.abs(end.y - n.y) < EPS || Math.abs(end.y - n.y - n.h) < EPS) && end.x > n.x - EPS && end.x < n.x + n.w + EPS;
  if (!onV && !onH) {
    out.push(viol("O-2", `\u8FBA ${e.id} \u306E${which}\u304C ${n.id} \u306E\u5883\u754C\u4E0A\u306B\u306A\u3044 ${fmt(end)}`));
    return;
  }
  const segH = Math.abs(end.y - prev.y) < EPS;
  if (onV && !segH) out.push(viol("O-2", `\u8FBA ${e.id} \u306E${which}\u533A\u9593\u304C ${n.id} \u306E\u7E26\u5883\u754C\u306B\u5782\u76F4\u3067\u306A\u3044`));
  if (onH && !onV && segH) out.push(viol("O-2", `\u8FBA ${e.id} \u306E${which}\u533A\u9593\u304C ${n.id} \u306E\u6A2A\u5883\u754C\u306B\u5782\u76F4\u3067\u306A\u3044`));
}
function checkApproach(out, e, end, prev, n, which) {
  const segH = Math.abs(end.y - prev.y) < EPS;
  const segV = Math.abs(end.x - prev.x) < EPS;
  if (!segH && !segV) return;
  if (segH) {
    const side = end.x < n.cx ? -1 : 1;
    if ((prev.x - end.x) * side < -EPS) {
      out.push(viol("O-2", `\u8FBA ${e.id} \u306E${which}\u533A\u9593\u304C ${n.id} \u306E\u5185\u90E8\u5074\u304B\u3089\u63A5\u7D9A\u3057\u3066\u3044\u308B`));
    }
  } else {
    const side = end.y < n.cy ? -1 : 1;
    if ((prev.y - end.y) * side < -EPS) {
      out.push(viol("O-2", `\u8FBA ${e.id} \u306E${which}\u533A\u9593\u304C ${n.id} \u306E\u5185\u90E8\u5074\u304B\u3089\u63A5\u7D9A\u3057\u3066\u3044\u308B`));
    }
  }
}
function segIntersectsRect(a, b, rx, ry, rw, rh) {
  if (rw <= 0 || rh <= 0) return false;
  const [x0, x1] = a.x < b.x ? [a.x, b.x] : [b.x, a.x];
  const [y0, y1] = a.y < b.y ? [a.y, b.y] : [b.y, a.y];
  return x0 < rx + rw - EPS && x1 > rx + EPS && y0 < ry + rh - EPS && y1 > ry + EPS;
}
function findOverlap(e1, e2) {
  for (let i = 0; i + 1 < e1.points.length; i++) {
    for (let j = 0; j + 1 < e2.points.length; j++) {
      const a1 = e1.points[i];
      const b1 = e1.points[i + 1];
      const a2 = e2.points[j];
      const b2 = e2.points[j + 1];
      const h1 = Math.abs(a1.y - b1.y) < EPS;
      const h2 = Math.abs(a2.y - b2.y) < EPS;
      if (h1 !== h2) continue;
      if (h1) {
        if (Math.abs(a1.y - a2.y) > 1) continue;
        const [l1, r1] = a1.x < b1.x ? [a1.x, b1.x] : [b1.x, a1.x];
        const [l2, r2] = a2.x < b2.x ? [a2.x, b2.x] : [b2.x, a2.x];
        if (Math.min(r1, r2) - Math.max(l1, l2) > 1) return `y=${Math.round(a1.y)}`;
      } else {
        if (Math.abs(a1.x - a2.x) > 1) continue;
        const [t1, b1y] = a1.y < b1.y ? [a1.y, b1.y] : [b1.y, a1.y];
        const [t2, b2y] = a2.y < b2.y ? [a2.y, b2.y] : [b2.y, a2.y];
        if (Math.min(b1y, b2y) - Math.max(t1, t2) > 1) return `x=${Math.round(a1.x)}`;
      }
    }
  }
  return null;
}

// src/page-budget.ts
var VIEWPORT_WIDTH = 1600;
var VIEWPORT_HEIGHT = 900;
var SOFT_FONT_LIMIT = 9;
var HARD_LANE_FONT_LIMIT = 6;
var TIME_SCREEN_LIMIT = 2;
function diagnosePageBudget(geometry, _strict = false) {
  const width = Math.max(1, geometry.width);
  const height = Math.max(1, geometry.height);
  const vertical = geometry.orientation === "vertical";
  const laneAxis = vertical ? width : height;
  const timeAxis = vertical ? height : width;
  const laneViewport = vertical ? VIEWPORT_WIDTH : VIEWPORT_HEIGHT;
  const timeViewport = vertical ? VIEWPORT_HEIGHT : VIEWPORT_WIDTH;
  const metrics = {
    fitFont: FONT_SIZE * Math.min(1, VIEWPORT_WIDTH / width, VIEWPORT_HEIGHT / height),
    laneFont: FONT_SIZE * Math.min(1, laneViewport / laneAxis),
    timeScreens: timeAxis / timeViewport,
    width: geometry.width,
    height: geometry.height
  };
  const summary = `1600x900\u63DB\u7B97: \u5168\u4F53 ${metrics.fitFont.toFixed(1)}px\u3001\u30EC\u30FC\u30F3\u8EF8 ${metrics.laneFont.toFixed(1)}px\u3001\u6642\u9593\u8EF8 ${metrics.timeScreens.toFixed(2)}\u753B\u9762\uFF08SVG ${geometry.width}x${geometry.height}\uFF09`;
  const diagnostics = [];
  const hopCount2 = geometry.edges.reduce((count, edge) => count + (edge.hops?.length ?? 0), 0);
  diagnostics.push({
    level: "info",
    code: "N-440",
    message: `\u8868\u793A\u4E88\u7B97 ${summary}\u3001\u4EA4\u5DEE\u30DB\u30C3\u30D7 ${hopCount2} \u7B87\u6240`
  });
  if (metrics.fitFont < SOFT_FONT_LIMIT && (metrics.laneFont < SOFT_FONT_LIMIT || metrics.timeScreens > TIME_SCREEN_LIMIT)) {
    diagnostics.push({
      level: "warning",
      code: "W-440",
      message: `\u5168\u4F53\u3092\u7E2E\u5C0F\u305B\u305A\u3001\u539F\u5BF8\u306E\u8A73\u7D301\u679A\u3092\u30B9\u30AF\u30ED\u30FC\u30EB\u30FB\u62E1\u5927\u3057\u3066\u8AAD\u3080\uFF08${summary}\uFF09`
    });
  }
  if (metrics.laneFont < HARD_LANE_FONT_LIMIT) {
    diagnostics.push({
      level: "warning",
      code: "W-441",
      message: `\u753B\u9762\u306B\u53CE\u3081\u308B\u7E2E\u5C0F\u3067\u306F\u5224\u8AAD\u56F0\u96E3\u3002\u539F\u5BF8\u306E\u8A73\u7D301\u679A\u3092\u4FDD\u3061\u3001\u30B9\u30AF\u30ED\u30FC\u30EB\u30FB\u62E1\u5927\u3092\u63D0\u4F9B\u3059\u308B\uFF08${summary}\uFF09`
    });
  }
  return { metrics, diagnostics };
}

// src/crossing-causes.ts
function differentSourceSharedLength(edges) {
  let shared = 0;
  for (let i = 0; i < edges.length; i++) {
    for (let s1 = 0; s1 + 1 < edges[i].points.length; s1++) {
      const a1 = edges[i].points[s1];
      const a2 = edges[i].points[s1 + 1];
      const aH = isHorizontal(a1, a2);
      for (let j = i + 1; j < edges.length; j++) {
        if (edges[i].from === edges[j].from) continue;
        for (let s2 = 0; s2 + 1 < edges[j].points.length; s2++) {
          const b1 = edges[j].points[s2];
          const b2 = edges[j].points[s2 + 1];
          if (isHorizontal(b1, b2) !== aH) continue;
          if (aH) {
            if (a1.y !== b1.y) continue;
            shared += overlapLen(a1.x, a2.x, b1.x, b2.x);
          } else {
            if (a1.x !== b1.x) continue;
            shared += overlapLen(a1.y, a2.y, b1.y, b2.y);
          }
        }
      }
    }
  }
  return shared;
}
function isHorizontal(a, b) {
  return Math.abs(a.y - b.y) < 0.01;
}
function overlapLen(a1, a2, b1, b2) {
  const left = Math.max(Math.min(a1, a2), Math.min(b1, b2));
  const right = Math.min(Math.max(a1, a2), Math.max(b1, b2));
  return Math.max(0, right - left);
}

// src/sift-order.ts
var SIFT_PASSES = 2;
var SIFT_CAP = 16;
var FLIP_CAP = 5;
var SIFT_MIN_HOPS = 4;
var FLIP_MIN_HOPS = 6;
function improveRouting(g, placement, optimizeReadability, materialize, start) {
  let current = siftConflictOrder(g, start);
  const hops = hopCount(current.geometry.edges);
  const hasGap = current.plan.plans.some((p) => p.points.some((pt) => pt.y.t === "poolChannel"));
  if (hops < FLIP_MIN_HOPS || !hasGap || current.geometry.pools.length < 2) return current;
  const flips = /* @__PURE__ */ new Set();
  const tried = /* @__PURE__ */ new Set();
  let best = scoreOf(g, current.geometry);
  for (let i = 0; i < FLIP_CAP; i++) {
    const id = nextGapFlip(current, tried);
    if (id === void 0) break;
    tried.add(id);
    flips.add(id);
    const cand = materialize(route(g, placement, optimizeReadability, { gapDestFlip: flips }));
    const next = scoreOf(g, cand.geometry);
    if (better(next, best)) {
      current = siftConflictOrder(g, cand);
      best = scoreOf(g, current.geometry);
    } else {
      flips.delete(id);
    }
  }
  return current;
}
function siftConflictOrder(g, current) {
  if (hopCount(current.geometry.edges) < SIFT_MIN_HOPS) return current;
  let bestPlan = current.plan;
  let bestGeom = current.geometry;
  let bestLabelReport = current.labelReport;
  let best = scoreOf(g, bestGeom);
  let cheap = cheapScore(bestGeom.edges);
  let tries = 0;
  for (let pass = 0; pass < SIFT_PASSES; pass++) {
    const pairs = crossingPairs(bestGeom.edges);
    let improved = false;
    for (const [a, b] of pairs) {
      if (tries >= SIFT_CAP) return pack(current, bestPlan, bestGeom, bestLabelReport);
      const cand = trySharedSwap(bestPlan, a, b);
      if (!cand) continue;
      tries++;
      const geom = rewire(g, cand, current);
      const cheapNext = cheapScore(geom.edges);
      if (!cheapBetter(cheapNext, cheap)) continue;
      const labelReport = placeEdgeLabels(geom);
      const next = scoreOf(g, geom);
      if (!better(next, best)) continue;
      bestPlan = cand;
      bestGeom = geom;
      bestLabelReport = labelReport;
      best = next;
      cheap = cheapNext;
      improved = true;
    }
    if (!improved) break;
  }
  return pack(current, bestPlan, bestGeom, bestLabelReport);
}
function pack(origin, plan, geometry, labelReport = origin.labelReport) {
  return { plan, geometry, coords: origin.coords, titleShift: origin.titleShift, labelReport };
}
function rewire(g, plan, origin) {
  const edges = wire(g, plan, origin.coords, origin.geometry.orientation, origin.titleShift);
  computeHops(edges);
  return { ...origin.geometry, edges };
}
function scoreOf(g, geometry) {
  const labels = inspectEdgeLabels(geometry);
  const oracle = checkOracle(g, geometry).filter((d) => d.level === "error").length;
  let hops = 0;
  let raw = 0;
  let spine = 0;
  for (const e of geometry.edges) hops += e.hops?.length ?? 0;
  for (const hit of rawHits2(geometry.edges)) {
    raw++;
    if (hit.spine) spine++;
  }
  return [oracle, spine, labels.stolen + labels.ambiguous, differentSourceSharedLength(geometry.edges), hops, raw];
}
function better(a, b) {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] < b[i];
  }
  return false;
}
function hopCount(edges) {
  return edges.reduce((n, e) => n + (e.hops?.length ?? 0), 0);
}
function cheapScore(edges) {
  let hops = 0;
  let raw = 0;
  let spine = 0;
  for (const e of edges) hops += e.hops?.length ?? 0;
  for (const hit of rawHits2(edges)) {
    raw++;
    if (hit.spine) spine++;
  }
  return { spine, hops, raw };
}
function cheapBetter(a, b) {
  if (a.spine !== b.spine) return a.spine < b.spine;
  if (a.hops !== b.hops) return a.hops < b.hops;
  return a.raw < b.raw;
}
function nextGapFlip(current, tried) {
  const counts = /* @__PURE__ */ new Map();
  for (const [a, b] of crossingPairs(current.geometry.edges)) {
    counts.set(a, (counts.get(a) ?? 0) + 1);
    counts.set(b, (counts.get(b) ?? 0) + 1);
  }
  const gapIds = new Set(
    current.plan.plans.filter((p) => p.points.some((pt) => pt.y.t === "poolChannel")).map((p) => p.edgeId)
  );
  let best;
  for (const id of gapIds) {
    if (tried.has(id)) continue;
    const n = counts.get(id) ?? 0;
    if (n === 0) continue;
    if (!best || n > best.n || n === best.n && id < best.id) best = { id, n };
  }
  return best?.id;
}
function crossingPairs(edges) {
  const pairs = [];
  const seen = /* @__PURE__ */ new Set();
  for (const hit of rawHits2(edges)) {
    const [a, b] = hit.a < hit.b ? [hit.a, hit.b] : [hit.b, hit.a];
    const key2 = `${a}|${b}`;
    if (seen.has(key2)) continue;
    seen.add(key2);
    pairs.push([a, b]);
  }
  pairs.sort((p, q) => p[0] < q[0] ? -1 : p[0] > q[0] ? 1 : p[1] < q[1] ? -1 : p[1] > q[1] ? 1 : 0);
  return pairs;
}
function rawHits2(edges) {
  const hits = [];
  for (let i = 0; i < edges.length; i++) {
    for (let j = i + 1; j < edges.length; j++) {
      const e1 = edges[i];
      const e2 = edges[j];
      for (let s1 = 0; s1 + 1 < e1.points.length; s1++) {
        for (let s2 = 0; s2 + 1 < e2.points.length; s2++) {
          if (!segCross(
            e1.points[s1],
            e1.points[s1 + 1],
            e2.points[s2],
            e2.points[s2 + 1]
          )) continue;
          hits.push({ a: e1.id, b: e2.id, spine: e1.onSpine || e2.onSpine });
        }
      }
    }
  }
  return hits;
}
function trySharedSwap(plan, aId, bId) {
  const next = clonePlan(plan);
  const pa = next.plans.find((p) => p.edgeId === aId);
  const pb = next.plans.find((p) => p.edgeId === bId);
  if (!pa || !pb) return void 0;
  let swapped = false;
  swapped = swapTracks(next.gutterRunTrack, gutterRuns(pa), gutterRuns(pb)) || swapped;
  swapped = swapTracks(next.channelRunTrack, channelRuns(pa), channelRuns(pb)) || swapped;
  swapped = swapTracks(next.poolGapRunTrack, poolRuns(pa), poolRuns(pb)) || swapped;
  swapped = swapPortOffsets(pa, pb) || swapped;
  return swapped ? next : void 0;
}
function swapTracks(map, aRuns, bRuns) {
  let swapped = false;
  for (const [key2, runA] of aRuns) {
    const runB = bRuns.get(key2);
    if (runB === void 0) continue;
    const ta = map.get(runA) ?? 0;
    const tb = map.get(runB) ?? 0;
    if (ta === tb) continue;
    map.set(runA, tb);
    map.set(runB, ta);
    swapped = true;
  }
  return swapped;
}
function gutterRuns(p) {
  const out = /* @__PURE__ */ new Map();
  for (const pt of p.points) {
    if (pt.x.t === "gutter") out.set(`${pt.x.g}:${pt.x.side}`, pt.x.run);
  }
  return out;
}
function channelRuns(p) {
  const out = /* @__PURE__ */ new Map();
  for (const pt of p.points) {
    if (pt.y.t === "channel") out.set(`${pt.y.lane}:${pt.y.row}`, pt.y.run);
  }
  return out;
}
function poolRuns(p) {
  const out = /* @__PURE__ */ new Map();
  for (const pt of p.points) {
    if (pt.y.t === "poolChannel") out.set(String(pt.y.gap), pt.y.run);
  }
  return out;
}
function swapPortOffsets(a, b) {
  let swapped = false;
  swapped = swapStubAxis(a, b, 0, 0, "x") || swapped;
  swapped = swapStubAxis(a, b, 0, 0, "y") || swapped;
  swapped = swapStubAxis(a, b, a.points.length - 2, b.points.length - 2, "x") || swapped;
  swapped = swapStubAxis(a, b, a.points.length - 2, b.points.length - 2, "y") || swapped;
  return swapped;
}
function swapStubAxis(a, b, ia, ib, axis) {
  const a0 = a.points[ia];
  const a1 = a.points[ia + 1];
  const b0 = b.points[ib];
  const b1 = b.points[ib + 1];
  if (!a0 || !a1 || !b0 || !b1) return false;
  const sa = a0[axis];
  const sb = b0[axis];
  if (sa.t !== "nodeCX" && sa.t !== "nodeCY") return false;
  if (sb.t !== sa.t) return false;
  if (!sameStub(a0[axis], a1[axis]) || !sameStub(b0[axis], b1[axis])) return false;
  if (sa.t === "nodeCX" && sb.t === "nodeCX" && sa.id !== sb.id) return false;
  if (sa.t === "nodeCY" && sb.t === "nodeCY" && sa.id !== sb.id) return false;
  const oa = "offset" in sa ? sa.offset ?? 0 : 0;
  const ob = "offset" in sb ? sb.offset ?? 0 : 0;
  if (oa === ob) return false;
  setOffset(a0, axis, ob);
  setOffset(a1, axis, ob);
  setOffset(b0, axis, oa);
  setOffset(b1, axis, oa);
  return true;
}
function sameStub(a, b) {
  if (a.t !== b.t) return false;
  if (a.t === "nodeCX" && b.t === "nodeCX") return a.id === b.id && (a.offset ?? 0) === (b.offset ?? 0);
  if (a.t === "nodeCY" && b.t === "nodeCY") return a.id === b.id && (a.offset ?? 0) === (b.offset ?? 0);
  return false;
}
function setOffset(pt, axis, offset) {
  if (axis === "x" && pt.x.t === "nodeCX") pt.x = { t: "nodeCX", id: pt.x.id, offset };
  if (axis === "y" && pt.y.t === "nodeCY") pt.y = { t: "nodeCY", id: pt.y.id, offset };
}
function clonePlan(rp) {
  return {
    ...rp,
    plans: rp.plans.map((p) => ({
      ...p,
      points: p.points.map((pt) => ({ x: { ...pt.x }, y: { ...pt.y } }))
    })),
    gutterRunTrack: new Map(rp.gutterRunTrack),
    channelRunTrack: new Map(rp.channelRunTrack),
    poolGapRunTrack: new Map(rp.poolGapRunTrack),
    gutterTracks: new Map(rp.gutterTracks),
    channelTracks: new Map(rp.channelTracks),
    poolGapTracks: new Map(rp.poolGapTracks),
    gutterLabelNeed: new Map(rp.gutterLabelNeed)
  };
}

// src/route/message-shortcuts.ts
function* messageShortcuts(g) {
  if (g.pools.length < 2) return;
  const vertical = g.orientation === "vertical";
  const time = vertical ? "y" : "x", across = vertical ? "x" : "y";
  const at = (n) => vertical ? n.cy : n.cx;
  const position = (n) => vertical ? n.cx : n.cy;
  const size = (n) => vertical ? n.w : n.h;
  const point = (t, a) => vertical ? { x: a, y: t } : { x: t, y: a };
  const pool = (n) => g.pools.findIndex((p) => position(n) > p[across] && position(n) < p[across] + (vertical ? p.w : p.h));
  const nodes = new Map(g.nodes.map((n) => [n.id, n]));
  const messages = g.edges.filter((e) => e.kind === "msg");
  for (const e of messages) {
    if (e.fromPool || e.points.length <= 2) continue;
    const a = nodes.get(e.from);
    const b = e.toPool ? void 0 : nodes.get(e.to);
    if (!a || a.kind !== "task" || !e.toPool && (!b || at(b) !== at(a))) continue;
    const i = pool(a), j = b ? pool(b) : g.pools.findIndex((p) => p.id === e.toPool);
    if (i < 0 || j < 0 || Math.abs(i - j) !== 1) continue;
    const sign = Math.sign(j - i);
    if (b?.kind === "task") {
      if (e.points.length < 4 || a.attachedTo || b.attachedTo) continue;
      const limit = Math.min(vertical ? a.h : a.w, vertical ? b.h : b.w) / 2 - 10;
      const obstacles = g.nodes.filter((n) => n !== a && n !== b).flatMap(nodeObstacles);
      for (const offset of /* @__PURE__ */ new Set([0, -limit, limit])) {
        const t = at(a) + offset;
        const p = point(t, position(a) + sign * size(a) / 2);
        const q = point(t, position(b) - sign * size(b) / 2);
        const lo2 = Math.min(p[across], q[across]), hi2 = Math.max(p[across], q[across]);
        if (g.edges.some((other) => other !== e && other.points.some((v) => Math.abs(v[time] - t) < 12 && v[across] > lo2 - 10 && v[across] < hi2 + 10))) continue;
        if (obstacles.some((box) => segmentLabelHit(
          p,
          q,
          { x: box.x - 4, y: box.y - 4, w: box.w + 8, h: box.h + 8 }
        ))) continue;
        const w = measureText(e.label ?? "", EDGE_FONT_SIZE);
        const caption2 = vertical ? { x: p.x + (sign > 0 ? 12 : -12 - w), y: t + (offset < 0 ? -24 : 8) } : { x: t + (offset < 0 ? -24 - w : 8), y: p.y + (sign > 0 ? 12 : -27) };
        yield { ...g, edges: g.edges.map((edge) => edge === e ? { ...edge, points: [p, q], hops: void 0, labelPos: e.label ? caption2 : void 0 } : { ...edge, hops: void 0 }) };
      }
      continue;
    }
    if (b && b.kind !== "start") continue;
    const start = point(at(a), position(a) + sign * size(a) / 2);
    const end = point(at(a), b ? position(b) - sign * size(b) / 2 : e.points.at(-1)[across]);
    const changes = /* @__PURE__ */ new Map([[e, [start, end]]]);
    const reply = messages.find((other) => !other.toPool && other.to === e.from && other.points.at(-1)[time] === at(a) && other.points.at(-1)[across] === start[across]);
    if (reply) {
      const p = reply.points;
      if (p.length !== 4 || p[2][time] !== at(a) || p[1][across] !== p[2][across] || Math.abs(p[1][time] - at(a)) < 32 || (vertical ? a.h : a.w) < 48) continue;
      const t = at(a) + Math.sign(p[1][time] - at(a)) * 16;
      changes.set(reply, [p[0], p[1], point(t, p[2][across]), point(t, start[across])]);
    }
    const lo = Math.min(start[across], end[across]) - 8;
    const hi = Math.max(start[across], end[across]) + 8;
    if (g.edges.some((other) => !changes.has(other) && other.points.some((p) => Math.abs(p[time] - start[time]) < 8 && p[across] > lo && p[across] < hi))) continue;
    const right = !reply || reply.points[1][time] < at(a);
    const width = measureText(e.label ?? "", EDGE_FONT_SIZE);
    const caption = vertical ? { x: start.x + (sign > 0 ? 14 : -22 - width), y: start.y + (right ? 8 : -8 - EDGE_FONT_SIZE - 4) } : { x: start.x + (right ? 8 : -24 - width), y: start.y + (sign > 0 ? 12 : -16 - EDGE_FONT_SIZE) };
    yield { ...g, edges: g.edges.map((edge) => ({
      ...edge,
      points: changes.get(edge) ?? edge.points,
      hops: void 0,
      labelPos: edge === e && edge.label ? caption : edge.labelPos
    })) };
  }
}

// src/route/local-candidates.ts
var direction = (a, b) => `${Math.sign(b.x - a.x)},${Math.sign(b.y - a.y)}`;
function sameEntry(a, b) {
  const p = a.points.at(-1), q = b.points.at(-1);
  return p.x === q.x && p.y === q.y && direction(a.points.at(-2), p) === direction(b.points.at(-2), q);
}
function clearTurns(path, edge, g) {
  const near = (p, line2) => line2.some((a, i) => {
    const b = line2[i + 1];
    return b && p.x > Math.min(a.x, b.x) - 8 && p.x < Math.max(a.x, b.x) + 8 && p.y > Math.min(a.y, b.y) - 8 && p.y < Math.max(a.y, b.y) + 8;
  });
  return !g.edges.some((other) => other !== edge && (other.points.some((p) => near(p, path)) || path.some((p) => near(p, other.points))));
}
function* elbows(a, b) {
  if (a.lane === b.lane || a.attachedTo || b.attachedTo) return;
  const dx = b.cx - a.cx, dy = b.cy - a.cy;
  if (Math.abs(dx) < (a.w + b.w) / 2 + 16 || Math.abs(dy) < (a.h + b.h) / 2 + 16) return;
  yield [
    { x: a.cx + Math.sign(dx) * a.w / 2, y: a.cy },
    { x: b.cx, y: a.cy },
    { x: b.cx, y: b.cy - Math.sign(dy) * b.h / 2 }
  ];
  yield [
    { x: a.cx, y: a.cy + Math.sign(dy) * a.h / 2 },
    { x: a.cx, y: b.cy },
    { x: b.cx - Math.sign(dx) * b.w / 2, y: b.cy }
  ];
}
function outsideReturn(a, b, e, g) {
  if (!e.isReturn || e.points.length !== 4 || a.lane === b.lane || a.kind !== "xor" || b.kind !== "xor" || b.label) return;
  const lane = g.lanes.find((l) => l.id === b.lane);
  if (!lane) return;
  const vertical = g.orientation === "vertical";
  const side = Math.sign(vertical ? b.cx - a.cx : b.cy - a.cy);
  const port = (n) => vertical ? { x: n.cx + side * n.w / 2, y: n.cy } : { x: n.cx, y: n.cy + side * n.h / 2 };
  const start = port(a), end = port(b);
  const rail = (vertical ? lane.x + (side > 0 ? lane.w : 0) : lane.y + (side > 0 ? lane.h : 0)) - side * 12;
  if ((rail - (vertical ? end.x : end.y)) * side < 20) return;
  const turn = (p) => vertical ? { ...p, x: rail } : { ...p, y: rail };
  const path = [start, turn(start), turn(end), end];
  if (!clearTurns(path, e, g)) return;
  const peers = g.edges.filter((other) => other !== e);
  const crossings = (edge) => peers.reduce((sum, peer) => sum + rawHits([edge, peer]).length, 0);
  if (crossings({ ...e, points: path }) < crossings(e)) return path;
}
function tighten(points, g) {
  if (points.length !== 4) return;
  const a = points[0], b = points[1], c = points[2], d = points[3];
  const h = b.y === c.y;
  const axis = h ? "y" : "x", span = h ? "x" : "y";
  const side = Math.sign(b[axis] - a[axis]);
  if (!side || side !== Math.sign(c[axis] - d[axis])) return;
  let extent = Math.max(side * a[axis], side * d[axis]) + 24;
  if (extent + 8 >= side * b[axis]) return;
  for (const n of g.nodes) for (const box of nodeObstacles(n)) {
    if (box[span] > Math.max(a[span], d[span]) + 10 || box[span] + (h ? box.w : box.h) < Math.min(a[span], d[span]) - 10) continue;
    const far = side * box[axis] + (side > 0 ? h ? box.h : box.w : 0);
    if (far <= side * b[axis]) extent = Math.max(extent, far + 20);
  }
  if (extent + 8 >= side * b[axis]) return;
  return [a, { ...b, [axis]: side * extent }, { ...c, [axis]: side * extent }, d];
}
function slideHandoff(e, g, count) {
  const boxes = g.nodes.flatMap(nodeObstacles);
  const peers = g.edges.filter((other) => other !== e);
  let best;
  for (let i = 1; i + 2 < e.points.length; i++) {
    const a = e.points[i - 1], b = e.points[i], c = e.points[i + 1], d = e.points[i + 2];
    if (a.y !== b.y || b.x !== c.x || c.y !== d.y || a.x >= b.x || c.x >= d.x) continue;
    const top = Math.min(b.y, c.y) - 8, bottom = Math.max(b.y, c.y) + 8;
    const stops = boxes.filter((o) => o.y < bottom && o.y + o.h > top).map((o) => ({ left: o.x, right: o.x + o.w }));
    for (const other of peers) for (let j = 1; j < other.points.length; j++) {
      const p = other.points[j - 1], q = other.points[j];
      if (p.x === q.x && Math.min(p.y, q.y) < bottom && Math.max(p.y, q.y) > top) {
        stops.push({ left: p.x, right: p.x });
      }
    }
    stops.push({ left: d.x, right: d.x });
    let start = a.x;
    for (const stop of stops.sort((u, v) => u.left - v.left)) {
      if (start >= d.x || !count) break;
      const gap = stop.left - start;
      const x = start + gap / 2;
      start = Math.max(start, stop.right);
      if (gap < 32 || x === b.x) continue;
      const p = { x, y: b.y }, q = { x, y: c.y };
      const u = x > b.x ? b : c, v = x > b.x ? p : q;
      if (boxes.some((o) => segmentLabelHit(
        u,
        v,
        { x: o.x - 8, y: o.y - 8, w: o.w + 16, h: o.h + 16 }
      ))) continue;
      const points = e.points.slice();
      points[i] = p;
      points[i + 1] = q;
      if (!clearTurns(points, e, g)) continue;
      const trial = { ...e, points };
      const hits = peers.reduce((n, other) => n + rawHits([trial, other]).length, 0);
      if (hits < count) {
        count = hits;
        best = points;
      }
    }
  }
  return best;
}
function* localSequenceCandidates(g) {
  const replace = (changes) => ({
    ...g,
    edges: g.edges.map((e) => ({ ...e, points: changes.get(e.id) ?? e.points, hops: void 0 }))
  });
  const sequences = g.edges.filter((e) => e.kind === "seq");
  const nodes = new Map(g.nodes.map((n) => [n.id, n]));
  const horizontal = g.orientation === "horizontal";
  const hits = horizontal ? rawHits(g.edges) : [];
  for (const e of sequences) {
    if (e.points.length < 4 && !(e.points.length === 3 && !e.isReturn && sequences.some((r) => r !== e && (r.isReturn || horizontal && nodes.get(e.to)?.kind === "xor") && r.to === e.to && sameEntry(e, r)))) continue;
    const a = nodes.get(e.from), b = nodes.get(e.to);
    if (!a || !b) continue;
    const crossed = hits.filter((h) => h.a === e.id || h.b === e.id).length;
    if (crossed && !e.isReturn && a.lane !== b.lane && !a.attachedTo && !b.attachedTo) {
      const moved = slideHandoff(e, g, crossed);
      if (moved) yield replace(/* @__PURE__ */ new Map([[e.id, moved]]));
    }
    const outside = outsideReturn(a, b, e, g);
    if (outside) yield replace(/* @__PURE__ */ new Map([[e.id, outside]]));
    const splitBypass = crossed && a.kind === "xor" && b.kind === "xor" && !b.label && e.points[0].x === a.cx && e.points.at(-1).x === b.cx;
    if ((e.isReturn || splitBypass) && a.lane === b.lane && e.points.length === 4 && !a.attachedTo && !b.attachedTo) {
      const lane = g.lanes.find((l) => l.id === a.lane);
      const vertical = g.orientation === "vertical";
      const axis = vertical ? "x" : "y";
      const center = vertical ? a.cx : a.cy;
      const ends = [e.points[0], e.points[3]];
      if (lane && e.points[1][axis] === e.points[2][axis] && center === (vertical ? b.cx : b.cy) && (ends[0][axis] - center) * (ends[1][axis] - center) > 0) {
        const path = e.points.map((p) => ({ ...p, [axis]: 2 * center - p[axis] }));
        const limit = lane[axis] + (vertical ? lane.w : lane.h);
        const track = Math.max(lane[axis] + 12, Math.min(limit - 12, path[1][axis]));
        path[1][axis] = path[2][axis] = track;
        if (Math.abs(track - center) >= Math.max(...ends.map((p) => Math.abs(p[axis] - center))) + 12 && clearTurns(path, e, g)) yield replace(/* @__PURE__ */ new Map([[e.id, path]]));
      }
    }
    const bypass = tighten(e.points, g);
    if (bypass && clearTurns(bypass, e, g)) yield replace(/* @__PURE__ */ new Map([[e.id, bypass]]));
    for (const path of elbows(a, b)) {
      if (!clearTurns(path, e, g)) continue;
      if (g.nodes.some((n) => n !== a && n !== b && nodeObstacles(n).some((box) => {
        const padded = { x: box.x - 8, y: box.y - 8, w: box.w + 16, h: box.h + 16 };
        return segmentLabelHit(path[0], path[1], padded) || segmentLabelHit(path[1], path[2], padded);
      }))) continue;
      yield replace(/* @__PURE__ */ new Map([[e.id, path]]));
    }
  }
  for (let i = 0; i < sequences.length; i++) {
    const a = sequences[i];
    for (const b of sequences.slice(i + 1)) {
      if (a.to !== b.to || a.points.length < 3 || b.points.length < 3) continue;
      const ap = a.points.at(-1), bp = b.points.at(-1);
      const aq = a.points.at(-2), bq = b.points.at(-2);
      if (direction(aq, ap) !== direction(bq, bp)) continue;
      const horizontal2 = aq.y === ap.y;
      if (horizontal2 ? ap.x !== bp.x : ap.y !== bp.y) continue;
      const tail = (e, port) => {
        const p = e.points.slice(0, -2);
        const q = e.points.at(-2);
        return [...p, horizontal2 ? { x: q.x, y: port.y } : { x: port.x, y: q.y }, { ...port }];
      };
      yield replace(/* @__PURE__ */ new Map([[a.id, tail(a, bp)], [b.id, tail(b, ap)]]));
    }
  }
  for (const e of sequences) {
    const p = e.points;
    if (p.length < 5) continue;
    const a = p[0], b = p.at(-1);
    const paths = [];
    for (const x of new Set(p.map((q) => q.x))) paths.push([a, { x, y: a.y }, { x, y: b.y }, b]);
    for (const y of new Set(p.map((q) => q.y))) paths.push([a, { x: a.x, y }, { x: b.x, y }, b]);
    for (const path of paths) {
      const q = simplify(path);
      if (q.length < 2 || q.length >= p.length || direction(q[0], q[1]) !== direction(p[0], p[1]) || direction(q.at(-2), q.at(-1)) !== direction(p.at(-2), p.at(-1))) continue;
      yield replace(/* @__PURE__ */ new Map([[e.id, q]]));
    }
  }
}

// src/oarsp.ts
var CLEAR = 8;
var PORT_STEM = 20;
var CORNER = 6;
var EPS2 = 0.01;
var MIN_VISUAL_SEGMENT = 16;
var PORT_CORNER_GAP = 12;
var MIN_PORT_GAP = 12;
var PORT_SAMPLES = 16;
var WORLD_CAP = 4096;
var BEAM_WIDTH = 48;
function improveDataAssociations(geometry) {
  const routed = improveDataAssociationsOnce(geometry);
  return routed === geometry ? geometry : improveCrowdedPorts(routed);
}
function improveCrowdedPorts(geometry) {
  let edges = geometry.edges;
  let changed = false;
  for (const conflict of conflictComponents(edges, geometry.nodes)) {
    const group2 = [...conflict.ports.keys()].map((id) => edges.find((edge) => edge.id === id));
    if (group2.length < 3) continue;
    const candidates = group2.map((edge) => portCandidates(geometry, edge, conflict.ports.get(edge.id)));
    if (candidates.some((list) => list.length < 2)) continue;
    const focus = new Set(group2.map((edge) => edge.id));
    const candidate = applyChoices(edges, group2, candidates, new Array(group2.length).fill(1));
    if (compare(worldScore(candidate, geometry, focus), worldScore(edges, geometry, focus)) >= 0) continue;
    edges = candidate;
    changed = true;
  }
  return changed ? { ...geometry, edges } : geometry;
}
function improveDataAssociationsOnce(geometry) {
  let changed = false;
  let edges = geometry.edges.map((e) => ({
    ...e,
    points: e.points.map((p) => ({ ...p })),
    hops: void 0
  }));
  for (const conflict of conflictComponents(edges, geometry.nodes)) {
    const group2 = conflict.ids.map((id) => edges.find((e) => e.id === id));
    const focus = new Set(conflict.ids);
    const candidates = group2.map((edge) => conflict.needsGrid ? routeCandidates(geometry, edge, edges.filter((e) => e !== edge)) : portCandidates(geometry, edge, conflict.ports.get(edge.id) ?? /* @__PURE__ */ new Map()));
    if (!conflict.needsGrid) {
      if (candidates.some((list) => list.length < 2)) continue;
      const candidate = applyChoices(edges, group2, candidates, new Array(group2.length).fill(1));
      if (compare(worldScore(candidate, geometry, focus), worldScore(edges, geometry, focus)) < 0) {
        edges = candidate;
        changed = true;
      }
      continue;
    }
    const product = candidates.reduce((n, list) => n * list.length, 1);
    const keep = product <= WORLD_CAP ? product : BEAM_WIDTH;
    let worlds = [{
      choices: new Array(group2.length).fill(0),
      cost: worldScore(edges, geometry, focus)
    }];
    for (let i = 0; i < group2.length; i++) {
      const expanded2 = [];
      for (const world of worlds) for (let choice = 0; choice < candidates[i].length; choice++) {
        const choices = world.choices.slice();
        choices[i] = choice;
        expanded2.push({ choices, cost: worldScore(applyChoices(edges, group2, candidates, choices), geometry, focus) });
      }
      expanded2.sort((a, b) => compare(a.cost, b.cost) || choiceKey(a.choices).localeCompare(choiceKey(b.choices)));
      worlds = expanded2.slice(0, keep);
    }
    const best = worlds[0];
    const current = worldScore(edges, geometry, focus);
    if (!best || compare(best.cost, current) >= 0) continue;
    edges = applyChoices(edges, group2, candidates, best.choices);
    changed = true;
  }
  return changed ? { ...geometry, edges } : geometry;
}
function* connectedRouteCandidates(geometry) {
  const eligible = geometry.edges.filter((e) => e.kind === "seq" || e.kind === "assoc" && (!e.assocKind || e.assocKind === "data"));
  for (const edge of eligible) {
    if (edge.kind !== "assoc" || edge.points.length < 4) continue;
    const a = geometry.nodes.find((n) => n.id === edge.from), b = geometry.nodes.find((n) => n.id === edge.to);
    if (!a || !b || a.lane !== b.lane || a.kind !== "doc" || b.kind !== "task") continue;
    const horizontal = a.cy === b.cy;
    if (!horizontal && a.cx !== b.cx) continue;
    const points = horizontal ? [sidePort(a, a.cx < b.cx ? "right" : "left", a.cy).point, sidePort(b, a.cx < b.cx ? "left" : "right", b.cy).point] : [sidePort(a, a.cy < b.cy ? "bottom" : "top", a.cx).point, sidePort(b, a.cy < b.cy ? "top" : "bottom", b.cx).point];
    if (Math.abs(points[0].x - points[1].x) + Math.abs(points[0].y - points[1].y) < MIN_VISUAL_SEGMENT) continue;
    yield { ...geometry, edges: geometry.edges.map((e) => ({ ...e, points: e === edge ? points : e.points, hops: void 0 })) };
  }
  const hits = rawHits(geometry.edges);
  const crossed = new Set(hits.flatMap((h) => [h.a, h.b]));
  for (const edge of eligible) {
    if (edge.kind !== "assoc" || !crossed.has(edge.id) || edge.points.length < 4) continue;
    const writer = geometry.nodes.find((n) => n.id === edge.from);
    const record = geometry.nodes.find((n) => n.id === edge.to);
    if (writer?.kind !== "task" || record?.kind !== "doc" && record?.kind !== "store") continue;
    const end = edge.points.at(-1), prev = edge.points.at(-2);
    const across = prev.y === end.y;
    const side = across ? end.y < writer.cy ? "top" : "bottom" : end.x < writer.cx ? "left" : "right";
    const start = sidePort(writer, side, across ? writer.cx : writer.cy).point;
    const bend = across ? { x: start.x, y: end.y } : { x: end.x, y: start.y };
    if ((across ? (bend.y - start.y) * Math.sign(end.y - writer.cy) : (bend.x - start.x) * Math.sign(end.x - writer.cx)) < MIN_VISUAL_SEGMENT) continue;
    if ((across ? (end.x - bend.x) * Math.sign(end.x - prev.x) : (end.y - bend.y) * Math.sign(end.y - prev.y)) < MIN_VISUAL_SEGMENT) continue;
    const points = [start, bend, end];
    const edges = geometry.edges.map((e) => ({ ...e, points: e === edge ? points : e.points, hops: void 0 }));
    if (rawHits(edges).length < hits.length) yield { ...geometry, edges };
  }
  const labelHits = new Set(inspectNodeLabelRoutes(geometry).map((h) => h.edgeId));
  const groups = [];
  for (const node of geometry.nodes) {
    const inputs = eligible.filter((e) => e.to === node.id);
    const ids = new Set(inputs.map((e) => e.id));
    if (node.kind === "task" && inputs.length >= 2 && inputs.length <= 4 && inputs.some((e) => e.kind === "seq") && inputs.some((e) => e.kind === "assoc") && (hits.some((h) => ids.has(h.a) || ids.has(h.b)) || inputs.some((e) => labelHits.has(e.id)))) {
      groups.push({ node, endpoint: "to", edges: inputs });
    }
    const outputs = eligible.filter((e) => e.kind === "seq" && e.from === node.id);
    if (isGatewayKind(node.kind) && outputs.length === 2 && outputs.some((a, i) => outputs.slice(i + 1).some((b) => sharedPair(a, b) > 0))) {
      groups.push({ node, endpoint: "from", edges: outputs });
    }
  }
  for (const { node, endpoint, edges: group2 } of groups.slice(0, 3)) {
    const focus = new Set(group2.map((e) => e.id));
    const fixed = geometry.edges.filter((e) => !focus.has(e.id));
    const candidates = group2.map((edge) => {
      const ports = ["left", "right", "top", "bottom"].map((side) => {
        const horizontal = side === "left" || side === "right";
        const axis = horizontal ? "cy" : "cx";
        const ordered = [...group2].sort((a, b) => {
          const peerA = geometry.nodes.find((n) => n.id === a[endpoint === "to" ? "from" : "to"]);
          const peerB = geometry.nodes.find((n) => n.id === b[endpoint === "to" ? "from" : "to"]);
          const other = horizontal ? "cx" : "cy";
          const tieDirection = side === "left" || side === "top" ? -1 : 1;
          return peerA[axis] - peerB[axis] || tieDirection * (peerA[other] - peerB[other]) || a.id.localeCompare(b.id);
        });
        const span = horizontal ? node.h : node.w;
        const gap = Math.min(16, (span - 2 * CORNER) / (group2.length - 1));
        const offset = isGatewayKind(node.kind) ? 0 : (ordered.indexOf(edge) - (group2.length - 1) / 2) * gap;
        return sidePort(node, side, (horizontal ? node.cy : node.cx) + offset);
      });
      const paths = endpoint === "from" ? shortPortPaths(geometry, edge, fixed, ports) : shortestPaths(geometry, edge, fixed, { targets: ports, limit: 6, local: true });
      return [edge.points, ...paths];
    });
    let worlds = [{ choices: group2.map(() => 0), cost: worldScore(geometry.edges, geometry) }];
    for (let i = 0; i < group2.length; i++) {
      const next = [];
      for (const world of worlds) for (let choice = 0; choice < candidates[i].length; choice++) {
        const choices = [...world.choices];
        choices[i] = choice;
        next.push({ choices, cost: worldScore(applyChoices(geometry.edges, group2, candidates, choices), geometry) });
      }
      next.sort((a, b) => compare(a.cost, b.cost) || choiceKey(a.choices).localeCompare(choiceKey(b.choices)));
      worlds = next.slice(0, BEAM_WIDTH);
    }
    for (const world of worlds) {
      const edges = applyChoices(geometry.edges, group2, candidates, world.choices).map((e) => ({ ...e, hops: void 0 }));
      yield { ...geometry, edges };
    }
  }
}
function shortPortPaths(geometry, edge, fixed, sources) {
  const target = geometry.nodes.find((n) => n.id === edge.to);
  if (!target) return [];
  const options = [];
  const seen = /* @__PURE__ */ new Set();
  for (const source of sources) for (const end of boundaryRayPorts(target)) {
    for (const elbow of [{ x: source.stub.x, y: end.stub.y }, { x: end.stub.x, y: source.stub.y }]) {
      const path = simplify([source.point, source.stub, elbow, end.stub, end.point]);
      if (path.length < 2 || seen.has(pathKey(path))) continue;
      seen.add(pathKey(path));
      const cost = score(path, edge, fixed, geometry.nodes);
      cost[0] += inspectNodeLabelRoutes({ ...geometry, edges: [{ ...edge, points: path }] }).length;
      const sourceDir = { x: source.stub.x - source.point.x, y: source.stub.y - source.point.y };
      const first = path[1];
      if ((first.x - source.point.x) * sourceDir.x + (first.y - source.point.y) * sourceDir.y <= 0) continue;
      options.push({ path, cost, face: `${source.dir}:${sourceDir.x > 0}:${sourceDir.y > 0}` });
    }
  }
  options.sort((a, b) => compare(a.cost, b.cost) || pathKey(a.path).localeCompare(pathKey(b.path)));
  const faces = /* @__PURE__ */ new Map();
  return options.filter((o) => {
    const count = faces.get(o.face) ?? 0;
    if (count >= 2 || o.cost[0] > 0) return false;
    faces.set(o.face, count + 1);
    return true;
  }).slice(0, 8).map((o) => o.path);
}
function routeCandidates(geometry, edge, others) {
  const out = [edge.points];
  const seen = /* @__PURE__ */ new Set([pathKey(edge.points)]);
  for (const endpoint of ["from", "to"]) {
    const node = geometry.nodes.find((n) => n.id === edge[endpoint]);
    if (!node) continue;
    const original = edge.points[endpoint === "from" ? 0 : edge.points.length - 1];
    const side = portSide(node, original);
    for (const port of boundaryRayPorts(node).filter((p) => portSide(node, p.point) === side)) {
      for (const path2 of portCandidates(geometry, edge, /* @__PURE__ */ new Map([[endpoint, port.point]]))) addCandidate(out, seen, path2);
    }
  }
  if (inspectNodeLabelRoutes({ ...geometry, edges: [edge] }).length > 0) {
    const originalCost = score(edge.points, edge, others, geometry.nodes);
    const safe = out.slice(1).map((path2) => ({ path: path2, cost: score(path2, edge, others, geometry.nodes) })).filter((c) => c.cost[0] === 0 && c.cost[1] <= originalCost[1] && inspectNodeLabelRoutes({ ...geometry, edges: [{ ...edge, points: c.path }] }).length === 0).sort((a, b) => compare(a.cost, b.cost));
    if (safe.length) return [edge.points, ...safe.slice(0, 3).map((c) => c.path)];
  }
  const path = shortestPaths(geometry, edge, others)[0];
  if (path) addCandidate(out, seen, path);
  return out;
}
function portCandidates(geometry, edge, ports) {
  const out = [edge.points];
  const from = geometry.nodes.find((n) => n.id === edge.from);
  const to = geometry.nodes.find((n) => n.id === edge.to);
  if (!from || !to || edge.points.length < 2) return out;
  const sourceSide = portSide(from, edge.points[0]);
  const targetSide = portSide(to, edge.points.at(-1));
  if (!sourceSide || !targetSide) return out;
  const points = edge.points.map((p) => ({ ...p }));
  if (ports.has("from") && !moveEndpoint(points, from, sourceSide, ports.get("from"), true)) return out;
  if (ports.has("to") && !moveEndpoint(points, to, targetSide, ports.get("to"), false)) return out;
  out.push(simplify(points));
  return out;
}
function moveEndpoint(points, node, side, point, source) {
  const endpoint = source ? 0 : points.length - 1;
  const adjacent = source ? 1 : points.length - 2;
  const a = points[endpoint], b = points[adjacent];
  const previousAdjacent = { ...b };
  const horizontal = side === "left" || side === "right";
  if (horizontal ? Math.abs(a.y - b.y) >= EPS2 : Math.abs(a.x - b.x) >= EPS2) return false;
  points[endpoint] = { ...point };
  if (horizontal) {
    b.y = point.y;
    b.x = side === "right" ? Math.max(b.x, node.x + node.w + PORT_STEM) : Math.min(b.x, node.x - PORT_STEM);
  } else {
    b.x = point.x;
    b.y = side === "bottom" ? Math.max(b.y, node.y + node.h + PORT_STEM) : Math.min(b.y, node.y - PORT_STEM);
  }
  const continuation = points[source ? adjacent + 1 : adjacent - 1];
  if (continuation) {
    if (horizontal && Math.abs(previousAdjacent.x - continuation.x) < EPS2) {
      continuation.x = b.x;
    } else if (!horizontal && Math.abs(previousAdjacent.y - continuation.y) < EPS2) {
      continuation.y = b.y;
    }
  }
  return points.every((p, i) => i === 0 || Math.abs(p.x - points[i - 1].x) < EPS2 || Math.abs(p.y - points[i - 1].y) < EPS2);
}
function addCandidate(out, seen, path) {
  const key2 = pathKey(path);
  if (seen.has(key2)) return;
  seen.add(key2);
  out.push(path);
}
function shortestPaths(geometry, edge, others, options = {}) {
  const from = geometry.nodes.find((n) => n.id === edge.from);
  const to = geometry.nodes.find((n) => n.id === edge.to);
  if (!from || !to || from.id === to.id) return [];
  const labelRects = geometry.nodes.flatMap((n) => {
    const label = externalNodeLabel(n);
    return label ? [{ x1: label.box.x - 2, y1: label.box.y - 2, x2: label.box.x + label.box.w + 2, y2: label.box.y + label.box.h + 2 }] : [];
  });
  const rects = [...geometry.nodes.map(expanded), ...labelRects];
  const sources = options.sources ?? boundaryRayPorts(from);
  const targets = options.targets ?? boundaryRayPorts(to);
  const margin = Math.max(80, from.w, from.h, to.w, to.h);
  const bounds = {
    x1: Math.min(from.x, to.x) - margin,
    x2: Math.max(from.x + from.w, to.x + to.w) + margin,
    y1: Math.min(from.y, to.y) - margin,
    y2: Math.max(from.y + from.h, to.y + to.h) + margin
  };
  const lane = from.lane === to.lane ? geometry.lanes.find((l) => l.id === from.lane) : void 0;
  const inLane = (p) => !lane || (geometry.orientation === "vertical" ? p.x >= lane.x - EPS2 && p.x <= lane.x + lane.w + EPS2 : p.y >= lane.y - EPS2 && p.y <= lane.y + lane.h + EPS2);
  const usableSources = sources.filter((p) => inLane(p.stub) && !labelRects.some((r) => blocked(p.point, p.stub, r)));
  const usableTargets = targets.filter((p) => inLane(p.stub) && !labelRects.some((r) => blocked(p.point, p.stub, r)));
  if (usableSources.length === 0 || usableTargets.length === 0) return [];
  const xs = unique([
    ...rects.flatMap((r) => [r.x1, r.x2]),
    ...usableSources.map((p) => p.stub.x),
    ...usableTargets.map((p) => p.stub.x)
  ]).filter((x) => !options.local || x >= bounds.x1 && x <= bounds.x2);
  const ys = unique([
    ...rects.flatMap((r) => [r.y1, r.y2]),
    ...usableSources.map((p) => p.stub.y),
    ...usableTargets.map((p) => p.stub.y)
  ]).filter((y) => !options.local || y >= bounds.y1 && y <= bounds.y2);
  const points = [];
  const byKey = /* @__PURE__ */ new Map();
  for (const y of ys) for (const x of xs) {
    const p = { x, y };
    if (!inLane(p) || rects.some((r) => inside(p, r))) continue;
    byKey.set(key(p), points.length);
    points.push(p);
  }
  const adjacent = points.map(() => []);
  connectLines(points, adjacent, rects, true);
  connectLines(points, adjacent, rects, false);
  const stateCount = points.length * 2;
  const dist = new Array(stateCount);
  const prev = new Int32Array(stateCount).fill(-1);
  const root = new Int32Array(stateCount).fill(-1);
  const heap = new MinHeap();
  usableSources.forEach((port, i) => {
    const v = byKey.get(key(port.stub));
    if (v === void 0) return;
    const state = v * 2 + port.dir;
    const initial = segmentCost(port.point, port.stub, edge, others);
    if (portSide(from, port.point) !== preferredSide(from, to)) initial[2] += 1e4;
    if (!dist[state] || compare(initial, dist[state]) < 0) {
      dist[state] = initial;
      root[state] = i;
      heap.push(state, initial);
    }
  });
  while (heap.length > 0) {
    const item = heap.pop();
    if (dist[item.state] !== item.cost) continue;
    const v = Math.floor(item.state / 2);
    const dir = item.state % 2;
    for (const next of adjacent[v]) {
      if (prev[item.state] === -1 && root[item.state] >= 0) {
        const source = usableSources[root[item.state]];
        const dx = source.stub.x - source.point.x, dy = source.stub.y - source.point.y;
        if ((points[next.to].x - points[v].x) * dx + (points[next.to].y - points[v].y) * dy < -EPS2) continue;
      }
      const seg = segmentCost(points[v], points[next.to], edge, others);
      if (dir !== next.dir) seg[5]++;
      const cost = add(item.cost, seg);
      const state = next.to * 2 + next.dir;
      if (dist[state] && compare(cost, dist[state]) >= 0) continue;
      dist[state] = cost;
      prev[state] = item.state;
      root[state] = root[item.state];
      heap.push(state, cost);
    }
  }
  const finishes = [];
  for (const target of usableTargets) {
    const v = byKey.get(key(target.stub));
    if (v === void 0) continue;
    for (const dir of [0, 1]) {
      const state = v * 2 + dir;
      const base = dist[state];
      if (!base) continue;
      const tail = segmentCost(target.stub, target.point, edge, others);
      if (portSide(to, target.point) !== preferredSide(to, from)) tail[2] += 1e4;
      if (dir !== target.dir) tail[5]++;
      const cost = add(base, tail);
      finishes.push({ state, target, cost });
    }
  }
  finishes.sort((a, b) => compare(a.cost, b.cost) || key(a.target.point).localeCompare(key(b.target.point)) || a.state - b.state);
  const out = [], seen = /* @__PURE__ */ new Set();
  const faces = /* @__PURE__ */ new Set();
  for (const finish of finishes) {
    if (root[finish.state] < 0) continue;
    const grid2 = [];
    for (let state = finish.state; state >= 0; state = prev[state]) {
      grid2.push(points[Math.floor(state / 2)]);
      if (prev[state] < 0) break;
    }
    grid2.reverse();
    const path = simplify([usableSources[root[finish.state]].point, ...grid2, finish.target.point]);
    const pathId = pathKey(path);
    if (seen.has(pathId)) continue;
    const face = `${portSide(from, path[0])}:${portSide(to, path.at(-1))}`;
    if ((options.limit ?? 1) > 1 && faces.has(face)) continue;
    faces.add(face);
    seen.add(pathId);
    out.push(path);
    if (out.length >= (options.limit ?? 1)) break;
  }
  return out;
}
function boundaryRayPorts(node) {
  const out = [];
  for (let i = 0; i < PORT_SAMPLES; i++) {
    const angle = i * 2 * Math.PI / PORT_SAMPLES;
    const dx = Math.cos(angle), dy = Math.sin(angle);
    const tx = node.w / 2 / Math.max(Math.abs(dx), EPS2);
    const ty = node.h / 2 / Math.max(Math.abs(dy), EPS2);
    if (tx <= ty) out.push(sidePort(node, dx >= 0 ? "right" : "left", clamp(node.cy + dy * tx, node.y + CORNER, node.y + node.h - CORNER)));
    else out.push(sidePort(node, dy >= 0 ? "bottom" : "top", clamp(node.cx + dx * ty, node.x + CORNER, node.x + node.w - CORNER)));
  }
  return uniquePorts(out);
}
function sidePort(node, side, at) {
  at = Math.round(at * 100) / 100;
  const r = isEventKind(node.kind) ? node.w / 2 : 0;
  const inset = (off) => node.labelSide === "inside" ? jisInset(node, side, off) : isGatewayKind(node.kind) ? Math.abs(off) : r > 0 ? r - Math.sqrt(Math.max(0, r * r - off * off)) : 0;
  if (side === "left") {
    const x = node.x + inset(at - node.cy);
    return { point: { x, y: at }, stub: { x: node.x - PORT_STEM, y: at }, dir: 0 };
  }
  if (side === "right") {
    const x = node.x + node.w - inset(at - node.cy);
    return { point: { x, y: at }, stub: { x: node.x + node.w + PORT_STEM, y: at }, dir: 0 };
  }
  if (side === "top") {
    const y2 = node.y + inset(at - node.cx);
    return { point: { x: at, y: y2 }, stub: { x: at, y: node.y - PORT_STEM }, dir: 1 };
  }
  const y = node.y + node.h - inset(at - node.cx);
  return { point: { x: at, y }, stub: { x: at, y: node.y + node.h + PORT_STEM }, dir: 1 };
}
function uniquePorts(ports) {
  const seen = /* @__PURE__ */ new Set();
  return ports.filter((port) => {
    const id = `${key(port.point)}:${port.dir}`;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}
function connectLines(points, adjacent, rects, horizontal) {
  const groups = /* @__PURE__ */ new Map();
  points.forEach((p, i) => {
    const k = horizontal ? p.y : p.x;
    const list = groups.get(k) ?? [];
    list.push(i);
    groups.set(k, list);
  });
  for (const group2 of groups.values()) {
    group2.sort((a, b) => horizontal ? points[a].x - points[b].x : points[a].y - points[b].y);
    for (let i = 0; i + 1 < group2.length; i++) {
      const a = group2[i], b = group2[i + 1];
      if (rects.some((r) => blocked(points[a], points[b], r))) continue;
      const dir = horizontal ? 0 : 1;
      adjacent[a].push({ to: b, dir });
      adjacent[b].push({ to: a, dir });
    }
  }
}
function conflictComponents(edges, nodes) {
  const eligible = edges.filter((e) => e.kind === "assoc" && (!e.assocKind || e.assocKind === "data"));
  const active = /* @__PURE__ */ new Set();
  const gridEdges = /* @__PURE__ */ new Set();
  const assignedPorts = /* @__PURE__ */ new Map();
  const links = new Map(eligible.map((e) => [e.id, /* @__PURE__ */ new Set()]));
  for (const hit of inspectNodeLabelRoutes({ nodes, edges: eligible })) {
    active.add(hit.edgeId);
    gridEdges.add(hit.edgeId);
  }
  const link = (a, b, needsGrid = false) => {
    active.add(a.id);
    active.add(b.id);
    if (needsGrid) {
      gridEdges.add(a.id);
      gridEdges.add(b.id);
    }
    links.get(a.id).add(b.id);
    links.get(b.id).add(a.id);
  };
  for (let i = 0; i < eligible.length; i++) for (let j = i + 1; j < eligible.length; j++) {
    const a = eligible[i], b = eligible[j];
    if (a.from !== b.from && a.to !== b.to && sharedPair(a, b) > 0) link(a, b, true);
  }
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const portGroups = /* @__PURE__ */ new Map();
  const addPort = (edge, endpoint, nodeId, point, next) => {
    const node = nodeById.get(nodeId), side = node && portSide(node, point);
    if (!node || !side) return;
    const key2 = `${endpoint}:${nodeId}:${side}`;
    const list = portGroups.get(key2) ?? [];
    list.push({ edge, endpoint, at: side === "left" || side === "right" ? point.y : point.x, side, stem: [point, next] });
    portGroups.set(key2, list);
  };
  for (const edge of eligible) {
    addPort(edge, "from", edge.from, edge.points[0], edge.points[1] ?? edge.points[0]);
    addPort(edge, "to", edge.to, edge.points.at(-1), edge.points.at(-2) ?? edge.points.at(-1));
  }
  for (const uses of portGroups.values()) {
    if (uses.length < 3) continue;
    const crowded = uses.some((a, i) => uses.slice(i + 1).some((b) => Math.abs(a.at - b.at) < MIN_PORT_GAP && projectedStemOverlap(a.stem, b.stem, a.side) > 0));
    if (!crowded) continue;
    const nodeId = uses[0].edge[uses[0].endpoint];
    const node = nodeById.get(nodeId);
    const side = uses[0].side;
    let candidates = boundaryRayPorts(node).filter((port) => portSide(node, port.point) === side).map((port) => ({ point: port.point, at: side === "left" || side === "right" ? port.point.y : port.point.x })).sort((a, b) => a.at - b.at);
    const candidateGap = Math.min(...candidates.slice(1).map((candidate, i) => candidate.at - candidates[i].at));
    if (candidates.length < uses.length || candidateGap < MIN_PORT_GAP) {
      const lo = (side === "left" || side === "right" ? node.y : node.x) + CORNER;
      const hi = (side === "left" || side === "right" ? node.y + node.h : node.x + node.w) - CORNER;
      const span = MIN_PORT_GAP * (uses.length - 1);
      if (hi - lo < span) continue;
      const mean = uses.reduce((sum, use) => sum + use.at, 0) / uses.length;
      const start = clamp(mean - span / 2, lo, hi - span);
      candidates = Array.from({ length: uses.length }, (_, i) => {
        const port = sidePort(node, side, start + i * MIN_PORT_GAP);
        return { point: port.point, at: start + i * MIN_PORT_GAP };
      });
    }
    if (candidates.length < uses.length) continue;
    const ordered = [...uses].sort((a, b) => a.at - b.at || a.edge.id.localeCompare(b.edge.id));
    let best = candidates.slice(0, ordered.length);
    let bestDistance = Infinity;
    for (let start = 0; start + ordered.length <= candidates.length; start++) {
      const window = candidates.slice(start, start + ordered.length);
      const distance2 = window.reduce((sum, candidate, i) => sum + Math.abs(candidate.at - ordered[i].at), 0);
      if (distance2 < bestDistance) {
        best = window;
        bestDistance = distance2;
      }
    }
    for (let i = 0; i < ordered.length; i++) {
      const use = ordered[i];
      const ports = assignedPorts.get(use.edge.id) ?? /* @__PURE__ */ new Map();
      ports.set(use.endpoint, best[i].point);
      assignedPorts.set(use.edge.id, ports);
    }
    for (let i = 0; i < uses.length; i++) for (let j = i + 1; j < uses.length; j++) {
      link(uses[i].edge, uses[j].edge);
    }
  }
  const out = [];
  const unseen = new Set(active);
  while (unseen.size > 0) {
    const first = [...unseen].sort()[0];
    const stack = [first];
    const component = [];
    unseen.delete(first);
    while (stack.length > 0) {
      const id = stack.pop();
      component.push(id);
      for (const next of [...links.get(id) ?? []].sort().reverse()) {
        if (!unseen.delete(next)) continue;
        stack.push(next);
      }
    }
    out.push({
      ids: component.sort(),
      needsGrid: component.some((id) => gridEdges.has(id)),
      ports: new Map(component.flatMap((id) => assignedPorts.has(id) ? [[id, assignedPorts.get(id)]] : []))
    });
  }
  return out;
}
function applyChoices(edges, group2, candidates, choices) {
  const picked = new Map(group2.map((edge, i) => [edge.id, candidates[i][choices[i]]]));
  return edges.map((edge) => {
    const points = picked.get(edge.id);
    return points ? { ...edge, points, labelPos: edge.labelPos && { ...edge.labelPos }, hops: void 0 } : edge;
  });
}
function worldScore(edges, geometry, focus) {
  const total = [0, 0, 0, 0, 0, 0, 0];
  for (const edge of edges) {
    if (focus && !focus.has(edge.id)) continue;
    const part = score(edge.points, edge, edges.filter((e) => e !== edge), geometry.nodes);
    for (let i = 0; i < total.length; i++) total[i] = total[i] + part[i];
  }
  total[2] = portOrderPenalty(edges, geometry.nodes);
  total[0] += inspectNodeLabelRoutes({ ...geometry, edges }).length;
  total[5] = visualAppearancePenalty({ ...geometry, edges }) * 1e3 + total[5];
  return total;
}
function visualAppearancePenalty(geometry) {
  const nodes = new Map(geometry.nodes.map((n) => [n.id, n]));
  let penalty = 0;
  for (const edge of geometry.edges) {
    let length = 0;
    for (let i = 1; i + 2 < edge.points.length; i++) {
      const a = edge.points[i], b = edge.points[i + 1];
      penalty += Math.max(0, MIN_VISUAL_SEGMENT - Math.abs(a.x - b.x) - Math.abs(a.y - b.y));
    }
    for (let i = 0; i + 1 < edge.points.length; i++) {
      length += Math.abs(edge.points[i + 1].x - edge.points[i].x) + Math.abs(edge.points[i + 1].y - edge.points[i].y);
    }
    const first = edge.points[0], last = edge.points.at(-1);
    penalty += length - Math.abs(last.x - first.x) - Math.abs(last.y - first.y);
    if (!edge.isReturn) {
      const axis = geometry.orientation === "horizontal" ? "x" : "y";
      const direction2 = Math.sign(last[axis] - first[axis]);
      if (direction2 !== 0) for (let i = 0; i + 1 < edge.points.length; i++) {
        const step = (edge.points[i + 1][axis] - edge.points[i][axis]) * direction2;
        if (step < 0) penalty -= step;
      }
    }
    if (edge.kind !== "assoc") continue;
    const from = nodes.get(edge.from), to = nodes.get(edge.to);
    if (from) penalty += cornerPortPenalty(from, edge.points[0]);
    if (to) penalty += cornerPortPenalty(to, edge.points.at(-1));
  }
  return penalty;
}
function cornerPortPenalty(node, point) {
  const side = portSide(node, point);
  if (!side) return 0;
  const at = side === "left" || side === "right" ? point.y - node.y : point.x - node.x;
  const span = side === "left" || side === "right" ? node.h : node.w;
  return Math.max(0, PORT_CORNER_GAP - Math.min(at, span - at));
}
function portOrderPenalty(edges, nodes) {
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const groups = /* @__PURE__ */ new Map();
  const add2 = (node, peer, point, next) => {
    const side = portSide(node, point);
    if (!side) return;
    const verticalSide = side === "left" || side === "right";
    const key2 = `${node.id}:${side}`;
    const list = groups.get(key2) ?? [];
    list.push({
      at: verticalSide ? point.y : point.x,
      toward: verticalSide ? peer.cy : peer.cx,
      misaligned: side !== preferredSide(node, peer),
      side,
      stem: [point, next]
    });
    groups.set(key2, list);
  };
  for (const edge of edges) {
    if (edge.kind !== "assoc") continue;
    const from = nodeById.get(edge.from), to = nodeById.get(edge.to);
    if (!from || !to) continue;
    add2(from, to, edge.points[0], edge.points[1] ?? edge.points[0]);
    add2(to, from, edge.points.at(-1), edge.points.at(-2) ?? edge.points.at(-1));
  }
  let misaligned = 0, proximity = 0, inversions = 0;
  for (const uses of groups.values()) misaligned += uses.filter((use) => use.misaligned).length;
  for (const uses of groups.values()) for (let i = 0; i < uses.length; i++) for (let j = i + 1; j < uses.length; j++) {
    const a = uses[i], b = uses[j];
    const gap = Math.abs(a.at - b.at);
    if (gap < MIN_PORT_GAP && projectedStemOverlap(a.stem, b.stem, a.side) > 0) {
      proximity += MIN_PORT_GAP - gap;
    } else if ((a.at - b.at) * (a.toward - b.toward) < 0) inversions++;
  }
  return misaligned * 1e4 + proximity * 100 + inversions;
}
function projectedStemOverlap(a, b, side) {
  const axis = side === "left" || side === "right" ? "x" : "y";
  return Math.max(
    0,
    Math.min(Math.max(a[0][axis], a[1][axis]), Math.max(b[0][axis], b[1][axis])) - Math.max(Math.min(a[0][axis], a[1][axis]), Math.min(b[0][axis], b[1][axis]))
  );
}
function preferredSide(node, peer) {
  const dx = peer.cx - node.cx, dy = peer.cy - node.cy;
  return Math.abs(dx) >= Math.abs(dy) ? dx >= 0 ? "right" : "left" : dy >= 0 ? "bottom" : "top";
}
function portSide(node, p) {
  if (isEventKind(node.kind) || isGatewayKind(node.kind)) {
    const dx = p.x - node.cx, dy = p.y - node.cy;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return void 0;
    return Math.abs(dx) >= Math.abs(dy) ? dx >= 0 ? "right" : "left" : dy >= 0 ? "bottom" : "top";
  }
  if (Math.abs(p.x - node.x) < 1) return "left";
  if (Math.abs(p.x - node.x - node.w) < 1) return "right";
  if (Math.abs(p.y - node.y) < 1) return "top";
  if (Math.abs(p.y - node.y - node.h) < 1) return "bottom";
  return void 0;
}
function score(points, edge, others, nodes) {
  const out = [0, 0, 0, 0, 0, Math.max(0, points.length - 2), 0];
  for (let i = 0; i + 1 < points.length; i++) {
    const seg = segmentCost(points[i], points[i + 1], edge, others);
    out[1] += seg[1];
    out[3] += seg[3];
    out[4] += seg[4];
    out[6] += seg[6];
    for (const n of nodes) {
      if (i === 0 && n.id === edge.from || i === points.length - 2 && n.id === edge.to) continue;
      if (blocked(points[i], points[i + 1], { x1: n.x + 2, y1: n.y + 2, x2: n.x + n.w - 2, y2: n.y + n.h - 2 })) out[0]++;
    }
  }
  return out;
}
function segmentCost(a, b, edge, others) {
  const out = [
    0,
    0,
    0,
    0,
    0,
    0,
    Math.abs(a.x - b.x) + Math.abs(a.y - b.y)
  ];
  for (const other of others) for (let i = 0; i + 1 < other.points.length; i++) {
    const c = other.points[i], d = other.points[i + 1];
    out[1] += overlap(a, b, c, d);
    if (segCross(a, b, c, d)) {
      out[4]++;
      if (other.onSpine) out[3]++;
    }
  }
  return out;
}
function sharedPair(a, b) {
  let n = 0;
  for (let i = 0; i + 1 < a.points.length; i++) for (let j = 0; j + 1 < b.points.length; j++) {
    n += overlap(a.points[i], a.points[i + 1], b.points[j], b.points[j + 1]);
  }
  return n;
}
function overlap(a, b, c, d) {
  const ah = Math.abs(a.y - b.y) < EPS2, ch = Math.abs(c.y - d.y) < EPS2;
  if (ah !== ch) return 0;
  if (ah) {
    if (Math.abs(a.y - c.y) > 1) return 0;
    return Math.max(0, Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x)) - Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x)));
  }
  if (Math.abs(a.x - c.x) > 1) return 0;
  return Math.max(0, Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y)) - Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y)));
}
function expanded(n) {
  return { x1: n.x - CLEAR, y1: n.y - CLEAR, x2: n.x + n.w + CLEAR, y2: n.y + n.h + CLEAR };
}
function inside(p, r) {
  return p.x > r.x1 + EPS2 && p.x < r.x2 - EPS2 && p.y > r.y1 + EPS2 && p.y < r.y2 - EPS2;
}
function blocked(a, b, r) {
  if (Math.abs(a.y - b.y) < EPS2) {
    return a.y > r.y1 + EPS2 && a.y < r.y2 - EPS2 && Math.max(a.x, b.x) > r.x1 + EPS2 && Math.min(a.x, b.x) < r.x2 - EPS2;
  }
  return a.x > r.x1 + EPS2 && a.x < r.x2 - EPS2 && Math.max(a.y, b.y) > r.y1 + EPS2 && Math.min(a.y, b.y) < r.y2 - EPS2;
}
function unique(values) {
  return [...new Set(values.map((n) => Math.round(n * 100) / 100))].sort((a, b) => a - b);
}
function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}
function key(p) {
  return `${p.x},${p.y}`;
}
function pathKey(points) {
  return points.map(key).join("|");
}
function choiceKey(choices) {
  return choices.join(",");
}
function add(a, b) {
  return a.map((n, i) => n + b[i]);
}
function compare(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}
var MinHeap = class {
  items = [];
  get length() {
    return this.items.length;
  }
  push(state, cost) {
    this.items.push({ state, cost });
    for (let i = this.items.length - 1; i > 0; ) {
      const p = Math.floor((i - 1) / 2);
      if (compare(this.items[p].cost, cost) <= 0) break;
      this.items[i] = this.items[p];
      i = p;
      this.items[i] = { state, cost };
    }
  }
  pop() {
    const first = this.items[0];
    const last = this.items.pop();
    if (!first || !last || this.items.length === 0) return first;
    this.items[0] = last;
    for (let i = 0; ; ) {
      const l = i * 2 + 1, r = l + 1;
      let best = i;
      if (l < this.items.length && compare(this.items[l].cost, this.items[best].cost) < 0) best = l;
      if (r < this.items.length && compare(this.items[r].cost, this.items[best].cost) < 0) best = r;
      if (best === i) break;
      [this.items[i], this.items[best]] = [this.items[best], this.items[i]];
      i = best;
    }
    return first;
  }
};

// src/markers.ts
function eventMarkerGroup(n, stroke) {
  const raw = n.subtype;
  if (!raw || raw === "none") return "";
  if (!EVENT_MARKER_SET.has(raw)) {
    return `<rect data-event-marker="unknown" data-unknown-subtype="${escAttr(raw)}" x="${n.cx}" y="${n.cy}" width="0" height="0"/>`;
  }
  const filled = isThrowEvent(n);
  return eventMarker(raw, filled, n.cx, n.cy, stroke);
}
function stamp(svg, attrs) {
  return svg.replace(/^<([a-z]+)\b/, `<$1 ${attrs}`);
}
var EVENT_MARKER_SET = /* @__PURE__ */ new Set([
  "message",
  "timer",
  "error",
  "escalation",
  "cancel",
  "compensation",
  "conditional",
  "link",
  "signal",
  "terminate",
  "multiple",
  "parallelMultiple"
]);
function eventMarker(trigger, filled, cx, cy, stroke) {
  const fill2 = filled ? stroke : "none";
  const inner = filled ? "#ffffff" : stroke;
  const s = `fill="${fill2}" stroke="${stroke}" stroke-width="1.1" stroke-linejoin="round"`;
  const line2 = `fill="none" stroke="${stroke}" stroke-width="1.1" stroke-linecap="round"`;
  const body = markerPath(trigger, filled, cx, cy, s, line2, inner);
  if (body === "") return "";
  return stamp(body, `data-event-marker="${trigger}" data-event-filled="${filled ? "true" : "false"}"`);
}
function markerPath(trigger, filled, cx, cy, s, line2, inner) {
  switch (trigger) {
    case "message": {
      const w = 14, h = 10;
      const x = cx - w / 2, y = cy - h / 2;
      return `<rect x="${x}" y="${y}" width="${w}" height="${h}" ${s}/><path d="M ${x} ${y} L ${cx} ${cy + 1} L ${x + w} ${y}" fill="none" stroke="${filled ? "#ffffff" : inner}" stroke-width="1.1"/>`;
    }
    case "timer":
      return `<circle cx="${cx}" cy="${cy}" r="8" fill="none" stroke="${strokeOf(s)}" stroke-width="1.1"/><circle cx="${cx}" cy="${cy}" r="6.2" fill="none" stroke="${strokeOf(s)}" stroke-width="0.9"/><path d="M ${cx} ${cy} L ${cx} ${cy - 4.2} M ${cx} ${cy} L ${cx + 3.2} ${cy + 1.6}" ${line2}/>`;
    case "error":
      return `<path d="M ${cx - 1.2} ${cy - 7.2} L ${cx + 4.2} ${cy - 0.6} L ${cx + 0.6} ${cy - 0.6} L ${cx + 2.4} ${cy + 7.2} L ${cx - 4.4} ${cy + 0.4} L ${cx - 0.2} ${cy + 0.4} Z" ${s}/>`;
    case "escalation":
      return `<path d="M ${cx} ${cy - 7.2} L ${cx + 5.6} ${cy + 6.4} L ${cx} ${cy + 2.4} L ${cx - 5.6} ${cy + 6.4} Z" ${s}/>`;
    case "cancel":
      return `<path d="M ${cx - 5.2} ${cy - 5.2} L ${cx + 5.2} ${cy + 5.2} M ${cx + 5.2} ${cy - 5.2} L ${cx - 5.2} ${cy + 5.2}" ${line2.replace('stroke-width="1.1"', 'stroke-width="1.8"')}/>`;
    case "compensation":
      return `<path d="M ${cx + 6.2} ${cy - 5.4} L ${cx - 0.2} ${cy} L ${cx + 6.2} ${cy + 5.4} Z" ${s}/><path d="M ${cx + 0.4} ${cy - 5.4} L ${cx - 6} ${cy} L ${cx + 0.4} ${cy + 5.4} Z" ${s}/>`;
    case "conditional": {
      const x = cx - 5, y = cy - 6.5;
      return `<rect x="${x}" y="${y}" width="10" height="13" rx="0.5" ${s}/><path d="M ${x + 2} ${y + 3.2} H ${x + 8} M ${x + 2} ${y + 6.2} H ${x + 8} M ${x + 2} ${y + 9.2} H ${x + 7}" fill="none" stroke="${filled ? "#ffffff" : strokeOf(s)}" stroke-width="1"/>`;
    }
    case "link":
      return `<path d="M ${cx - 6.4} ${cy - 3} L ${cx + 0.6} ${cy - 3} L ${cx + 0.6} ${cy - 5.6} L ${cx + 7} ${cy} L ${cx + 0.6} ${cy + 5.6} L ${cx + 0.6} ${cy + 3} L ${cx - 6.4} ${cy + 3} Z" ${s}/>`;
    case "signal":
      return `<path d="M ${cx} ${cy - 7.2} L ${cx + 6.4} ${cy + 5.2} L ${cx - 6.4} ${cy + 5.2} Z" ${s}/>`;
    case "terminate":
      return `<circle cx="${cx}" cy="${cy}" r="6.2" fill="${strokeOf(s)}" stroke="${strokeOf(s)}" data-event-inner="terminate"/>`;
    case "multiple":
      return pentagon(cx, cy, 7, s);
    case "parallelMultiple":
      return `<path d="M ${cx} ${cy - 6.5} L ${cx} ${cy + 6.5} M ${cx - 6.5} ${cy} L ${cx + 6.5} ${cy}" ${line2.replace('stroke-width="1.1"', 'stroke-width="1.8"')}/>`;
    default:
      return "";
  }
}
function strokeOf(s) {
  const m = /stroke="([^"]+)"/.exec(s);
  return m?.[1] ?? "#18181b";
}
function pentagon(cx, cy, r, s) {
  const pts = [];
  for (let i = 0; i < 5; i++) {
    const a = -Math.PI / 2 + 2 * Math.PI * i / 5;
    pts.push(`${cx + Math.cos(a) * r} ${cy + Math.sin(a) * r}`);
  }
  return `<polygon points="${pts.join(" ")}" ${s}/>`;
}
function taskTypeIcon(n, stroke) {
  const x = n.x + 6;
  const y = n.y + 5;
  const s = ` stroke="${stroke}" stroke-width="1.2" fill="none" stroke-linecap="round"`;
  const wrap = (name, body) => stamp(body, `data-task-marker="${name}"`);
  const taskType = n.subtype === "call" && n.callProcess === false && n.callTaskType ? n.callTaskType : n.subtype;
  switch (taskType) {
    case "user":
      return wrap(
        "user",
        `<circle cx="${x + 4.5}" cy="${y + 3.4}" r="2.3"${s}/><path d="M ${x + 0.6} ${y + 10.6} Q ${x + 4.5} ${y + 5.6} ${x + 8.4} ${y + 10.6}"${s}/>`
      );
    case "service": {
      const cx = x + 5, cy = y + 5;
      let ticks = "";
      for (let i = 0; i < 6; i++) {
        const a = Math.PI / 3 * i;
        ticks += `M ${cx + Math.cos(a) * 3.1} ${cy + Math.sin(a) * 3.1} L ${cx + Math.cos(a) * 5} ${cy + Math.sin(a) * 5} `;
      }
      return wrap("service", `<circle cx="${cx}" cy="${cy}" r="3.1"${s}/><path d="${ticks}"${s}/>`);
    }
    case "rule":
      return wrap(
        "rule",
        `<rect x="${x}" y="${y + 1}" width="11" height="8.5"${s}/><path d="M ${x} ${y + 4} H ${x + 11} M ${x + 3.5} ${y + 4} V ${y + 9.5}"${s}/>`
      );
    case "script":
      return wrap(
        "script",
        `<path d="M ${x} ${y + 2} H ${x + 10} M ${x} ${y + 5} H ${x + 10} M ${x} ${y + 8} H ${x + 7}"${s}/>`
      );
    case "send":
      return wrap(
        "send",
        `<rect x="${x}" y="${y + 1.5}" width="12" height="8" fill="${stroke}" stroke="${stroke}" stroke-width="1"/><path d="M ${x} ${y + 1.5} L ${x + 6} ${y + 6} L ${x + 12} ${y + 1.5}" stroke="#ffffff" stroke-width="1" fill="none"/>`
      );
    case "receive":
      return wrap(
        "receive",
        `<rect x="${x}" y="${y + 1.5}" width="12" height="8"${s}/><path d="M ${x} ${y + 1.5} L ${x + 6} ${y + 6} L ${x + 12} ${y + 1.5}"${s}/>`
      );
    case "manual":
      return wrap(
        "manual",
        `<path d="M ${x + 1} ${y + 10.5} V ${y + 5.2} Q ${x + 1} ${y + 4.2} ${x + 2} ${y + 4.2} Q ${x + 3} ${y + 4.2} ${x + 3} ${y + 5.2} V ${y + 2.5} Q ${x + 3} ${y + 1.5} ${x + 4} ${y + 1.5} Q ${x + 5} ${y + 1.5} ${x + 5} ${y + 2.5} V ${y + 4.4} V ${y + 1.8} Q ${x + 5} ${y + 0.8} ${x + 6} ${y + 0.8} Q ${x + 7} ${y + 0.8} ${x + 7} ${y + 1.8} V ${y + 4.4} V ${y + 2.5} Q ${x + 7} ${y + 1.5} ${x + 8} ${y + 1.5} Q ${x + 9} ${y + 1.5} ${x + 9} ${y + 2.5} V ${y + 5} Q ${x + 10.5} ${y + 3.8} ${x + 11.3} ${y + 4.8} Q ${x + 11.8} ${y + 5.5} ${x + 11} ${y + 6.5} L ${x + 8.5} ${y + 10.5} Z"${s}/>`
      );
    default:
      if (n.subtype && n.subtype !== "call" && n.subtype !== "sub" && n.subtype !== "transaction" && n.subtype !== "eventSub") {
        return `<rect data-task-marker="unknown" data-unknown-subtype="${escAttr(n.subtype)}" x="${n.x}" y="${n.y}" width="0" height="0"/>`;
      }
      return "";
  }
}
function eventSubStartMarker(n, stroke) {
  if (n.subtype !== "eventSub") return "";
  const cx = n.x + 16;
  const cy = n.y + 16;
  const trigger = n.eventSubTrigger;
  if (!trigger) {
    return `<rect data-event-sub-start="missing" x="${cx}" y="${cy}" width="0" height="0"/>`;
  }
  const dash = n.eventSubInterrupting === false ? ' stroke-dasharray="3 2"' : "";
  return `<g data-event-sub-start="${trigger}" data-event-sub-interrupting="${n.eventSubInterrupting === false ? "false" : "true"}"><circle cx="${cx}" cy="${cy}" r="10" fill="#ffffff" stroke="${stroke}" stroke-width="1.2"${dash}/>` + eventMarker(trigger, false, cx, cy, stroke) + "</g>";
}
function activityBottomMarkers(n, stroke) {
  if (!hasBottomActivityMarker(n)) return "";
  const items = [];
  const s = ` stroke="${stroke}" stroke-width="1.2" fill="none" stroke-linecap="round"`;
  const plus = n.subtype === "sub" || n.subtype === "transaction" || n.subtype === "eventSub" || n.subtype === "call" && n.callProcess !== false;
  if (plus) {
    items.push({
      name: "collapsed",
      w: 12,
      draw: (x2, y2) => `<rect data-activity-marker="collapsed" x="${x2}" y="${y2}" width="12" height="12"${s}/><path d="M ${x2 + 6} ${y2 + 2.5} V ${y2 + 9.5} M ${x2 + 2.5} ${y2 + 6} H ${x2 + 9.5}"${s}/>`
    });
  }
  if (n.loop === "loop") {
    items.push({
      name: "loop",
      w: 12,
      draw: (x2, y2) => `<path data-activity-marker="loop" d="M ${x2 + 9.2} ${y2 + 3.2} A 4.4 4.4 0 1 0 ${x2 + 9.4} ${y2 + 8.6}"${s}/><path d="M ${x2 + 9.2} ${y2 + 0.8} L ${x2 + 9.2} ${y2 + 4.4} L ${x2 + 5.8} ${y2 + 3.2}"${s}/>`
    });
  } else if (n.loop === "parallel") {
    items.push({
      name: "parallel-mi",
      w: 12,
      draw: (x2, y2) => `<path data-activity-marker="parallel-mi" d="M ${x2 + 3} ${y2 + 2} V ${y2 + 10} M ${x2 + 6} ${y2 + 2} V ${y2 + 10} M ${x2 + 9} ${y2 + 2} V ${y2 + 10}"${s}/>`
    });
  } else if (n.loop === "sequential") {
    items.push({
      name: "sequential-mi",
      w: 12,
      draw: (x2, y2) => `<path data-activity-marker="sequential-mi" d="M ${x2 + 2} ${y2 + 3.5} H ${x2 + 10} M ${x2 + 2} ${y2 + 6} H ${x2 + 10} M ${x2 + 2} ${y2 + 8.5} H ${x2 + 10}"${s}/>`
    });
  }
  if (n.compensation) {
    items.push({
      name: "compensation",
      w: 14,
      draw: (x2, y2) => `<path data-activity-marker="compensation" d="M ${x2 + 13} ${y2 + 2} L ${x2 + 7} ${y2 + 6} L ${x2 + 13} ${y2 + 10} Z"${s}/><path d="M ${x2 + 7.5} ${y2 + 2} L ${x2 + 1.5} ${y2 + 6} L ${x2 + 7.5} ${y2 + 10} Z"${s}/>`
    });
  }
  if (n.adhoc) {
    items.push({
      name: "adhoc",
      w: 14,
      draw: (x2, y2) => `<path data-activity-marker="adhoc" d="M ${x2 + 1} ${y2 + 7} Q ${x2 + 4} ${y2 + 2} ${x2 + 7} ${y2 + 7} T ${x2 + 13} ${y2 + 7}"${s}/>`
    });
  }
  if (items.length === 0) return "";
  const gap = 4;
  const total = items.reduce((w, it) => w + it.w, 0) + gap * (items.length - 1);
  let x = n.cx - total / 2;
  const y = n.y + n.h - 14;
  return items.map((it) => {
    const drawn = it.draw(x, y);
    x += it.w + gap;
    return drawn;
  }).join("");
}
function gatewayInner(n, stroke) {
  const { cx, cy } = n;
  const m = 7;
  if (n.kind === "and" && n.subtype !== "event") {
    return `<path data-gateway-marker="parallel" d="M ${cx} ${cy - m - 2} L ${cx} ${cy + m + 2} M ${cx - m - 2} ${cy} L ${cx + m + 2} ${cy}" stroke="${stroke}" stroke-width="2" stroke-linecap="round"/>`;
  }
  if (n.kind === "and" && n.subtype === "event") {
    return `<circle data-gateway-marker="parallel-event" cx="${cx}" cy="${cy}" r="8.5" fill="none" stroke="${stroke}" stroke-width="1.1"/><circle cx="${cx}" cy="${cy}" r="6.5" fill="none" stroke="${stroke}" stroke-width="1.1"/>` + pentagon(cx, cy, 4, `fill="none" stroke="${stroke}" stroke-width="1.1"`) + `<path d="M ${cx} ${cy - 2.2} L ${cx} ${cy + 2.2} M ${cx - 2.2} ${cy} L ${cx + 2.2} ${cy}" stroke="${stroke}" stroke-width="1.2" stroke-linecap="round"/>`;
  }
  if (n.subtype === "event") {
    return `<circle data-gateway-marker="event" cx="${cx}" cy="${cy}" r="8.5" fill="none" stroke="${stroke}" stroke-width="1.1"/><circle cx="${cx}" cy="${cy}" r="6.5" fill="none" stroke="${stroke}" stroke-width="1.1"/>` + pentagon(cx, cy, 4, `fill="none" stroke="${stroke}" stroke-width="1.1"`);
  }
  if (n.subtype === "or") {
    return `<circle data-gateway-marker="inclusive" cx="${cx}" cy="${cy}" r="7.5" fill="none" stroke="${stroke}" stroke-width="2.2"/>`;
  }
  if (n.subtype === "complex") {
    return `<path data-gateway-marker="complex" d="M ${cx} ${cy - 8} L ${cx} ${cy + 8} M ${cx - 8} ${cy} L ${cx + 8} ${cy} M ${cx - 5.6} ${cy - 5.6} L ${cx + 5.6} ${cy + 5.6} M ${cx + 5.6} ${cy - 5.6} L ${cx - 5.6} ${cy + 5.6}" stroke="${stroke}" stroke-width="1.6" stroke-linecap="round"/>`;
  }
  if (n.subtype) {
    return `<rect data-gateway-marker="unknown" data-unknown-subtype="${escAttr(n.subtype)}" x="${cx}" y="${cy}" width="0" height="0"/>`;
  }
  return `<path data-gateway-marker="exclusive" d="M ${cx - m} ${cy - m} L ${cx + m} ${cy + m} M ${cx - m} ${cy + m} L ${cx + m} ${cy - m}" stroke="${stroke}" stroke-width="2" stroke-linecap="round"/>`;
}
function dataObjectExtras(n, stroke) {
  const out = [];
  if (n.subtype === "input" || n.subtype === "output") {
    const filled = n.subtype === "output";
    const ax = n.x + 3;
    const ay = n.cy;
    out.push(
      `<path data-doc-io="${n.subtype}" d="M ${ax} ${ay - 4} L ${ax + 7} ${ay - 4} L ${ax + 7} ${ay - 7} L ${ax + 13} ${ay} L ${ax + 7} ${ay + 7} L ${ax + 7} ${ay + 4} L ${ax} ${ay + 4} Z" fill="${filled ? stroke : "none"}" stroke="${stroke}" stroke-width="1"/>`
    );
  }
  if (n.collection) {
    const y = n.y + n.h - 5;
    const cx = n.cx;
    out.push(
      `<path data-collection="true" d="M ${cx - 5} ${y - 6} V ${y} M ${cx} ${y - 6} V ${y} M ${cx + 5} ${y - 6} V ${y}" stroke="${stroke}" stroke-width="1.2"/>`
    );
  }
  return out.join("");
}
function escAttr(s) {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

// src/svg.ts
var FONT = `'Hiragino Kaku Gothic ProN','Hiragino Sans','Noto Sans JP','Yu Gothic',Meiryo,sans-serif`;
var C = {
  bg: "#ffffff",
  laneBorder: "#c9c9cf",
  laneHeader: "#ececef",
  laneAlt: "#fafafa",
  node: "#3f3f46",
  nodeSpine: "#18181b",
  nodeFill: "#ffffff",
  text: "#18181b",
  subText: "#52525b",
  edge: "#52525b",
  edgeSpine: "#18181b",
  provisional: "#b45309",
  title: "#18181b"
};
function sideHeading(label, x, y, height, pool) {
  const weight = pool ? ' font-weight="600"' : "";
  const font = `font-size="12"${weight}`;
  const align = `fill="${C.subText}" text-anchor="middle" dominant-baseline="central"`;
  const chars = Array.from(label);
  if (/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}々・]+$/u.test(label) && !/[\uff61-\uff9f]/u.test(label) && chars.length * 12 + 16 <= height) {
    const step = Math.min(14, (height - 16) / chars.length);
    const spans = chars.map((ch, i) => {
      const cy = y + (i - (chars.length - 1) / 2) * step;
      return `<tspan x="${x}" y="${cy.toFixed(2)}">${esc(ch)}</tspan>`;
    });
    return `<text ${font} ${align} aria-label="${esc(label)}">${spans.join("")}</text>`;
  }
  const fit = pool ? "" : ` textLength="${measureText(label, 12).toFixed(1)}" lengthAdjust="spacingAndGlyphs"`;
  return `<text x="${x}" y="${y}" ${font}${fit} ${align} transform="rotate(-90 ${x} ${y})">${esc(label)}</text>`;
}
function renderSvg(geo, version = "dev", style2 = "bpmn") {
  const gid = idAllocator();
  const parts = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" data-process-model-generator="${esc(version)}"${style2 === "jis" ? ' data-style="jis"' : ""} width="${geo.width}" height="${geo.height}" viewBox="0 0 ${geo.width} ${geo.height}" font-family="${esc(FONT)}">`
  );
  parts.push(`<rect width="${geo.width}" height="${geo.height}" fill="${C.bg}"/>`);
  if (geo.title) {
    parts.push(text(geo.title, 24, 24 + 18, TITLE_FONT_SIZE, C.title, "start", 600, true));
  }
  const vertical = geo.orientation === "vertical";
  const poolHeaderT = geo.pools.length > 0 ? 34 : 0;
  const laneHeaderT = geo.headerW - poolHeaderT;
  const laneInPool = (l, pl) => vertical ? l.x >= pl.x && l.x < pl.x + pl.w : l.y >= pl.y && l.y < pl.y + pl.h;
  const dupLaneLabel = new Set(
    geo.pools.filter((pl) => geo.lanes.filter((l) => laneInPool(l, pl)).length === 1).map((pl) => pl.label)
  );
  const renderLane = (lane, i) => {
    const out = [];
    if (lane.blackbox) {
      out.push(`<rect x="${lane.x}" y="${lane.y}" width="${lane.w}" height="${lane.h}" fill="#f1f1f3" stroke="#a1a1aa" stroke-width="1.5"/>`);
      const bx = lane.x + lane.w / 2;
      const by = lane.y + lane.h / 2;
      if (vertical && style2 === "jis" && measureText(lane.label, 12) <= lane.w - 12) {
        out.push(
          `<rect x="${lane.x}" y="${lane.y}" width="${lane.w}" height="${poolHeaderT}" fill="#e4e4e7"/>`,
          text(lane.label, bx, lane.y + poolHeaderT / 2, 12, C.subText, "middle", 600, true)
        );
      } else if (vertical) {
        out.push(
          `<text x="${bx}" y="${by}" font-size="13" font-weight="600" fill="${C.subText}" text-anchor="middle" dominant-baseline="central" transform="rotate(-90 ${bx} ${by})">${esc(lane.label)}</text>`
        );
      } else {
        out.push(text(lane.label, bx, by, 13, C.subText, "middle", 600, false, false));
      }
      return out.join("\n");
    }
    const ix = vertical ? lane.x : lane.x + poolHeaderT;
    const iy = vertical ? lane.y + poolHeaderT : lane.y;
    const iw = vertical ? lane.w : lane.w - poolHeaderT;
    const ih = vertical ? lane.h - poolHeaderT : lane.h;
    if (i % 2 === 1) {
      out.push(`<rect x="${ix}" y="${iy}" width="${iw}" height="${ih}" fill="${C.laneAlt}"/>`);
    }
    if (vertical) {
      out.push(`<rect x="${ix}" y="${iy}" width="${iw}" height="${laneHeaderT}" fill="${C.laneHeader}"/>`);
    } else {
      out.push(`<rect x="${ix}" y="${iy}" width="${laneHeaderT}" height="${ih}" fill="${C.laneHeader}"/>`);
    }
    out.push(`<rect x="${ix}" y="${iy}" width="${iw}" height="${ih}" fill="none" stroke="${C.laneBorder}" stroke-width="1"/>`);
    if (dupLaneLabel.has(lane.label)) return out.join("\n");
    if (vertical) {
      out.push(
        `<text x="${ix + iw / 2}" y="${iy + laneHeaderT / 2}" font-size="12" textLength="${measureText(lane.label, 12).toFixed(1)}" lengthAdjust="spacingAndGlyphs" fill="${C.subText}" text-anchor="middle" dominant-baseline="central">${esc(lane.label)}</text>`
      );
    } else {
      out.push(sideHeading(lane.label, ix + laneHeaderT / 2, lane.y + lane.h / 2, lane.h, false));
    }
    return out.join("\n");
  };
  const laneGs = geo.lanes.map((lane, i) => group(gid("lane", lane.id), renderLane(lane, i)));
  const band = [];
  if (geo.pools.length > 0) {
    const claimed = /* @__PURE__ */ new Set();
    for (const pool of geo.pools) {
      const inner = [];
      inner.push(`<rect x="${pool.x}" y="${pool.y}" width="${pool.w}" height="${pool.h}" fill="none" stroke="#a1a1aa" stroke-width="1.5"/>`);
      const isBlackbox = vertical ? geo.lanes.some((l) => l.blackbox && l.x === pool.x && l.w === pool.w) : geo.lanes.some((l) => l.blackbox && l.y === pool.y && l.h === pool.h);
      if (!isBlackbox) {
        if (vertical) {
          inner.push(`<rect x="${pool.x}" y="${pool.y}" width="${pool.w}" height="${poolHeaderT}" fill="#e4e4e7"/>`);
          inner.push(
            `<text x="${pool.x + pool.w / 2}" y="${pool.y + poolHeaderT / 2}" font-size="12" font-weight="600" fill="${C.subText}" text-anchor="middle" dominant-baseline="central">${esc(pool.label)}</text>`
          );
        } else {
          inner.push(`<rect x="${pool.x}" y="${pool.y}" width="${poolHeaderT}" height="${pool.h}" fill="#e4e4e7"/>`);
          inner.push(sideHeading(pool.label, pool.x + poolHeaderT / 2, pool.y + pool.h / 2, pool.h, true));
        }
      }
      geo.lanes.forEach((lane, i) => {
        if (claimed.has(i) || !laneInPool(lane, pool)) return;
        claimed.add(i);
        inner.push(laneGs[i]);
      });
      band.push(group(gid("pool", pool.id), inner.join("\n")));
    }
    geo.lanes.forEach((_, i) => {
      if (!claimed.has(i)) band.push(laneGs[i]);
    });
  } else {
    band.push(...laneGs);
  }
  parts.push(layer("layer-band", band));
  const emphasizedNodes = new Set(geo.edges.filter((e) => e.mainHint).flatMap((e) => [e.from, e.to]));
  const wires = [], bridges = [];
  for (const e of geo.edges) {
    const layer2 = e.kind === "msg" && e.hops?.length ? bridges : wires;
    layer2.push(group(gid("edge", e.id), renderEdge(e)));
  }
  parts.push(layer("layer-edges", [...wires, ...bridges]));
  parts.push(layer("layer-nodes", geo.nodes.map((n) => group(gid("node", n.id), renderNode(n, emphasizedNodes.has(n.id))))));
  parts.push("</svg>");
  return parts.join("\n");
}
function group(id, content) {
  return content === "" ? "" : `<g id="${id}">
${content}
</g>`;
}
function layer(id, members) {
  const content = members.filter((m) => m !== "").join("\n");
  return content === "" ? `<g id="${id}"/>` : `<g id="${id}">
${content}
</g>`;
}
function idAllocator() {
  const used = /* @__PURE__ */ new Set();
  return (prefix, raw) => {
    let s = raw.replace(/[^\p{L}0-9_.-]/gu, "_");
    if (!/^[\p{L}_]/u.test(s)) s = `_${s}`;
    let id = `${prefix}-${s}`;
    for (let k = 2; used.has(id); k++) id = `${prefix}-${s}_${k}`;
    used.add(id);
    return id;
  };
}
function renderJisNode(n, stroke, sw) {
  const { x, y, w, h, cx, cy } = n;
  const attrs = `fill="${C.nodeFill}" stroke="${stroke}" stroke-width="${sw}"${n.provisional ? ' stroke-dasharray="5 3"' : ""}`;
  const box = `x="${x}" y="${y}" width="${w}" height="${h}"`;
  const path = (kind, d) => `<path data-jis="${kind}" d="${d}" ${attrs}/>`;
  const out = [];
  let shift = 0;
  switch (n.kind) {
    case "start":
    case "end":
      out.push(`<rect data-jis="terminal" ${box} rx="${h / 2}" ${attrs}/>`);
      break;
    case "xor":
      out.push(isJisConnector(n) ? `<circle data-jis="connector" cx="${cx}" cy="${cy}" r="${w / 2}" ${attrs}/>` : path("decision", `M ${cx} ${y} L ${x + w} ${cy} L ${cx} ${y + h} L ${x} ${cy} Z`));
      break;
    case "and":
      out.push(path("parallel", `M ${x} ${y} h ${w} M ${x} ${y + h} h ${w}`));
      break;
    case "task": {
      const predefined = n.subtype === "call" || n.subtype === "sub";
      out.push(`<rect data-jis="${predefined ? "predefined" : "process"}" ${box} ${attrs}/>`);
      if (predefined) out.push(path("bars", `M ${x + 8} ${y} v ${h} M ${x + w - 8} ${y} v ${h}`));
      break;
    }
    case "doc":
      if (n.subtype === "input" || n.subtype === "output") {
        out.push(path("data", `M ${x + DATA_SLANT} ${y} H ${x + w} L ${x + w - DATA_SLANT} ${y + h} H ${x} Z`));
      } else {
        const bottom = y + h - WAVE_INSET;
        out.push(path("document", `M ${x} ${bottom} C ${x + w / 3} ${bottom + WAVE_CONTROL} ${x + 2 * w / 3} ${bottom - WAVE_CONTROL} ${x + w} ${bottom} V ${y} H ${x} Z`));
        shift = -WAVE_INSET;
      }
      break;
    case "store": {
      const r = DISK_RISE;
      out.push(
        path("store", `M ${x} ${y + r} V ${y + h - r} A ${w / 2} ${r} 0 0 0 ${x + w} ${y + h - r} V ${y + r} Z`),
        `<ellipse cx="${cx}" cy="${y + r}" rx="${w / 2}" ry="${r}" ${attrs}/>`
      );
      shift = r;
      break;
    }
  }
  n.labelLines.forEach((line2, i) => {
    const baseline = cy + shift + (i - (n.labelLines.length - 1) / 2) * LINE_H;
    out.push(text(line2, cx, baseline, FONT_SIZE, C.text, "middle", 400, true));
  });
  return out.join("\n");
}
function renderNode(n, emphasized) {
  const stroke = n.provisional ? C.provisional : emphasized ? C.nodeSpine : C.node;
  const sw = emphasized ? 1.6 : 1.25;
  if (n.labelSide === "inside") return renderJisNode(n, stroke, sw);
  const out = [];
  if (n.kind === "task") {
    const isCall = n.subtype === "call";
    const isEventSub = n.subtype === "eventSub";
    const isTx = n.subtype === "transaction";
    const shapeDash = n.provisional ? ' stroke-dasharray="5 3"' : isEventSub ? ' stroke-dasharray="4 3"' : "";
    const attrs = `data-task-type="${n.subtype === "call" ? n.callProcess === false ? "call-global" : "call-process" : esc(n.subtype ?? "abstract")}"`;
    out.push(
      `<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="8" fill="${C.nodeFill}" stroke="${stroke}" stroke-width="${isCall ? 2.6 : sw}"${shapeDash} ${attrs}/>`
    );
    if (isTx) {
      out.push(
        `<rect data-task-border="transaction" x="${n.x + 3}" y="${n.y + 3}" width="${n.w - 6}" height="${n.h - 6}" rx="6" fill="none" stroke="${stroke}" stroke-width="1.1"/>`
      );
    }
    if (isEventSub) out.push(eventSubStartMarker(n, stroke));
    else if (hasTopTaskIcon(n)) out.push(taskTypeIcon(n, stroke));
    else if (n.subtype && n.subtype !== "call" && n.subtype !== "sub" && n.subtype !== "transaction" && n.subtype !== "eventSub") {
      out.push(taskTypeIcon(n, stroke));
    }
    out.push(activityBottomMarkers(n, stroke));
    const total = n.labelLines.length * LINE_H;
    const shift = (hasTopTaskIcon(n) ? 6 : 0) + (hasBottomActivityMarker(n) ? -7 : 0);
    n.labelLines.forEach((line2, i) => {
      const y = n.cy + shift - total / 2 + i * LINE_H + LINE_H / 2;
      out.push(text(line2, n.cx, y, FONT_SIZE, C.text, "middle", 400, true));
    });
    return out.join("\n");
  }
  if (isGatewayKind(n.kind)) {
    const { cx, cy } = n;
    const h = n.w / 2;
    const dash2 = n.provisional ? ' stroke-dasharray="5 3"' : "";
    out.push(
      `<path d="M ${cx} ${cy - h} L ${cx + h} ${cy} L ${cx} ${cy + h} L ${cx - h} ${cy} Z" fill="${C.nodeFill}" stroke="${stroke}" stroke-width="${sw}"${dash2}/>`
    );
    out.push(gatewayInner(n, stroke));
    out.push(renderExternalNodeLabel(n));
    return out.join("\n");
  }
  const dash = n.provisional ? ' stroke-dasharray="5 3"' : "";
  if (n.kind === "store") {
    const { x, y, w, h } = n;
    const ry = 7;
    out.push(
      `<path d="M ${x} ${y + ry} V ${y + h - ry} A ${w / 2} ${ry} 0 0 0 ${x + w} ${y + h - ry} V ${y + ry}" fill="${C.nodeFill}" stroke="${stroke}" stroke-width="${sw}"${dash}/>`,
      `<ellipse cx="${n.cx}" cy="${y + ry}" rx="${w / 2}" ry="${ry}" fill="${C.nodeFill}" stroke="${stroke}" stroke-width="${sw}"${dash}/>`,
      `<path d="M ${x} ${y + ry + 5} A ${w / 2} ${ry} 0 0 0 ${x + w} ${y + ry + 5}" fill="none" stroke="${stroke}" stroke-width="1"/>`
    );
    out.push(renderExternalNodeLabel(n));
    return out.join("\n");
  }
  if (n.kind === "note") {
    const { x, y, h } = n;
    out.push(
      `<path d="M ${x + 8} ${y} H ${x} V ${y + h} H ${x + 8}" fill="none" stroke="${stroke}" stroke-width="1.1"/>`
    );
    const totalNH = n.labelLines.length * OUT_LABEL_LINE_H;
    n.labelLines.forEach((line2, i) => {
      const ly = n.cy - totalNH / 2 + i * OUT_LABEL_LINE_H + OUT_LABEL_LINE_H / 2;
      out.push(text(line2, x + 6, ly, OUT_LABEL_FONT, C.subText, "start", 400, true, true));
    });
    return out.join("\n");
  }
  if (n.kind === "group") {
    const gDash = n.provisional ? ' stroke-dasharray="5 3"' : ' stroke-dasharray="6 4"';
    out.push(
      `<rect data-artifact="group" x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="6" fill="none" stroke="${stroke}" stroke-width="1.2"${gDash}/>`
    );
    const totalGH = n.labelLines.length * OUT_LABEL_LINE_H;
    n.labelLines.forEach((line2, i) => {
      const ly = n.y + 8 + i * OUT_LABEL_LINE_H + OUT_LABEL_LINE_H / 2;
      out.push(text(line2, n.cx, ly, OUT_LABEL_FONT, C.subText, "middle", 400, true, true));
    });
    if (totalGH === 0) {
    }
    return out.join("\n");
  }
  if (n.kind === "doc") {
    if (n.subtype === "message") {
      const x = n.x, y = n.y, w = n.w, h = n.h;
      out.push(
        `<rect data-artifact="message" x="${x}" y="${y}" width="${w}" height="${h}" fill="${C.nodeFill}" stroke="${stroke}" stroke-width="${sw}"${dash}/>`,
        `<path d="M ${x} ${y} L ${n.cx} ${y + h * 0.55} L ${x + w} ${y}" fill="none" stroke="${stroke}" stroke-width="1.1"/>`
      );
    } else {
      const f = 10;
      const { x, y, w, h } = n;
      const bodyH = n.collection ? h - 8 : h;
      out.push(
        `<path data-artifact="data-object" d="M ${x} ${y} L ${x + w - f} ${y} L ${x + w} ${y + f} L ${x + w} ${y + bodyH} L ${x} ${y + bodyH} Z" fill="${C.nodeFill}" stroke="${stroke}" stroke-width="${sw}"${dash}/>`,
        `<path d="M ${x + w - f} ${y} L ${x + w - f} ${y + f} L ${x + w} ${y + f}" fill="none" stroke="${stroke}" stroke-width="${sw}"/>`
      );
      out.push(dataObjectExtras({ ...n, h: bodyH }, stroke));
    }
    out.push(renderExternalNodeLabel(n));
    return out.join("\n");
  }
  const r = n.w / 2;
  const swc = n.kind === "end" ? 3 : 1.6;
  const eventDash = n.provisional ? ' stroke-dasharray="5 3"' : n.interrupting === false ? ' stroke-dasharray="4 3"' : "";
  const role = n.kind === "boundary" ? n.interrupting === false ? "boundary-nonint" : "boundary" : n.kind === "end" ? "end" : n.kind === "start" ? n.interrupting === false ? "start-nonint" : "start" : isThrowEvent(n) ? "throw" : "catch";
  out.push(
    `<circle data-event-role="${role}" cx="${n.cx}" cy="${n.cy}" r="${r - swc / 2}" fill="${C.nodeFill}" stroke="${stroke}" stroke-width="${swc}"${eventDash}/>`
  );
  if (n.kind === "mid" || n.kind === "boundary") {
    out.push(`<circle cx="${n.cx}" cy="${n.cy}" r="${r - 4}" fill="none" stroke="${stroke}" stroke-width="1.2"${eventDash}/>`);
  }
  out.push(eventMarkerGroup(n, stroke));
  out.push(renderExternalNodeLabel(n));
  return out.join("\n");
}
function renderExternalNodeLabel(n) {
  const label = externalNodeLabel(n);
  if (!label) return "";
  return n.labelLines.map((line2, i) => text(
    line2,
    label.x,
    label.box.y + (i + 0.5) * OUT_LABEL_LINE_H,
    OUT_LABEL_FONT,
    C.subText,
    label.anchor,
    400,
    true,
    true
  )).join("\n");
}
var ARROW_L = 9;
var ARROW_W = 7;
var HOP_R = 5;
function renderEdge(e) {
  if (e.points.length < 2) return "";
  const isAssoc = e.kind === "assoc";
  const isMsg = e.kind === "msg";
  const assocKind = e.assocKind ?? (isAssoc ? "data" : void 0);
  const undirected = isAssoc && assocKind === "undirected";
  const both = isAssoc && assocKind === "both";
  const stroke = e.provisional ? C.provisional : e.mainHint ? C.edgeSpine : isMsg ? "#236e91" : C.edge;
  const sw = e.mainHint ? 2 : isAssoc ? 1.2 : isMsg ? 1.6 : 1.3;
  const dash = e.provisional ? ' stroke-dasharray="5 3"' : isAssoc ? assocKind === "data" ? ' stroke-dasharray="2 4" stroke-linecap="round"' : ' stroke-dasharray="1 3"' : isMsg ? ' stroke-dasharray="7 4"' : "";
  const pts = e.points;
  const last = pts[pts.length - 1];
  const prev = pts[pts.length - 2];
  const dx = Math.sign(last.x - prev.x);
  const dy = Math.sign(last.y - prev.y);
  const shortened = undirected ? last : { x: last.x - dx * ARROW_L, y: last.y - dy * ARROW_L };
  const linePts = [...pts.slice(0, -1), shortened];
  const out = [];
  const assocAttr = isAssoc ? ` data-assoc="${assocKind}"` : "";
  const defaultAttr = e.isDefault ? ' data-edge-default="true"' : "";
  const condAttr = e.isConditional ? ' data-edge-conditional="true"' : "";
  const mainAttr = e.mainHint ? ' data-main-path="true"' : "";
  const returnAttr = e.returnHint ? ' data-return-hint="true"' : "";
  const bridges = [];
  const path = pathWithHops(linePts, e.hops, isMsg ? bridges : void 0);
  out.push(`<path d="${path}" fill="none" stroke="${stroke}" stroke-width="${sw}"${dash}${assocAttr}${defaultAttr}${condAttr}${mainAttr}${returnAttr}/>`);
  if (bridges.length) {
    out.push(`<path d="${bridges.join(" ")}" fill="none" stroke="${C.bg}" stroke-width="${sw + 4}"/>`);
    out.push(`<path data-message-bridge="true" d="${bridges.join(" ")}" fill="none" stroke="${stroke}" stroke-width="${sw}"/>`);
  }
  const bx = last.x - dx * ARROW_L;
  const by = last.y - dy * ARROW_L;
  const px = dy !== 0 ? ARROW_W / 2 : 0;
  const py = dx !== 0 ? ARROW_W / 2 : 0;
  const openArrow = (x, y, ddx, ddy) => {
    const abx = x - ddx * ARROW_L;
    const aby = y - ddy * ARROW_L;
    const apx = ddy !== 0 ? ARROW_W / 2 : 0;
    const apy = ddx !== 0 ? ARROW_W / 2 : 0;
    return `<path d="M ${abx - apx} ${aby - apy} L ${x} ${y} L ${abx + apx} ${aby + apy}" fill="none" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round"/>`;
  };
  if (isMsg) {
    const p0 = pts[0];
    out.push(
      `<circle cx="${p0.x}" cy="${p0.y}" r="3.5" fill="${C.nodeFill}" stroke="${stroke}" stroke-width="1.2"/>`,
      openArrow(last.x, last.y, dx, dy)
    );
  } else if (isAssoc) {
    if (!undirected) out.push(openArrow(last.x, last.y, dx, dy));
    if (both) {
      const p0 = pts[0];
      const p1 = pts[1];
      out.push(openArrow(p0.x, p0.y, Math.sign(p0.x - p1.x), Math.sign(p0.y - p1.y)));
    }
  } else {
    out.push(
      `<path d="M ${last.x} ${last.y} L ${bx - px} ${by - py} L ${bx + px} ${by + py} Z" fill="${stroke}"/>`
    );
  }
  if (e.isDefault && e.kind === "seq") {
    out.push(defaultSlash(pts[0], pts[1], stroke));
  }
  if (e.isConditional && e.kind === "seq") {
    out.push(conditionalDiamond(pts[0], pts[1], stroke));
  }
  if (e.label && e.labelPos) {
    out.push(text(e.label, e.labelPos.x, e.labelPos.y + EDGE_FONT_SIZE / 2 + 2, EDGE_FONT_SIZE, C.subText, "start", 400, true, true));
  }
  return out.join("\n");
}
function defaultSlash(a, b, stroke) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const t = Math.min(10, len / 2);
  const cx = a.x + dx / len * t;
  const cy = a.y + dy / len * t;
  const nx = -dy / len;
  const ny = dx / len;
  const s = 5;
  return `<path data-default-slash="true" d="M ${cx + nx * s - dx / len * 2} ${cy + ny * s - dy / len * 2} L ${cx - nx * s + dx / len * 2} ${cy - ny * s + dy / len * 2}" fill="none" stroke="${stroke}" stroke-width="1.4" stroke-linecap="round"/>`;
}
function conditionalDiamond(a, b, stroke) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const t = 7;
  const cx = a.x + ux * t;
  const cy = a.y + uy * t;
  const s = 4;
  return `<path data-conditional-diamond="true" d="M ${cx + ux * s} ${cy + uy * s} L ${cx - uy * s} ${cy + ux * s} L ${cx - ux * s} ${cy - uy * s} L ${cx + uy * s} ${cy - ux * s} Z" fill="${C.nodeFill}" stroke="${stroke}" stroke-width="1.1"/>`;
}
function pathWithHops(pts, hops, bridges) {
  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let k = 0; k + 1 < pts.length; k++) {
    const a = pts[k];
    const b = pts[k + 1];
    const segHops = (hops ?? []).filter((h) => h.seg === k);
    if (segHops.length === 0) {
      d += ` L ${b.x} ${b.y}`;
      continue;
    }
    const horizontal = Math.abs(a.y - b.y) < 0.01;
    const dir = horizontal ? Math.sign(b.x - a.x) : Math.sign(b.y - a.y);
    const pos = segHops.map((h) => horizontal ? h.x : h.y).sort((p, q) => (p - q) * dir);
    const clusters = [];
    for (const p of pos) {
      const lastC = clusters[clusters.length - 1];
      if (lastC && Math.abs(p - (dir > 0 ? lastC.hi : lastC.lo)) < HOP_R * 2 + 2) {
        if (dir > 0) lastC.hi = p;
        else lastC.lo = p;
      } else {
        clusters.push({ lo: Math.min(p, p), hi: Math.max(p, p) });
        const c = clusters[clusters.length - 1];
        c.lo = p;
        c.hi = p;
      }
    }
    const sweep = dir > 0 ? 1 : 0;
    for (const c of clusters) {
      const [start, end] = dir > 0 ? [c.lo - HOP_R, c.hi + HOP_R] : [c.hi + HOP_R, c.lo - HOP_R];
      const rLong = Math.abs(end - start) / 2;
      const arc = horizontal ? `${start} ${a.y} A ${rLong} ${HOP_R} 0 0 ${sweep} ${end} ${a.y}` : `${a.x} ${start} A ${HOP_R} ${rLong} 0 0 ${sweep} ${a.x} ${end}`;
      d += ` L ${arc}`;
      bridges?.push(`M ${arc}`);
    }
    d += ` L ${b.x} ${b.y}`;
  }
  return d;
}
function text(s, x, y, size, fill2, anchor2 = "start", weight = 400, forceWidth = false, halo = false) {
  if (s === "") return "";
  const w = measureText(s, size);
  const tl = forceWidth ? ` textLength="${w.toFixed(1)}" lengthAdjust="spacingAndGlyphs"` : "";
  const haloAttr = halo ? ` paint-order="stroke" stroke="#ffffff" stroke-width="3"` : "";
  const weightAttr = weight !== 400 ? ` font-weight="${weight}"` : "";
  return `<text x="${x}" y="${y}" font-size="${size}" fill="${fill2}" text-anchor="${anchor2}" dominant-baseline="central"${weightAttr}${haloAttr}${tl}>${esc(s)}</text>`;
}
function esc(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// src/compile.ts
var CompileError = class extends Error {
  constructor(diagnostics) {
    super(
      "\u30B3\u30F3\u30D1\u30A4\u30EB\u30A8\u30E9\u30FC:\n" + diagnostics.filter((d) => d.level === "error").map((d) => `  ${d.code}${d.line === void 0 ? "" : " (line " + d.line + ")"}: ${d.message}`).join("\n")
    );
    this.diagnostics = diagnostics;
  }
  diagnostics;
};
function compile(source, opts = {}) {
  const strict2 = opts.strict ?? false;
  const parsed = parse(source);
  const diagnostics = applyStrictSemantics(parsed.diagnostics, strict2);
  const ir = parsed.ir;
  if (strict2 && diagnostics.some((d) => d.level === "error")) {
    throw new CompileError(diagnostics);
  }
  if (opts.style === "jis") {
    const issues = checkJis(ir);
    diagnostics.push(...issues);
    if (issues.some((d) => d.level === "error")) throw new CompileError(diagnostics);
  }
  const normalized = normalize(ir, strict2);
  const diags = [...diagnostics, ...normalized.report];
  if (strict2 && normalized.report.some((d) => d.level === "error")) {
    throw new CompileError(diags);
  }
  const result = draw(normalized, opts, diags);
  const candidate = strict2 && opts.optimizePlacement !== false && laneOrderCandidate(ir);
  if (candidate) {
    try {
      const preview = draw({ ...normalized, lanes: candidate.lanes }, opts, []);
      const before = laneMetrics(result.geometry), after = laneMetrics(preview.geometry);
      const keys = Object.keys(before);
      if (keys.every((key2) => after[key2] <= before[key2])) {
        diags.push({
          level: "info",
          code: "N-542",
          message: `If lane order is flexible, compare ${candidate.changes.join("; ")}. Preview: crossings ${before.crossings} -> ${after.crossings}, bends ${before.bends} -> ${after.bends}, wire length ${before.length} -> ${after.length}.`
        });
      }
    } catch (error) {
      if (!(error instanceof CompileError)) throw error;
    }
  }
  return result;
}
function draw(normalized, opts, diags) {
  const strict2 = opts.strict ?? false;
  const orientation = normalized.orientation ?? opts.orientation ?? (opts.style === "jis" ? "vertical" : "horizontal");
  const vertical = orientation === "vertical";
  const labelCrossMinus = crossMinusLabelEvents(normalized);
  const cells2 = measureNodes(normalized.nodes, labelCrossMinus, orientation, opts.style, normalized.edges);
  const placement = place(normalized);
  const cellsL = vertical ? transposeCells(cells2) : cells2;
  const titleShift = vertical && normalized.title ? TITLE_H : 0;
  const assemble = (plan, candidatePlacement, measured, compact) => {
    const planL = vertical ? {
      ...plan,
      gutterLabelNeed: new Map(
        [...plan.gutterLabelNeed].map(([gi, w]) => [gi, Math.min(w, VERT_GUTTER_LABEL_NEED)])
      )
    } : plan;
    const coords = computeCoords(normalized, candidatePlacement, measured, planL, !vertical, compact);
    const edges2 = wire(normalized, planL, coords, orientation, titleShift);
    const nodes = normalized.nodes.map((n) => {
      const lg = coords.nodeGeom.get(n.id);
      if (!vertical) return lg;
      return { ...lg, x: lg.y, y: lg.x + titleShift, w: lg.h, h: lg.w, cx: lg.cy, cy: lg.cx + titleShift };
    });
    const band = (b) => vertical ? { ...b, x: b.y, y: b.x + titleShift, w: b.h, h: b.w } : b;
    const titleNeed = normalized.title ? PAD + measureText(normalized.title, TITLE_FONT_SIZE) * 1.25 + PAD : 0;
    const geometry2 = {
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
      edges: edges2
    };
    computeHops(edges2);
    const labelReport = placeEdgeLabels(geometry2);
    return { plan: planL, geometry: geometry2, coords, titleShift, labelReport };
  };
  const candidateOf = (name, assembled) => ({
    name,
    assembled,
    geometry: assembled.geometry,
    violations: checkOracle(normalized, assembled.geometry),
    labelReport: assembled.labelReport
  });
  const noNewInterference = (old, next) => inspectNodeLabelRoutes(next.geometry).length <= inspectNodeLabelRoutes(old.geometry).length && next.labelReport.nodeHits <= old.labelReport.nodeHits && next.labelReport.edgeHits <= old.labelReport.edgeHits && next.labelReport.labelHits <= old.labelReport.labelHits && next.labelReport.stolen <= old.labelReport.stolen && next.labelReport.ambiguous <= old.labelReport.ambiguous && !next.geometry.edges.some((a, i) => next.geometry.edges.slice(i + 1).some((b, j) => sharedPair(a, b) > sharedPair(old.geometry.edges[i], old.geometry.edges[i + 1 + j]) + 0.01));
  const solvePlacement = (candidatePlacement, compact = false) => {
    const measured = compact ? measureNodes(normalized.nodes, labelCrossMinus, orientation, opts.style, normalized.edges, true) : cellsL;
    const materialize = (plan) => assemble(plan, candidatePlacement, measured, compact);
    const adopted2 = /* @__PURE__ */ new Set();
    let selected2 = candidateOf("baseline", materialize(route(normalized, candidatePlacement, false)));
    const consider = (candidate) => {
      if (inspectNodeLabelRoutes(candidate.geometry).length > inspectNodeLabelRoutes(selected2.geometry).length) return;
      if (compareScore2(layoutScore(candidate), layoutScore(selected2)) < 0) {
        selected2 = candidate;
        adopted2.add(candidate.name);
      }
    };
    consider(candidateOf("improved", materialize(route(normalized, candidatePlacement, true))));
    const readability = adopted2.has("improved");
    if (!vertical && opts.style === "jis") {
      const hits = rawHits(selected2.geometry.edges);
      const crossed = new Set(hits.flatMap((h) => [h.a, h.b]));
      const returns = selected2.geometry.edges.filter((e) => e.kind === "seq" && e.isReturn && crossed.has(e.id));
      for (const e of returns.slice(0, 4)) {
        const old = selected2.geometry;
        const trial = candidateOf("target-return", materialize(route(normalized, candidatePlacement, true, { targetReturn: e.id })));
        if (!trial.violations.length && rawHits(trial.geometry.edges).length < rawHits(old.edges).length && trial.geometry.width <= old.width && trial.geometry.height <= old.height + 24 && noNewInterference(selected2, trial)) consider(trial);
      }
    }
    const refinedAssembled = improveRouting(normalized, candidatePlacement, readability, materialize, selected2.assembled);
    if (refinedAssembled.geometry.edges !== selected2.geometry.edges) consider(candidateOf("refined", refinedAssembled));
    const oarspGeometry = improveDataAssociations(selected2.geometry);
    if (oarspGeometry !== selected2.geometry) {
      computeHops(oarspGeometry.edges);
      const labelReport = placeEdgeLabels(oarspGeometry);
      consider(candidateOf("oarsp", { ...selected2.assembled, geometry: oarspGeometry, labelReport }));
    }
    {
      const before = selected2;
      function* candidates() {
        yield* connectedRouteCandidates(before.geometry);
        yield* messageShortcuts(before.geometry);
      }
      for (const connected of candidates()) {
        const geometry2 = { ...connected, edges: connected.edges.map((e, i) => e.points === before.geometry.edges[i].points ? { ...selected2.geometry.edges[i], hops: void 0 } : e) };
        if (rawHits(geometry2.edges).length > rawHits(selected2.geometry.edges).length) continue;
        if (checkOracle(normalized, geometry2).length > 0) continue;
        if (geometry2.edges.some((a, i) => geometry2.edges.slice(i + 1).some((b, j) => sharedPair(a, b) > sharedPair(before.geometry.edges[i], before.geometry.edges[i + 1 + j]) + 0.01))) continue;
        computeHops(geometry2.edges);
        const labelReport = placeEdgeLabels(geometry2);
        if (labelReport.nodeHits > selected2.labelReport.nodeHits || labelReport.edgeHits > selected2.labelReport.edgeHits || labelReport.labelHits > selected2.labelReport.labelHits || labelReport.stolen > selected2.labelReport.stolen || labelReport.ambiguous > selected2.labelReport.ambiguous) continue;
        consider(candidateOf("connected-routes", { ...selected2.assembled, geometry: geometry2, labelReport }));
      }
    }
    for (let sweep = 0; sweep < 4; sweep++) {
      const before = selected2;
      for (const geometry2 of localSequenceCandidates(before.geometry)) {
        const introducesSharing = geometry2.edges.some((a, i) => geometry2.edges.slice(i + 1).some((b, j) => sharedPair(a, b) > sharedPair(before.geometry.edges[i], before.geometry.edges[i + 1 + j]) + 0.01));
        if (introducesSharing) continue;
        const violations = checkOracle(normalized, geometry2);
        if (violations.length > 0) continue;
        computeHops(geometry2.edges);
        const labelReport = placeEdgeLabels(geometry2);
        if (labelReport.nodeHits > selected2.labelReport.nodeHits || labelReport.edgeHits > selected2.labelReport.edgeHits || labelReport.labelHits > selected2.labelReport.labelHits || labelReport.stolen > selected2.labelReport.stolen || labelReport.ambiguous > selected2.labelReport.ambiguous) continue;
        consider(candidateOf("local-sequence", { ...selected2.assembled, geometry: geometry2, labelReport }));
      }
      if (before === selected2) break;
    }
    return { selected: selected2, adopted: adopted2, placement: candidatePlacement };
  };
  let solution = solvePlacement(placement);
  if (opts.optimizePlacement !== false) {
    const original = solution;
    for (const proposed of localPlacementCandidates(normalized, original.placement, original.selected.geometry)) {
      const candidatePlacement = {
        ...solution.placement,
        row: new Map(proposed.row),
        reserved: new Map(solution.placement.reserved),
        laneRows: new Map(solution.placement.laneRows)
      };
      for (const [lane, runs] of proposed.reserved) {
        if (runs === original.placement.reserved.get(lane)) continue;
        candidatePlacement.reserved.set(lane, runs);
        candidatePlacement.laneRows.set(lane, proposed.laneRows.get(lane));
      }
      for (const [id, row] of original.placement.row) {
        if (proposed.row.get(id) === row) candidatePlacement.row.set(id, solution.placement.row.get(id));
      }
      const candidate = solvePlacement(candidatePlacement);
      const old = solution.selected, next = candidate.selected;
      if (rawHits(next.geometry.edges).length >= rawHits(old.geometry.edges).length || !noNewInterference(old, next) || next.geometry.width * next.geometry.height > old.geometry.width * old.geometry.height * 1.15) continue;
      if (compareScore2(layoutScore(next), layoutScore(old)) < 0) solution = candidate;
    }
    const mirrored = faceMessagePartners(normalized, solution.placement, solution.selected.geometry);
    if (mirrored) {
      const candidate = solvePlacement(mirrored);
      const old = solution.selected, next = candidate.selected;
      if (!next.violations.length && noNewInterference(old, next) && rawHits(next.geometry.edges).length < rawHits(old.geometry.edges).length && compareScore2(layoutScore(next), layoutScore(old)) < 0) solution = candidate;
    }
    const centered = centerBranchRuns(normalized, solution.placement);
    if (centered) {
      const candidate = solvePlacement(centered);
      const old = solution.selected, next = candidate.selected;
      if (!next.violations.length && noNewInterference(old, next) && rawHits(next.geometry.edges).length <= rawHits(old.geometry.edges).length && next.geometry.width * next.geometry.height <= old.geometry.width * old.geometry.height && compareScore2(layoutScore(next), layoutScore(old)) < 0) solution = candidate;
    }
    if (solution !== original && rawHits(solution.selected.geometry.edges).length < rawHits(original.selected.geometry.edges).length) solution.adopted.add("local-placement");
    const tryAlignment = (aligned, requireFewerTurns = true) => {
      if (!aligned) return;
      const candidate = solvePlacement(aligned);
      const old = solution.selected, next = candidate.selected;
      if (!next.violations.length && next.geometry.height <= old.geometry.height && next.geometry.width <= old.geometry.width && rawHits(next.geometry.edges).length <= rawHits(old.geometry.edges).length && noNewInterference(old, next) && shorterRuns(old.geometry, next.geometry, requireFewerTurns)) {
        if (solution.adopted.has("local-placement")) candidate.adopted.add("local-placement");
        solution = candidate;
      }
    };
    if (opts.style === "jis") {
      tryAlignment(alignHandoffs(normalized, solution.placement, "jis"));
      tryAlignment(alignHandoffs(normalized, solution.placement, "decisions"));
      tryAlignment(alignJisBranchEnds(normalized, solution.placement));
    } else {
      tryAlignment(alignHandoffs(normalized, solution.placement, "joins"));
      if (normalized.pools.length > 1) tryAlignment(compactEmptyColumns(solution.placement), false);
    }
    if (!vertical) {
      const old = solution.selected;
      const budget = diagnosePageBudget(old.geometry).metrics;
      if (old.geometry.width > 3 * old.geometry.height && budget.timeScreens > 1.25) {
        const trial = solvePlacement(solution.placement, true);
        const next = trial.selected;
        if (!next.violations.length && diagnosePageBudget(next.geometry).metrics.fitFont > budget.fitFont && next.geometry.height <= old.geometry.height * 1.15 && noNewInterference(old, next) && rawHits(next.geometry.edges).length <= rawHits(old.geometry.edges).length && (shorterRuns(old.geometry, next.geometry, false) || directReflow(old.geometry, next.geometry))) {
          if (solution.adopted.has("local-placement")) trial.adopted.add("local-placement");
          solution = trial;
        }
      }
    }
  }
  const { selected, adopted } = solution;
  const geometry = selected.geometry;
  if (clearMessageCaptions(geometry)) Object.assign(selected.labelReport, inspectEdgeLabels(geometry));
  if (adopted.has("local-placement")) {
    diags.push({ level: "info", code: "N-438", message: "\u6B8B\u5B58\u4EA4\u5DEE\u306E\u5468\u8FBA\u914D\u7F6E\u3092\u518D\u8A55\u4FA1\u3057\u3001\u901A\u8DEF\u30FB\u30DD\u30FC\u30C8\u30FB\u30E9\u30D9\u30EB\u3092\u518D\u751F\u6210" });
  }
  if (adopted.has("local-sequence")) {
    diags.push({ level: "info", code: "N-435", message: "\u5168\u56F3\u691C\u67FB\u306B\u3088\u308A\u5408\u6D41\u30DD\u30FC\u30C8\u4EA4\u63DB\u30FB\u30B7\u30FC\u30B1\u30F3\u30B9\u77ED\u7D61\u5019\u88DC\u3092\u63A1\u7528" });
  }
  if (adopted.has("connected-routes")) {
    diags.push({ level: "info", code: "N-437", message: "\u5168\u56F3\u691C\u67FB\u306B\u3088\u308A\u6DF7\u5728\u5165\u7DDA\u30FB\u5206\u5C90\u51FA\u7DDA\u306E\u63A5\u7D9A\u9762\u3068\u7D4C\u8DEF\u3092\u5171\u540C\u6700\u9069\u5316" });
  }
  const edges = geometry.edges;
  diags.push(...checkNodeLabelRoutes(geometry));
  if (adopted.has("improved")) {
    diags.push({ level: "info", code: "N-431", message: "\u5168\u4F53\u53EF\u8AAD\u6027\u30B9\u30B3\u30A2\u306B\u3088\u308A\u6539\u5584\u7D4C\u8DEF\u3092\u63A1\u7528" });
  }
  if (adopted.has("oarsp")) {
    diags.push({ level: "info", code: "N-434", message: "Data Association \u306E\u76F4\u4EA4\u53EF\u8996\u30B0\u30E9\u30D5\u7D4C\u8DEF\u3092\u63A1\u7528" });
  }
  const poolOfNode = buildPoolIndex(normalized).poolOfNode;
  const kindOf = new Map(normalized.nodes.map((n) => [n.id, n.kind]));
  for (const e of normalized.edges) {
    if (e.fromPool || e.toPool || poolOfNode(e.from) !== poolOfNode(e.to)) continue;
    if (isDocLike(kindOf.get(e.from) ?? "task") || isDocLike(kindOf.get(e.to) ?? "task")) continue;
    if (e.isReturn && solution.placement.col.get(e.to) >= solution.placement.col.get(e.from)) {
      diags.push({
        level: strict2 ? "error" : "warning",
        code: "W-252",
        message: `\u623B\u308A\u8FBA ${e.from} -> ${e.to} \u304C\u6642\u9593\u8EF8\u306E\u9806\u65B9\u5411\u306B\u914D\u7F6E\u3055\u308C\u305F\uFF08\u30A8\u30F3\u30B8\u30F3\u4E0D\u5909\u6761\u4EF6\u306E\u7834\u308C\u306E\u7591\u3044\uFF09`
      });
    }
  }
  diags.push(...selected.violations);
  if (selected.labelReport.nodeHits > 0) {
    const nodeDetails = selected.labelReport.details.filter((detail) => detail.includes(":node:"));
    diags.push({
      level: "warning",
      code: "W-432",
      message: `\u8FBA\u30E9\u30D9\u30EB\u3068\u30CE\u30FC\u30C9\u306E\u91CD\u306A\u308A ${selected.labelReport.nodeHits} \u7B87\u6240\uFF08${nodeDetails.slice(0, 3).join(", ")}\uFF09`
    });
  }
  if (selected.labelReport.edgeHits > 0 || selected.labelReport.labelHits > 0) {
    diags.push({
      level: "info",
      code: "N-432",
      message: `\u8FBA\u30E9\u30D9\u30EB\u306E\u6B8B\u5B58\u4EA4\u5DEE: \u7DDA ${selected.labelReport.edgeHits}\u3001\u30E9\u30D9\u30EB ${selected.labelReport.labelHits}`
    });
  }
  if (selected.labelReport.stolen > 0 || selected.labelReport.ambiguous > 0) {
    diags.push({
      level: "info",
      code: "N-433",
      message: `\u8FBA\u30E9\u30D9\u30EB\u306E\u6240\u6709\u4E0D\u660E: stolen ${selected.labelReport.stolen}\u3001ambiguous ${selected.labelReport.ambiguous}`
    });
  }
  const hopCount2 = edges.reduce((n, e) => n + (e.hops?.length ?? 0), 0);
  if (hopCount2 > 0) {
    diags.push({ level: "info", code: "N-430", message: `\u4EA4\u5DEE\u30DB\u30C3\u30D7 ${hopCount2} \u7B87\u6240` });
  }
  const pageBudget = diagnosePageBudget(geometry, strict2);
  diags.push(...pageBudget.diagnostics);
  if (strict2 && diags.some((d) => d.level === "error")) {
    throw new CompileError(diags);
  }
  return {
    svg: renderSvg(geometry, opts.version, opts.style),
    geometry,
    normalized,
    diagnostics: diags,
    plan: selected.assembled.plan
  };
}
function layoutScore(candidate) {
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
      const a = e.points[i];
      const b = e.points[i + 1];
      length += Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
    }
    if (e.label && e.labelPos) {
      const a = e.points[0];
      const x = e.labelPos.x + measureText(e.label, EDGE_FONT_SIZE) / 2;
      const y = e.labelPos.y + (EDGE_FONT_SIZE + 4) / 2;
      if (Math.abs(x - a.x) + Math.abs(y - a.y) > 160) farLabels++;
    }
  }
  for (const n of geometry.nodes) {
    if (n.kind !== "xor" && n.kind !== "and") continue;
    const ins = geometry.edges.filter((e) => e.to === n.id && e.kind === "seq");
    if (geometry.orientation === "horizontal" && n.kind === "xor" && ins.length === 2 && ins.every((e) => !e.isReturn) && sameEntry(ins[0], ins[1])) hiddenEntries++;
    if (ins.some((a) => a.isReturn && ins.some((b) => !b.isReturn && sameEntry(a, b)))) hiddenReturns++;
    const outs = geometry.edges.filter((e) => e.from === n.id && e.kind === "seq");
    if (outs.length !== 2 && !(outs.length === 3 && outs.every((e) => !e.mainHint && !e.label))) continue;
    for (let i = 0; i < outs.length; i++) for (const other of outs.slice(i + 1)) {
      const edge = outs[i];
      sharedGatewayLength += sharedPair(edge, other);
      if (edge.points[0].x === other.points[0].x && edge.points[0].y === other.points[0].y) sharedGatewayExits++;
    }
  }
  return [
    violations.filter((d) => d.level === "error").length,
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
    geometry.width * geometry.height
  ];
}
function compareScore2(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

// src/cli.ts
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// src/detail-sheet.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
var esc2 = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
function detailSheet(directory, orientation, version = "dev") {
  const detail = JSON.parse(readFileSync(join(directory, "detail.json"), "utf8"));
  if (!detail.complete) throw new Error(`Incomplete source coverage: ${JSON.stringify(detail.missing)}`);
  let y = 0, width = 0;
  const parts = [];
  const sections = [];
  const diagnostics = [];
  for (const [i, view] of detail.views.entries()) {
    const source = readFileSync(join(directory, view.file), "utf8");
    const ir = parse(source).ir;
    for (const e of view.edges) if (!ir.edges.some((edge) => edge.kind === "seq" && edge.from === e.fromId && edge.to === e.toId && (!e.label || edge.label === e.label))) throw new Error(`Scope connection missing: ${view.id} ${JSON.stringify(e)}`);
    const r = compile(source, { strict: true, orientation, version });
    diagnostics.push(...r.diagnostics);
    width = Math.max(width, r.geometry.width);
    const parent = detail.views.find((v) => v.id === view.parent);
    const heading2 = i ? `${view.label} \u2014 inside ${parent?.label ?? "Whole process"}` : "Whole process";
    sections.push({ y, text: heading2, size: 16 }, { y: y + 36, geometry: r.geometry });
    parts.push(`<text x="24" y="${y + 24}" font-size="16">${esc2(heading2)}</text>`);
    const inner = r.svg.replace("<svg ", `<svg x="0" y="${y + 36}" `).replace(/(?<=\s)id="([^"]+)"/g, `id="scope${i}-$1"`);
    parts.push(inner);
    y += r.geometry.height + 64;
  }
  for (const item of detail.metadata) {
    const title = `${item.label} \u2014 ${item.kind === "attribute" ? item.name.replace(/^.*}/, "") + " = " + item.value : "Extension details"}`;
    const content = (item.lines ?? []).join("\n");
    for (const line2 of [...wrapText(title, 850, 14), ...content.split("\n").flatMap((line3) => wrapText(line3, 850, 14))]) {
      sections.push({ y, text: line2, size: 14 });
      parts.push(`<text x="24" y="${y + 24}" font-size="14">${esc2(line2)}</text>`);
      y += 22;
    }
    y += 24;
    width = Math.max(width, 920);
  }
  return { svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${y}" viewBox="0 0 ${width} ${y}" font-family="sans-serif"><metadata>${esc2(JSON.stringify(detail))}</metadata><rect width="100%" height="100%" fill="white"/>${parts.join("\n")}</svg>`, diagnostics, width, height: y, sections };
}

// src/zip.mjs
var CRC_TABLE = new Uint32Array(256);
for (let index = 0; index < CRC_TABLE.length; index += 1) {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) value = value >>> 1 ^ (value & 1 ? 3988292384 : 0);
  CRC_TABLE[index] = value >>> 0;
}
function crc32(data) {
  let value = 4294967295;
  for (const byte of data) value = value >>> 8 ^ CRC_TABLE[(value ^ byte) & 255];
  return (value ^ 4294967295) >>> 0;
}
function validateArchivePath(path) {
  if (!path || path.startsWith("/") || path.includes("\\") || path.split("/").includes("..")) {
    throw new Error(`unsafe ZIP path: ${JSON.stringify(path)}`);
  }
}
function createZip(entries) {
  const sorted = [...entries].sort((left, right) => left.path.localeCompare(right.path));
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const entry of sorted) {
    validateArchivePath(entry.path);
    const name = Buffer.from(entry.path, "utf8");
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    const checksum = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(67324752, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(2048, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(33, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(33639248, 0);
    central.writeUInt16LE(788, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(2048, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(33, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    const mode = entry.mode ?? 420;
    central.writeUInt32LE((32768 | mode) * 65536 >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(101010256, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(sorted.length, 8);
  end.writeUInt16LE(sorted.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralDirectory, end]);
}

// src/xlsx-connectors.ts
var emu = (px) => Math.round(px * 9525);
function cardinal({ preset, box: { x, y, w, h } }, p, bend) {
  if (p.x === bend.x) {
    const bottom = preset === "flowChartDocument" ? h * 20172 / 21600 : h;
    return { x: x + w / 2, y: bend.y < p.y ? y : y + bottom };
  }
  const inset = preset === "flowChartInputOutput" ? w / 10 : 0;
  return { x: bend.x < p.x ? x + inset : x + w - inset, y: y + h / 2 };
}
function alignElbow(e, from, to, obstacles, routes) {
  if (e.points.length !== 3 || e.fromPool || e.toPool || e.from === e.to) return e;
  const [a, b, c] = e.points;
  const start = cardinal(from, a, b), end = cardinal(to, c, b);
  if (start.x === a.x && start.y === a.y && end.x === c.x && end.y === c.y) return e;
  const mid = a.x === b.x ? { x: start.x, y: end.y } : { x: end.x, y: start.y };
  if (e.labelPos || e.label && (a.x === b.x ? start.x !== a.x : start.y !== a.y)) return e;
  for (const [p, old] of [[start, a], [end, c]]) {
    if ((mid.x - p.x) * Math.sign(b.x - old.x) + (mid.y - p.y) * Math.sign(b.y - old.y) < 12) return e;
    if (obstacles.some((box) => segmentLabelHit(p, mid, box))) return e;
    for (const other of routes) {
      if (other.id === e.id) continue;
      for (let i = 1; i < other.points.length; i++) {
        const u = other.points[i - 1], v = other.points[i];
        if (segmentLabelHit(p, mid, {
          x: Math.min(u.x, v.x) - 3,
          y: Math.min(u.y, v.y) - 3,
          w: Math.abs(u.x - v.x) + 6,
          h: Math.abs(u.y - v.y) + 6
        })) return e;
      }
    }
  }
  return { ...e, points: [start, mid, end] };
}
function site(shape, point, outside) {
  const side = outside.y < point.y ? 0 : outside.x < point.x ? 1 : outside.y > point.y ? 2 : 3;
  if (["rect", "diamond", "roundRect", "ellipse", "foldedCorner", "can"].includes(shape.preset)) {
    const center = cardinal(shape, point, outside);
    if (Math.hypot(point.x - center.x, point.y - center.y) > 1) {
      const ports = shape.ports ??= [];
      const i = ports.findIndex((p) => p.side === side && p.x === point.x && p.y === point.y);
      const first = shape.preset === "ellipse" ? 8 : shape.preset === "can" ? 5 : 4;
      if (i >= 0) return first + i;
      ports.push({ ...point, side });
      return first + ports.length - 1;
    }
  }
  switch (shape.preset) {
    case "ellipse":
      return side * 2;
    case "can":
      return [1, 2, 3, 4][side];
    case "flowChartInputOutput":
      return [1, 2, 4, 5][side];
    default:
      return side;
  }
}
function shapeGeometry({ preset, ports, box }) {
  if (!ports) return `<a:prstGeom prst="${preset}"><a:avLst/></a:prstGeom>`;
  const guides = [];
  const sites = [["hc", "t"], ["l", "vc"], ["hc", "b"], ["r", "vc"]];
  const angles = [162e5, 108e5, 54e5, 0];
  const connection = (angle, x, y) => `<a:cxn ang="${angle}"><a:pos x="${x}" y="${y}"/></a:cxn>`;
  const diagonal = [["il", "it"], ["il", "ib"], ["ir", "ib"], ["ir", "it"]];
  const topRim = preset === "can" ? connection(54e5, "hc", "rim") : "";
  const standard = topRim + sites.map(([x, y], i) => {
    const cardinal2 = connection(angles[i], x, y);
    if (preset !== "ellipse") return cardinal2;
    const [dx, dy] = diagonal[i];
    return cardinal2 + connection((angles[i] + 189e5) % 216e5, dx, dy);
  }).join("");
  const extra = ports.map((p, i) => {
    const guide = (axis, delta, size) => {
      const name = axis + i;
      guides.push(`<a:gd name="${name}" fmla="*/ ${axis} ${emu(delta)} ${emu(size)}"/>`);
      return name;
    };
    return connection(angles[p.side], guide("w", p.x - box.x, box.w), guide("h", p.y - box.y, box.h));
  }).join("");
  let adjustments = "", handles = "", detail = "", path;
  let rect = 'l="l" t="t" r="r" b="b"';
  const move = (x, y) => `<a:moveTo><a:pt x="${x}" y="${y}"/></a:moveTo>`;
  const line2 = (x, y) => `<a:lnTo><a:pt x="${x}" y="${y}"/></a:lnTo>`;
  if (preset === "can") {
    adjustments = '<a:gd name="adj" fmla="val 25000"/>';
    guides.push('<a:gd name="cap" fmla="*/ ss adj 200000"/><a:gd name="rim" fmla="*/ cap 2 1"/><a:gd name="base" fmla="+- h 0 cap"/>');
    handles = '<a:ahXY gdRefY="adj" minY="0" maxY="50000"><a:pos x="hc" y="rim"/></a:ahXY>';
    rect = 'l="l" t="rim" r="r" b="base"';
    const arc = (start) => `<a:arcTo wR="wd2" hR="cap" stAng="${start}" swAng="10800000"/>`;
    path = move("l", "cap") + arc(108e5) + line2("r", "base") + arc(0);
    detail = move("r", "cap") + arc(0);
  } else if (preset === "ellipse") {
    guides.push(
      '<a:gd name="il" fmla="*/ w 14645 100000"/><a:gd name="it" fmla="*/ h 14645 100000"/>',
      '<a:gd name="ir" fmla="+- w 0 il"/><a:gd name="ib" fmla="+- h 0 it"/>'
    );
    rect = 'l="il" t="it" r="ir" b="ib"';
    path = move("l", "vc") + '<a:arcTo wR="wd2" hR="hd2" stAng="10800000" swAng="10800000"/><a:arcTo wR="wd2" hR="hd2" stAng="0" swAng="10800000"/>';
  } else if (preset === "foldedCorner") {
    adjustments = '<a:gd name="adj" fmla="val 16667"/>';
    guides.push('<a:gd name="fold" fmla="*/ ss adj 100000"/><a:gd name="fx" fmla="+- w 0 fold"/><a:gd name="fy" fmla="+- h 0 fold"/>');
    handles = '<a:ahXY gdRefX="adj" minX="0" maxX="50000"><a:pos x="fx" y="b"/></a:ahXY>';
    rect = 'l="l" t="t" r="r" b="fy"';
    path = move("l", "t") + line2("r", "t") + line2("r", "fy") + line2("fx", "b") + line2("l", "b");
    detail = move("r", "fy") + line2("fx", "fy") + line2("fx", "b");
  } else if (preset === "roundRect") {
    adjustments = '<a:gd name="adj" fmla="val 16667"/>';
    guides.push(
      '<a:gd name="radius" fmla="*/ ss adj 100000"/><a:gd name="rx" fmla="+- w 0 radius"/><a:gd name="ry" fmla="+- h 0 radius"/>',
      '<a:gd name="inset" fmla="*/ radius 29289 100000"/><a:gd name="ir" fmla="+- w 0 inset"/><a:gd name="ib" fmla="+- h 0 inset"/>'
    );
    handles = '<a:ahXY gdRefX="adj" minX="0" maxX="50000"><a:pos x="radius" y="t"/></a:ahXY>';
    rect = 'l="inset" t="inset" r="ir" b="ib"';
    const arc = (start) => `<a:arcTo wR="radius" hR="radius" stAng="${start}" swAng="5400000"/>`;
    path = move("l", "radius") + arc(108e5) + line2("rx", "t") + arc(162e5) + line2("r", "ry") + arc(0) + line2("radius", "b") + arc(54e5);
  } else if (preset === "diamond") {
    guides.push('<a:gd name="xRight" fmla="*/ w 3 4"/><a:gd name="yBottom" fmla="*/ h 3 4"/>');
    rect = 'l="wd4" t="hd4" r="xRight" b="yBottom"';
    path = move("hc", "t") + line2("l", "vc") + line2("hc", "b") + line2("r", "vc");
  } else {
    path = move("l", "t") + line2("l", "b") + line2("r", "b") + line2("r", "t");
  }
  const lines = detail ? `<a:path fill="none">${detail}</a:path>` : "";
  return `<a:custGeom><a:avLst>${adjustments}</a:avLst><a:gdLst>${guides.join("")}</a:gdLst><a:ahLst>${handles}</a:ahLst><a:cxnLst>${standard}${extra}</a:cxnLst>
    <a:rect ${rect}/><a:pathLst><a:path>${path}<a:close/></a:path>${lines}</a:pathLst></a:custGeom>`;
}
function connections(points, from, to) {
  const start = site(from, points[0], points[1]);
  const end = site(to, points.at(-1), points.at(-2));
  return `<a:stCxn id="${from.id}" idx="${start}"/><a:endCxn id="${to.id}" idx="${end}"/>`;
}
function connectorRoutes(path) {
  const route2 = presetRoute(path);
  if (route2) return [route2];
  const i = Math.floor((path.length - 1) / 2);
  const a = path[i], b = path[i + 1];
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  if (path.length === 3) {
    return [...connectorRoutes(path.slice(0, 2)), ...connectorRoutes(path.slice(1))];
  }
  return [...connectorRoutes([...path.slice(0, i + 1), mid]), ...connectorRoutes([mid, ...path.slice(i + 1)])];
}
function presetRoute(path) {
  const a = path[0], b = path.at(-1);
  const dx = b.x - a.x, dy = b.y - a.y;
  const points = path.length > 2 && path[1].x === a.x ? [a, ...path] : path;
  const segments = points.length - 1;
  if (segments > 5 || segments > 1 && (!dx || !dy)) return void 0;
  const w = Math.abs(dx), h = Math.abs(dy);
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  const transform = (dx < 0 ? ' flipH="1"' : "") + (dy < 0 ? ' flipV="1"' : "");
  const preset = segments === 1 ? "straightConnector1" : `bentConnector${segments}`;
  const guides = [];
  for (let i = 1; i <= segments - 2; i++) {
    const p = points[i];
    const fraction = i % 2 === 1 ? (p.x - a.x) / dx : (p.y - a.y) / dy;
    const value = Math.round(fraction * 1e5);
    if (Math.abs(value) > 2147483647) return void 0;
    guides.push(`<a:gd name="adj${i}" fmla="val ${value}"/>`);
  }
  return {
    points: path,
    box: { x, y, w, h },
    transform,
    geometry: `<a:prstGeom prst="${preset}"><a:avLst>${guides.join("")}</a:avLst></a:prstGeom>`
  };
}

// src/xlsx-drawing.ts
var grid = { columnWidth: 10, digitPx: 9, rowPt: 15 };
var columnPx = grid.columnWidth * grid.digitPx;
var rowPx = grid.rowPt * 96 / 72;
var main = "http://schemas.openxmlformats.org/drawingml/2006/main";
var sheet = "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing";
var ink = "334155";
var amber = "B45309";
function escape(s) {
  return s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/gu, "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
function fill(color) {
  return color ? `<a:solidFill><a:srgbClr val="${color}"/></a:solidFill>` : "<a:noFill/>";
}
function line(color, width = 1, dash = "solid", ends = "") {
  return `<a:ln w="${emu(width)}">${fill(color)}<a:prstDash val="${dash}"/>${ends}</a:ln>`;
}
function textBody(shape) {
  if (!shape.text) return "";
  const size = Math.round((shape.size ?? 14) * 75);
  const font = `sz="${size}" b="${shape.bold ? 1 : 0}"`;
  const lines = shape.text.split("\n").map((s) => `<a:p><a:pPr algn="${shape.left ? "l" : "ctr"}"/><a:r><a:rPr ${font}>${fill(shape.color ?? "172033")}<a:latin typeface="Calibri"/><a:ea typeface="Yu Gothic"/></a:rPr><a:t>${escape(s)}</a:t></a:r><a:endParaRPr ${font}/></a:p>`);
  const inset = emu(shape.textInset ?? 0);
  return `<xdr:txBody><a:bodyPr vert="${shape.rotate ? "vert270" : "horz"}" wrap="${inset ? "square" : "none"}" lIns="${inset}" tIns="0" rIns="${inset}" bIns="0" anchor="ctr"><a:noAutofit/></a:bodyPr><a:lstStyle/>${lines.join("")}</xdr:txBody>`;
}
function anchor(box, yOffset, transform, object) {
  const x = emu(box.x), y = emu(box.y + yOffset);
  const pos = `x="${x}" y="${y}"`;
  const extent = `cx="${emu(box.w)}" cy="${emu(box.h)}"`;
  const xfrm = `<a:xfrm${transform}><a:off ${pos}/><a:ext ${extent}/></a:xfrm>`;
  const col = Math.max(0, Math.floor(x / emu(columnPx)));
  const row = Math.max(0, Math.floor(y / emu(rowPx)));
  const origin = `<xdr:from><xdr:col>${col}</xdr:col><xdr:colOff>${x - emu(columnPx) * col}</xdr:colOff><xdr:row>${row}</xdr:row><xdr:rowOff>${y - emu(rowPx) * row}</xdr:rowOff></xdr:from>`;
  return `<xdr:oneCellAnchor>${origin}<xdr:ext ${extent}/>${object(xfrm)}<xdr:clientData/></xdr:oneCellAnchor>`;
}
function taskInset(n) {
  const spare = n.w - measureText(n.label);
  if (n.labelSide !== "inside" && spare >= 10 && spare < 16) return 1;
  if (n.labelLines.length !== 2 || spare >= 8 || !/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+$/u.test(n.label)) return 4;
  const parts = /^(.+[をでにへがとはて])([\p{Script=Han}\p{Script=Katakana}].{2,})$/u.exec(n.label);
  if (!parts || parts[1].length < parts[2].length) return 4;
  return Math.max(4, (n.w - measureText(parts[1]) - 7) / 2);
}
function nodeShape(n) {
  const inside2 = n.labelSide === "inside";
  const shape = {
    name: `node-${n.id}`,
    caption: n.label,
    box: n,
    background: "FFFFFF",
    stroke: ink,
    weight: 1.3,
    description: [
      n.label,
      n.kind,
      n.subtype,
      n.loop,
      n.eventSubTrigger,
      n.callTaskType,
      n.eventThrow && "throw",
      n.collection && "collection",
      n.compensation && "compensation",
      n.adhoc && "ad-hoc",
      n.provisional && "provisional"
    ].filter(Boolean).join(" / ")
  };
  if (n.provisional) {
    shape.dashed = true;
    shape.stroke = amber;
  }
  if (inside2 || ["task", "note", "group"].includes(n.kind)) shape.text = n.labelLines.join("\n");
  switch (n.kind) {
    case "task":
      shape.text = n.label;
      shape.textInset = taskInset(n);
      shape.preset = inside2 ? ["sub", "call"].includes(n.subtype ?? "") ? "flowChartPredefinedProcess" : "rect" : "roundRect";
      if (n.subtype === "call") shape.weight = 3;
      if (!inside2) {
        const markers = [
          (n.subtype === "sub" || n.subtype === "call" && n.callProcess !== false) && "\u229E",
          n.loop && { loop: "\u21BB", sequential: "\u2261", parallel: "\u2162" }[n.loop],
          n.compensation && "\u25C0\u25C0",
          n.adhoc && "\u223C"
        ].filter(Boolean);
        if (markers.length) shape.text += "\n" + markers.join(" ");
      }
      break;
    case "start":
    case "end":
    case "mid":
    case "boundary":
      shape.preset = inside2 ? "flowChartTerminator" : "ellipse";
      if (!inside2) {
        shape.weight = n.kind === "end" ? 3.5 : n.kind === "start" ? 1.3 : 2;
        if (n.interrupting === false) shape.dashed = true;
        const symbols = {
          message: "\u2709",
          timer: "\u25F7",
          error: "\u03DF",
          signal: "\u25B3",
          terminate: "\u25CF",
          compensation: "\u25C0\u25C0",
          conditional: "\u25A4",
          link: "\u2192",
          escalation: "\u2303",
          cancel: "\xD7",
          multiple: "\u2B20",
          parallelMultiple: "+"
        };
        shape.text = symbols[n.subtype ?? ""];
        shape.size = n.subtype === "compensation" ? 11 : 17;
      }
      break;
    case "xor":
    case "and":
      shape.preset = inside2 && n.kind === "and" ? "rect" : inside2 && isJisConnector(n) ? "ellipse" : "diamond";
      if (!inside2) {
        shape.text = n.subtype === "or" ? "\u25CB" : n.subtype === "complex" ? "\u2733" : n.subtype === "event" ? "\u2B20" : n.kind === "and" ? "+" : "\xD7";
        shape.size = 22;
        shape.bold = true;
      }
      break;
    case "doc":
      shape.preset = inside2 ? n.subtype ? "flowChartInputOutput" : "flowChartDocument" : "foldedCorner";
      break;
    case "store":
      shape.preset = "can";
      break;
    case "note":
    case "group":
      shape.size = 12;
      shape.dashed = true;
      break;
  }
  return shape;
}
function heading(name, box, label, side, pool = false) {
  const stack = side && /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+$/u.test(label) && Array.from(label).length * 16 <= box.h;
  return {
    name,
    box,
    caption: label,
    text: stack ? Array.from(label).join("\n") : label,
    rotate: side && !stack,
    size: 12,
    bold: true,
    background: pool ? "DCE2E9" : "EDF1F5",
    stroke: "CBD2DB"
  };
}
function edgeLine(e, first, last) {
  const head = e.kind === "msg" ? "oval" : e.assocKind === "both" ? "arrow" : e.isConditional ? "diamond" : "none";
  const tail = e.kind === "seq" ? "triangle" : e.assocKind === "undirected" ? "none" : "arrow";
  const dash = e.provisional || e.kind === "msg" ? "dash" : e.kind === "assoc" ? "sysDot" : "solid";
  return line(
    e.provisional ? amber : e.kind === "msg" ? "236E91" : "475569",
    e.mainHint ? 2 : 1.3,
    dash,
    `<a:headEnd type="${first ? head : "none"}"/><a:tailEnd type="${last ? tail : "none"}"/>`
  );
}
function objectName(key2, id, caption = "") {
  const label = Array.from(caption.replace(/\s+/g, " ").trim()).slice(0, 36).join("");
  return escape(`${Array.from(key2).slice(0, 80).join("")} (${id})${label ? " " + label : ""}`);
}
function renderDrawing(sections) {
  let nextId = 2;
  let right = 0, bottom = 0;
  const printBoxes = [];
  const objects = [];
  for (const section of sections) {
    let add3 = function(shape) {
      const id = nextId++, preset = shape.preset ?? "rect";
      const name = objectName(shape.name, id, shape.caption ?? shape.text);
      right = Math.max(right, shape.box.x + shape.box.w);
      bottom = Math.max(bottom, offset + shape.box.y + shape.box.h);
      const desc = escape(shape.description ?? shape.text ?? "");
      const endpoint = { id, preset, box: shape.box };
      if (!/^(band|frame|pool|lane)-/.test(shape.name)) {
        const { x, y, w, h } = shape.box;
        printBoxes.push({ x, y: y + offset, w, h });
      }
      objects.push(() => anchor(shape.box, offset, "", (xfrm) => `<xdr:sp><xdr:nvSpPr><xdr:cNvPr id="${id}" name="${name}" descr="${desc}"/><xdr:cNvSpPr/></xdr:nvSpPr>
        <xdr:spPr>${xfrm}${shapeGeometry(endpoint)}${fill(shape.background)}${line(shape.stroke, shape.weight, shape.dashed ? "dash" : "solid")}</xdr:spPr>${textBody(shape)}</xdr:sp>`));
      return endpoint;
    }, title2 = function(text2, y, size) {
      add3({
        name: "title",
        text: text2,
        box: { x: 24, y, w: Math.max(80, measureText(text2, size) * 1.15), h: 24 },
        size,
        bold: size >= 16,
        left: true
      });
    };
    var add2 = add3, title = title2;
    const offset = section.y;
    if ("text" in section) {
      title2(section.text, 12, section.size);
      continue;
    }
    const g = section.geometry;
    if (g.title) title2(g.title, 30, 16);
    const vertical = g.orientation === "vertical";
    const poolSize = g.pools.length ? 34 : 0;
    const header = (box, size) => vertical ? { ...box, h: size } : { ...box, w: size };
    const pools = /* @__PURE__ */ new Map(), nodes = /* @__PURE__ */ new Map();
    const duplicate = /* @__PURE__ */ new Set();
    for (const p of g.pools) {
      const lanes = g.lanes.filter((l) => vertical ? l.x >= p.x && l.x < p.x + p.w : l.y >= p.y && l.y < p.y + p.h);
      if (lanes.some((l) => l.blackbox)) continue;
      if (lanes.length === 1 && lanes[0].label === p.label) duplicate.add(lanes[0].id);
      if (g.edges.some((e) => e.fromPool === p.id || e.toPool === p.id)) {
        pools.set(p.id, add3({ name: `frame-${p.id}`, box: p }));
      }
      add3(heading(`pool-${p.id}`, header(p, poolSize), p.label, !vertical, true));
    }
    for (const [i, lane] of g.lanes.entries()) {
      if (lane.blackbox) {
        pools.set(lane.id, add3(heading(`pool-${lane.id}`, lane, lane.label, vertical, true)));
        continue;
      }
      const box = vertical ? { ...lane, y: lane.y + poolSize, h: lane.h - poolSize } : { ...lane, x: lane.x + poolSize, w: lane.w - poolSize };
      add3({ name: `band-${lane.id}`, box, background: i % 2 ? "F8FAFC" : void 0, stroke: "CBD2DB" });
      add3(heading(`lane-${lane.id}`, header(box, g.headerW - poolSize), duplicate.has(lane.id) ? "" : lane.label, !vertical));
    }
    for (const n of g.nodes) nodes.set(n.id, add3(nodeShape(n)));
    const routes = g.edges.slice();
    const labels = [...g.nodes.map((n) => externalNodeLabel(n)?.box), ...g.edges.map(edgeLabelBox)].filter((b) => !!b);
    for (const [i, e] of g.edges.entries()) {
      const from = e.fromPool ? pools.get(e.fromPool) : nodes.get(e.from);
      const to = e.toPool ? pools.get(e.toPool) : nodes.get(e.to);
      if (!from || !to || e.points.length < 2) throw new Error(`Missing Excel connection for ${e.id}`);
      const obstacles = e.points.length === 3 ? [...labels, ...g.nodes.filter((n) => n.id !== e.from && n.id !== e.to)] : [];
      const aligned = alignElbow(e, from, to, obstacles, routes);
      for (const p of aligned.points) {
        right = Math.max(right, p.x);
        bottom = Math.max(bottom, offset + p.y);
      }
      routes[i] = aligned;
      let source = from;
      const parts = connectorRoutes(aligned.points);
      for (const [j, route2] of parts.entries()) {
        const last = j === parts.length - 1;
        const end = route2.points.at(-1);
        const target = last ? to : add3({
          name: `joint-${e.id}-${j}`,
          box: { x: end.x - 0.05, y: end.y - 0.05, w: 0.1, h: 0.1 }
        });
        const id = nextId++;
        const name = objectName("edge-" + e.id + (j ? "-part" + (j + 1) : ""), id, e.label);
        const refs = connections(route2.points, source, target);
        objects.push(anchor(route2.box, offset, route2.transform, (xfrm) => `<xdr:cxnSp><xdr:nvCxnSpPr><xdr:cNvPr id="${id}" name="${name}" descr="${escape(e.label ?? "")}"/>
          <xdr:cNvCxnSpPr>${refs}</xdr:cNvCxnSpPr></xdr:nvCxnSpPr>
          <xdr:spPr>${xfrm}${route2.geometry}<a:noFill/>${edgeLine(e, j === 0, last)}</xdr:spPr></xdr:cxnSp>`));
        source = target;
      }
    }
    for (const n of g.nodes) {
      const label = externalNodeLabel(n);
      if (label) add3({ name: `label-node-${n.id}`, text: n.labelLines.join("\n"), box: label.box, size: 12 });
    }
    for (const e of routes) {
      if (e.isDefault) {
        const [start, next] = e.points;
        const dx = next.x - start.x, dy = next.y - start.y;
        const t = Math.min(0.5, 10 / Math.hypot(dx, dy));
        add3({
          name: `default-${e.id}`,
          box: { x: start.x + dx * t - 6, y: start.y + dy * t - 9, w: 12, h: 18 },
          text: dx ? "/" : "\uFF3C",
          size: 14,
          bold: true
        });
      }
      const box = edgeLabelBox(e);
      if (box) add3({ name: `label-edge-${e.id}`, text: e.label, box, size: 11 });
    }
  }
  const xml = objects.map((o) => typeof o === "string" ? o : o()).join("\n");
  return { right, bottom, printBoxes, xml: `<xdr:wsDr xmlns:xdr="${sheet}" xmlns:a="${main}">${xml}</xdr:wsDr>` };
}

// src/xlsx.ts
var main2 = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
var rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
var pkg = "http://schemas.openxmlformats.org/package/2006";
var types = "application/vnd.openxmlformats-officedocument.";
function relationships(targets) {
  const links = Object.entries(targets).map(([kind, path], i) => `<Relationship Id="rId${i + 1}" Type="${rel}/${kind}" Target="${path}"/>`);
  return `<Relationships xmlns="${pkg}/relationships">${links.join("")}</Relationships>`;
}
var tileScale = 75;
function pageBreaks(axis, count, capacity, boxes) {
  const horizontal = axis === "col";
  const cell = horizontal ? columnPx : rowPx;
  const spans = boxes.map((b) => horizontal ? [b.x, b.x + b.w] : [b.y, b.y + b.h]);
  const breaks = [];
  let start = 0;
  while (start + capacity < count && breaks.length < 1026) {
    const limit = start + capacity;
    let cut = limit;
    for (let i = limit; i >= start + capacity * 0.6; i--) {
      if (!spans.some(([a, b]) => a - 2 < i * cell && i * cell < b + 2)) {
        cut = i;
        break;
      }
    }
    breaks.push(`<brk id="${cut}" min="0" max="${horizontal ? 1048575 : 16383}" man="1"/>`);
    start = cut;
  }
  if (!breaks.length) return "";
  return `<${axis}Breaks count="${breaks.length}" manualBreakCount="${breaks.length}">${breaks.join("")}</${axis}Breaks>`;
}
function printLayout(width, height, boxes) {
  const columns = Math.max(1, Math.ceil(width / columnPx)), rows = Math.max(1, Math.ceil(height / rowPx));
  if (columns > 16384 || rows > 1048576) throw new Error("Diagram exceeds Excel sheet limits");
  let last = "";
  for (let i = columns; i > 0; i = Math.floor((i - 1) / 26)) {
    last = String.fromCharCode(65 + (i - 1) % 26) + last;
  }
  const w = columns * columnPx, h = rows * rowPx;
  const available = (mm) => mm * 96 / 25.4 - 48;
  const long = Math.max(w, h), short = Math.min(w, h);
  const scale = (a, b) => Math.min(available(a) / long, available(b) / short);
  const paper = scale(297, 210) >= 0.7 ? 9 : 8;
  const tile = paper === 8 && scale(420, 297) < 0.6;
  const landscape = w >= h;
  const scaling = tile ? `scale="${tileScale}"` : 'fitToWidth="1" fitToHeight="1"';
  const capacity = (mm, cell) => Math.floor(available(mm) * 100 / tileScale / cell);
  const breaks = tile ? pageBreaks("row", rows, capacity(landscape ? 297 : 420, rowPx), boxes) + pageBreaks("col", columns, capacity(landscape ? 420 : 297, columnPx), boxes) : "";
  return { last, rows, paper, orientation: landscape ? "landscape" : "portrait", tile, scaling, breaks };
}
function renderXlsx(sections, width, height) {
  const drawing = renderDrawing(sections);
  const page = printLayout(Math.max(width, drawing.right + 4), Math.max(height, drawing.bottom + 4), drawing.printBoxes);
  const parts = {
    "[Content_Types].xml": `<Types xmlns="${pkg}/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="${types}spreadsheetml.sheet.main+xml"/>
      <Override PartName="/xl/styles.xml" ContentType="${types}spreadsheetml.styles+xml"/>
      <Override PartName="/xl/worksheets/sheet1.xml" ContentType="${types}spreadsheetml.worksheet+xml"/>
      <Override PartName="/xl/drawings/drawing1.xml" ContentType="${types}drawing+xml"/>
    </Types>`,
    "_rels/.rels": relationships({ officeDocument: "xl/workbook.xml" }),
    "xl/workbook.xml": `<workbook xmlns="${main2}" xmlns:r="${rel}"><sheets>
      <sheet name="Process" sheetId="1" r:id="rId1"/>
    </sheets><definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">Process!$A$1:$${page.last}$${page.rows}</definedName></definedNames></workbook>`,
    "xl/_rels/workbook.xml.rels": relationships({ worksheet: "worksheets/sheet1.xml", styles: "styles.xml" }),
    "xl/styles.xml": `<styleSheet xmlns="${main2}">
      <fonts count="1"><font><sz val="12"/><name val="Arial"/></font></fonts>
      <fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
      <borders count="1"><border/></borders>
      <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
      <cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>
      <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
    </styleSheet>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${main2}" xmlns:r="${rel}">
      <sheetPr><pageSetUpPr fitToPage="${page.tile ? 0 : 1}"/></sheetPr>
      <dimension ref="A1:${page.last}${page.rows}"/>
      <sheetViews><sheetView showGridLines="0" workbookViewId="0"/></sheetViews>
      <sheetFormatPr defaultColWidth="${grid.columnWidth}" defaultRowHeight="${grid.rowPt}" customHeight="1"/>
      <sheetData/>
      <printOptions horizontalCentered="${page.tile ? 0 : 1}"/>
      <pageMargins left="0.25" right="0.25" top="0.25" bottom="0.25" header="0.1" footer="0.1"/>
      <pageSetup paperSize="${page.paper}" orientation="${page.orientation}" ${page.scaling} pageOrder="${page.orientation === "landscape" ? "overThenDown" : "downThenOver"}"/>
      ${page.breaks}
      <drawing r:id="rId1"/>
    </worksheet>`,
    "xl/worksheets/_rels/sheet1.xml.rels": relationships({ drawing: "../drawings/drawing1.xml" }),
    "xl/drawings/drawing1.xml": drawing.xml
  };
  return createZip(Object.entries(parts).map(([path, xml]) => ({
    path,
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${xml}`
  })));
}

// src/eval.ts
import { existsSync, readFileSync as readFileSync2, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename, join as join2 } from "node:path";
var HEADERS = ["claim", "kind", "view:id", "status", "reason"];
var CONSULTING_HEADERS = ["claim", "kind", "source", "view:id", "status", "reason"];
var STATUSES = /* @__PURE__ */ new Set(["modeled", "?", "excluded", "unresolved"]);
var CONSULTING_KINDS = /* @__PURE__ */ new Set([
  "fact",
  "assume",
  "conflict",
  "unknown-topology",
  "unknown-label",
  "proposal",
  "view",
  "diagnostic"
]);
var VIEW_BOUNDARIES = /* @__PURE__ */ new Set(["outcome", "handoff", "subprocess", "trigger", "time", "variant"]);
var SEMANTIC_INVARIANTS = ["scope/trigger", "participant/lane", "entry/precondition", "exit/continuation", "exception/return/time", "artifact/system/control"];
function cells(line2) {
  const trimmed = line2.trim().replace(/^\|/u, "").replace(/\|$/u, "");
  return trimmed.split("|").map((cell) => cell.trim());
}
function separator(line2, columns) {
  const parts = cells(line2);
  return parts.length === columns && parts.every((part) => /^:?-{3,}:?$/u.test(part));
}
function parseLedger(markdown, consulting = false) {
  const lines = markdown.split(/\r?\n/u);
  const findings = [];
  const headers = consulting ? CONSULTING_HEADERS : HEADERS;
  const dataLines = [];
  let found = false;
  for (let i = 0; i + 1 < lines.length; i++) {
    const normalized = cells(lines[i]).map((cell) => cell.toLowerCase());
    if (normalized.join("\0") === headers.join("\0") && separator(lines[i + 1], headers.length)) {
      found = true;
      i += 2;
      while (i < lines.length && lines[i].includes("|")) dataLines.push(i++);
      i--;
    } else if (consulting && normalized.join("\0") === HEADERS.join("\0") && separator(lines[i + 1], HEADERS.length)) {
      findings.push({ level: "error", code: "E-510", message: `Line ${i + 1}: include a source column in every consulting ledger.` });
    }
  }
  if (!found) {
    return {
      rows: [],
      findings: [{
        level: "error",
        code: "E-510",
        message: `\u30EC\u30D3\u30E5\u30FC\u53F0\u5E33\u304C\u306A\u3044\u3002\u5217\u3092 ${headers.join(" | ")} \u306E\u9806\u3067\u4F5C\u6210\u3059\u308B`
      }]
    };
  }
  const rows = [];
  for (const i of dataLines) {
    const line2 = lines[i];
    const parts = cells(line2);
    if (parts.length !== headers.length) {
      findings.push({
        level: "error",
        code: "E-510",
        message: `\u30EC\u30D3\u30E5\u30FC\u53F0\u5E33 ${i + 1} \u884C\u76EE\u306E\u5217\u6570\u304C ${parts.length}\u3002${headers.length} \u5217\u306B\u56FA\u5B9A\u3059\u308B`
      });
      continue;
    }
    const [claim, kind, source, viewId, statusRaw, reason] = consulting ? parts : [parts[0], parts[1], void 0, parts[2], parts[3], parts[4]];
    if (!claim || !kind || consulting && !source || !viewId || !statusRaw || !reason) {
      findings.push({
        level: "error",
        code: "E-510",
        message: `\u30EC\u30D3\u30E5\u30FC\u53F0\u5E33 ${i + 1} \u884C\u76EE\u306B\u7A7A\u6B04\u304C\u3042\u308B`
      });
      continue;
    }
    if (!STATUSES.has(statusRaw)) {
      findings.push({
        level: "error",
        code: "E-510",
        message: `\u30EC\u30D3\u30E5\u30FC\u53F0\u5E33 ${i + 1} \u884C\u76EE\u306E status\u300C${statusRaw}\u300D\u306F modeled / ? / excluded / unresolved \u306E\u3044\u305A\u308C\u3067\u3082\u306A\u3044`
      });
      continue;
    }
    if (consulting) {
      const locators = source.split(";").map((value) => value.trim()).filter(Boolean);
      if (locators.length === 0 || locators.some((value) => !/^[a-z][a-z0-9-]*:\s*\S/u.test(value)) || kind === "conflict" && new Set(locators).size < 2) {
        findings.push({
          level: "error",
          code: "E-515",
          message: `\u30EC\u30D3\u30E5\u30FC\u53F0\u5E33 ${i + 1} \u884C\u76EE\u306E source \u306F\u7A2E\u5225:\u4F4D\u7F6E\u5F62\u5F0F${kind === "conflict" ? "\u30922\u4EF6\u4EE5\u4E0A" : ""}\u3067\u8A18\u9332\u3059\u308B`
        });
        continue;
      }
      if ((kind === "fact" || kind === "conflict") && new Set(locators.filter((value) => !/^(generated|analysis|compiler|review):/u.test(value))).size < (kind === "fact" ? 1 : 2)) {
        findings.push({
          level: "error",
          code: "E-515",
          message: `Line ${i + 1}: cite original business sources for ${kind}. Generated diagrams and review records cannot substantiate the claim.`
        });
        continue;
      }
      if (!CONSULTING_KINDS.has(kind)) {
        findings.push({
          level: "error",
          code: "E-515",
          message: `\u30EC\u30D3\u30E5\u30FC\u53F0\u5E33 ${i + 1} \u884C\u76EE\u306E kind\u300C${kind}\u300D\u306F consulting \u306E\u56FA\u5B9A\u8A9E\u5F59\u306B\u306A\u3044`
        });
        continue;
      }
      if (kind === "unknown-topology" && statusRaw !== "unresolved") {
        findings.push({
          level: "error",
          code: "E-515",
          message: `\u30EC\u30D3\u30E5\u30FC\u53F0\u5E33 ${i + 1} \u884C\u76EE\u306E unknown-topology \u306F unresolved \u306B\u3059\u308B\u3002\u56DE\u7B54\u6E08\u307F\u306A\u3089 fact \u7B49\u3078\u66F4\u65B0\u3059\u308B`
        });
        continue;
      }
      const asked = kind === "unknown-topology" ? listValue(reason, "asked") : void 0;
      if (kind === "unknown-topology" && (asked?.length !== 1 || !/^(?:user-question:.+|unavailable:.+|no-channel)$/u.test(asked[0]))) {
        findings.push({
          level: "error",
          code: "E-515",
          message: `\u30EC\u30D3\u30E5\u30FC\u53F0\u5E33 ${i + 1} \u884C\u76EE\u306E unknown-topology \u306F reason \u306B asked=user-question:<id> / unavailable:<locator> / no-channel \u306E\u3044\u305A\u308C\u304B\u3092\u8A18\u9332\u3059\u308B`
        });
        continue;
      }
    }
    rows.push({ claim, kind, source, viewId, status: statusRaw, reason, line: i + 1 });
  }
  if (rows.length === 0) {
    findings.push({ level: "error", code: "E-510", message: "\u30EC\u30D3\u30E5\u30FC\u53F0\u5E33\u306B\u30C7\u30FC\u30BF\u884C\u304C\u306A\u3044" });
  }
  return { rows, findings };
}
function splitViewRef(ref) {
  const index = ref.indexOf(":");
  if (index <= 0 || index === ref.length - 1) return void 0;
  return { view: ref.slice(0, index), target: ref.slice(index + 1) };
}
function listValue(reason, key2) {
  const matches2 = [...reason.matchAll(new RegExp(`(?:^|;)\\s*${key2}=([^;]*)`, "gu"))];
  if (matches2.length !== 1) return void 0;
  const value = matches2[0][1].trim();
  if (!value) return void 0;
  if (value === "-" || value === "none") return [];
  return value.split(",").map((item) => item.trim()).filter(Boolean);
}
function sameMembers(actual, reported) {
  return [...actual].sort().join("\0") === [...reported].sort().join("\0");
}
function reviewHash(content) {
  return createHash("sha256").update(content).digest("hex");
}
function evaluateDelivery(options) {
  const findings = [];
  let markdown = "";
  try {
    markdown = readFileSync2(options.reportPath, "utf8");
  } catch {
    findings.push({
      level: "error",
      code: "E-510",
      message: `\u30EC\u30D3\u30E5\u30FC\u5831\u544A\u3092\u8AAD\u3081\u306A\u3044: ${options.reportPath}`
    });
  }
  const ledger = parseLedger(markdown, options.consulting);
  findings.push(...ledger.findings);
  const rows = ledger.rows;
  const flowFiles = readdirSync(options.directory).filter((name) => name.endsWith(".flow")).sort();
  if (flowFiles.length === 0) {
    findings.push({ level: "error", code: "E-500", message: "\u8A55\u4FA1\u5BFE\u8C61\u306E .flow \u304C\u306A\u3044" });
    return { findings, flowIds: [], rows };
  }
  const views = [];
  for (const name of flowFiles) {
    const flowPath = join2(options.directory, name);
    const source = readFileSync2(flowPath, "utf8");
    const parsed = parse(source);
    const id = parsed.ir.id;
    if (!id) {
      findings.push({
        level: "error",
        code: "E-501",
        message: `${name}: flow id[label] \u306E\u5B89\u5B9A ID \u304C\u306A\u3044`
      });
      continue;
    }
    if (views.some((view) => view.id === id)) {
      findings.push({ level: "error", code: "E-501", message: `flow id ${id} \u304C\u91CD\u8907\u3057\u3066\u3044\u308B` });
      continue;
    }
    try {
      const svgPath = join2(options.directory, `${basename(name, ".flow")}.svg`);
      const delivered = existsSync(svgPath) ? readFileSync2(svgPath, "utf8") : void 0;
      const result = compile(source, { strict: true, version: options.version, style: options.style });
      views.push({ id, file: name, ir: parsed.ir, diagnostics: result.diagnostics, svgHash: reviewHash(result.svg), flowHash: reviewHash(source) });
      if (delivered === void 0) {
        findings.push({ level: "error", code: "E-500", message: `${name}: \u5BFE\u5FDC\u3059\u308B SVG \u304C\u306A\u3044` });
      } else if (delivered !== result.svg) {
        findings.push({
          level: "error",
          code: "E-500",
          message: `${name}: \u914D\u5E03 SVG \u304C\u540C\u3058\u7248\u306E strict \u518D\u30B3\u30F3\u30D1\u30A4\u30EB\u7D50\u679C\u3068\u4E00\u81F4\u3057\u306A\u3044`
        });
      }
    } catch (error) {
      if (error instanceof CompileError) {
        for (const diagnostic of error.diagnostics.filter((d) => d.level === "error")) {
          findings.push({ level: "error", code: diagnostic.code, message: `${name}: ${diagnostic.message}` });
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
        level: "error",
        code: "E-511",
        message: `\u30EC\u30D3\u30E5\u30FC\u53F0\u5E33 ${row.line} \u884C\u76EE\u306E view:id\u300C${row.viewId}\u300D\u304C\u6210\u679C\u7269\u306B\u5B58\u5728\u3057\u306A\u3044`
      });
      continue;
    }
    if (row.status === "unresolved" && (row.kind === "unknown-topology" || options.consulting && ["conflict", "assume", "fact", "proposal"].includes(row.kind))) {
      const outside = ref.target === "*" && listValue(row.reason, "scope")?.join() === "outside";
      if (!outside) findings.push({
        level: "error",
        code: "E-520",
        message: `${row.viewId}: \u672A\u89E3\u6C7A\u306E\u696D\u52D9\u63A5\u7D9A\u30FB\u540C\u671F\u30FB\u5B8C\u4E86\u6761\u4EF6\u304C\u5BFE\u8C61\u30B9\u30B3\u30FC\u30D7\u306B\u6B8B\u3063\u3066\u3044\u308B\u3002\u6839\u62E0\u3092\u78BA\u8A8D\u3059\u308B\u304B\u3001\u652F\u6301\u3055\u308C\u305F\u9589\u3058\u305F\u7BC4\u56F2\u3078\u7E2E\u5C0F\u3059\u308B`
      });
    }
    const view = byView.get(ref.view);
    if (options.consulting && (row.status === "?" || row.kind === "assume" && row.status === "modeled")) {
      const marked = view.ir.nodes.some((n) => n.id === ref.target && n.provisional) || view.ir.edges.some((e) => `${e.from}->${e.to}` === ref.target && e.provisional);
      if (!marked || row.status !== "?") findings.push({
        level: "error",
        code: "E-514",
        message: `${row.viewId}: use status ? only on a specific provisional node or edge. Mark modeled assumptions this way.`
      });
    }
    if (ref.target === "*") continue;
    if (/^W-\d+$/u.test(ref.target)) {
      if (!view.diagnostics.some((d) => d.code === ref.target && d.level === "warning")) {
        findings.push({ level: "error", code: "E-511", message: `${row.viewId}: warning is absent from the current diagram.` });
      }
      continue;
    }
    const nodeExists = view.ir.nodes.some((node) => node.id === ref.target);
    const edgeExists = view.ir.edges.some((edge) => `${edge.from}->${edge.to}` === ref.target);
    if (options.consulting && row.status === "excluded" && (nodeExists || edgeExists)) {
      findings.push({
        level: "error",
        code: "E-520",
        message: `${row.viewId}: excluded work still points at a drawn element. Record the omission at ${view.id}:* and explain its scope.`
      });
    }
    if (!nodeExists && !edgeExists) {
      findings.push({
        level: "error",
        code: "E-511",
        message: `\u30EC\u30D3\u30E5\u30FC\u53F0\u5E33 ${row.line} \u884C\u76EE\u306E\u5BFE\u8C61\u300C${row.viewId}\u300D\u304C .flow \u306B\u5B58\u5728\u3057\u306A\u3044`
      });
    }
  }
  for (const view of views) {
    const indexes = rows.filter(
      (row) => row.claim === "view-index" && row.kind === "view" && row.viewId === `${view.id}:*`
    );
    const indexRow = indexes[0];
    if (indexes.length !== 1 || indexRow?.status !== "modeled") {
      findings.push({
        level: "error",
        code: "E-512",
        message: `${view.id}: expected one modeled view-index row.`
      });
    } else {
      const actualEntries = view.ir.nodes.filter((node) => node.kind === "start").map((node) => node.id);
      const actualExits = view.ir.nodes.filter((node) => node.kind === "end").map((node) => node.id);
      const entries = listValue(indexRow.reason, "entry");
      const exits = listValue(indexRow.reason, "exits");
      if (!entries || !exits || !sameMembers(actualEntries, entries) || !sameMembers(actualExits, exits)) {
        findings.push({
          level: "error",
          code: "E-512",
          message: `${view.id}: view-index \u306E reason \u306F entry=<id,...>; exits=<id,...> \u3092\u5B9F\u969B\u306E\u958B\u59CB\u30FB\u7D42\u4E86\u3068\u4E00\u81F4\u3055\u305B\u308B`
        });
      }
    }
    const warningCodes = [...new Set(
      view.diagnostics.filter((diagnostic) => diagnostic.level === "warning").map((diagnostic) => diagnostic.code)
    )];
    for (const code of warningCodes) {
      const dispositions = rows.filter(
        (row) => row.claim === code && row.kind === "diagnostic" && row.viewId === `${view.id}:${code}`
      );
      const subjects = view.diagnostics.filter((d) => d.level === "warning" && d.code === code && d.subject).map((d) => d.subject);
      if (options.consulting && subjects.length && (subjects.length > 1 || dispositions.some((row) => /(?:^|;)\s*targets=/u.test(row.reason)))) {
        const reported = dispositions.flatMap((row) => listValue(row.reason, "targets") ?? []);
        if (!sameMembers(subjects, reported)) findings.push({
          level: "error",
          code: "E-513",
          message: `${view.id}: review each ${code} occurrence and record targets=${subjects.join(",")}.`
        });
      }
      if (!dispositions.length) {
        findings.push({
          level: "error",
          code: "E-513",
          message: `${view.id}: \u5B9F\u969B\u306B\u767A\u751F\u3057\u305F ${code} \u306E\u51E6\u5206\u884C\u304C\u30EC\u30D3\u30E5\u30FC\u53F0\u5E33\u306B\u306A\u3044`
        });
      } else if (dispositions.some((row) => row.status === "unresolved" || row.status === "?")) {
        findings.push({
          level: "error",
          code: "E-513",
          message: `${view.id}: ${code} still has an unresolved disposition.`
        });
      }
    }
    for (const node of view.ir.nodes.filter((candidate) => candidate.provisional)) {
      const covered = rows.some(
        (row) => row.viewId === `${view.id}:${node.id}` && (row.status === "?" || !options.consulting && row.status === "unresolved")
      );
      if (!covered) {
        findings.push({
          level: "error",
          code: "E-514",
          message: `${view.id}:${node.id} \u306E ? \u3092\u30EC\u30D3\u30E5\u30FC\u53F0\u5E33\u304C\u8AAC\u660E\u3057\u3066\u3044\u306A\u3044`
        });
      }
    }
    for (const edge of view.ir.edges.filter((candidate) => candidate.provisional)) {
      const target = `${edge.from}->${edge.to}`;
      const covered = rows.some(
        (row) => row.viewId === `${view.id}:${target}` && (row.status === "?" || !options.consulting && row.status === "unresolved")
      );
      if (!covered) {
        findings.push({
          level: "error",
          code: "E-514",
          message: `${view.id}:${target} \u306E ->? \u3092\u30EC\u30D3\u30E5\u30FC\u53F0\u5E33\u304C\u8AAC\u660E\u3057\u3066\u3044\u306A\u3044`
        });
      }
    }
  }
  const children = /* @__PURE__ */ new Map();
  const referencedBy = /* @__PURE__ */ new Map();
  for (const owner of views) {
    const ids = owner.ir.nodes.filter((node) => node.kind === "task" && node.subtype === "sub").map((node) => node.id);
    children.set(owner.id, ids);
    for (const id of ids) {
      if (!byView.has(id)) {
        findings.push({ level: "error", code: "E-502", message: `${owner.id}:${id} \u306E task(sub) \u306B\u5BFE\u5FDC\u3059\u308B\u5B50 .flow \u304C\u306A\u3044` });
        continue;
      }
      const owners = referencedBy.get(id) ?? /* @__PURE__ */ new Set();
      owners.add(owner.id);
      referencedBy.set(id, owners);
    }
  }
  if (views.length > 1 && !options.parentId) {
    findings.push({ level: "error", code: "E-501", message: "\u8907\u6570\u30D3\u30E5\u30FC\u306E\u7D0D\u54C1\u306B\u306F --parent \u3067\u6982\u8981\u56F3\u3092\u6307\u5B9A\u3059\u308B" });
  }
  const parentId = options.parentId ?? (views.length === 1 ? views[0].id : void 0);
  if (parentId) {
    const parent = byView.get(parentId);
    if (!parent) {
      findings.push({ level: "error", code: "E-501", message: `\u89AA\u30D3\u30E5\u30FC ${parentId} \u304C\u5B58\u5728\u3057\u306A\u3044` });
    } else {
      const reachable = /* @__PURE__ */ new Set();
      const active = /* @__PURE__ */ new Set();
      const visit = (id) => {
        if (active.has(id)) {
          findings.push({ level: "error", code: "E-501", message: `${id}: task(sub) \u306E\u8A73\u7D30\u53C2\u7167\u304C\u5FAA\u74B0\u3057\u3066\u3044\u308B` });
          return;
        }
        if (reachable.has(id) || !byView.has(id)) return;
        reachable.add(id);
        active.add(id);
        for (const child of children.get(id) ?? []) visit(child);
        active.delete(id);
      };
      visit(parent.id);
      for (const row of rows.filter((row2) => row2.claim === "independent-trigger" && row2.kind === "view" && row2.status === "modeled")) {
        const ref = splitViewRef(row.viewId);
        if (ref?.target === "*") visit(ref.view);
      }
      for (const child of views.filter((view) => view.id !== parent.id)) {
        let plan;
        let boundary;
        if (options.consulting) {
          plan = rows.find(
            (row) => row.claim === "view-plan" && row.kind === "view" && row.viewId === `${child.id}:*`
          );
          boundary = plan && listValue(plan.reason, "boundary")?.[0];
          const level = plan && listValue(plan.reason, "level")?.[0];
          const state = plan && listValue(plan.reason, "state")?.[0];
          if (!plan || !boundary || !VIEW_BOUNDARIES.has(boundary) || !["1", "2"].includes(level ?? "") || !["asis", "tobe"].includes(state ?? "")) {
            findings.push({
              level: "error",
              code: "E-516",
              message: `${child.id}: consulting \u306E view-plan \u306F boundary=<outcome|handoff|subprocess|trigger|time|variant>; level=<1|2>; state=<asis|tobe> \u3092\u8981\u6C42\u3059\u308B`
            });
          }
        }
        const independent = rows.some(
          (row) => row.claim === "independent-trigger" && row.kind === "view" && row.viewId === `${child.id}:*` && row.status === "modeled"
        );
        const owners = referencedBy.get(child.id);
        if (independent && owners?.size) {
          findings.push({
            level: "error",
            code: "E-501",
            message: `${child.id}: task(sub) \u304B\u3089\u53C2\u7167\u3055\u308C\u308B\u5B50\u30D3\u30E5\u30FC\u3092 independent-trigger \u3068\u3057\u3066\u91CD\u8907\u5BA3\u8A00\u3067\u304D\u306A\u3044`
          });
        } else if (independent && options.consulting && !["trigger", "time"].includes(boundary ?? "")) {
          findings.push({
            level: "error",
            code: "E-516",
            message: `${child.id}: independent-trigger \u306E view-plan \u306F boundary=trigger \u307E\u305F\u306F time \u306B\u3059\u308B`
          });
        } else if (!owners?.size && !independent) {
          findings.push({
            level: "error",
            code: "E-501",
            message: `${child.id}: \u3069\u306E\u30D3\u30E5\u30FC\u306B\u3082\u540C\u3058 ID \u306E task(sub) \u304C\u306A\u304F\u3001independent-trigger \u884C\u3082\u306A\u3044`
          });
        } else if (!reachable.has(child.id)) {
          findings.push({ level: "error", code: "E-501", message: `${child.id}: \u6982\u8981\u56F3 ${parent.id} \u307E\u305F\u306F\u72EC\u7ACB\u30C8\u30EA\u30AC\u30FC\u304B\u3089\u5230\u9054\u3067\u304D\u306A\u3044\u5B50\u30D3\u30E5\u30FC` });
        }
      }
    }
  }
  for (const [ownerId, ids] of children) {
    const owner = byView.get(ownerId);
    for (const id of ids) {
      const child = byView.get(id);
      if (!child) continue;
      for (const [outer, inner] of [[owner, child], [child, owner]]) {
        const pools = new Set(outer.ir.pools.flatMap((p) => [p.id, p.label]));
        const lanes = new Set(outer.ir.lanes.flatMap((l) => [l.id, l.label]));
        for (const pool of inner.ir.pools) {
          if (pools.has(pool.id) || pools.has(pool.label)) continue;
          if (!lanes.has(pool.id) && !lanes.has(pool.label)) continue;
          findings.push({
            level: "warning",
            code: "W-503",
            message: `${pool.id} is a pool in ${inner.id} but a lane in ${outer.id}. Verify participant boundaries.`
          });
        }
      }
    }
  }
  if (options.consulting) {
    const futureViews = /* @__PURE__ */ new Set();
    const evidenceKinds = /* @__PURE__ */ new Set(["fact", "assume", "conflict", "proposal"]);
    for (const view of views) {
      const evidence = rows.filter((row) => evidenceKinds.has(row.kind) && row.viewId.startsWith(`${view.id}:`) && (row.status === "modeled" || row.status === "?"));
      const targets = new Set(evidence.map((row) => row.viewId.slice(view.id.length + 1)));
      const plans = rows.filter((row) => row.kind === "view" && row.claim === "view-plan" && row.viewId === `${view.id}:*`);
      const plan = plans[0];
      const state = plan && listValue(plan.reason, "state")?.join();
      if (plans.length > 1 || plan && (plan.status !== "modeled" || state !== "asis" && state !== "tobe")) {
        findings.push({ level: "error", code: "E-520", message: `${view.id}: use one modeled view-plan with state=asis or state=tobe.` });
      }
      if (state === "tobe") futureViews.add(view.id);
      if (state !== "tobe" && evidence.some((row) => row.kind === "proposal")) {
        findings.push({ level: "error", code: "E-520", message: `${view.id}: a modeled proposal requires a To-Be view with state=tobe.` });
      }
      if (view.diagnostics.some((d) => d.code === "W-220" || d.code === "W-221")) {
        findings.push({
          level: "error",
          code: "E-512",
          message: `${view.id}: declare the supported start and end explicitly before delivery.`
        });
      }
      for (const edge of view.ir.edges) {
        const id = `${edge.from}->${edge.to}`;
        if (edge.kind === "msg" && !targets.has(id)) {
          findings.push({ level: "error", code: "E-518", message: `${view.id}:${id}: missing evidence for the message exchange.` });
        }
      }
      if (evidence.length === 0) findings.push({ level: "error", code: "E-518", message: `${view.id}: \u696D\u52D9\u306E\u6839\u62E0\u884C\u304C\u306A\u3044\u3002\u30D3\u30E5\u30FC\u7BA1\u7406\u884C\u3060\u3051\u3067\u306F\u691C\u8A3C\u3067\u304D\u306A\u3044` });
      for (const node of view.ir.nodes) {
        const incoming = view.ir.edges.filter((edge) => edge.kind === "seq" && edge.to === node.id);
        if (node.kind === "end" && !targets.has(node.id) && (!incoming.length || !incoming.every((e) => targets.has(`${e.from}->${node.id}`)))) {
          findings.push({
            level: "error",
            code: "E-518",
            message: `${view.id}:${node.id}: cite the actual outcome at this end or on every incoming sequence.`
          });
        }
        if (node.kind === "and" && incoming.length > 1 && !targets.has(node.id)) {
          findings.push({
            level: "error",
            code: "E-518",
            message: `${view.id}:${node.id}: cite why all incoming paths must finish before continuing.`
          });
        }
        const branches = view.ir.edges.filter((edge) => edge.kind === "seq" && edge.from === node.id);
        if (branches.length < 2) continue;
        for (const edge of branches) {
          if (!targets.has(`${edge.from}->${edge.to}`)) {
            findings.push({ level: "error", code: "E-518", message: `${view.id}:${edge.from}->${edge.to}: \u5206\u5C90\u306E\u6839\u62E0\u884C\u304C\u306A\u3044` });
          }
        }
      }
      const reviews = rows.filter((row) => row.claim === "delivery-review" && row.kind === "view" && row.viewId === `${view.id}:*`);
      const review = reviews[0];
      if (reviews.length !== 1 || review?.status !== "modeled" || listValue(review.reason, "semantic")?.join() !== "pass" || listValue(review.reason, "visual")?.join() !== "pass" || listValue(review.reason, "svg-sha256")?.join() !== view.svgHash) {
        findings.push({ level: "error", code: "E-519", message: `${view.id}: \u73FE\u5728\u306E SVG \u306B\u5BFE\u3059\u308B\u610F\u5473\u30FB\u76EE\u8996\u30EC\u30D3\u30E5\u30FC\u304C\u672A\u5B8C\u4E86\u3002delivery-review \u306B semantic=pass; visual=pass; svg-sha256=<\u78BA\u8A8D\u3057\u305FSVG\u306ESHA256> \u3092\u8A18\u9332\u3059\u308B` });
      }
      if (!review || listValue(review.reason, "flow-sha256")?.join() !== view.flowHash) {
        findings.push({
          level: "error",
          code: "E-521",
          message: `${view.id}: review the current .flow and its conditions. Record flow-sha256 from --emit-normalized in delivery-review.`
        });
      }
    }
    const reviewHeaders = ["child", "invariant", "parent claim", "child evidence", "verdict", "action"];
    const lines = markdown.split(/\r?\n/u);
    const reviewed = /* @__PURE__ */ new Map();
    const tokens = (value) => value.split(/[\s;,]+/u).map((token) => token.replace(/^`|`$/gu, ""));
    const cites = (value, view) => {
      let found = false;
      for (const token of tokens(value)) {
        const ref = splitViewRef(token);
        if (!ref || !byView.has(ref.view)) continue;
        const cited = byView.get(ref.view);
        if (ref.target !== "*" && !cited.ir.nodes.some((n) => n.id === ref.target) && !cited.ir.edges.some((e) => `${e.from}->${e.to}` === ref.target)) return false;
        if (cited === view) found = true;
      }
      return found;
    };
    for (let i = 0; i + 1 < lines.length; i++) {
      if (cells(lines[i]).map((cell) => cell.toLowerCase()).join("|") !== reviewHeaders.join("|") || !separator(lines[i + 1], 6)) continue;
      i += 2;
      for (; i < lines.length && lines[i].includes("|"); i++) {
        const parts = cells(lines[i]);
        const [childId, invariant, parentClaim, childEvidence, verdict] = parts;
        const child = byView.get(childId ?? "");
        const owners = views.filter((view) => (children.get(view.id) ?? []).includes(childId ?? "") && cites(parentClaim ?? "", view));
        const hasSource = tokens(childEvidence ?? "").some((token) => /^[a-z][a-z0-9-]*:.+/u.test(token) && !byView.has(token.split(":")[0]) && !/^(generated|compiler|analysis|review):/u.test(token));
        if (parts.length !== 6 || parts.some((cell) => !cell) || !child || owners.length !== 1 || !SEMANTIC_INVARIANTS.includes(invariant ?? "") || !cites(childEvidence ?? "", child) || !hasSource || verdict !== "supported") {
          findings.push({ level: "error", code: "E-518", message: `\u610F\u5473\u30EC\u30D3\u30E5\u30FC ${i + 1} \u884C\u76EE\u304C\u672A\u5B8C\u4E86\u307E\u305F\u306F\u53C2\u7167\u4E0D\u6B63\u3002\u89AA\u30FB\u5B50\u306E view:id\u3001\u539F\u8CC7\u6599\u306E\u51FA\u5178\u3001supported \u5224\u5B9A\u3068 action \u304C\u5FC5\u8981` });
          continue;
        }
        const key2 = `${owners[0].id}\0${childId}\0${invariant}`;
        reviewed.set(key2, (reviewed.get(key2) ?? 0) + 1);
      }
      i--;
    }
    for (const [owner, ids] of children) for (const child of ids) {
      if (!byView.has(child)) continue;
      if (!futureViews.has(owner) && futureViews.has(child)) findings.push({
        level: "error",
        code: "E-520",
        message: `${owner} calls a To-Be detail (${child}). Confirm the intended state of both views.`
      });
      for (const invariant of SEMANTIC_INVARIANTS) {
        if (reviewed.get(`${owner}\0${child}\0${invariant}`) !== 1) findings.push({
          level: "error",
          code: "E-518",
          message: `${owner} \u2192 ${child}: ${invariant} \u306E supported \u30EC\u30D3\u30E5\u30FC\u304C1\u884C\u5FC5\u8981`
        });
      }
    }
  }
  const labelIds = /* @__PURE__ */ new Map();
  for (const view of views) {
    for (const lane of view.ir.lanes) {
      const ids = labelIds.get(lane.label) ?? /* @__PURE__ */ new Set();
      ids.add(lane.id);
      labelIds.set(lane.label, ids);
    }
  }
  for (const [label, ids] of labelIds) {
    if (ids.size < 2) continue;
    findings.push({
      level: "info",
      code: "N-505",
      message: `\u540C\u3058\u30EC\u30FC\u30F3\u8868\u793A\u540D\u300C${label}\u300D\u306B\u8907\u6570 ID \u304C\u3042\u308B: ${[...ids].sort().join(", ")}`
    });
  }
  return { findings, flowIds: views.map((view) => view.id), rows };
}

// src/cli.ts
var CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/gu;
function print(stream, value) {
  const visible = stream.isTTY ? value.replace(CONTROL_CHARACTER, (character) => `\\x${character.codePointAt(0).toString(16).padStart(2, "0")}`) : value;
  (stream === process.stderr ? console.error : console.log)(visible);
}
if (process.stderr.isTTY) {
  process.on("uncaughtException", (error) => {
    print(process.stderr, error instanceof Error ? error.stack ?? error.message : String(error));
    process.exit(1);
  });
}
var args = process.argv.slice(2);
if (args.includes("--version")) {
  print(process.stdout, "0.3.0");
  process.exit(0);
}
var jis = args.includes("-jis");
var bpmn = args.includes("-bpmn");
if (jis && bpmn) {
  print(process.stderr, "Choose one diagram style: -bpmn or -jis.");
  process.exit(2);
}
var style = jis ? "jis" : "bpmn";
if (args[0] === "eval") {
  const valueAfter = (flag) => {
    const index = args.indexOf(flag);
    return index >= 0 ? args[index + 1] : void 0;
  };
  const directory = valueAfter("--dir");
  const reportPath = valueAfter("--report");
  const parentId = valueAfter("--parent");
  const consulting = args.includes("--consulting");
  if (!directory || !reportPath) {
    print(process.stderr, "usage: process-model-generator eval [-bpmn|-jis] --dir <dir> --report <review.md> [--parent <flow-id>] [--consulting]");
    process.exit(2);
  }
  const result = evaluateDelivery({
    directory,
    reportPath,
    parentId,
    consulting,
    style,
    version: "0.3.0"
  });
  for (const finding of result.findings) {
    const tag = finding.level === "error" ? "ERROR" : finding.level === "warning" ? "WARN " : "info ";
    print(process.stderr, `${tag} ${finding.code} ${finding.message}`);
  }
  const errors = result.findings.filter((finding) => finding.level === "error").length;
  const warnings = result.findings.filter((finding) => finding.level === "warning").length;
  print(process.stderr, `evaluated ${result.flowIds.length} views: ${errors} errors, ${warnings} warnings`);
  process.exit(errors > 0 ? 1 : 0);
}
var outIdx = args.indexOf("-o");
var input = args.find((a, i) => !a.startsWith("-") && !(outIdx >= 0 && i === outIdx + 1));
var output = outIdx >= 0 ? args[outIdx + 1] : void 0;
var excel = output?.toLowerCase().endsWith(".xlsx");
var strict = args.includes("--strict");
var emitNormalized = args.includes("--emit-normalized");
var verticalDefault = args.includes("--vertical");
if (!input || outIdx >= 0 && (!output || output.startsWith("-"))) {
  print(process.stderr, "usage: process-model-generator [-bpmn|-jis] <input.flow|input.bpmn> [-o out.svg|out.xlsx] [--strict] [--vertical] [--emit-normalized] | process-model-generator eval [-bpmn|-jis] --dir <dir> --report <review.md> [--parent <flow-id>] [--consulting] | --version");
  process.exit(2);
}
try {
  if (input.endsWith(".bpmn")) {
    if (jis) {
      print(process.stderr, "JIS style needs a .flow input. Use -bpmn for complete BPMN XML.");
      process.exit(2);
    }
    const directory = mkdtempSync(tmpdir() + "/bpmn-detail-");
    try {
      execFileSync("python3", [fileURLToPath(new URL("./bpmn-detail.py", import.meta.url)), input, directory, input]);
      const result2 = detailSheet(directory, verticalDefault ? "vertical" : "horizontal", "0.3.0");
      if (output) {
        const content = excel ? renderXlsx(result2.sections, result2.width, result2.height) : result2.svg;
        mkdirSync(dirname(output), { recursive: true });
        writeFileSync(output, content);
      } else print(process.stdout, result2.svg);
      if (emitNormalized) print(process.stderr, readFileSync3(directory + "/detail.json", "utf8"));
      print(process.stderr, `wrote complete detailed sheet (${result2.width}x${result2.height})`);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
    process.exit(0);
  }
  const source = readFileSync3(input, "utf8");
  const result = compile(source, {
    strict,
    style,
    orientation: verticalDefault ? "vertical" : void 0,
    version: "0.3.0"
  });
  for (const d of result.diagnostics) {
    const tag = d.level === "error" ? "ERROR" : d.level === "warning" ? "WARN " : "info ";
    print(process.stderr, `${tag} ${d.code} ${d.message}${d.line !== void 0 ? ` (line ${d.line})` : ""}`);
  }
  if (emitNormalized) {
    print(process.stdout, `flow-sha256=${reviewHash(source)}; svg-sha256=${reviewHash(result.svg)}`);
    const n = result.normalized;
    print(process.stdout, "--- \u6B63\u898F\u5316\u5F8C IR ---");
    for (const node of n.nodes) {
      print(
        process.stdout,
        `${node.kind}	${node.id}	[${node.label}]	lane=${node.lane}${node.onSpine ? "	spine" : ""}${node.synthetic ? "	synthetic" : ""}${node.provisional ? "	?" : ""}`
      );
    }
    for (const e of n.edges) {
      print(
        process.stdout,
        `edge	${e.kind}	${e.from} -> ${e.to}${e.label ? `: ${e.label}` : ""}${e.onSpine ? "	spine" : ""}${e.isReturn ? "	return" : ""}${e.synthetic ? "	synthetic" : ""}${e.provisional ? "	?" : ""}${e.isDefault ? "	default" : ""}` + (e.condition === void 0 ? "" : `	condition=${JSON.stringify(e.condition)}`)
      );
    }
  }
  if (output) {
    const g = result.geometry;
    const content = excel ? renderXlsx([{ geometry: g, y: 0 }], g.width, g.height) : result.svg;
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, content);
    print(process.stderr, `wrote ${output} (${result.geometry.width}x${result.geometry.height})`);
  } else {
    print(process.stdout, result.svg);
  }
  const hasError = result.diagnostics.some((d) => d.level === "error");
  process.exit(hasError ? 1 : 0);
} catch (err) {
  if (err instanceof CompileError) {
    print(process.stderr, err.message);
    process.exit(1);
  }
  throw err;
}
