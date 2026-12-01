#!/usr/bin/env node
// usage: node repro.mjs <repo> <ref> <out-dir>
// Re-runs the #356 QA cycle 2 completion checks (V06, V07) on a fresh clone of <repo> at <ref>
// and writes one PASS/FAIL line per check to <out-dir>/summary.txt and the raw output to <out-dir>/raw.txt.
// Isolation: clone, HOME, TMPDIR and a fake gh (logs and fails) all live under $SANDBOX (default: os.tmpdir()).
// Every command runs in its own process group (setsid) and the whole group is killed after the timeout.
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [repoArg, ref, outArg] = process.argv.slice(2);
if (!repoArg || !ref || !outArg) {
  console.error('사용법: node repro.mjs <repo> <ref> <out-dir>');
  process.exit(2);
}
const out = path.resolve(outArg);
mkdirSync(out, { recursive: true });
const S = mkdtempSync(path.join(process.env.SANDBOX ?? os.tmpdir(), 'repro-356-qa2-'));
const R = path.join(S, 'repo');
execFileSync('git', ['clone', '-q', '--no-hardlinks', path.resolve(repoArg), R]);
execFileSync('git', ['-C', R, 'checkout', '-q', '--detach', ref]);
const sha = execFileSync('git', ['-C', R, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const HOME = path.join(S, 'home');
const BIN = path.join(S, 'bin');
const OUTSIDE = path.join(S, 'outside');
for (const d of [HOME, BIN, OUTSIDE]) mkdirSync(d);
const SPAWN_LOG = path.join(S, 'spawn.log');
const SPAWN_HOOK = path.join(S, 'spawn-log.mjs');
writeFileSync(SPAWN_HOOK, `import cp from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
  const original = cp[name];
  cp[name] = function (...args) {
    appendFileSync(process.env.SPAWN_LOG, \`\${name} \${args[0]}\\n\`);
    return original.apply(this, args);
  };
}
syncBuiltinESMExports();
`);
const FAKE_LOG = path.join(S, 'fake.log');
writeFileSync(FAKE_LOG, '');
writeFileSync(path.join(BIN, 'gh'), `#!/bin/sh\necho "gh $*" >>"${FAKE_LOG}"\necho "fake gh: offline" >&2\nexit 1\n`);
chmodSync(path.join(BIN, 'gh'), 0o755);

const raw = [];
const summary = [];
let pass = 0;
let fail = 0;
const verdict = (label, ok, why = '') => {
  if (ok) pass += 1; else fail += 1;
  summary.push(ok ? `PASS  ${label}` : `FAIL  ${label}  (${why})`);
};

const tracked = () => execFileSync('git', ['-C', R, 'ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
const mtimes = () => new Map(tracked().map((f) => [f, existsSync(path.join(R, f)) ? statSync(path.join(R, f)).mtimeMs : -1]));
const touched = (before) => [...mtimes()].filter(([f, m]) => before.get(f) !== m).map(([f]) => f);
const gitStatus = () => execFileSync('git', ['-C', R, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' }).trim();
const groupSize = (pgid) => {
  try {
    return execFileSync('ps', ['-o', 'pid=', '-g', String(pgid)], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).length;
  } catch {
    return 0;
  }
};

/** Runs node <script> args in its own process group. Returns exit, stdout, stderr, children, tmp leftovers, touched files. */
async function run(label, script, args, { cwd = R, timeout = 20_000 } = {}) {
  const tmp = mkdtempSync(path.join(S, 'tmp-'));
  const before = mtimes();
  const statusBefore = gitStatus();
  writeFileSync(SPAWN_LOG, '');
  const child = spawn(process.execPath, ['--import', `file://${SPAWN_HOOK}`, script, ...args], {
    cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, HOME, TMPDIR: tmp, PATH: `${BIN}${path.delimiter}${process.env.PATH}`, NO_COLOR: '1', SPAWN_LOG },
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  let maxGroup = 0;
  const poll = setInterval(() => { maxGroup = Math.max(maxGroup, groupSize(child.pid)); }, 50);
  const exit = await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try { process.kill(-child.pid, 'SIGKILL'); } catch {}
      resolve('timeout');
    }, timeout);
    child.on('exit', (code, signal) => { clearTimeout(timer); resolve(code ?? signal); });
  });
  clearInterval(poll);
  try { process.kill(-child.pid, 'SIGKILL'); } catch {}
  await new Promise((r) => setTimeout(r, 200));
  const leftovers = readdirSync(tmp);
  const spawned = readFileSync(SPAWN_LOG, 'utf8').split('\n').filter(Boolean).length;
  const result = {
    exit, stdout, stderr, children: Math.max(spawned, maxGroup - 1), leftovers,
    touched: touched(before), statusChanged: gitStatus() !== statusBefore,
  };
  const where = cwd === R ? '' : `(cwd ${path.relative(S, cwd)}) `;
  raw.push([
    `$ ${where}node ${path.relative(R, script) || script} ${args.join(' ')}`,
    ...stdout.split('\n').filter(Boolean).slice(0, 12).map((l) => `  out| ${l}`),
    ...stderr.split('\n').filter(Boolean).slice(0, 12).map((l) => `  err| ${l}`),
    `  exit=${exit} children=${result.children} tmp-leftovers=${leftovers.length} touched=${result.touched.length}${result.statusChanged ? ' git-status-changed' : ''}`,
    '',
  ].join('\n'));
  return result;
}

const stackLike = (text) => /^\s+at |node:internal|node:fs:\d|^Error: |Node\.js v\d/m.test(text);
const oneLine = (text) => text.trim().split('\n').length === 1;

/* ------------------------------------------------------------------ V07 scripts/ */
const V07 = ['platform-table', 'verify-distribution', 'build-shared-modules', 'build-phase-capability-bundle', 'benchmark-worktree', 'probe-worktrunk'];
for (const name of V07) {
  const script = path.join(R, 'scripts', `${name}.mjs`);
  for (const flag of ['--help', '-h']) {
    const r = await run(`${name} ${flag}`, script, [flag]);
    const why = [];
    if (r.exit !== 0) why.push(`exit=${r.exit}`);
    if (!/^사용법:/m.test(r.stdout)) why.push('stdout 에 사용법: 없음');
    if (r.stderr) why.push('stderr 있음');
    if (r.children) why.push(`자식 ${r.children}`);
    if (r.touched.length || r.statusChanged) why.push(`파일 씀 ${r.touched.length}`);
    if (r.leftovers.length) why.push(`TMPDIR 잔여 ${r.leftovers.length}`);
    verdict(`V07① ${name} ${flag} → stdout 사용법·exit 0·무작업`, !why.length, why.join(', '));
  }
  const bogus = await run(`${name} bogus`, script, ['--bogus-opt']);
  const why = [];
  if (bogus.exit !== 2) why.push(`exit=${bogus.exit}`);
  if (!/^✗ .*--bogus-opt/m.test(bogus.stderr)) why.push('원인 한 줄 없음');
  if (!/^사용법:/m.test(bogus.stderr)) why.push('stderr 에 사용법: 없음');
  if (bogus.children) why.push(`자식 ${bogus.children}`);
  if (bogus.touched.length || bogus.statusChanged) why.push(`파일 씀 ${bogus.touched.length}`);
  if (bogus.leftovers.length) why.push(`TMPDIR 잔여 ${bogus.leftovers.length}`);
  verdict(`V07② ${name} --bogus-opt → stderr 사용법·exit 2·무작업`, !why.length, why.join(', '));
}
{
  const r = await run('platform-table outside', path.join(R, 'scripts', 'platform-table.mjs'), ['--check'], { cwd: OUTSIDE });
  const ok = r.exit !== 0 && r.exit !== 'timeout' && oneLine(r.stderr) && r.stderr.startsWith('✗ ') && !stackLike(r.stderr);
  verdict('V07③ 저장소 밖 cwd 의 platform-table --check → 스택 없는 한 줄 오류', ok, `exit=${r.exit}, stderr ${r.stderr.trim().split('\n').length}줄: ${r.stderr.split('\n')[0]}`);
  const p = await run('probe-worktrunk nonexistent', path.join(R, 'scripts', 'probe-worktrunk.mjs'), ['--wt', '/nonexistent/wt']);
  const ok2 = p.exit !== 0 && p.exit !== 'timeout' && oneLine(p.stderr) && p.stderr.startsWith('✗ ') && !stackLike(p.stderr) && !p.leftovers.length;
  verdict('V07③ probe-worktrunk --wt /nonexistent/wt → 스택 없는 한 줄 오류', ok2, `exit=${p.exit}, stderr ${p.stderr.trim().split('\n').length}줄: ${p.stderr.split('\n')[0]}`);
}
{
  const r = await run('platform-table --check', path.join(R, 'scripts', 'platform-table.mjs'), ['--check']);
  verdict('V07④ platform-table --check 정상 실행', r.exit === 0, `exit=${r.exit}`);
  const b = await run('build-shared-modules --check', path.join(R, 'scripts', 'build-shared-modules.mjs'), ['--check']);
  verdict('V07④ build-shared-modules --check 정상 실행', b.exit === 0, `exit=${b.exit}`);
  const c = await run('build-phase-capability-bundle --check', path.join(R, 'scripts', 'build-phase-capability-bundle.mjs'), ['--check']);
  verdict('V07④ build-phase-capability-bundle --check 정상 실행', c.exit === 0, `exit=${c.exit}`);
}

/* ------------------------------------------------------------------ V06 skill CLIs */
const M = path.join(R, 'skills', 'issue-merge', 'scripts', 'issue-merge.mjs');
const ST = path.join(R, 'skills', 'issue-start', 'scripts', 'issue-start.mjs');
const EN = path.join(R, 'skills', 'issue-end', 'scripts', 'issue-end.mjs');
const usageCases = [
  [M, ['plan-dir', '5', 'abc']],
  [M, ['plan-dir', '0']],
  [M, ['close', '--integration']],
  [M, ['ci', '--set']],
  [M, ['merge', '--pr', 'abc']],
  [M, ['unblocked', 'abc']],
  [M, ['close']],
  [M, ['merge']],
  [M, ['preflight']],
  [M, ['deps']],
  [M, ['resolver']],
  [M, ['resolver', 'run']],
  [EN, ['pure-tree', '--issue', '../../x']],
];
for (const [script, args] of usageCases) {
  const r = await run(args.join(' '), script, args);
  const why = [];
  if (r.exit !== 2) why.push(`exit=${r.exit}`);
  if (!/^✗ /m.test(r.stderr)) why.push('✗ 원인 줄 없음');
  if (!/^사용법:/m.test(r.stderr)) why.push('stderr 에 사용법: 없음');
  if (r.stdout.trim()) why.push('stdout 출력 있음');
  const merge0 = existsSync(path.join(R, '.issue', 'merge'));
  if (merge0) why.push('.issue/merge 생김');
  rmSync(path.join(R, '.issue', 'merge'), { recursive: true, force: true });
  verdict(`V06① ${path.basename(script, '.mjs')} ${args.join(' ')} → stderr 원인·사용법·exit 2`, !why.length, why.join(', '));
}
{
  const reqDir = mkdtempSync(path.join(S, 'phase-'));
  const base = { apiVersion: 'issue-phase/v1', checkpoint: { attempt: 1, id: 'cp1' }, contractId: 'issue-merge-phase-api-v1', data: {}, phaseId: 'issue-merge.inventory' };
  const cases = [
    [M, '잘못된 contractId', { ...base, contractId: 'bogus' }],
    [M, '모르는 phaseId', { ...base, phaseId: 'issue-merge.bogus' }],
    [M, '모르는 data 필드', { ...base, data: { bogusField: 1 } }],
    [M, 'checkpoint.attempt 0', { ...base, checkpoint: { attempt: 0, id: 'cp1' } }],
    [ST, '잘못된 contractId', { apiVersion: 'issue-phase/v1', checkpoint: { attempt: 1, id: 'cp1' }, contractId: 'bogus', input: {}, phaseId: 'issue-start.fetch' }],
    [EN, '빠진 키', { apiVersion: 'issue-phase/v1', contractId: 'issue-end-phase-api-v1' }],
  ];
  for (const [i, [script, label, body]] of cases.entries()) {
    const file = path.join(reqDir, `${i}.json`);
    writeFileSync(file, JSON.stringify(body));
    const r = await run(`phase ${label}`, script, ['phase', '--request', file]);
    const reason = (r.stderr.match(/^✗ [A-Z_]+: (.*)$/m) ?? [])[1] ?? '';
    const english = /\b(Unsupported|Unknown|unknown|must|positive|exactly|contain|invalid|Invalid|expected|Expected|required|is not)\b/.test(reason);
    verdict(`V06② ${path.basename(script, '.mjs')} phase ${label} → 원인 한국어`, r.exit === 2 && /[가-힣]/.test(reason) && !english, `exit=${r.exit}, ${r.stderr.trim().split('\n')[0]}`);
  }
}
{
  const r = await run('inventory --bogus', M, ['inventory', '--bogus']);
  verdict('V06③ issue-merge inventory --bogus → exit 2·허용 옵션 안내', r.exit === 2 && /--bogus/.test(r.stderr) && /--base/.test(r.stderr), `exit=${r.exit}, ${r.stderr.trim().split('\n')[0] ?? ''}`);
  const s = await run('status abc open', ST, ['status', 'abc', 'open']);
  verdict('V06④ issue-start status abc open → 받은 값 abc 표시', s.exit === 2 && /abc/.test(s.stderr.split('\n')[0]) && !/\(없음\)/.test(s.stderr.split('\n')[0]), `exit=${s.exit}, ${s.stderr.trim().split('\n')[0]}`);
}
{
  const files = [
    ...readdirSync(path.join(R, 'skills', 'issue-start', 'scripts')).map((f) => path.join('skills', 'issue-start', 'scripts', f)),
    ...readdirSync(path.join(R, 'skills', 'issue-merge', 'scripts')).map((f) => path.join('skills', 'issue-merge', 'scripts', f)),
    ...['capture.mjs', 'issue-ontology.mjs', 'issue-tracker.mjs', 'issue-common.mjs'].map((f) => path.join('tools', 'shared', f)),
  ].filter((f) => f.endsWith('.mjs') && !f.endsWith('.test.mjs'));
  const shared = new Set(readdirSync(path.join(R, 'tools', 'shared')));
  const hits = [];
  for (const file of files) {
    if (path.dirname(file) !== path.join('tools', 'shared') && shared.has(path.basename(file))) continue;
    readFileSync(path.join(R, file), 'utf8').split('\n').forEach((line, i) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
      const strings = line.match(/(['"`])(?:\\.|(?!\1).)*\1/g) ?? [];
      if (strings.some((s) => /(합니다|습니다|됩니다|입니다|니까|하세요|주세요)/.test(s))) hits.push(`${file}:${i + 1}: ${line.trim().slice(0, 140)}`);
    });
  }
  raw.push(['# 합니다체 사용자 문구 (issue-start·issue-merge 스킬 고유 스크립트, tools/shared 의 capture·issue-ontology·issue-tracker·issue-common, 테스트·주석 제외)', ...hits.map((h) => `  ${h}`), `  합계 ${hits.length}`, ''].join('\n'));
  verdict('V06⑤ issue-start·issue-merge·capture 사용자 문구 합니다체 0', hits.length === 0, `${hits.length}곳`);
  const doc = readFileSync(path.join(R, 'docs', 'architecture', '0.4.0', '19-error-code-map.md'), 'utf8');
  const rules = doc.slice(doc.indexOf('## CLI 출력 규칙'));
  verdict('V06⑥ 19-error-code-map CLI 출력 규칙에 herdr-orch·watchdog.sh --help 예외(exit 2·stderr)', /herdr-orch[^\n]*--help[^\n]*(stderr|exit 2)/.test(rules) && /watchdog\.sh[^\n]*--help/.test(rules), '예외 줄 없음');
}


writeFileSync(path.join(out, 'raw.txt'), `# ref ${ref} (${sha})\n\n${raw.join('\n')}`);
writeFileSync(path.join(out, 'summary.txt'), `# ref ${ref} (${sha})\n${summary.join('\n')}\n\npass ${pass} · fail ${fail}\n`);
console.log(`pass ${pass} · fail ${fail} → ${out}/summary.txt`);
rmSync(S, { recursive: true, force: true });
