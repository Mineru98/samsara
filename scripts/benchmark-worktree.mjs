#!/usr/bin/env node
/**
 * Native Git 과 Worktrunk Provider 를 같은 작업량·같은 기계에서 비교한다(설계 29장, 이슈 #218).
 * 실제 issue-start worktree·environment 와 issue-merge cleanup·preflight 프로세스를 격리된 임시 저장소에서 돌린다.
 *
 *   node scripts/benchmark-worktree.mjs [--wt <wt 실행 파일>] [--samples 10] [--width 10]
 *        [--files 2000] [--file-kb 4] [--deps-files 400] [--deps-kb 32] [--out <result.json>] [--report <report.md>]
 *
 * wt 는 --wt, SAMSARA_TEST_WT, PATH 의 wt 순서로 찾는다. 못 찾으면 worktrunk 항목은 모두 not-run 이다.
 * HOME 과 저장소·원격은 임시 폴더에 새로 만든다. 사용자의 저장소와 git·Worktrunk 설정은 읽지도 바꾸지도 않는다.
 * GitHub 은 가짜 gh(이슈 CLOSED, PR MERGED)로 대신한다. 띄운 프로세스는 자기 PID 로만 정리한다.
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync, copyFileSync, constants as fsc, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync,
  rmSync, unlinkSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import { nativeGitProvider, providerFor, selectProvider } from '../tools/shared/worktree-provider.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const START = path.join(ROOT, 'skills', 'issue-start', 'scripts', 'issue-start.mjs');
const MERGE = path.join(ROOT, 'skills', 'issue-merge', 'scripts', 'issue-merge.mjs');
const PROVIDERS = ['native', 'worktrunk'];
export const MIN_SAMPLES = 10;
const FIXED_DATE = '2026-01-01T00:00:00Z';

const USAGE = `사용법: node scripts/benchmark-worktree.mjs [--wt <path>] [--samples n] [--width n] [--files n] [--file-kb n]
         [--deps-files n] [--deps-kb n] [--out file.json] [--report file.md]

  --wt <path>        Worktrunk 실행 파일. 없으면 SAMSARA_TEST_WT, PATH 의 wt 순서로 찾는다
  --samples n        반복 횟수 (기본 10. ${MIN_SAMPLES} 미만이면 판정하지 않는다)
  --width n          동시에 도는 에이전트 수 (기본 10)
  --files n          합성 저장소의 추적 파일 수 (기본 2000)
  --file-kb n        파일 크기 KB (기본 4)
  --deps-files n     pre-start 가 설치하는 의존성 파일 수 (기본 400)
  --deps-kb n        의존성 파일 크기 KB (기본 32)
  --out file.json    결과 JSON 을 쓸 파일
  --report file.md   보고서를 쓸 파일
  -h, --help         이 사용법을 보인다`;

function parseArgs(argv) {
  const opts = { samples: 10, width: 10, files: 2000, fileKb: 4, depsFiles: 400, depsKb: 32 };
  const numeric = { '--samples': 'samples', '--width': 'width', '--files': 'files', '--file-kb': 'fileKb', '--deps-files': 'depsFiles', '--deps-kb': 'depsKb' };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === '--help' || flag === '-h') {
      console.log(USAGE);
      process.exit(0);
    } else if (numeric[flag]) {
      opts[numeric[flag]] = Number(value);
      if (!Number.isInteger(opts[numeric[flag]]) || opts[numeric[flag]] < 1) usage(`${flag} 는 1 이상의 정수여야 한다: ${value ?? '(없음)'}`);
      i += 1;
    } else if (['--wt', '--out', '--report'].includes(flag)) {
      if (!value) usage(`${flag} 에 값이 필요하다`);
      opts[flag.slice(2)] = path.resolve(value);
      i += 1;
    } else usage(`알 수 없는 옵션: ${flag}`);
  }
  return opts;
}

function usage(message) {
  console.error(`✗ ${message}\n\n${USAGE}`);
  process.exit(2);
}

const sh = (cmd, args, options = {}) => spawnSync(cmd, args, { encoding: 'utf8', ...options });
const firstLine = (text) => (text ?? '').trim().split('\n')[0] ?? '';
// 둘 다 main 에서 인자를 확인한 뒤 정한다. 모듈을 읽거나 --help 만 볼 때 프로세스를 띄우지 않는다.
let REAL_GIT;
let GNU_TIME;

/** wt 를 찾는다. 버전을 실제로 읽을 수 있어야 쓴다. */
function findWorktrunk(explicit) {
  const candidates = [explicit, process.env.SAMSARA_TEST_WT, sh('sh', ['-c', 'command -v wt']).stdout.trim()].filter(Boolean);
  for (const cmd of candidates) {
    const version = sh(cmd, ['--version']).stdout?.match(/^wt v?(\d+\.\d+\.\d+)/m)?.[1];
    if (version) return { path: realpathSync(cmd), version };
  }
  return null;
}


/* ----------------------------------------------------------------- fixture */

// 착수 게이트(#471)는 이슈(열림)와 관계(blockedBy 를 물으면 빈 관계)를 실시간으로 읽고, merge cleanup 은 comments 까지 물어 닫힌 이슈를 받는다.
const GH = `#!/bin/sh
case "$1 $2" in
  "auth status") exit 0;;
  "issue view") case "$*" in
    *blockedBy*) echo "{\\"url\\":\\"https://github.com/o/r/issues/$3\\",\\"parent\\":null,\\"subIssues\\":{\\"nodes\\":[],\\"totalCount\\":0},\\"blockedBy\\":{\\"nodes\\":[],\\"totalCount\\":0},\\"blocking\\":{\\"nodes\\":[],\\"totalCount\\":0}}";;
    *comments*) echo "{\\"number\\":$3,\\"state\\":\\"CLOSED\\",\\"labels\\":[],\\"body\\":\\"\\",\\"comments\\":[]}";;
    *) echo "{\\"number\\":$3,\\"title\\":\\"t\\",\\"state\\":\\"OPEN\\",\\"labels\\":[],\\"body\\":\\"\\",\\"url\\":\\"https://github.com/o/r/issues/$3\\"}";;
  esac;;
  "pr list") echo '[{"number":9,"state":"MERGED"}]';;
esac
exit 0
`;

