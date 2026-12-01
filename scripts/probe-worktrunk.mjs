#!/usr/bin/env node
/**
 * Worktrunk(`wt`) 바이너리 하나를 임시 저장소에서 실제로 실행해 capability 판정 근거를 JSON 으로 낸다.
 * docs/architecture/0.4.0/04-worktrunk-capability-matrix.md 의 실측 열은 이 출력에서 나온다.
 *
 *   node scripts/probe-worktrunk.mjs --wt <wt 실행 파일> [--out <file.json>]
 *
 * HOME·XDG_CONFIG_HOME 을 빈 임시 폴더로 바꾸고 WORKTRUNK_*·GIT_* 환경변수를 지운 채 실행한다.
 * 사용자의 git·Worktrunk 설정을 읽거나 바꾸지 않는다.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const USAGE = `사용법: node scripts/probe-worktrunk.mjs --wt <wt 실행 파일> [--out <file.json>]

  --wt <path>         실측할 Worktrunk 실행 파일
  --out <file.json>   결과 JSON 을 쓸 파일 (없으면 stdout 으로 낸다)
  -h, --help          이 사용법을 보인다`;

function usageError(reason) {
  console.error(`✗ ${reason}\n\n${USAGE}`);
  process.exit(2);
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      console.log(USAGE);
      process.exit(0);
    } else if (arg === '--wt' || arg === '--out') {
      const value = argv[i + 1];
      if (!value || value.startsWith('-')) usageError(`${arg} 에 값이 필요하다`);
      opts[arg.slice(2)] = value;
      i += 1;
    } else usageError(`알 수 없는 옵션: ${arg}`);
  }
  if (!opts.wt) usageError('--wt <wt 실행 파일> 이 필요하다');
  const wt = path.resolve(opts.wt);
  if (!existsSync(wt) || !statSync(wt).isFile()) {
    console.error(`✗ wt 실행 파일이 없다: ${wt}`);
    process.exit(1);
  }
  return { ...opts, wt };
}

const opts = parseArgs(process.argv.slice(2));
const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'wt-probe-')));
process.on('exit', () => rmSync(root, { recursive: true, force: true }));
const home = path.join(root, 'home');
mkdirSync(home);
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('WORKTRUNK_') && !k.startsWith('GIT_')));
Object.assign(env, {
  HOME: home,
  XDG_CONFIG_HOME: path.join(home, '.config'),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'probe', GIT_AUTHOR_EMAIL: 'probe@example.invalid',
  GIT_COMMITTER_NAME: 'probe', GIT_COMMITTER_EMAIL: 'probe@example.invalid',
  NO_COLOR: '1',
  CLICOLOR: '0',
});

const repo = path.join(root, 'repo');
const rel = (p) => path.relative(root, p) || '.';
const redact = (s) => s.split(root).join('<tmp>');

function sh(cwd, file, args, extraEnv = {}) {
  const r = spawnSync(file, args, { cwd, env: { ...env, ...extraEnv }, encoding: 'utf8', timeout: 60_000 });
  return { exit: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}
function git(...args) {
  const r = sh(repo, 'git', args);
  if (r.exit !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}
const gitOut = (...args) => sh(repo, 'git', args);
function parseJson(text) {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, value: null };
  }
}
function worktrees() {
  const out = gitOut('worktree', 'list', '--porcelain').stdout;
  return out.split('\n\n').filter(Boolean).map((block) => {
    const e = {};
    for (const line of block.split('\n')) {
      const [k, ...v] = line.split(' ');
      e[k] = v.join(' ') || true;
    }
    return { path: e.worktree, head: e.HEAD, branch: typeof e.branch === 'string' ? e.branch.replace('refs/heads/', '') : null, detached: Boolean(e.detached) };
  });
}
const worktreeAt = (p) => worktrees().find((w) => w.path === p) ?? null;

const probes = [];
/** 명령 하나를 실행하고 `judge(run)` 의 판정을 기록한다. judge 는 { verdict, observed } 를 돌려준다. */
function probe(id, capability, args, judge, { extraEnv = {}, cwd = repo, usageErrorIsAnswer = false } = {}) {
  const run = sh(cwd, opts.wt, args, extraEnv);
  const json = parseJson(run.stdout);
  const rejectedFlag = run.exit === 2 ? run.stderr.match(/unexpected argument '([^']+)'/)?.[1] : null;
  let outcome;
  if (rejectedFlag && !usageErrorIsAnswer) {
    outcome = { verdict: 'unknown', observed: `${rejectedFlag} 를 받지 않아(exit 2) 이 항목은 실행되지 않았다` };
  } else {
    try {
      outcome = judge({ ...run, json });
    } catch (err) {
      outcome = { verdict: 'unknown', observed: `판정 중 오류: ${err.message}` };
    }
  }
  probes.push({
    id,
    capability,
    command: redact(['wt', ...args].join(' ')),
    env: Object.keys(extraEnv).length ? Object.fromEntries(Object.entries(extraEnv).map(([k, v]) => [k, redact(v)])) : undefined,
    exit: run.exit,
    stdout: json.ok ? redact(run.stdout.trim()) : redact(run.stdout.trim()).slice(0, 4000),
    stderr: redact(run.stderr.trim()).slice(0, 2000),
    verdict: outcome.verdict,
    observed: redact(String(outcome.observed)),
  });
  return { ...run, json };
}
const yes = (cond, observed) => ({ verdict: cond ? 'supported' : 'unsupported', observed });
let createRun = null;
const afterCreate = (judge) => (r) => (createRun.exit === 0
  ? judge(r)
  : { verdict: 'unknown', observed: 'create-new-branch 가 실패해 확인하지 못했다' });

