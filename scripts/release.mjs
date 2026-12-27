#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createZip, readZipEntries } from "../src/zip.mjs";
export { createZip, readZipEntries };

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VERSION_FILE = join(ROOT, 'VERSION');
const PACKAGE_FILE = join(ROOT, 'package.json');
const LOCK_FILE = join(ROOT, 'package-lock.json');
const PLUGIN_FILE = join(ROOT, '.codex-plugin', 'plugin.json');
const SKILL_ROOT = 'skills/process-model-generator';
const DEFAULT_OUTPUT_DIR = join(ROOT, 'dist');
const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

const SKILL_FILES = [
  'SKILL.md',
  'agents/openai.yaml',
  'references/dsl-advanced.md',
  'references/audit-patterns.md',
  'references/engine-maintenance.md',
  'references/translation-sources.md',
  'references/consulting-workflow.md',
  'scripts/bpmn2flow.py',
  'scripts/bpmn-detail.py',
  'scripts/process-model-generator.mjs',
];

const INTERVIEW_ROOT = 'skills/business-process-interview';
const INTERVIEW_FILES = [
  'SKILL.md',
  'agents/openai.yaml',
  'references/purpose-and-questions.md',
  'references/relationships.md',
];

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function atomicWrite(path, contents) {
  const temporary = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`);
  writeFileSync(temporary, contents);
  renameSync(temporary, path);
}

function writeJson(path, value) {
  atomicWrite(path, `${JSON.stringify(value, null, 2)}\n`);
}

export function parseVersion(value) {
  const match = VERSION_RE.exec(value);
  if (!match) {
    throw new Error(`version must match X.Y.Z or X.Y.Z-prerelease, got ${JSON.stringify(value)}`);
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? '',
  };
}

function compareIdentifiers(left, right) {
  const leftNumber = /^\d+$/.test(left) ? Number(left) : undefined;
  const rightNumber = /^\d+$/.test(right) ? Number(right) : undefined;
  if (leftNumber !== undefined && rightNumber !== undefined) return leftNumber - rightNumber;
  if (leftNumber !== undefined) return -1;
  if (rightNumber !== undefined) return 1;
  return left.localeCompare(right);
}

export function compareVersions(leftValue, rightValue) {
  const left = parseVersion(leftValue);
  const right = parseVersion(rightValue);
  for (const key of ['major', 'minor', 'patch']) {
    const difference = left[key] - right[key];
    if (difference !== 0) return difference;
  }
  if (!left.prerelease && !right.prerelease) return 0;
  if (!left.prerelease) return 1;
  if (!right.prerelease) return -1;
  const leftParts = left.prerelease.split('.');
  const rightParts = right.prerelease.split('.');
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index += 1) {
    if (leftParts[index] === undefined) return -1;
    if (rightParts[index] === undefined) return 1;
    const difference = compareIdentifiers(leftParts[index], rightParts[index]);
    if (difference !== 0) return difference;
  }
  return 0;
}

export function nextVersion(currentValue, target) {
  const current = parseVersion(currentValue);
  if (['major', 'minor', 'patch'].includes(target)) {
    if (current.prerelease) {
      throw new Error('automatic bumps from a prerelease are ambiguous; provide the exact target version');
    }
    if (target === 'major') return `${current.major + 1}.0.0`;
    if (target === 'minor') return `${current.major}.${current.minor + 1}.0`;
    return `${current.major}.${current.minor}.${current.patch + 1}`;
  }
  parseVersion(target);
  if (compareVersions(target, currentValue) <= 0) {
    throw new Error(`target version must be newer than ${currentValue}, got ${target}`);
  }
  return target;
}

export function readCanonicalVersion() {
  const version = readFileSync(VERSION_FILE, 'utf8').trim();
  parseVersion(version);
  return version;
}

export function checkVersionSync(expectedValue) {
  const version = readCanonicalVersion();
  const expected = expectedValue?.replace(/^v/, '');
  const packageJson = readJson(PACKAGE_FILE);
  const packageLock = readJson(LOCK_FILE);
  const plugin = readJson(PLUGIN_FILE);
  const versions = new Map([
    ['VERSION', version],
    ['package.json', packageJson.version],
    ['package-lock.json', packageLock.version],
    ['package-lock.json root package', packageLock.packages?.['']?.version],
    ['.codex-plugin/plugin.json', plugin.version],
  ]);
  if (expected) versions.set('expected release version', expected);

  const mismatches = [...versions].filter(([, candidate]) => candidate !== version);
  if (mismatches.length > 0) {
    const details = mismatches.map(([label, candidate]) => `${label}=${JSON.stringify(candidate)}`).join(', ');
    throw new Error(`version mismatch: canonical VERSION=${version}; ${details}`);
  }
  return version;
}

export function synchronizeVersion(version) {
  parseVersion(version);
  const packageJson = readJson(PACKAGE_FILE);
  const packageLock = readJson(LOCK_FILE);
  const plugin = readJson(PLUGIN_FILE);
  packageJson.version = version;
  packageLock.version = version;
  if (!packageLock.packages?.['']) throw new Error('package-lock.json is missing its root package');
  packageLock.packages[''].version = version;
  plugin.version = version;
  atomicWrite(VERSION_FILE, `${version}\n`);
  writeJson(PACKAGE_FILE, packageJson);
  writeJson(LOCK_FILE, packageLock);
  writeJson(PLUGIN_FILE, plugin);
  checkVersionSync(version);
}

function sourceEntry(sourcePath, archivePath) {
  const absolute = join(ROOT, sourcePath);
  const mode = statSync(absolute).mode & 0o111 ? 0o755 : 0o644;
  return { path: archivePath, data: readFileSync(absolute), mode };
}

export function releaseArchives() {
  const version = checkVersionSync();
  const skillEntries = [
    sourceEntry('VERSION', 'VERSION'),
    sourceEntry('LICENSE', 'LICENSE'),
    ...SKILL_FILES.map((path) => sourceEntry(`${SKILL_ROOT}/${path}`, path)),
  ];
  const pluginEntries = [
    sourceEntry('.codex-plugin/plugin.json', '.codex-plugin/plugin.json'),
    sourceEntry('LICENSE', 'LICENSE'),
    ...SKILL_FILES.map((path) => sourceEntry(`${SKILL_ROOT}/${path}`, `${SKILL_ROOT}/${path}`)),
    ...INTERVIEW_FILES.map((path) => sourceEntry(`${INTERVIEW_ROOT}/${path}`, `${INTERVIEW_ROOT}/${path}`)),
  ];
  const interviewZip = createZip([
    sourceEntry('VERSION', 'VERSION'),
    sourceEntry('LICENSE', 'LICENSE'),
    ...INTERVIEW_FILES.map((path) => sourceEntry(`${INTERVIEW_ROOT}/${path}`, path)),
  ]);
  const skillZip = createZip(skillEntries);
  const pluginZip = createZip(pluginEntries);
  const skillName = `process-model-generator-skill-${version}.zip`;
  const pluginName = `process-model-generator-plugin-${version}.zip`;

  const skillContents = readZipEntries(skillZip);
  const pluginContents = readZipEntries(pluginZip);
  if (!skillContents.has('SKILL.md')) throw new Error('standalone skill archive is missing SKILL.md at its root');
  if (!pluginContents.has('.codex-plugin/plugin.json')) throw new Error('plugin archive is missing plugin.json');
  if (!pluginContents.has('skills/process-model-generator/SKILL.md')) throw new Error('plugin archive is missing its bundled skill');
  if (!pluginContents.has(`${INTERVIEW_ROOT}/SKILL.md`)) throw new Error('plugin archive is missing its interview skill');
  const packagedPlugin = JSON.parse(pluginContents.get('.codex-plugin/plugin.json').toString('utf8'));
  if (packagedPlugin.version !== version) throw new Error('packaged plugin version does not match VERSION');

  return new Map([
    [skillName, skillZip],
    [pluginName, pluginZip],
    [`business-process-interview-skill-${version}.zip`, interviewZip],
  ]);
}

export function createReleaseArtifacts(outputDirectory = DEFAULT_OUTPUT_DIR) {
  const archives = releaseArchives();
  mkdirSync(outputDirectory, { recursive: true });
  const checksumLines = [];
  for (const [name, data] of archives) {
    writeFileSync(join(outputDirectory, name), data);
    const hash = createHash('sha256').update(data).digest('hex');
    checksumLines.push(`${hash}  ${name}`);
  }
  checksumLines.sort();
  writeFileSync(join(outputDirectory, 'SHA256SUMS'), `${checksumLines.join('\n')}\n`);
  return { outputDirectory, files: [...archives.keys(), 'SHA256SUMS'] };
}

function run(command, args) {
  execFileSync(command, args, { cwd: ROOT, stdio: 'inherit' });
}

function outputDirectoryFrom(args) {
  const index = args.indexOf('--output-dir');
  if (index < 0) return DEFAULT_OUTPUT_DIR;
  const value = args[index + 1];
  if (!value) throw new Error('--output-dir requires a path');
  return resolve(ROOT, value);
}

function printArtifacts(result) {
  for (const file of result.files) console.log(join(result.outputDirectory, file));
}

function main() {
  const [command = 'package', ...args] = process.argv.slice(2);
  if (command === 'show') {
    console.log(readCanonicalVersion());
    return;
  }
  if (command === 'check') {
    console.log(`version ${checkVersionSync(args[0])} is synchronized`);
    return;
  }
  if (command === 'package') {
    run(process.execPath, [join(ROOT, 'scripts', 'build.mjs')]);
    checkVersionSync();
    printArtifacts(createReleaseArtifacts(outputDirectoryFrom(args)));
    return;
  }
  if (command === 'prepare') {
    const target = args[0];
    if (!target) throw new Error('usage: node scripts/release.mjs prepare <patch|minor|major|X.Y.Z>');
    const current = readCanonicalVersion();
    const version = nextVersion(current, target);
    synchronizeVersion(version);
    console.log(`version ${current} -> ${version}`);
    run(process.execPath, [join(ROOT, 'scripts', 'build.mjs')]);
    run(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['test']);
    printArtifacts(createReleaseArtifacts(DEFAULT_OUTPUT_DIR));
    console.log(`release candidate v${version} is ready for review; commit and tag it only after approval`);
    return;
  }
  throw new Error(`unknown release command: ${command}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