/** git worktree add 가 끝난 직후 issue-start 프로세스 그룹 전체(issue-start·wt·git)를 SIGKILL 한다. */
const faultGit = () => `#!/bin/sh
case " $* " in
  *" worktree add "*) ${REAL_GIT} "$@"; s=$?; [ $s = 0 ] && kill -9 0; exit $s;;
esac
exec ${REAL_GIT} "$@"
`;

/** 의존성 설치를 흉내 낸다. 같은 인자면 같은 바이트를 만든다. */
const INSTALL = `import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
const [count, kb] = process.argv.slice(2).map(Number);
const tmp = '.bench-deps.partial';
rmSync(tmp, { recursive: true, force: true });
for (let i = 0; i < count; i += 1) {
  const dir = tmp + '/pkg-' + String(i).padStart(4, '0');
  mkdirSync(dir, { recursive: true });
  writeFileSync(dir + '/index.js', ('module.exports = ' + i + ';\\n').padEnd(kb * 1024, '/'));
}
renameSync(tmp, '.bench-deps');
`;

const PATH_WITHOUT_WT = (process.env.PATH ?? '').split(path.delimiter)
  .filter((dir) => dir && !existsSync(path.join(dir, 'wt'))).join(path.delimiter);

function makeFixture(base, provider, opts, wt) {
  const dir = path.join(base, provider);
  const home = path.join(dir, 'home');
  const bin = path.join(dir, 'bin');
  const faultBin = path.join(dir, 'fault-bin');
  for (const d of [path.join(home, '.issue'), bin, faultBin]) mkdirSync(d, { recursive: true });
  writeFileSync(path.join(home, '.issue', 'settings.json'), '{"worktree":{"layout":"sibling"},"git":{"worktrunk":{"hooksEnabled":true}}}\n');
  writeFileSync(path.join(bin, 'gh'), GH);
  writeFileSync(path.join(faultBin, 'git'), faultGit());
  chmodSync(path.join(bin, 'gh'), 0o755);
  chmodSync(path.join(faultBin, 'git'), 0o755);

  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(WORKTRUNK_|GIT_|SAMSARA_|HERDR_)/.test(k)));
  Object.assign(env, {
    HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'), GIT_CONFIG_NOSYSTEM: '1', SAMSARA_DISABLE_HERDR: '1',
    PATH: [bin, provider === 'worktrunk' ? path.dirname(wt.path) : null, PATH_WITHOUT_WT].filter(Boolean).join(path.delimiter),
    GIT_AUTHOR_NAME: 'bench', GIT_AUTHOR_EMAIL: 'bench@example.invalid', GIT_COMMITTER_NAME: 'bench', GIT_COMMITTER_EMAIL: 'bench@example.invalid',
    GIT_AUTHOR_DATE: FIXED_DATE, GIT_COMMITTER_DATE: FIXED_DATE,
  });

  const repo = path.join(dir, 'repo');
  const gitIn = (cwd, ...args) => {
    const r = sh(REAL_GIT, args, { cwd, env });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const g = (...args) => gitIn(repo, ...args);
  gitIn(dir, 'init', '-q', '--bare', '-b', 'main', path.join(dir, 'origin.git'));
  gitIn(dir, 'init', '-q', '-b', 'main', repo);
  const filler = Buffer.alloc(opts.fileKb * 1024 - 16, 'x').toString();
  for (let i = 0; i < opts.files; i += 1) {
    const sub = path.join(repo, 'src', `d${String(i % 50).padStart(2, '0')}`);
    mkdirSync(sub, { recursive: true });
    writeFileSync(path.join(sub, `f${String(i).padStart(5, '0')}.txt`), `${String(i).padStart(15, '0')}\n${filler}`);
  }
  mkdirSync(path.join(repo, '.config'));
  mkdirSync(path.join(repo, '.bench'));
  writeFileSync(path.join(repo, '.gitignore'), '.issue/**\n.bench-deps/\n.bench-deps.partial/\n');
  writeFileSync(path.join(repo, '.bench', 'install.mjs'), INSTALL);
  writeFileSync(path.join(repo, '.config', 'wt.toml'), `pre-start = "[ -d .bench-deps ] || node .bench/install.mjs ${opts.depsFiles} ${opts.depsKb}"\n`);
  writeFileSync(path.join(repo, 'conflict.txt'), 'base\n');
  g('add', '-A');
  g('commit', '-qm', 'benchmark workload');
  // gate 기록은 origin 설정값을 판정 대상으로 본다(#518). 가짜 gh 의 o/r 로 적고 실제 전송은 로컬 bare 로 보낸다.
  g('remote', 'add', 'origin', 'https://github.com/o/r.git');
  g('config', `url.${path.join(dir, 'origin.git')}.insteadOf`, 'https://github.com/o/r.git');
  g('push', '-q', 'origin', 'main');
  g('fetch', '-q', 'origin');
  g('remote', 'set-head', 'origin', 'main');
  mkdirSync(path.join(repo, '.issue'), { recursive: true });
  writeFileSync(path.join(repo, '.issue', 'settings.json'), JSON.stringify({
    git: { baseBranch: 'main', provider },
  }));

  let next = 1000;
  const newIssue = () => {
    next += 1;
    mkdirSync(path.join(repo, '.issue', String(next)), { recursive: true });
    writeFileSync(path.join(repo, '.issue', String(next), 'issue.json'), JSON.stringify({ number: next, labels: [{ name: 'bug' }], body: '본문\n' }));
    return next;
  };
  const selection = selectProvider({ mode: provider, command: wt?.path, env });
  const listProvider = provider === 'native' ? nativeGitProvider : providerFor(selection, { env });
  return { provider, dir, repo, env, faultBin, g, gitIn, newIssue, listProvider, selection, headSha: g('rev-parse', 'HEAD') };
}