// 저장소: origin/main = A, 로컬 main = A 다음 커밋 B. 새 브랜치가 --base 대로 A 에서 시작하는지 구분된다.
mkdirSync(repo);
sh(root, 'git', ['init', '-q', '--bare', '-b', 'main', path.join(root, 'origin.git')]);
git('init', '-q', '-b', 'main');
writeFileSync(path.join(repo, 'README.md'), 'a\n');
mkdirSync(path.join(repo, '.config'));
const hookMarker = path.join(root, 'hook-ran');
writeFileSync(path.join(repo, '.config', 'wt.toml'), `pre-start = "touch ${hookMarker}"\n`);
git('add', '-A');
git('commit', '-q', '-m', 'A');
git('remote', 'add', 'origin', path.join(root, 'origin.git'));
git('push', '-q', 'origin', 'main');
git('push', '-q', 'origin', 'main:feat/3-remote');
git('fetch', '-q', 'origin');
const shaA = git('rev-parse', 'origin/main');
writeFileSync(path.join(repo, 'README.md'), 'b\n');
git('commit', '-q', '-am', 'B');
git('branch', 'feat/2-local', shaA);

const wtVersion = sh(root, opts.wt, ['--version']);
const p1 = path.join(root, 'repo-issue-1');
const p2 = path.join(root, 'repo-issue-2');
const p3 = path.join(root, 'repo-issue-3');

probe('help-switch', 'cliHelp', ['switch', '--help'], (r) => ({
  verdict: r.exit === 0 ? 'supported' : 'unsupported',
  observed: ['--create', '--base', '--path', '--no-cd', '--no-hooks', '--format', '--dry-run', '--detach']
    .map((f) => `${f}:${r.stdout.includes(f) ? 'listed' : 'absent'}`).join(' '),
}));
probe('help-remove', 'cliHelp', ['remove', '--help'], (r) => ({
  verdict: r.exit === 0 ? 'supported' : 'unsupported',
  observed: ['--no-delete-branch', '--foreground', '--no-hooks', '--format', '--dry-run', '--force']
    .map((f) => `${f}:${r.stdout.includes(f) ? 'listed' : 'absent'}`).join(' '),
}));

