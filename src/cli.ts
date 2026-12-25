#!/usr/bin/env node
// Process Model Generator CLI。
//   process-model-generator input.flow -o out.svg [--strict] [--vertical] [--emit-normalized]
// --vertical は未宣言ファイル向けの既定値。向きの正式な情報源である
// DSL の orientation 宣言があれば、そちらが優先される。

import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { compile, CompileError } from './compile.ts';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { detailSheet } from './detail-sheet.ts';
import { renderXlsx } from './xlsx.ts';
import { evaluateDelivery, reviewHash } from './eval.ts';

declare const __PROCESS_MODEL_GENERATOR_VERSION__: string;

const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/gu;

function print(stream: NodeJS.WriteStream, value: string): void {
  const visible = stream.isTTY
    ? value.replace(CONTROL_CHARACTER, (character) => `\\x${character.codePointAt(0)!.toString(16).padStart(2, '0')}`)
    : value;
  (stream === process.stderr ? console.error : console.log)(visible);
}

if (process.stderr.isTTY) {
  process.on('uncaughtException', (error) => {
    print(process.stderr, error instanceof Error ? error.stack ?? error.message : String(error));
    process.exit(1);
  });
}

const args = process.argv.slice(2);
if (args.includes('--version')) {
  print(process.stdout, __PROCESS_MODEL_GENERATOR_VERSION__);
  process.exit(0);
}
const jis = args.includes('-jis');
const bpmn = args.includes('-bpmn');
if (jis && bpmn) {
  print(process.stderr, 'Choose one diagram style: -bpmn or -jis.');
  process.exit(2);
}
const style = jis ? 'jis' : 'bpmn';
if (args[0] === 'eval') {
  const valueAfter = (flag: string): string | undefined => {
    const index = args.indexOf(flag);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const directory = valueAfter('--dir');
  const reportPath = valueAfter('--report');
  const parentId = valueAfter('--parent');
  const consulting = args.includes('--consulting');
  if (!directory || !reportPath) {
    print(process.stderr, 'usage: process-model-generator eval [-bpmn|-jis] --dir <dir> --report <review.md> [--parent <flow-id>] [--consulting]');
    process.exit(2);
  }
  const result = evaluateDelivery({
    directory,
    reportPath,
    parentId,
    consulting,
    style,
    version: __PROCESS_MODEL_GENERATOR_VERSION__,
  });
  for (const finding of result.findings) {
    const tag = finding.level === 'error' ? 'ERROR' : finding.level === 'warning' ? 'WARN ' : 'info ';
    print(process.stderr, `${tag} ${finding.code} ${finding.message}`);
  }
  const errors = result.findings.filter((finding) => finding.level === 'error').length;
  const warnings = result.findings.filter((finding) => finding.level === 'warning').length;
  print(process.stderr, `evaluated ${result.flowIds.length} views: ${errors} errors, ${warnings} warnings`);
  process.exit(errors > 0 ? 1 : 0);
}
const outIdx = args.indexOf('-o');
const input = args.find((a, i) => !a.startsWith('-') && !(outIdx >= 0 && i === outIdx + 1));
const output = outIdx >= 0 ? args[outIdx + 1] : undefined;
const excel = output?.toLowerCase().endsWith('.xlsx');
const strict = args.includes('--strict');
const emitNormalized = args.includes('--emit-normalized');
const verticalDefault = args.includes('--vertical');

if (!input || (outIdx >= 0 && (!output || output.startsWith('-')))) {
  print(process.stderr, 'usage: process-model-generator [-bpmn|-jis] <input.flow|input.bpmn> [-o out.svg|out.xlsx] [--strict] [--vertical] [--emit-normalized] | process-model-generator eval [-bpmn|-jis] --dir <dir> --report <review.md> [--parent <flow-id>] [--consulting] | --version');
  process.exit(2);
}

try {
  if (input.endsWith('.bpmn')) {
    if (jis) {
      print(process.stderr, 'JIS style needs a .flow input. Use -bpmn for complete BPMN XML.');
      process.exit(2);
    }
    const directory=mkdtempSync(tmpdir()+'/bpmn-detail-');
    try {
      execFileSync('python3',[fileURLToPath(new URL('./bpmn-detail.py',import.meta.url)),input,directory,input]);
      const result=detailSheet(directory,verticalDefault ? 'vertical' : 'horizontal',__PROCESS_MODEL_GENERATOR_VERSION__);
      if (output) {
        const content = excel ? renderXlsx(result.sections, result.width, result.height) : result.svg;
        mkdirSync(dirname(output), { recursive: true });
        writeFileSync(output, content);
      }
      else print(process.stdout,result.svg);
      if (emitNormalized) print(process.stderr,readFileSync(directory+'/detail.json','utf8'));
      print(process.stderr,`wrote complete detailed sheet (${result.width}x${result.height})`);
    } finally { rmSync(directory,{recursive:true,force:true}); }
    process.exit(0);
  }
  const source = readFileSync(input, 'utf8');
  const result = compile(source, {
    strict,
    style,
    orientation: verticalDefault ? 'vertical' : undefined,
    version: __PROCESS_MODEL_GENERATOR_VERSION__,
  });

  for (const d of result.diagnostics) {
    const tag = d.level === 'error' ? 'ERROR' : d.level === 'warning' ? 'WARN ' : 'info ';
    print(process.stderr, `${tag} ${d.code} ${d.message}${d.line !== undefined ? ` (line ${d.line})` : ''}`);
  }

  if (emitNormalized) {
    print(process.stdout, `flow-sha256=${reviewHash(source)}; svg-sha256=${reviewHash(result.svg)}`);
    const n = result.normalized;
    print(process.stdout, '--- 正規化後 IR ---');
    for (const node of n.nodes) {
      print(process.stdout,
        `${node.kind}\t${node.id}\t[${node.label}]\tlane=${node.lane}` +
          `${node.onSpine ? '\tspine' : ''}${node.synthetic ? '\tsynthetic' : ''}${node.provisional ? '\t?' : ''}`,
      );
    }
    for (const e of n.edges) {
      print(process.stdout,
        `edge\t${e.kind}\t${e.from} -> ${e.to}${e.label ? `: ${e.label}` : ''}` +
          `${e.onSpine ? '\tspine' : ''}${e.isReturn ? '\treturn' : ''}${e.synthetic ? '\tsynthetic' : ''}` +
          `${e.provisional ? '\t?' : ''}${e.isDefault ? '\tdefault' : ''}` +
          (e.condition === undefined ? '' : `\tcondition=${JSON.stringify(e.condition)}`),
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

  const hasError = result.diagnostics.some((d) => d.level === 'error');
  process.exit(hasError ? 1 : 0);
} catch (err) {
  if (err instanceof CompileError) {
    print(process.stderr, err.message);
    process.exit(1);
  }
  throw err;
}