/* ------------------------------------------------------------------ running */

const children = new Set();
const killChildren = () => {
  for (const pid of children) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // 이미 끝난 그룹이다.
    }
  }
};

/** 별도 프로세스 그룹으로 띄운다. 시간을 재는 실행은 GNU time 으로 감싸 CPU·RSS 도 잰다. */
function run(f, args, { cwd = f.repo, extraEnv = {}, timed = true } = {}) {
  const timeFile = path.join(f.dir, `time-${process.pid}-${children.size}-${performance.now()}`);
  const wrap = timed && GNU_TIME;
  const [cmd, argv] = wrap
    ? [GNU_TIME, ['-f', '%U %S %M', '-o', timeFile, process.execPath, ...args]]
    : [process.execPath, args];
  return new Promise((resolve) => {
    const t0 = performance.now();
    const child = spawn(cmd, argv, { cwd, env: { ...f.env, ...extraEnv }, detached: true });
    children.add(child.pid);
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code, signal) => {
      const ms = performance.now() - t0;
      children.delete(child.pid);
      let resources = null;
      if (wrap && existsSync(timeFile)) {
        const [user, sys, rss] = readFileSync(timeFile, 'utf8').trim().split('\n').at(-1).split(' ').map(Number);
        resources = { cpuS: user + sys, maxRssKb: rss };
        unlinkSync(timeFile);
      }
      // GNU time 은 자식이 시그널로 죽으면 128+n 으로 끝난다.
      const realSignal = signal ?? (wrap && code > 128 && /Command terminated by signal 9/.test(err) ? 'SIGKILL' : null);
      resolve({ code: realSignal ? null : code, signal: realSignal, out, err, ms, resources });
    });
  });
}

const keysOf = (out) => Object.fromEntries([...out.matchAll(/^([A-Z_]+)=(.*)$/gm)].map((m) => [m[1], m[2]]));
const json = (out) => {
  try {
    return JSON.parse(out);
  } catch {
    return null;
  }
};
const why = (r) => (r.code === 0 && r.providerOk === false
  ? `exit 0 이지만 다른 provider 가 실행했다: ${r.ranWith}`
  : `exit ${r.code ?? r.signal}: ${(r.err || r.out || '').trim().replace(/\s*\n\s*/g, ' ⏎ ')}`.slice(0, 600));

const startWorktree = async (f, n, opts = {}) => {
  const r = await run(f, [START, 'worktree', String(n), '--slug', `s${n}`, '--no-status', ...(opts.args ?? [])], opts);
  const keys = keysOf(r.out);
  const ranWith = keys.PROVIDER ?? 'native';
  return { ...r, keys, ranWith, providerOk: ranWith === f.provider };
};
const cleanupWorktree = async (f, wt, branch, opts = {}) => {
  const r = await run(f, [MERGE, 'cleanup', '--worktree', wt, '--branch', branch], opts);
  const parsed = json(r.out);
  return { ...r, json: parsed, ranWith: parsed?.provider, providerOk: parsed?.provider === f.provider };
};
const created = (r) => r.code === 0 && r.providerOk && r.keys.WORKTREE_PATH && existsSync(r.keys.WORKTREE_PATH);
const removed = (r, wt) => r.code === 0 && r.providerOk && r.json?.worktreeRemoved === true && !existsSync(wt);

/* ---------------------------------------------------------------- recording */

function recorder() {
  const metrics = {};
  const add = (metric, provider, sample) => {
    metrics[metric] ??= { native: [], worktrunk: [] };
    metrics[metric][provider].push(sample);
  };
  return { metrics, add };
}

const ok = (r, ms = r.ms) => ({ ok: true, ms, resources: r.resources ?? null });
const failed = (r, reason) => ({ ok: false, ms: r?.ms ?? null, reason: reason ?? why(r) });

async function timedList(f, expected) {
  const t0 = performance.now();
  const entries = f.listProvider.list({ repositoryRoot: f.repo });
  const ms = performance.now() - t0;
  if (!entries) return { ok: false, ms, reason: 'list 결과를 읽지 못했다' };
  const paths = new Set(entries.map((e) => realpathSync(e.path)));
  const missing = expected.filter((p) => !paths.has(realpathSync(p)));
  return missing.length ? { ok: false, ms, reason: `목록에 없다: ${missing.join(', ')}` } : { ok: true, ms, resources: null };
}

/* ----------------------------------------------------------------- disk use */

/** 파일 크기 합(apparent)과 실제 할당 블록(allocated). 하드링크는 한 번만 센다. */
export function diskUsage(target) {
  const seen = new Set();
  let apparent = 0;
  let allocated = 0;
  const walk = (p) => {
    const st = lstatSync(p, { bigint: false });
    const key = `${st.dev}:${st.ino}`;
    if (seen.has(key)) return;
    seen.add(key);
    apparent += st.size;
    allocated += st.blocks * 512;
    if (st.isDirectory()) for (const name of readdirSync(p)) walk(path.join(p, name));
  };
  if (existsSync(target)) walk(target);
  return { apparent, allocated };
}