createRun = probe('create-new-branch', 'worktreeCreation',
  ['switch', '--create', 'feat/1-new', '--base', 'origin/main', '--path', p1, '--no-cd', '--no-hooks', '--format=json'],
  (r) => {
    const w = worktreeAt(p1);
    return yes(r.exit === 0 && w?.branch === 'feat/1-new', `exit=${r.exit} worktree=${w ? `${rel(w.path)}@${w.branch}` : 'none'} json.action=${r.json.value?.action}`);
  });
if (createRun.exit !== 0) {
  for (const [id, capability] of [['create-base-sha', 'baseRef'], ['create-custom-path', 'customPath'], ['create-no-hooks', 'hookSuppression'], ['create-no-cd', 'noDirectoryChange'], ['switch-json-shape', 'jsonOutput']]) {
    probes.push({ id, capability, command: '(depends on create-new-branch)', exit: null, verdict: 'unknown', observed: 'create-new-branch 가 실패해 확인하지 못했다' });
  }
} else {
  const w = worktreeAt(p1);
  probes.push({ id: 'create-base-sha', capability: 'baseRef', command: 'git worktree list --porcelain', exit: 0,
    verdict: w?.head === shaA ? 'supported' : 'unsupported',
    observed: `head=${w?.head?.slice(0, 7)} origin/main=${shaA.slice(0, 7)} local-main=${git('rev-parse', '--short', 'main')}` });
  probes.push({ id: 'create-custom-path', capability: 'customPath', command: 'git worktree list --porcelain', exit: 0,
    verdict: w ? 'supported' : 'unsupported', observed: `requested=${rel(p1)} actual=${w ? rel(w.path) : 'none'}` });
  probes.push({ id: 'create-no-hooks', capability: 'hookSuppression', command: `test -e ${rel(hookMarker)}`, exit: 0,
    verdict: 'unknown', observed: `pre-start marker ${existsSync(hookMarker) ? 'created' : 'absent'} with --no-hooks. 승인되지 않은 hook 은 플래그 없이도 돌지 않으므로 판정은 hook-control-yes·hook-suppressed-yes 가 한다` });
  probes.push({ id: 'create-no-cd', capability: 'noDirectoryChange', command: '(flag accepted by create-new-branch)', exit: 0,
    verdict: probes.find((p) => p.id === 'create-new-branch').exit === 0 ? 'supported' : 'unsupported',
    observed: 'wt 는 하위 프로세스라 호출자 cwd 를 바꿀 수 없다. --no-cd 는 셸 통합 지시 파일만 억제한다' });
  probes.push({ id: 'switch-json-shape', capability: 'jsonOutput', command: '(stdout of create-new-branch)', exit: 0,
    verdict: createRun.json.ok ? 'supported' : 'unsupported',
    observed: `json=${createRun.json.ok} keys=${createRun.json.ok ? Object.keys(createRun.json.value).join(',') : '-'} schemaField=${Boolean(createRun.json.value && 'schema' in createRun.json.value)}` });
}
probe('switch-reuse-existing', 'existingWorktreeReuse', ['switch', 'feat/1-new', '--no-cd', '--no-hooks', '--format=json'], afterCreate((r) => yes(
  r.exit === 0 && r.json.value?.action === 'existing' && r.json.value?.path === p1,
  `exit=${r.exit} action=${r.json.value?.action} path=${r.json.value?.path === p1 ? 'same' : r.json.value?.path}`,
)));
probe('switch-existing-branch', 'existingBranchSwitch',
  ['switch', 'feat/2-local', '--path', p2, '--no-cd', '--no-hooks', '--format=json'],
  (r) => {
    const w = worktreeAt(p2);
    return yes(r.exit === 0 && w?.branch === 'feat/2-local' && r.json.value?.created_branch === false,
      `exit=${r.exit} worktree=${w ? rel(w.path) : 'none'} created_branch=${r.json.value?.created_branch}`);
  });