/** reflink(copy-on-write 복제)를 이 파일시스템이 지원하는지 실제로 복제해 본다. */
function reflinkSupported(dir) {
  const src = path.join(dir, 'reflink-probe');
  writeFileSync(src, Buffer.alloc(1024 * 1024, 1));
  try {
    copyFileSync(src, `${src}.clone`, fsc.COPYFILE_FICLONE_FORCE);
    return true;
  } catch {
    return false;
  } finally {
    rmSync(src, { force: true });
    rmSync(`${src}.clone`, { force: true });
  }
}

/* ---------------------------------------------------------------- scenarios */

/** 표본마다 provider 순서를 바꿔 돌린다. 시간에 따른 기계 상태 변화가 한쪽에만 쌓이지 않게. */
async function interleaved(fixtures, samples, body) {
  for (let i = 0; i < samples; i += 1) {
    const order = i % 2 === 0 ? fixtures : [...fixtures].reverse();
    for (const f of order) await body(f, i);
  }
}

async function lifecycle(f, rec, { record = true } = {}) {
  const n = f.newIssue();
  const c = await startWorktree(f, n);
  if (!created(c)) {
    if (!record) return;
    rec.add('create', f.provider, failed(c));
    for (const metric of ['discover-1', 'remove']) rec.add(metric, f.provider, failed(c, `생성 실패로 측정하지 못했다: ${why(c)}`));
    return;
  }
  if (record) rec.add('create', f.provider, ok(c));
  if (record) rec.add('discover-1', f.provider, await timedList(f, [c.keys.WORKTREE_PATH]));
  const d = await cleanupWorktree(f, c.keys.WORKTREE_PATH, c.keys.BRANCH);
  if (record) rec.add('remove', f.provider, removed(d, c.keys.WORKTREE_PATH) ? ok(d) : failed(d));
}

/** 같은 명령을 provider 없이 직접 실행한다. issue-start 전체 시간 중 provider 명령이 차지하는 몫을 가른다. */
async function rawProviderCommand(f, rec, wt) {
  const n = f.newIssue();
  const branch = `raw/${n}`;
  const target = path.join(f.dir, `raw-${n}`);
  const t0 = performance.now();
  let r;
  if (f.provider === 'native') {
    r = sh(REAL_GIT, ['worktree', 'add', '-q', '-b', branch, target, f.headSha], { cwd: f.repo, env: f.env });
  } else {
    const config = path.join(f.dir, 'empty-wt-config.toml');
    writeFileSync(config, '');
    r = sh(wt.path, ['--config', config, 'switch', '--create', branch, '--base', f.headSha, '--path', target, '--no-cd', '--no-hooks', '--format=json'], { cwd: f.repo, env: f.env });
  }
  const ms = performance.now() - t0;
  rec.add('raw-add', f.provider, r.status === 0 && existsSync(target) ? { ok: true, ms, resources: null } : { ok: false, ms, reason: firstLine(r.stderr) });
  sh(REAL_GIT, ['worktree', 'remove', '--force', target], { cwd: f.repo, env: f.env });
  sh(REAL_GIT, ['worktree', 'prune'], { cwd: f.repo, env: f.env });
  sh(REAL_GIT, ['branch', '-D', branch], { cwd: f.repo, env: f.env });
}

async function parallelRound(f, rec, width, disk) {
  const issues = Array.from({ length: width }, () => f.newIssue());
  const t0 = performance.now();
  const results = await Promise.all(issues.map((n) => startWorktree(f, n, { timed: false })));
  const wall = performance.now() - t0;
  const good = results.filter(created);
  rec.add('parallel-create', f.provider, good.length === width
    ? { ok: true, ms: wall, resources: null }
    : { ok: false, ms: wall, reason: results.filter((r) => !created(r)).map(why).join(' | ') });
  for (const r of results) rec.add('parallel-create-process', f.provider, created(r) ? ok(r) : failed(r));

  rec.add(`discover-${width + 1}`, f.provider, await timedList(f, [f.repo, ...good.map((r) => r.keys.WORKTREE_PATH)]));
  if (!disk[f.provider] && good.length) {
    const per = good.map((r) => diskUsage(r.keys.WORKTREE_PATH));
    const admin = good.map((r) => diskUsage(path.join(f.repo, '.git', 'worktrees', path.basename(r.keys.WORKTREE_PATH))));
    disk[f.provider] = {
      worktreeApparent: median(per.map((u) => u.apparent)),
      worktreeAllocated: median(per.map((u) => u.allocated)),
      gitAdminAllocated: median(admin.map((u) => u.allocated)),
    };
  }

  const t1 = performance.now();
  const cleaned = await Promise.all(good.map((r) => cleanupWorktree(f, r.keys.WORKTREE_PATH, r.keys.BRANCH, { timed: false })));
  const wallCleanup = performance.now() - t1;
  const allRemoved = cleaned.every((d, i) => removed(d, good[i].keys.WORKTREE_PATH)) && good.length === width;
  rec.add('parallel-remove', f.provider, allRemoved
    ? { ok: true, ms: wallCleanup, resources: null }
    : { ok: false, ms: wallCleanup, reason: cleaned.filter((d, i) => !removed(d, good[i].keys.WORKTREE_PATH)).map(why).join(' | ') || '생성 실패로 일부만 정리' });
}