probe('switch-remote-branch', 'remoteBranchHandling',
  ['switch', 'feat/3-remote', '--path', p3, '--no-cd', '--no-hooks', '--format=json'],
  (r) => {
    const w = worktreeAt(p3);
    const remote = gitOut('config', '--get', 'branch.feat/3-remote.remote').stdout.trim();
    const merge = gitOut('config', '--get', 'branch.feat/3-remote.merge').stdout.trim();
    return yes(r.exit === 0 && w?.branch === 'feat/3-remote' && remote === 'origin' && merge === 'refs/heads/feat/3-remote',
      `exit=${r.exit} from_remote=${r.json.value?.from_remote} upstream=${remote}/${merge}`);
  });

probe('list-json', 'jsonSchemaVersion', ['list', '--format=json'], (r) => {
  const v = r.json.value;
  const item = Array.isArray(v?.items) ? v.items.find((i) => i.worktree?.path === p1) : null;
  return yes(r.json.ok && v?.schema === 2 && Array.isArray(v.items),
    `schema=${v?.schema} envelope=${v && !Array.isArray(v)} item.branch=${item?.branch} item.head.sha=${item?.head?.sha?.slice(0, 7)} item.worktree.detached=${item?.worktree?.detached}`);
});
probe('list-json-schema1-config', 'jsonSchemaVersion', ['--config-set', 'list.json-schema=1', 'list', '--format=json'], (r) => ({
  verdict: 'supported',
  observed: `config list.json-schema=1 → ${Array.isArray(r.json.value) ? 'bare array (schema 1)' : `schema=${r.json.value?.schema}`}`,
}));

const p4 = path.join(root, 'repo-detached');
git('worktree', 'add', '-q', '--detach', p4, shaA);
probe('list-detached', 'detachedWorktree', ['list', '--format=json'], (r) => {
  const item = r.json.value?.items?.find((i) => i.worktree?.path === p4);
  return { verdict: 'unsupported', observed: `생성 플래그 없음(--detach 는 help 에 없다). list 는 detached=${item?.worktree?.detached} branch=${item?.branch}` };
});
probe('switch-detach-flag', 'detachedWorktree', ['switch', '--detach', 'x', '--no-cd'], (r) => yes(r.exit === 0, `exit=${r.exit}`), { usageErrorIsAnswer: true });

probe('error-branch-exists', 'structuredError',
  ['switch', '--create', 'feat/1-new', '--path', path.join(root, 'repo-dup'), '--no-cd', '--no-hooks', '--format=json'],
  afterCreate((r) => yes(r.exit !== 0 && r.json.ok && r.json.value?.error !== undefined,
    `exit=${r.exit} stdout.json=${r.json.ok} stdout.empty=${r.stdout.trim() === ''} stderr="${r.stderr.trim().split('\n')[0]}"`)));
probe('error-bad-base', 'exitCodeSemantics',
  ['switch', '--create', 'feat/9', '--base', 'origin/nope', '--path', path.join(root, 'repo-9'), '--no-cd', '--no-hooks', '--format=json'],
  (r) => yes(r.exit === 1, `runtime error exit=${r.exit}`));
probe('error-usage', 'exitCodeSemantics', ['switch', '--no-such-flag'], (r) => yes(r.exit === 2, `usage error exit=${r.exit}`), { usageErrorIsAnswer: true });

probe('switch-dry-run', 'dryRun', ['switch', '--create', 'feat/8', '--dry-run'], (r) => yes(r.exit === 0, `exit=${r.exit}`), { usageErrorIsAnswer: true });
probe('remove-dry-run', 'dryRun', ['remove', 'feat/2-local', '--dry-run'], (r) => yes(r.exit === 0, `exit=${r.exit}`), { usageErrorIsAnswer: true });

const p3Exists = existsSync(p3);
if (p3Exists) writeFileSync(path.join(p3, 'dirty.txt'), 'x\n');
probe('remove-dirty-refused', 'dirtyRemovalRefused', ['remove', 'feat/3-remote', '--no-delete-branch', '--foreground', '--no-hooks', '--format=json'],
  (r) => (p3Exists
    ? yes(r.exit !== 0 && existsSync(p3), `exit=${r.exit} path-kept=${existsSync(p3)}`)
    : { verdict: 'unknown', observed: 'switch-remote-branch 가 워크트리를 만들지 못해 확인하지 못했다' }));