async function environmentSetup(f, rec, metric, approve, storage) {
  const n = f.newIssue();
  const c = await startWorktree(f, n, { timed: false });
  if (!created(c)) return rec.add(metric, f.provider, failed(c, `워크트리 생성 실패: ${why(c)}`));
  const wt = c.keys.WORKTREE_PATH;
  if (approve) {
    const a = await run(f, [START, 'environment', String(n), '--approve-hook', 'pre-start'], { cwd: wt, timed: false });
    if (a.code !== 0) throw new Error(`hook 승인 실패(${f.provider}): ${why(a)}`);
  }
  const e = await run(f, [START, 'environment', String(n)], { cwd: wt });
  const deps = path.join(wt, '.bench-deps');
  const done = e.code === 0 && /^ENVIRONMENT=completed$/m.test(e.out) && existsSync(path.join(deps, 'pkg-0000', 'index.js'));
  const copied = /^CACHE=\.bench-deps copied/m.test(e.out);
  const expectCopy = metric === 'env-setup-warm';
  if (done && copied === expectCopy) {
    rec.add(metric, f.provider, ok(e));
    if (expectCopy && !storage[f.provider]) storage[f.provider] = diskUsage(deps);
  } else rec.add(metric, f.provider, failed(e, done ? `cache 복사 기대 ${expectCopy}, 실제 ${copied}` : undefined));
  const d = await cleanupWorktree(f, wt, c.keys.BRANCH, { timed: false });
  if (!removed(d, wt)) throw new Error(`환경 표본 정리 실패(${f.provider}): ${why(d)}`);
}

/** 깨끗한 브랜치와 충돌 브랜치를 provider 로 만든 워크트리에서 커밋하고, main 을 충돌 쪽으로 앞당긴다. */
async function preparePreflight(f) {
  const branches = {};
  for (const kind of ['clean', 'conflict']) {
    const n = f.newIssue();
    const c = await startWorktree(f, n, { timed: false });
    if (!created(c)) throw new Error(`preflight 준비 실패(${f.provider}): ${why(c)}`);
    const wt = c.keys.WORKTREE_PATH;
    writeFileSync(path.join(wt, kind === 'clean' ? 'clean.txt' : 'conflict.txt'), `${kind} branch\n`);
    f.gitIn(wt, 'add', '-A', '--', '.', ':!.issue');
    f.gitIn(wt, 'commit', '-qm', kind);
    branches[kind] = c.keys.BRANCH;
  }
  writeFileSync(path.join(f.repo, 'conflict.txt'), 'main moved\n');
  f.g('commit', '-qam', 'main moves conflict.txt');
  f.g('push', '-q', 'origin', 'main');
  return branches;
}

async function preflight(f, rec, branches) {
  for (const kind of ['clean', 'conflict']) {
    const r = await run(f, [MERGE, 'preflight', '--branch', branches[kind]]);
    const report = json(r.out);
    const expected = kind === 'clean'
      ? r.code === 0 && report?.clean === true
      : r.code === 1 && report?.clean === false && report.conflicts?.some((c) => c.path === 'conflict.txt');
    rec.add(`preflight-${kind}`, f.provider, expected ? ok(r) : failed(r));
  }
}

/** git worktree add 직후 issue-start 를 강제 종료하고, 재실행(recovery-required 보류) + --recover 까지의 시간을 잰다. */
async function recovery(f, rec) {
  const n = f.newIssue();
  const killed = await startWorktree(f, n, { timed: false, extraEnv: { PATH: `${f.faultBin}${path.delimiter}${f.env.PATH}` } });
  if (killed.signal !== 'SIGKILL') return rec.add('recovery', f.provider, failed(killed, `강제 종료가 일어나지 않았다: ${why(killed)}`));
  const t0 = performance.now();
  const again = await startWorktree(f, n);
  const recovered = again.code === 7 && /^RECOVERY_HOLD=1$/m.test(again.out) ? await startWorktree(f, n, { args: ['--recover'] }) : null;
  const ms = performance.now() - t0;
  if (!recovered || !created(recovered)) {
    return rec.add('recovery', f.provider, failed(recovered ?? again, recovered ? undefined : `재실행이 보류(exit 7)로 멈추지 않았다: ${why(again)}`));
  }
  const cpuS = (again.resources?.cpuS ?? 0) + (recovered.resources?.cpuS ?? 0);
  const maxRssKb = Math.max(again.resources?.maxRssKb ?? 0, recovered.resources?.maxRssKb ?? 0);
  rec.add('recovery', f.provider, { ok: true, ms, resources: GNU_TIME ? { cpuS, maxRssKb } : null });
  const d = await cleanupWorktree(f, recovered.keys.WORKTREE_PATH, recovered.keys.BRANCH, { timed: false });
  if (!removed(d, recovered.keys.WORKTREE_PATH)) throw new Error(`복구 표본 정리 실패(${f.provider}): ${why(d)}`);
}

/* --------------------------------------------------------------- statistics */

export function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** nearest-rank p95. */
export function p95(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.ceil(0.95 * s.length) - 1];
}

export function summarize(samples) {
  const good = samples.filter((s) => s.ok);
  const ms = good.map((s) => s.ms);
  const res = good.map((s) => s.resources).filter(Boolean);
  return {
    status: 'measured',
    attempts: samples.length,
    n: good.length,
    failureRate: samples.length ? (samples.length - good.length) / samples.length : null,
    medianMs: median(ms),
    p95Ms: p95(ms),
    minMs: ms.length ? Math.min(...ms) : null,
    maxMs: ms.length ? Math.max(...ms) : null,
    cpuMedianS: res.length ? median(res.map((r) => r.cpuS)) : null,
    maxRssMedianKb: res.length ? median(res.map((r) => r.maxRssKb)) : null,
    failures: samples.filter((s) => !s.ok).map((s) => s.reason).slice(0, 5),
  };
}

/**
 * 측정 전에 정한 판정 규칙. 시도가 MIN_SAMPLES 미만이면 판정하지 않는다. 실패율이 다르면 실패가 적은 쪽을 먼저 본다.
 * 시간은 성공 표본이 양쪽 모두 MIN_SAMPLES 이상일 때만 비교하고, 한쪽의 p95 가 다른 쪽 median 보다 작을 때만 차이가 있다고 본다.
 */
export function verdict(native, worktrunk) {
  if (native?.status !== 'measured' || worktrunk?.status !== 'measured') return { verdict: 'not-run', ratio: null };
  if (native.attempts < MIN_SAMPLES || worktrunk.attempts < MIN_SAMPLES) return { verdict: 'insufficient-samples', ratio: null };
  if (native.failureRate !== worktrunk.failureRate) {
    return { verdict: native.failureRate < worktrunk.failureRate ? 'native-fewer-failures' : 'worktrunk-fewer-failures', ratio: null };
  }
  if (native.n < MIN_SAMPLES || worktrunk.n < MIN_SAMPLES) return { verdict: 'insufficient-samples', ratio: null };
  const ratio = worktrunk.medianMs / native.medianMs;
  if (native.p95Ms < worktrunk.medianMs) return { verdict: 'native-faster', ratio };
  if (worktrunk.p95Ms < native.medianMs) return { verdict: 'worktrunk-faster', ratio };
  return { verdict: 'no-clear-difference', ratio };
}

/* --------------------------------------------------------------- conditions */

function conditions(base, opts, wt, fixtures, loadAverage) {
  const osRelease = existsSync('/etc/os-release') ? readFileSync('/etc/os-release', 'utf8').match(/^PRETTY_NAME="?([^"\n]*)/m)?.[1] : null;
  const filesystem = (r) => r.status === 0 && /^[\w.+-]+$/.test((r.stdout ?? '').trim()) ? r.stdout.trim() : null;
  const fsType = filesystem(sh('findmnt', ['-n', '-o', 'FSTYPE', '--target', base]))
    || filesystem(sh('stat', process.platform === 'darwin' ? ['-f', '%T', base] : ['-f', '-c', '%T', base])) || 'unknown';
  const samsaraSha = sh('git', ['rev-parse', 'HEAD'], { cwd: ROOT }).stdout.trim() || 'unknown';
  const dirty = sh('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: ROOT }).stdout.trim() !== '';
  const cpus = os.cpus();
  const lscpuModels = [...new Set([...(sh('lscpu', []).stdout ?? '').matchAll(/^\s*Model name:\s*(.+)$/gm)].map((m) => m[1].trim()))];
  const cpuModel = cpus[0]?.model && cpus[0].model !== 'unknown' ? cpus[0].model : lscpuModels.join(' + ') || 'unknown';
  return {
    measuredAt: new Date().toISOString(),
    repository: `격리된 임시 합성 저장소(추적 파일 ${opts.files}개 × ${opts.fileKb}KB, 50개 디렉터리) + 임시 bare origin. 사용자 저장소에서 돌리지 않는다`,
    workloadCommitSha: fixtures[0].headSha,
    workloadIdentical: fixtures.every((f) => f.headSha === fixtures[0].headSha),
    samsaraCommitSha: `${samsaraSha}${dirty ? ' (추적 파일 수정 있음)' : ''}`,
    hardware: `${cpuModel}, 논리 CPU ${cpus.length}, RAM ${(os.totalmem() / 2 ** 30).toFixed(1)} GiB`,
    operatingSystem: `${osRelease ?? os.type()}, ${os.type()} ${os.release()} ${os.arch()}`,
    filesystem: fsType,
    reflink: reflinkSupported(base) ? 'supported' : 'unsupported',
    gitVersion: firstLine(sh(REAL_GIT, ['--version']).stdout),
    nodeVersion: process.version,
    worktrunk: wt ? { version: wt.version, path: wt.path } : { status: 'not-run', reason: 'wt 를 찾지 못했다(--wt, SAMSARA_TEST_WT, PATH)' },
    cacheCondition: {
      worktreeOperations: 'warm. OS page cache 는 비우지 않는다(root 권한 없음). provider 마다 생성·정리 1회를 버리고 시작한다',
      environmentCold: '의존성 cache 없음. 승인된 pre-start hook 이 .bench-deps 를 새로 만든다(설치 대역)',
      environmentWarm: '원본 체크아웃의 .bench-deps 를 승인된 cache 로 복사하고 hook 은 건너뛴다',
    },
    concurrentAgentCount: opts.width,
    workload: {
      trackedFiles: opts.files, fileKb: opts.fileKb, depsFiles: opts.depsFiles, depsKb: opts.depsKb,
      ghFake: '이슈 CLOSED, PR MERGED',
    },
    sampleCount: opts.samples,
    minSamplesForVerdict: MIN_SAMPLES,
    loadAverage,
    resourceMeasurement: GNU_TIME ? 'GNU time: 프로세스 트리의 user+sys CPU 초, 최대 RSS' : 'unavailable (GNU time 없음)',
  };
}

/* ------------------------------------------------------------------- report */

const METRIC_LABEL = {
  create: '워크트리 생성 (issue-start worktree)',
  'discover-1': '워크트리 조회 (provider.list, 워크트리 2개)',
  remove: '워크트리 제거 (issue-merge cleanup)',
  'raw-add': 'provider 명령만 (git worktree add / wt switch --create)',
  'parallel-create': '병렬 생성 wall time (T05)',
  'parallel-create-process': '병렬 생성 중 프로세스 하나',
  'parallel-remove': '병렬 정리 wall time',
  'env-setup-cold': '환경 setup cold (hook 설치)',
  'env-setup-warm': '환경 setup warm (cache 복사)',
  'preflight-clean': 'merge preflight (충돌 없음)',
  'preflight-conflict': 'merge preflight (충돌 있음)',
  recovery: '중단 복구 (재실행 보류 + --recover)',
};