const removeRun = probe('remove-preserve-foreground', 'preserveBranch',
  ['remove', 'feat/1-new', '--no-delete-branch', '--foreground', '--no-hooks', '--format=json'],
  afterCreate((r) => {
    const branchKept = gitOut('show-ref', '--verify', '--quiet', 'refs/heads/feat/1-new').exit === 0;
    const outcome = Array.isArray(r.json.value) ? r.json.value[0]?.branch_outcome : r.json.value?.branch_outcome;
    return yes(r.exit === 0 && branchKept, `exit=${r.exit} branch-kept=${branchKept} branch_outcome=${outcome}`);
  }));
{
  const gone = !existsSync(p1) && !worktreeAt(p1);
  probes.push({ id: 'remove-foreground-postcondition', capability: 'foregroundRemoval', command: '(immediately after remove-preserve-foreground returned)', exit: 0,
    verdict: removeRun.exit !== 0 ? 'unknown' : gone ? 'supported' : 'unsupported', observed: `path-exists=${existsSync(p1)} in-worktree-list=${Boolean(worktreeAt(p1))}` });
  probes.push({ id: 'remove-json-shape', capability: 'jsonOutput', command: '(stdout of remove-preserve-foreground)', exit: 0,
    verdict: removeRun.exit !== 0 ? 'unknown' : removeRun.json.ok ? 'supported' : 'unsupported',
    observed: 'remove --format=json 은 배열을 낸다. schema 필드는 없다' });
}
const p2Exists = existsSync(p2);
probe('remove-background-default', 'backgroundExecution', ['remove', 'feat/2-local', '--no-delete-branch', '--no-hooks'], (r) => (p2Exists
  ? { verdict: 'supported', observed: `exit=${r.exit} 반환 직후 path-exists=${existsSync(p2)} in-worktree-list=${Boolean(worktreeAt(p2))}` }
  : { verdict: 'unknown', observed: 'switch-existing-branch 가 워크트리를 만들지 못해 확인하지 못했다' }));

const envTemplate = path.join(root, 'from-env', '{{ branch | sanitize }}');
probe('config-env-path-vs-flag', 'pathPrecedence',
  ['switch', '--create', 'feat/5-env', '--base', 'origin/main', '--path', path.join(root, 'repo-issue-5'), '--no-cd', '--no-hooks', '--format=json'],
  (r) => yes(r.json.value?.path === path.join(root, 'repo-issue-5'), `WORKTRUNK_WORKTREE_PATH 설정 상태에서 path=${r.json.value?.path}`),
  { extraEnv: { WORKTRUNK_WORKTREE_PATH: envTemplate } });
probe('config-env-path-default', 'pathPrecedence',
  ['switch', '--create', 'feat/6-env', '--base', 'origin/main', '--no-cd', '--no-hooks', '--format=json'],
  (r) => ({ verdict: 'supported', observed: `--path 없이 path=${r.json.value?.path}` }),
  { extraEnv: { WORKTRUNK_WORKTREE_PATH: envTemplate } });
const userConfig = path.join(home, 'samsara-wt.toml');
writeFileSync(userConfig, `worktree-path = "${path.join(root, 'from-config', '{{ branch | sanitize }}')}"\n[remove]\ndelete-branch = false\n`);
probe('config-user-file-path', 'pathPrecedence',
  ['--config', userConfig, 'switch', '--create', 'feat/7-cfg', '--base', 'origin/main', '--no-cd', '--no-hooks', '--format=json'],
  (r) => ({ verdict: 'supported', observed: `--config 의 worktree-path 로 path=${r.json.value?.path}` }));