const labelOf = (metric) => METRIC_LABEL[metric]
  ?? (/^discover-(\d+)$/.test(metric) ? `워크트리 조회 (provider.list, 워크트리 ${metric.slice('discover-'.length)}개)` : metric);
const fmtMs = (v) => (v == null ? '-' : `${v.toFixed(v < 10 ? 2 : 0)} ms`);
const fmtPct = (v) => (v == null ? '-' : `${(v * 100).toFixed(1)}%`);
const fmtBytes = (v) => (v == null ? '-' : `${(v / 2 ** 20).toFixed(2)} MiB`);

export function renderReport(result) {
  const c = result.conditions;
  const lines = [];
  lines.push('### 측정 조건 (설계 29.5)', '', '| 항목 | 값 |', '| --- | --- |');
  const wtCell = c.worktrunk.version ? `v${c.worktrunk.version} (\`${c.worktrunk.path}\`)` : `not-run: ${c.worktrunk.reason}`;
  for (const [k, v] of [
    ['Repository', c.repository], ['Commit SHA (작업량)', `\`${c.workloadCommitSha}\` (두 provider 동일: ${c.workloadIdentical})`],
    ['Commit SHA (samsara)', `\`${c.samsaraCommitSha}\``], ['Hardware', c.hardware], ['Operating System', c.operatingSystem],
    ['Filesystem', `${c.filesystem}, reflink ${c.reflink}`], ['Git Version', c.gitVersion], ['Worktrunk Version', wtCell],
    ['Node.js', c.nodeVersion],
    ['Cache Condition', `워크트리 작업: ${c.cacheCondition.worktreeOperations}. 환경 cold: ${c.cacheCondition.environmentCold}. 환경 warm: ${c.cacheCondition.environmentWarm}`],
    ['Concurrent Agent Count', `${c.concurrentAgentCount} (병렬 항목). 나머지는 1`],
    ['Workload', `추적 파일 ${c.workload.trackedFiles}개 × ${c.workload.fileKb}KB, 의존성 ${c.workload.depsFiles}개 × ${c.workload.depsKb}KB, gh 는 가짜(${c.workload.ghFake})`],
    ['Sample Count', `항목마다 ${c.sampleCount} (판정 최소 ${c.minSamplesForVerdict})`],
    ['Resource Usage', c.resourceMeasurement],
    ['Load Average (1·5·15분)', `시작 ${c.loadAverage.start.map((v) => v.toFixed(2)).join(' ')}, 끝 ${c.loadAverage.end.map((v) => v.toFixed(2)).join(' ')}`],
    ['측정 시각', c.measuredAt],
  ]) lines.push(`| ${k} | ${v} |`);

  lines.push('', '### 결과', '', '| 항목 | Provider | 성공/시도 | 실패율 | median | p95 | min | max | CPU median | max RSS median |', '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const [metric, byProvider] of Object.entries(result.metrics)) {
    for (const p of PROVIDERS) {
      const s = byProvider[p];
      if (s.status !== 'measured') {
        lines.push(`| ${labelOf(metric)} | ${p} | - | - | not-run | - | - | - | - | - |`);
        continue;
      }
      lines.push(`| ${labelOf(metric)} | ${p} | ${s.n}/${s.attempts} | ${fmtPct(s.failureRate)} | ${fmtMs(s.medianMs)} | ${fmtMs(s.p95Ms)} | ${fmtMs(s.minMs)} | ${fmtMs(s.maxMs)} | ${s.cpuMedianS == null ? '-' : `${s.cpuMedianS.toFixed(2)} s`} | ${s.maxRssMedianKb == null ? '-' : `${(s.maxRssMedianKb / 1024).toFixed(0)} MiB`} |`);
    }
  }

  lines.push('', '### 판정', '', `규칙: 시도 ${c.minSamplesForVerdict}회 미만이면 insufficient-samples. 실패율이 다르면 실패가 적은 쪽. 성공 표본이 양쪽 ${c.minSamplesForVerdict}개 이상일 때만 시간을 비교하고, 한쪽 p95 < 다른 쪽 median 일 때만 빠르다고 본다. 비율은 worktrunk median ÷ native median.`, '', '| 항목 | native median | worktrunk median | 판정 | 비율 |', '| --- | --- | --- | --- | --- |');
  for (const [metric, v] of Object.entries(result.verdicts)) {
    const m = result.metrics[metric];
    lines.push(`| ${labelOf(metric)} | ${fmtMs(m.native.medianMs)} | ${m.worktrunk.status === 'measured' ? fmtMs(m.worktrunk.medianMs) : 'not-run'} | ${v.verdict} | ${v.ratio == null ? '-' : `×${v.ratio.toFixed(2)}`} |`);
  }

  lines.push('', '### 디스크 사용량', '', '| Provider | 워크트리 하나 (파일 크기 합) | 워크트리 하나 (할당 블록) | .git/worktrees/<이름> | 환경 warm 의 .bench-deps 복사본 (할당 블록) |', '| --- | --- | --- | --- | --- |');
  for (const p of PROVIDERS) {
    const d = result.disk[p];
    const s = result.cacheStorage[p];
    if (!d) lines.push(`| ${p} | not-run | - | - | - |`);
    else lines.push(`| ${p} | ${fmtBytes(d.worktreeApparent)} | ${fmtBytes(d.worktreeAllocated)} | ${fmtBytes(d.gitAdminAllocated)} | ${fmtBytes(s?.allocated)} |`);
  }
  const s = result.cacheStorage.native;
  if (s) {
    lines.push('', `reflink ${c.reflink}. ${c.reflink === 'supported' ? '복사한 cache 는 원본과 블록을 공유할 수 있다.' : `copy-on-write 가 없어 cache 를 복사하는 워크트리마다 ${fmtBytes(s.allocated)} 가 그대로 늘어난다. 동시 ${c.concurrentAgentCount}개면 ${fmtBytes(s.allocated * c.concurrentAgentCount)}.`}`);
  }
  return `${lines.join('\n')}\n`;
}

/* --------------------------------------------------------------------- main */

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  REAL_GIT = sh('sh', ['-c', 'command -v git']).stdout.trim();
  /** GNU time 이면 프로세스 트리의 CPU 와 최대 RSS 를 잰다. 없으면 자원 사용량은 null 이다. */
  GNU_TIME = sh('/usr/bin/time', ['-f', '%M', 'true']).status === 0 ? '/usr/bin/time' : null;
  const wt = findWorktrunk(opts.wt);
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'samsara-bench-')));
  process.on('exit', () => {
    killChildren();
    rmSync(base, { recursive: true, force: true });
  });
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(130));

  const loadStart = os.loadavg();
  const log = (msg) => console.error(`[bench] ${msg}`);
  log(`wt: ${wt ? `v${wt.version} ${wt.path}` : 'not-run (없음)'}`);
  const fixtures = (wt ? PROVIDERS : ['native']).map((p) => makeFixture(base, p, opts, wt));
  for (const f of fixtures) {
    if (f.selection.status !== 'selected' || f.selection.provider !== f.provider) {
      throw new Error(`${f.provider} provider 를 고르지 못했다: ${f.selection.errorCode} ${f.selection.reason ?? ''}`);
    }
  }
  const rec = recorder();

  log('warm-up');
  for (const f of fixtures) await lifecycle(f, rec, { record: false });
  log(`생성·조회·제거 ${opts.samples}회`);
  await interleaved(fixtures, opts.samples, (f) => lifecycle(f, rec));
  log(`provider 명령 단독 ${opts.samples}회`);
  await interleaved(fixtures, opts.samples, (f) => rawProviderCommand(f, rec, wt));
  log(`병렬 ${opts.width}개 생성·정리 ${opts.samples}라운드`);
  const disk = {};
  await interleaved(fixtures, opts.samples, (f) => parallelRound(f, rec, opts.width, disk));

  log(`환경 setup cold ${opts.samples}회`);
  for (const f of fixtures) {
    const deps = path.join(f.repo, '.bench-deps');
    mkdirSync(deps);
    const a = await run(f, [START, 'environment', '1', '--approve-cache', '.bench-deps'], { timed: false });
    rmSync(deps, { recursive: true });
    if (a.code !== 0) throw new Error(`cache 승인 실패(${f.provider}): ${why(a)}`);
  }
  const approved = new Set();
  await interleaved(fixtures, opts.samples, async (f) => {
    await environmentSetup(f, rec, 'env-setup-cold', !approved.has(f.provider), {});
    approved.add(f.provider);
  });
  log(`환경 setup warm ${opts.samples}회`);
  for (const f of fixtures) {
    const r = sh(process.execPath, ['.bench/install.mjs', String(opts.depsFiles), String(opts.depsKb)], { cwd: f.repo, env: f.env });
    if (r.status !== 0) throw new Error(`원본 cache 준비 실패: ${r.stderr}`);
  }
  const cacheStorage = {};
  await interleaved(fixtures, opts.samples, (f) => environmentSetup(f, rec, 'env-setup-warm', false, cacheStorage));

  log(`merge preflight ${opts.samples}회`);
  const branches = new Map();
  for (const f of fixtures) branches.set(f, await preparePreflight(f));
  await interleaved(fixtures, opts.samples, (f) => preflight(f, rec, branches.get(f)));
  if (process.platform === 'linux') {
    log(`중단 복구 ${opts.samples}회`);
    await interleaved(fixtures, opts.samples, (f) => recovery(f, rec));
  } else {
    log('중단 복구 not-run: 비 Linux 일반 lock 은 자동 회수하지 않음');
  }

  const metrics = {};
  const verdicts = {};
  for (const [metric, byProvider] of Object.entries(rec.metrics)) {
    metrics[metric] = Object.fromEntries(PROVIDERS.map((p) => [p, wt || p === 'native'
      ? summarize(byProvider[p])
      : { status: 'not-run', reason: 'wt 없음' }]));
    verdicts[metric] = verdict(metrics[metric].native, metrics[metric].worktrunk);
  }
  if (process.platform !== 'linux') {
    metrics.recovery = Object.fromEntries(PROVIDERS.map((p) => [p, { status: 'not-run', reason: '비 Linux 일반 lock 자동 회수 미지원 (ADR-007)' }]));
    verdicts.recovery = verdict(metrics.recovery.native, metrics.recovery.worktrunk);
  }
  const result = {
    schema: 1,
    conditions: conditions(base, opts, wt, fixtures, { start: loadStart, end: os.loadavg() }),
    metrics,
    verdicts,
    disk: { native: disk.native ?? null, worktrunk: disk.worktrunk ?? null },
    cacheStorage: { native: cacheStorage.native ?? null, worktrunk: cacheStorage.worktrunk ?? null },
  };
  const text = `${JSON.stringify(result, null, 2)}\n`;
  if (opts.out) writeFileSync(opts.out, text);
  const report = renderReport(result);
  if (opts.report) writeFileSync(opts.report, report);
  process.stdout.write(report);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`✗ ${error.stack ?? error.message}`);
    process.exit(1);
  });
}