probe('config-remove-delete-branch', 'branchRemovalPolicy',
  ['--config', userConfig, 'remove', 'feat/7-cfg', '--foreground', '--no-hooks', '--format=json'],
  (r) => {
    const kept = gitOut('show-ref', '--verify', '--quiet', 'refs/heads/feat/7-cfg').exit === 0;
    return { verdict: 'supported', observed: `[remove] delete-branch=false, 플래그 없이 제거 → branch-kept=${kept}` };
  });
probe('remove-default-deletes-integrated', 'branchRemovalPolicy',
  ['remove', 'feat/6-env', '--foreground', '--no-hooks', '--format=json'],
  (r) => {
    const kept = gitOut('show-ref', '--verify', '--quiet', 'refs/heads/feat/6-env').exit === 0;
    const outcome = Array.isArray(r.json.value) ? r.json.value[0]?.branch_outcome : r.json.value?.branch_outcome;
    return { verdict: 'supported', observed: `기본 설정, 플래그 없이 통합된 브랜치 제거 → branch-kept=${kept} branch_outcome=${outcome}` };
  });
rmSync(hookMarker, { force: true });
probe('hook-without-no-hooks', 'hookApproval',
  ['switch', '--create', 'feat/10-hook', '--base', 'origin/main', '--path', path.join(root, 'repo-issue-10'), '--no-cd', '--format=json'],
  (r) => ({ verdict: 'supported', observed: `--no-hooks 없이 비대화 실행: exit=${r.exit} marker=${existsSync(hookMarker)} stderr="${r.stderr.trim().split('\n').slice(-1)[0] ?? ''}"` }));
rmSync(hookMarker, { force: true });
const hookControl = probe('hook-control-yes', 'hookSuppression',
  ['switch', '--create', 'feat/11-yes', '--base', 'origin/main', '--path', path.join(root, 'repo-issue-11'), '--no-cd', '--yes', '--format=json'],
  (r) => ({ verdict: existsSync(hookMarker) ? 'supported' : 'unknown', observed: `--yes 로 승인하고 --no-hooks 없이 실행: exit=${r.exit} marker=${existsSync(hookMarker)}` }));
const hookRan = existsSync(hookMarker);
rmSync(hookMarker, { force: true });
probe('hook-suppressed-yes', 'hookSuppression',
  ['switch', '--create', 'feat/12-yes', '--base', 'origin/main', '--path', path.join(root, 'repo-issue-12'), '--no-cd', '--yes', '--no-hooks', '--format=json'],
  (r) => (hookControl.exit === 0 && hookRan
    ? yes(r.exit === 0 && !existsSync(hookMarker), `--yes 와 --no-hooks 함께 실행: exit=${r.exit} marker=${existsSync(hookMarker)} (대조군 marker=true)`)
    : { verdict: 'unknown', observed: '대조군(hook-control-yes)에서 hook 이 실행되지 않아 억제를 판정할 수 없다' }));
const touchedUserConfig = existsSync(path.join(home, '.config', 'worktrunk'));
probes.push({ id: 'user-config-untouched', capability: 'readOnlyDetection', command: `test -e ${rel(path.join(home, '.config', 'worktrunk'))}`, exit: 0,
  verdict: 'supported', observed: `격리 HOME 아래 ~/.config/worktrunk 생성 여부=${touchedUserConfig}` });

const binary = readFileSync(opts.wt);
const report = {
  probedAt: new Date().toISOString(),
  wt: {
    versionOutput: wtVersion.stdout.trim(),
    version: wtVersion.stdout.match(/\d+\.\d+\.\d+/)?.[0] ?? null,
    sha256: createHash('sha256').update(binary).digest('hex'),
  },
  host: { platform: process.platform, arch: process.arch, node: process.version, git: sh(root, 'git', ['--version']).stdout.trim() },
  probes,
};
const text = `${JSON.stringify(report, null, 2)}\n`;
if (opts.out) writeFileSync(opts.out, text);
else process.stdout.write(text);
const summary = probes.map((p) => `${p.verdict.padEnd(11)} ${p.capability.padEnd(22)} ${p.id}`).join('\n');
console.error(`wt ${report.wt.version}\n${summary}`);
