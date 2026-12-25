import '../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

/*
 * 이슈 #356. docs/architecture/0.4.0/19-error-code-map.md 의 "CLI 출력 규칙"을 진입점마다 실행해 확인한다.
 * gh·herdr 는 호출 기록만 남기고 실패하는 가짜로 바꿔 외부 호출이 없게 한다.
 */

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 인자 없음이 정상 실행(scan·dry-run)인 CLI 는 none 을 false 로 둔다. */
const NODE_CLIS = [
  ['skills/issue-create/scripts/issue-create.mjs', true],
  ['skills/issue-plan/scripts/issue-plan.mjs', true],
  ['skills/issue-start/scripts/issue-start.mjs', true],
  ['skills/issue-end/scripts/issue-end.mjs', true],
  ['skills/issue-merge/scripts/issue-merge.mjs', true],
  ['skills/issue-review/scripts/issue-review.mjs', true],
  ['skills/issue-version/scripts/issue-version.mjs', true],
  ['skills/gh-setup/scripts/gh-env.mjs', true],
  ['skills/github-issue-pr-convention/scripts/convention.mjs', false],
  ['skills/issue-create/scripts/attribution-cleanup.mjs', false],
  ['tools/shared/capture.mjs', false],
];
const HERDR_SCRIPTS = ['end-tab', 'handle', 'merge-launch', 'start-finish', 'start-tab', 'watch', 'watch-tab'];

function sandbox(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cli-usage-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = path.join(dir, 'calls.log');
  writeFileSync(log, '');
  for (const name of ['gh', 'herdr']) {
    const bin = path.join(dir, name);
    writeFileSync(bin, `#!/bin/sh\necho "${name} $*" >>"${log}"\nexit 1\n`);
    chmodSync(bin, 0o755);
  }
  const env = { ...process.env, HOME: dir, PATH: `${dir}${path.delimiter}${process.env.PATH}` };
  const run = (cmd, args, cwd = repo) => spawnSync(cmd, args, { cwd, env, encoding: 'utf8', input: '' });
  return { run, calls: () => readFileSync(log, 'utf8') };
}

test('Node CLI 는 --help·-h 를 stdout·exit 0 으로, 인자 없음·모르는 명령을 원인 한 줄·사용법·exit 2 로 낸다', (t) => {
  const { run } = sandbox(t);
  for (const [script, needsCommand] of NODE_CLIS) {
    for (const flag of ['--help', '-h']) {
      const r = run('node', [script, flag]);
      assert.equal(r.status, 0, `${script} ${flag}: ${r.stderr}`);
      assert.match(r.stdout, /^사용법:/m, `${script} ${flag}`);
      assert.equal(r.stderr, '', `${script} ${flag}`);
    }
    const bogus = run('node', [script, 'bogus-cmd']);
    assert.equal(bogus.status, 2, `${script} bogus-cmd: ${bogus.stderr}`);
    assert.match(bogus.stderr, /^✗ .*bogus-cmd/, script);
    assert.match(bogus.stderr, /^사용법:/m, script);
    if (!needsCommand) continue;
    const none = run('node', [script]);
    assert.equal(none.status, 2, `${script}: ${none.stderr}`);
    assert.equal(none.stdout, '', script);
    assert.match(none.stderr, /^✗ 명령이 필요하다\n\n사용법:/, script);
  }
});

test('usage 에 overview·phase 가 있고 overview 의 숫자 아닌 인자는 번호 오류다', (t) => {
  const { run } = sandbox(t);
  assert.match(run('node', ['skills/issue-start/scripts/issue-start.mjs', '--help']).stdout, /issue-start\.mjs overview <issue-number>/);
  for (const skill of ['issue-start', 'issue-end', 'issue-merge']) {
    const script = `skills/${skill}/scripts/${skill}.mjs`;
    assert.match(run('node', [script, '--help']).stdout, /phase --request/, skill);
    const phase = run('node', [script, 'phase']);
    assert.equal(phase.status, 2, skill);
    assert.match(phase.stderr, /^✗ PHASE_(USAGE|REQUEST_INVALID): .*--request <JSON 파일의 절대 경로>/, skill);
  }
  for (const sub of ['phase', 'agent-launch']) {
    for (const flag of ['--help', '-h']) {
      const help = run('node', ['skills/issue-start/scripts/issue-start.mjs', sub, flag]);
      assert.equal(help.status, 0, `${sub} ${flag}: ${help.stderr}`);
      assert.match(help.stdout, new RegExp(`^사용법: node issue-start\\.mjs ${sub} `), `${sub} ${flag}`);
      assert.equal(help.stderr, '', `${sub} ${flag}`);
    }
  }
  const r = run('node', ['skills/issue-start/scripts/issue-start.mjs', 'overview', 'abc']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /이슈 번호가 아니다: abc/);
});

test('issue-start phase --request 와 --help 를 함께 주면 요청을 처리하지 않고 사용법을 낸다', (t) => {
  const { run, calls } = sandbox(t);
  const missing = path.join(os.tmpdir(), `cli-usage-missing-${process.pid}`, 'request.json');
  const r = run('node', ['skills/issue-start/scripts/issue-start.mjs', 'phase', '--request', missing, '--help']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^사용법: node issue-start\.mjs phase /);
  assert.equal(r.stderr, '');
  assert.equal(calls(), '');
});

test('상태 인자가 없거나 틀리면 undefined 대신 가능한 값을 알린다', (t) => {
  const { run } = sandbox(t);
  for (const skill of ['issue-create', 'issue-start', 'issue-end', 'issue-merge']) {
    const missing = run('node', [`skills/${skill}/scripts/${skill}.mjs`, 'status', '7']);
    assert.equal(missing.status, 2, skill);
    assert.match(missing.stderr, /^✗ 상태 전환 실패: 상태가 필요하다 \(가능: open\|plan\|in-process\|review\|close\)\n\n사용법:/, skill);
    assert.doesNotMatch(missing.stderr + missing.stdout, /undefined/, skill);
  }
  for (const skill of ['issue-create', 'issue-start', 'issue-end', 'issue-merge']) {
    const bad = run('node', [`skills/${skill}/scripts/${skill}.mjs`, 'status', 'abc', 'open']);
    assert.equal(bad.status, 2, skill);
    assert.match(bad.stderr, /^✗ 상태 전환 실패: 이슈 번호가 아니다: abc\n\n사용법:/, skill);
  }
  const wrong = run('node', ['skills/issue-merge/scripts/issue-merge.mjs', 'status', '7', 'bogus']);
  assert.match(wrong.stderr, /모르는 상태: bogus \(가능: /);
});

test('스킬 CLI 는 명령마다 받지 않는 옵션을 이름과 받는 옵션으로 알리고 아무것도 하지 않은 채 exit 2 로 끝낸다', (t) => {
  const { run, calls } = sandbox(t);
  const start = 'skills/issue-start/scripts/issue-start.mjs';
  const end = 'skills/issue-end/scripts/issue-end.mjs';
  const merge = 'skills/issue-merge/scripts/issue-merge.mjs';
  const cases = [
    [start, 'status', '1', 'open'], [start, 'overview', '1'], [start, 'base'], [start, 'worktree', '1'],
    [end, 'context'], [end, 'sync-base'], [end, 'status', '1', 'open'], [end, 'init'], [end, 'urls'], [end, 'branch-push'],
    [merge, 'status', '1', 'open'], [merge, 'candidates', '--base', 'main'], [merge, 'schedule', '--base', 'main'],
    [merge, 'schedule', 'hold', '--base', 'main', '--pr', '1', '--clear'],
    ['skills/issue-version/scripts/issue-version.mjs', 'current'], ['skills/gh-setup/scripts/gh-env.mjs', 'status'],
  ];
  for (const [script, ...args] of cases) {
    const r = run('node', [script, ...args, '--bogus-opt']);
    const label = `${path.basename(script)} ${args.join(' ')}`;
    assert.equal(r.status, 2, `${label}: ${r.stderr}`);
    assert.equal(r.stdout, '', label);
    assert.match(r.stderr, /^✗ (INVALID_REQUEST: )?[a-z-]+( [a-z]+)? 가 받지 않는 옵션이다: --bogus-opt \(받는 옵션: [^)]+\)\n/, label);
  }
  const typo = run('node', [end, 'pure-tree', '--issue', '9', '--remvoe']);
  assert.equal(typo.status, 2, typo.stderr);
  assert.match(typo.stderr, /^✗ pure-tree 가 받지 않는 옵션이다: --remvoe \(받는 옵션: --issue --ref --remove --base\)\n\n사용법:/);
  assert.equal(calls(), '', 'gh·herdr 를 부르지 않는다');
});

test('잘못된 값·읽지 못한 파일·빠진 값은 받은 값을 담은 원인과 exit 2 로 알리고 USAGE 라벨을 쓰지 않는다', (t) => {
  const { run } = sandbox(t);
  const merge = 'skills/issue-merge/scripts/issue-merge.mjs';
  const ci = run('node', [merge, 'ci', '--set', 'bogus']);
  assert.equal(ci.status, 2);
  assert.match(ci.stderr, /^✗ --set 은 none 또는 present 다: bogus\n\n사용법:/);

  const missing = path.join(os.tmpdir(), `cli-usage-none-${process.pid}`);
  const resolver = run('node', [merge, 'resolver', 'run', '--worktree', repo, '--step', '1', '--prompt-file', missing, '--out', missing, '--runner', 'codex', '--dry-run']);
  assert.equal(resolver.status, 2);
  assert.equal(resolver.stdout, '');
  assert.equal(resolver.stderr, `✗ --prompt-file 을 읽지 못했다 (파일이 없다): ${missing}\n`);

  for (const [args, cause] of [
    [['candidates'], '--base <branch> 가 필요하다.'],
    [['candidates', 'abc'], 'candidates 는 위치 인자를 받지 않는다: abc'],
    [['candidates', '--base'], '--base 에 값이 필요하다'],
    [['schedule', 'hold', '--base', 'main', '--pr', '1'], '--reason <사유> 또는 --clear 가 필요하다.'],
    [['candidates', '--base', '--live', '1'], '--base 에 값이 필요하다'],
    [['candidates', '--base', '--typo'], 'candidates 가 받지 않는 옵션이다: --typo (받는 옵션: --base --live --owned --merging)'],
    [['schedule', 'hold', '--base', 'main', '--pr', '--bogus', '--reason', 'x'], 'schedule hold 가 받지 않는 옵션이다: --bogus (받는 옵션: --base --pr --reason --clear)'],
    [['schedule', 'hold', '--base', 'main', '--pr', '1', '--reason', '--no-ff', '--bogus'], 'schedule hold 가 받지 않는 옵션이다: --bogus (받는 옵션: --base --pr --reason --clear)'],
    [['schedule', 'mark', '--base', 'main', '--pr', '1', '--status', 'bogus'], '--status 는 preflight | resolving | reviewing | awaiting-approval 중 하나여야 한다: bogus'],
    [['external-merged', '--close', '20:120'], 'external-merged --close 는 목록에 나온 <이슈 URL> <PR URL> 짝이 필요하다: 20:120'],
  ]) {
    const r = run('node', [merge, ...args]);
    assert.equal(r.status, 2, args.join(' '));
    assert.equal(r.stderr.split('\n').slice(0, 3).join('\n'), `✗ ${cause}\n\n사용법: node issue-merge.mjs <inventory|base-tree|plan-dir|preflight|resolve|resolver|ci|approve|merge|close|unblocked|deps|candidates|schedule|status|cleanup|cleanup-merged|sync-base|close-parents|external-merged|phase> [options]`, args.join(' '));
  }

  for (const sub of ['worktree', 'fetch']) {
    const r = run('node', ['skills/issue-start/scripts/issue-start.mjs', sub, 'abc']);
    assert.equal(r.status, 2, sub);
    assert.match(r.stderr, /^✗ 이슈 번호가 아니다: abc /, sub);
  }
  const launch = run('node', ['skills/issue-start/scripts/issue-start.mjs', 'agent-launch']);
  assert.equal(launch.status, 2);
  assert.match(launch.stderr, /^AGENT_LAUNCH=error code=INVALID_REQUEST .*\n\n사용법: node issue-start\.mjs agent-launch /);
  assert.doesNotMatch(launch.stderr, /usage:/);
});

test('값 옵션 뒤에 값이 없으면 다음 옵션을 값으로 삼키지 않고 원인·사용법·exit 2 로 멈추며 브랜치·gh 를 건드리지 않는다', (t) => {
  const { run, calls } = sandbox(t);
  const work = mkdtempSync(path.join(os.tmpdir(), 'cli-usage-work-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const gitIn = (...args) => spawnSync('git', ['-C', work, ...args], { encoding: 'utf8' });
  gitIn('init', '-q', '-b', 'main');
  gitIn('-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init');
  const node = (script, args) => run('node', [path.join(repo, script), ...args], work);
  const branches = () => gitIn('branch', '--list').stdout;
  const before = branches();
  const start = 'skills/issue-start/scripts/issue-start.mjs';
  const A = '--allow-pending-predecessors';
  for (const [args, cause] of [
    [['worktree', '62', '--slug', '--dry-run', A], '--slug 에 값이 필요하다'],
    [['worktree', '62', '--slug', A, '--dry-run'], '--slug 에 값이 필요하다'],
    [['worktree', '62', '--dry-run', '--slug'], '--slug 에 값이 필요하다'],
    [['worktree', '62', '--base', '--dry-run', A], '--base 에 값이 필요하다'],
    [['worktree', '62', '--path', '--dry-run', A], '--path 에 값이 필요하다'],
    [['worktree', '62', '--branch', '--dry-run', A], '--branch 에 값이 필요하다'],
    [['worktree', '62', '--prefix', '--dry-run', A], '--prefix 에 값이 필요하다'],
    [['worktree', '62', '--slug', 'ok', '--dismiss', '--dry-run', A], '--dismiss 에 값이 필요하다'],
    [['worktree', '62', '--slug', 'ok', '--dismiss', '-x', '--dry-run', A], '--dismiss 는 operationId 를 받는다: -x'],
    [['worktree', '62', '--layout', 'bogus', '--dry-run', A], '알 수 없는 배치: bogus (가능: sibling, children)'],
    [['base', '--set'], '--set 에 값이 필요하다'],
    [['fetch', '62', '--repo', '--dry-run'], '--repo 에 값이 필요하다'],
  ]) {
    const r = node(start, args);
    assert.equal(r.status, 2, args.join(' '));
    assert.equal(r.stdout, '', args.join(' '));
    assert.match(r.stderr, new RegExp(`^✗ ${cause.replace(/[()]/g, '\\$&')}\n\n사용법:`), args.join(' '));
  }
  const end = node('skills/issue-end/scripts/issue-end.mjs', ['mirror', '--issue', '62', '--base', '--push']);
  assert.equal(end.status, 2);
  assert.match(end.stderr, /^✗ mirror 옵션에 값이 필요하다: --base\n\n사용법:/);
  const cleanup = node('skills/issue-merge/scripts/issue-merge.mjs', ['cleanup', '--worktree', path.join(work, 'nope'), '--branch', '--dry-run']);
  assert.equal(cleanup.status, 2);
  assert.match(cleanup.stderr, /^✗ cleanup 옵션에 값이 필요하다: --branch\n\n사용법:/);
  assert.equal(branches(), before, '브랜치가 그대로다');
  assert.equal(gitIn('worktree', 'list').stdout.trim().split('\n').length, 1, '워크트리가 그대로다');
  assert.equal(calls(), '', 'gh 를 부르지 않는다');
});

test('빈 문자열 값은 값이 빠진 것으로 보고 기본값으로 진행하지 않으며, 잘못된 브랜치 이름은 받은 값과 exit 2 로 거부한다', (t) => {
  const { run, calls } = sandbox(t);
  const work = mkdtempSync(path.join(os.tmpdir(), 'cli-usage-empty-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const gitIn = (...args) => spawnSync('git', ['-C', work, ...args], { encoding: 'utf8' });
  gitIn('init', '-q', '-b', 'main');
  gitIn('-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init');
  const state = () => `${gitIn('branch', '--list').stdout}|${gitIn('worktree', 'list').stdout}`;
  const before = state();
  const start = 'skills/issue-start/scripts/issue-start.mjs';
  const end = 'skills/issue-end/scripts/issue-end.mjs';
  const merge = 'skills/issue-merge/scripts/issue-merge.mjs';
  for (const [script, args, cause] of [
    [end, ['context', '--base', ''], 'context 옵션에 값이 필요하다: --base'],
    [end, ['commit-check', '--base', ''], 'commit-check 옵션에 값이 필요하다: --base'],
    [end, ['pure-tree', '--issue', '9', '--ref', ''], 'pure-tree 옵션에 값이 필요하다: --ref'],
    [merge, ['inventory', '--base', ''], 'inventory 옵션에 값이 필요하다: --base'],
    [merge, ['candidates', '--base', ''], '--base 에 값이 필요하다'],
    [start, ['worktree', '20', '--slug', '', '--dry-run', '--allow-pending-predecessors'], '--slug 에 값이 필요하다'],
    ['skills/issue-version/scripts/issue-version.mjs', ['notes', '--from', ''], '--from 에 값이 필요하다'],
    [start, ['base', '--set', ''], '--set 에 값이 필요하다'],
    [start, ['base', '--default', ''], '--default 에 값이 필요하다'],
    [start, ['base', '--set', 'a b'], '--set 에 올바른 브랜치 이름이 필요하다: a b'],
    [start, ['base', '--set', 'x..y'], '--set 에 올바른 브랜치 이름이 필요하다: x..y'],
  ]) {
    const r = run('node', [path.join(repo, script), ...args], work);
    const label = args.map((a) => (a === '' ? "''" : a)).join(' ');
    assert.equal(r.status, 2, `${label}: ${r.stderr}`);
    assert.equal(r.stdout, '', label);
    assert.match(r.stderr, new RegExp(`^✗ ${cause.replace(/[().]/g, '\\$&')}\n\n사용법`), label);
  }
  assert.equal(state(), before, '브랜치·워크트리가 그대로다');
  assert.equal(calls(), '', 'gh 를 부르지 않는다');
});

test('번호·실행 계열·대기 시간 값이 틀리면 외부 호출 전에 받은 값을 담은 원인과 exit 2 로 알린다', (t) => {
  const { run, calls } = sandbox(t);
  const merge = 'skills/issue-merge/scripts/issue-merge.mjs';
  for (const [args, cause] of [
    [['candidates', '--base', 'main', '--live', '0'], '이슈 번호가 아니다: 0 (--live·--owned 는 1 이상의 숫자만 받는다)'],
    [['candidates', '--base', 'main', '--owned', '99999999999999999999'], '이슈 번호가 아니다: 99999999999999999999 (--live·--owned 는 1 이상의 숫자만 받는다)'],
    [['schedule', '--base', 'main', '--live', '99999999999999999999'], '이슈 번호가 아니다: 99999999999999999999 (--live·--owned 는 1 이상의 숫자만 받는다)'],
    [['schedule', '--base', 'main', '--owned', '0'], '이슈 번호가 아니다: 0 (--live·--owned 는 1 이상의 숫자만 받는다)'],
    [['schedule', 'release', '--base', 'main', '--owned', '0'], '이슈 번호가 아니다: 0 (--live·--owned 는 1 이상의 숫자만 받는다)'],
    [['schedule', 'hold', '--base', 'main', '--pr', 'abc', '--reason', 'x'], 'PR 번호가 아니다: abc (--pr 는 1 이상의 숫자만 받는다)'],
    [['schedule', 'release', '--base', 'main', '--pr', '0'], 'PR 번호가 아니다: 0 (--pr 는 1 이상의 숫자만 받는다)'],
    [['resolver', 'ladder', '--runner', 'bogus'], '알 수 없는 실행 계열: bogus (가능: codex, claude, agy)'],
    [['resolver', 'runner', '--set', 'bogus'], '알 수 없는 실행 계열: bogus (가능: codex, claude, agy)'],
  ]) {
    const r = run('node', [merge, ...args]);
    assert.equal(r.status, 2, args.join(' '));
    assert.equal(r.stdout, '', args.join(' '));
    assert.ok(r.stderr.startsWith(`✗ ${cause}\n\n사용법:`), `${args.join(' ')}: ${r.stderr.split('\n')[0]}`);
  }
  for (const [args, cause] of [
    [['--wait-ms', 'abc'], '--wait-ms 는 0 이상의 정수(밀리초)다: abc'],
    [['--wait-ms', '-5'], '--wait-ms 는 0 이상의 정수(밀리초)다: -5'],
    [['--wait-ms'], '--wait-ms 에 값이 필요하다 (0 이상의 정수, 밀리초)'],
    [['--observed-at', 'abc'], '--observed-at 는 0 이상의 정수(epoch 밀리초)다: abc'],
  ]) {
    const r = run('node', ['skills/issue-start/scripts/issue-start.mjs', 'agent-launch', 'qa-x', ...args, '--', 'true']);
    assert.equal(r.status, 2, args.join(' '));
    assert.equal(r.stderr.split('\n')[0], `AGENT_LAUNCH=error code=INVALID_REQUEST ${cause}`, args.join(' '));
  }
  assert.equal(calls(), '', 'gh 를 부르지 않는다');
});

test('issue-version set·bump·issue-review record·phase 의 인자 오류는 받은 값과 사용법 블록을 낸다', (t) => {
  const { run } = sandbox(t);
  const version = 'skills/issue-version/scripts/issue-version.mjs';
  for (const [script, args, cause] of [
    [version, ['set', '01.2.3'], '버전은 X.Y.Z 또는 vX.Y.Z 형식이어야 한다 (각 자리는 선행 0 없는 안전 정수): 01.2.3'],
    [version, ['set'], '버전이 필요하다 (X.Y.Z 또는 vX.Y.Z)'],
    [version, ['bump', 'bogus'], '단계는 major | minor | patch 중 하나여야 한다: bogus'],
    [version, ['bump'], '단계가 필요하다 (가능: major | minor | patch)'],
    ['skills/issue-review/scripts/issue-review.mjs', ['record'], '--input <findings.json> 이 필요하다'],
    ['skills/issue-review/scripts/issue-review.mjs', ['skip', '--issue', 'abc', '--reason', '--no-verify 를 쓴 사유'], '--issue 는 1 이상의 이슈 번호여야 한다: abc'],
    ['skills/issue-start/scripts/issue-start.mjs', ['phase'], 'PHASE_USAGE: phase 에는 --request <JSON 파일의 절대 경로> 하나만 준다'],
  ]) {
    const r = run('node', [script, ...args]);
    assert.equal(r.status, 2, args.join(' '));
    assert.ok(r.stderr.startsWith(`✗ ${cause}\n\n사용법`), `${args.join(' ')}: ${r.stderr.split('\n')[0]}`);
  }
});

test('observe 명령의 잘못된 요청은 gh 를 부르지 않고 원인·사용법 블록·exit 2 로, --json 은 JSON 계약대로 낸다', (t) => {
  const { run, calls } = sandbox(t);
  const start = 'skills/issue-start/scripts/issue-start.mjs';
  for (const [args, cause] of [
    [['overview', '0'], 'INVALID_REQUEST: 이슈 번호가 아니다: 0 (overview <이슈 번호>...)'],
    [['overview', '99999999999999999999'], 'INVALID_REQUEST: 이슈 번호가 아니다: 99999999999999999999 (overview <이슈 번호>...)'],
    [['overview', 'abc'], 'INVALID_REQUEST: 이슈 번호가 아니다: abc (overview <이슈 번호>...)'],
    [['overview', '5', '--bogus'], 'INVALID_REQUEST: overview 가 받지 않는 옵션이다: --bogus (받는 옵션: --json --offline --mermaid)'],
    [['agents', '--issue', '0'], 'INVALID_REQUEST: --issue 의 값이 올바르지 않다: 0'],
    [['agents', '--for', '--issue', '5'], 'INVALID_REQUEST: --for 의 값이 올바르지 않다: --issue'],
    ...['doctor', 'operations', 'locks', 'worktrees', 'queue'].map((command) => [[command, '--bogus'], `INVALID_REQUEST: ${command} 가 받지 않는 옵션이다: --bogus`]),
  ]) {
    const r = run('node', [start, ...args]);
    assert.equal(r.status, 2, args.join(' '));
    assert.equal(r.stdout, '', args.join(' '));
    assert.ok(r.stderr.startsWith(`✗ ${cause}`), `${args.join(' ')}: ${r.stderr.split('\n')[0]}`);
    assert.match(r.stderr, /\n\n사용법:\n {2}node issue-start\.mjs operations/, args.join(' '));
  }
  for (const args of [['overview', '0', '--json'], ['agents', '--for', '--json']]) {
    const json = run('node', [start, ...args]);
    assert.equal(json.status, 2, args.join(' '));
    assert.equal(json.stderr, '', args.join(' '));
    assert.equal(JSON.parse(json.stdout).error.code, 'INVALID_REQUEST', args.join(' '));
  }
  assert.match(JSON.parse(run('node', [start, 'agents', '--for', '--json']).stdout).error.message, /^--for 의 값이 올바르지 않다: --json$/);
  assert.equal(calls(), '', 'gh 를 부르지 않는다');
});

test('모든 스킬 CLI 의 값 옵션은 값이 빠지면 다음 옵션을 삼키지 않고, 허용 밖 값은 받은 값과 함께 사용법·exit 2 로 거부한다', (t) => {
  const { run, calls } = sandbox(t);
  const work = mkdtempSync(path.join(os.tmpdir(), 'cli-usage-values-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  spawnSync('git', ['-C', work, 'init', '-q', '-b', 'main']);
  const create = 'skills/issue-create/scripts/issue-create.mjs';
  const version = 'skills/issue-version/scripts/issue-version.mjs';
  const conv = 'skills/github-issue-pr-convention/scripts/convention.mjs';
  const watchdog = 'skills/issue-watch/scripts/watchdog.sh';
  const wd = ['--repo', work, '--version', '1.2.3', '--orch', 'o', '--workspace', 'w1'];
  const body = ['create', '--title', 't', '--body-file', 'b.md'];
  for (const [script, args, cause] of [
    ['skills/issue-plan/scripts/issue-plan.mjs', ['resolve', 'plan.json', 'P01', '--adopt'], '--adopt 에 1 이상의 안전한 정수 번호가 필요하다'],
    ['skills/issue-plan/scripts/issue-plan.mjs', ['resolve', 'plan.json', 'P01', '--adopt', '--discard'], '--adopt 에 1 이상의 안전한 정수 번호가 필요하다'],
    ['skills/issue-plan/scripts/issue-plan.mjs', ['resolve', 'plan.json', 'P01', '--adopt', ''], '--adopt 에 1 이상의 안전한 정수 번호가 필요하다'],
    [create, ['create', '--title', '--dry-run'], '--title 에 값이 필요하다'],
    [create, [...body, '--label', '--dry-run'], '--label 에 값이 필요하다'],
    [create, [...body, '--assignee', '--dry-run'], '--assignee 에 값이 필요하다'],
    [create, ['label', '5', '--remove-label', '--dry-run'], '--remove-label 에 값이 필요하다'],
    [create, ['search', 'q', '--limit', '--repo', 'o/n'], '--limit 에 값이 필요하다'],
    [create, ['ensure-label', 'x', '--color', '--desc', 'd'], '--color 에 값이 필요하다'],
    [create, ['search', 'q', '--limit', '0'], '--limit 는 1 이상의 정수다: 0'],
    [create, ['unlabeled', '--state', 'bogus'], '--state 는 open|closed|all 중 하나다: bogus'],
    [create, ['ensure-label', 'x', '--color', 'zzz'], '--color 는 6자리 16진 색이다(예: d73a4a): zzz'],
    [create, [...body, '--bump', 'bogus', '--dry-run'], '--bump 은 patch | minor | major 중 하나여야 한다: bogus'],
    ['skills/issue-start/scripts/issue-start.mjs', ['guard', '--message', '--issue', '1'], '--message 에 값이 필요하다'],
    ['skills/issue-start/scripts/issue-start.mjs', ['environment', '1', '--approve-hook', 'h', '--timeout', 'abc'], '--timeout 은 1~86400 사이 정수(초)다: abc'],
    ['skills/issue-start/scripts/issue-start.mjs', ['commit-check', '--scanner', 'bogus'], '알 수 없는 scanner: bogus (가능: auto, builtin, gitleaks)'],
    ['skills/issue-end/scripts/issue-end.mjs', ['commit-check', '--issue', '1', '--scanner', 'bogus'], '알 수 없는 scanner: bogus (가능: auto, builtin, gitleaks)'],
    [version, ['notes', '--from', '--to', 'HEAD'], '--from 에 값이 필요하다'],
    [version, ['notes', '--version', '--out', 'n.md'], '--version 에 값이 필요하다'],
    [version, ['notes', '--out'], '--out 에 값이 필요하다'],
    [version, ['notes', '--version', 'bogus'], '--version 은 X.Y.Z 또는 vX.Y.Z 형식이어야 한다 (각 자리는 선행 0 없는 안전 정수): bogus'],
    ['skills/issue-review/scripts/issue-review.mjs', ['skip', '--issue', '0', '--reason', 'x'], '--issue 는 1 이상의 이슈 번호여야 한다: 0'],
    ['skills/issue-merge/scripts/issue-merge.mjs', ['resolver', 'run', '--runner', 'bogus'], '알 수 없는 실행 계열: bogus (가능: codex, claude, agy)'],
    [conv, ['scan', '--flavor', '--cwd', '.'], '--flavor 에 값이 필요하다'],
    [conv, ['scan', '--cwd', '--flavor', 'claude'], '--cwd 에 값이 필요하다'],
    [conv, ['scan', '--flavor', 'bogus'], '--flavor 는 claude|codex|both 중 하나다: bogus'],
    [watchdog, ['--repo', '--version', '1.2.3', '--orch', 'o', '--workspace', 'w1'], '--repo 에 값이 필요하다'],
    [watchdog, [...wd, '--interval', '--rounds', '1'], '--interval 에 값이 필요하다'],
    [watchdog, [...wd, '--interval', 'abc'], '--interval 는 1 이상의 정수다: abc'],
    [watchdog, [...wd, '--issues', 'x1'], '--issues 에 이슈 번호가 아닌 값이 있다: x1'],
  ]) {
    const r = run(script.endsWith('.sh') ? 'bash' : 'node', [path.join(repo, script), ...args], work);
    assert.equal(r.status, 2, args.join(' '));
    assert.equal(r.stderr.split('\n')[0], `✗ ${cause}`, args.join(' '));
    assert.match(r.stderr, /^사용법/m, args.join(' '));
  }
  assert.equal(calls(), '', 'gh·herdr 를 부르지 않는다');

  const token = FAKE_TOKEN;
  const masked = run('bash', [path.join(repo, watchdog), ...wd, '--interval', token], work);
  assert.equal(masked.stderr.split('\n')[0], '✗ --interval 는 1 이상의 정수다: [REDACTED]');

  for (const [args, passed] of [
    [['unlabeled', '--state', 'closed', '--limit', '3'], 'issue list --state closed --limit 3'],
    [['search', 'q', '--limit', '5'], '--limit 5'],
    [['ensure-label', 'x', '--color', '#d73a4a', '--desc', 'd'], '#d73a4a'],
  ]) {
    run('node', [path.join(repo, create), ...args], work);
    assert.ok(calls().includes(passed), `${args.join(' ')} 는 값을 그대로 gh 에 넘긴다: ${calls()}`);
  }
});

test('상태 전환 실패는 exit 0·STATUS_FAILED=1 을 유지하고 stderr 에 gh 가 낸 원인과 다음 행동을 낸다', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cli-usage-status-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, 'gh'), '#!/bin/sh\necho "GraphQL: Could not resolve to an Issue with the number of 999. (repository.issue)" >&2\nexit 1\n');
  chmodSync(path.join(dir, 'gh'), 0o755);
  const env = { ...process.env, HOME: dir, PATH: `${dir}${path.delimiter}${process.env.PATH}` };
  for (const skill of ['issue-create', 'issue-start', 'issue-end', 'issue-merge']) {
    const r = spawnSync('node', [`skills/${skill}/scripts/${skill}.mjs`, 'status', '999', 'open'], { cwd: repo, env, encoding: 'utf8', input: '' });
    assert.equal(r.status, 0, skill);
    assert.equal(r.stdout, 'STATUS_FAILED=1\n', skill);
    const [cause, next, ...rest] = r.stderr.trimEnd().split('\n');
    assert.match(cause, /^✗ 상태 전환 실패: .*GraphQL: Could not resolve to an Issue with the number of 999/, skill);
    assert.match(next, /흐름은 막지 않았다\. .*gh auth status.*다시 실행한다\.$/, skill);
    assert.deepEqual(rest, [], skill);
  }
});

const FAKE_TOKEN = ['ghp', `QAsecret${'x'.repeat(30)}`].join('_');

test('상태 전환 실패 원인은 gh 오류에 섞인 토큰을 가린다 (이슈 편집 실패·라벨 읽기 실패)', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cli-usage-status-token-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, 'gh'), `#!/bin/sh
if [ "$FAKE_GH" = edit ]; then
  case "$*" in "issue view"*) echo '{"number":7,"state":"OPEN","labels":[{"name":"status:plan"}]}'; exit 0;; "label"*) exit 0;; esac
fi
echo "HTTP 401: Bad credentials (Authorization: token $GH_TOKEN) GITHUB_TOKEN=$GH_TOKEN" >&2
exit 1
`);
  chmodSync(path.join(dir, 'gh'), 0o755);
  for (const [mode, prefix] of [['edit', '✗ 상태 전환 실패: HTTP 401: Bad credentials'], ['view', '✗ 상태 전환 실패: 이슈 라벨을 읽지 못했다: HTTP 401: Bad credentials']]) {
    const env = { ...process.env, HOME: dir, FAKE_GH: mode, GH_TOKEN: FAKE_TOKEN, PATH: `${dir}${path.delimiter}${process.env.PATH}` };
    for (const skill of ['issue-create', 'issue-start', 'issue-end', 'issue-merge']) {
      const r = spawnSync('node', [`skills/${skill}/scripts/${skill}.mjs`, 'status', '7', 'review'], { cwd: repo, env, encoding: 'utf8', input: '' });
      assert.equal(r.status, 0, `${mode} ${skill}`);
      assert.equal(r.stdout, 'STATUS_FAILED=1\n', `${mode} ${skill}`);
      const cause = r.stderr.split('\n')[0];
      assert.ok(cause.startsWith(prefix), `${mode} ${skill}: ${cause}`);
      assert.match(cause, /\[REDACTED\]/, `${mode} ${skill}`);
      assert.ok(!r.stderr.includes(FAKE_TOKEN), `${mode} ${skill}: ${r.stderr}`);
    }
  }
});

test('받은 값을 되돌려 보여 주는 인자 오류는 토큰 모양 값을 가린다', (t) => {
  const { run } = sandbox(t);
  const T = FAKE_TOKEN;
  const cases = [
    ['skills/issue-start/scripts/issue-start.mjs', 'worktree', T], ['skills/issue-start/scripts/issue-start.mjs', T],
    ['skills/issue-start/scripts/issue-start.mjs', 'fetch', '1', `--${T}`], ['skills/issue-start/scripts/issue-start.mjs', 'agent-launch', 'a', `--${T}`],
    ['skills/issue-end/scripts/issue-end.mjs', T], ['skills/issue-end/scripts/issue-end.mjs', 'status', T, 'open'],
    ['skills/issue-end/scripts/issue-end.mjs', 'context', `--${T}`], ['skills/issue-end/scripts/issue-end.mjs', 'context', T],
    ['skills/issue-end/scripts/issue-end.mjs', 'init', '--issue', T],
    ['skills/issue-merge/scripts/issue-merge.mjs', T], ['skills/issue-merge/scripts/issue-merge.mjs', 'ci', '--set', T],
    ['skills/issue-merge/scripts/issue-merge.mjs', 'deps', T], ['skills/issue-merge/scripts/issue-merge.mjs', 'resolver', 'runner', '--set', T],
    ['skills/issue-merge/scripts/issue-merge.mjs', 'approve', '--operation', T],
    ['skills/issue-create/scripts/issue-create.mjs', T], ['skills/issue-create/scripts/issue-create.mjs', 'status', T, 'open'],
    ['skills/issue-create/scripts/attribution-cleanup.mjs', T],
    ['skills/issue-version/scripts/issue-version.mjs', T], ['skills/issue-review/scripts/issue-review.mjs', T],
    ['skills/gh-setup/scripts/gh-env.mjs', T], ['skills/gh-setup/scripts/gh-env.mjs', 'plan', '--os', T],
    ['skills/gh-setup/scripts/gh-env.mjs', 'plan', '--distro', T], ['skills/gh-setup/scripts/gh-env.mjs', 'config', 'set', T, 'a'],
    ['skills/github-issue-pr-convention/scripts/convention.mjs', T], ['skills/issue-start/scripts/capture.mjs', `--${T}`],
  ];
  for (const args of cases) {
    const r = run('node', args);
    const label = args.join(' ').replace(T, '<token>');
    assert.notEqual(r.status, 0, label);
    assert.ok(!(r.stdout + r.stderr).includes(T), `${label}: ${r.stdout}${r.stderr}`);
    assert.match(r.stdout + r.stderr, /\[REDACTED\]/, label);
  }
});

test('스킬 스크립트는 ERROR: 접두어로 출력하지 않는다', () => {
  const r = spawnSync('git', ['grep', '-nE', String.raw`(console\.(error|warn|log)|stderr\.write)\(.?ERROR:`, '--', 'skills/*.mjs', 'tools/*.mjs', ':!*.test.mjs'],
    { cwd: repo, encoding: 'utf8' });
  assert.equal(r.stdout, '');
});

test('herdr-orch 스크립트는 인자 없음·--help 에 한국어 사용법과 exit 2 를 내고 herdr 를 부르지 않는다', (t) => {
  const { run, calls } = sandbox(t);
  for (const name of HERDR_SCRIPTS) {
    for (const args of [[], ['--help']]) {
      const r = run('bash', [`skills/herdr-orch/scripts/${name}.sh`, ...args]);
      assert.equal(r.status, 2, `${name} ${args}: ${r.stderr}`);
      assert.match(r.stderr, new RegExp(`^사용법: .*${name}\\.sh`), name);
    }
  }
  assert.equal(calls(), '');
});

test('gh-env 는 허용값 밖 --os 와 빈 배열 값을 거부하고 비배열 키는 바꿀 곳을 알린다', (t) => {
  const { run } = sandbox(t);
  const impls = [['node', 'skills/gh-setup/scripts/gh-env.mjs']];
  if (spawnSync('python3', ['--version']).status === 0) impls.push(['python3', 'skills/gh-setup/scripts/gh_env.py']);
  for (const [cmd, script] of impls) {
    for (const value of ['darwin', 'plan9']) {
      const r = run(cmd, [script, 'plan', '--os', value]);
      assert.equal(r.status, 2, `${script} ${value}`);
      assert.match(r.stderr, new RegExp(`--os 는 macos\\|linux\\|wsl\\|windows 중 하나다: ${value}`));
      assert.equal(r.stdout, '');
    }
    const missing = run(cmd, [script, 'plan', '--os']);
    assert.equal(missing.status, 2, script);
    assert.match(missing.stderr, /--os 에 값이 필요하다/);
    const empty = run(cmd, [script, 'config', 'set', 'terminals', ' , ']);
    assert.equal(empty.status, 2, script);
    assert.match(empty.stderr, /terminals 에 값이 하나 이상 필요하다/);
    const other = run(cmd, [script, 'config', 'set', 'merge.noCi', 'maybe']);
    assert.equal(other.status, 2, script);
    assert.match(other.stderr, /issue-merge ci --set/);
  }
});

test('issue-review record 는 없는 커밋·없는 입력·깨진 JSON 을 원인대로 알린다', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cli-usage-review-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  git('init', '-q');
  writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  writeFileSync(path.join(dir, '.git', 'info', 'exclude'), '.issue/\nbad.json\n');
  writeFileSync(path.join(dir, 'bad.json'), 'not json');
  git('add', 'a.txt');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
  const head = git('rev-parse', 'HEAD').stdout.trim();
  const record = (target, input) => spawnSync('node', [path.join(repo, 'skills/issue-review/scripts/issue-review.mjs'),
    'record', '--issue', '7', '--target', target, '--input', input], { cwd: dir, encoding: 'utf8', env: { ...process.env, HOME: dir } });

  const sha = record('deadbeef', path.join(dir, 'bad.json'));
  assert.equal(sha.status, 2);
  assert.match(sha.stderr, /--target 의 커밋을 이 저장소에서 찾지 못했다: deadbeef/);
  const missing = record(head, path.join(dir, 'nope.json'));
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /--input 파일이 없다: .*nope\.json/);
  const bad = record(head, path.join(dir, 'bad.json'));
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /--input 파일이 JSON 이 아니다/);
  assert.doesNotMatch(missing.stderr + bad.stderr, /ENOENT|Unexpected token/);
});

const MAINTENANCE_SCRIPTS = ['platform-table', 'verify-distribution', 'build-shared-modules', 'build-phase-capability-bundle', 'benchmark-worktree', 'probe-worktrunk'];

/** child_process 호출을 SPAWN_LOG 에 한 줄씩 남기는 --import 훅. 짧게 떴다 사라지는 자식도 놓치지 않는다. */
const SPAWN_HOOK = `import cp from 'node:child_process';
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
`;

/** 자기 프로세스 그룹에서 돌리고 끝나면 그룹째 정리한다. 잘못 고쳐 무거운 작업이 시작돼도 손자 프로세스가 남지 않는다. */
function runGroup(args, { cwd = repo, env, hook } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, hook ? ['--import', pathToFileURL(hook).href, ...args] : args,
      { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, 15_000);
    child.on('exit', (status, signal) => {
      clearTimeout(timer);
      try { process.kill(-child.pid, 'SIGKILL'); } catch {}
      resolve({ status, signal, stdout, stderr });
    });
  });
}

test('scripts/ 유지보수 CLI 는 --help·-h 를 무작업 stdout·exit 0 으로, 모르는 옵션을 원인·사용법·exit 2 로 낸다', async (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'cli-usage-scripts-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const hookDir = mkdtempSync(path.join(os.tmpdir(), 'cli-usage-hook-'));
  t.after(() => rmSync(hookDir, { recursive: true, force: true }));
  const hook = path.join(hookDir, 'spawn-log.mjs');
  const spawnLog = path.join(hookDir, 'spawn.log');
  writeFileSync(hook, SPAWN_HOOK);
  const env = { ...process.env, HOME: tmp, TMPDIR: tmp, SPAWN_LOG: spawnLog };
  const git = (...args) => {
    const result = spawnSync('git', ['--no-optional-locks', ...args], { cwd: repo, encoding: 'utf8' });
    assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.error ?? result.signal ?? ''} ${result.stderr}`);
    return result.stdout;
  };
  const tracked = git('ls-files', '-z').split('\0').filter(Boolean);
  const mtimes = () => tracked.map((f) => { try { return statSync(path.join(repo, f)).mtimeMs; } catch { return -1; } }).join(',');
  const status = () => git('status', '--porcelain', '--untracked-files=all');
  const before = mtimes();
  const statusBefore = status();
  for (const name of MAINTENANCE_SCRIPTS) {
    const script = `scripts/${name}.mjs`;
    for (const flag of ['--help', '-h']) {
      writeFileSync(spawnLog, '');
      const r = await runGroup([script, flag], { env, hook });
      assert.equal(r.status, 0, `${script} ${flag}: ${r.signal ?? ''} ${r.stderr}`);
      assert.match(r.stdout, /^사용법: node scripts\//, `${script} ${flag}`);
      assert.equal(r.stderr, '', `${script} ${flag}`);
      assert.equal(readFileSync(spawnLog, 'utf8'), '', `${script} ${flag} 는 자식 프로세스를 띄우지 않는다`);
    }
    writeFileSync(spawnLog, '');
    const bogus = await runGroup([script, '--bogus-opt'], { env, hook });
    assert.equal(bogus.status, 2, `${script} --bogus-opt: ${bogus.signal ?? ''} ${bogus.stderr}`);
    assert.match(bogus.stderr, /^✗ 알 수 없는 옵션: --bogus-opt\n\n사용법:/, script);
    assert.equal(bogus.stdout, '', script);
    assert.equal(readFileSync(spawnLog, 'utf8'), '', `${script} --bogus-opt 는 자식 프로세스를 띄우지 않는다`);
  }
  assert.equal(mtimes(), before, '추적 파일을 다시 쓰지 않는다');
  assert.equal(status(), statusBefore, '저장소에 새 파일이나 변경을 남기지 않는다');
  assert.deepEqual(readdirSync(tmp), [], 'TMPDIR 에 남긴 것이 없다');
});

test('저장소 밖 platform-table 과 없는 wt 를 받은 probe-worktrunk 는 스택 없이 한 줄로 알린다', async (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'cli-usage-outside-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const env = { ...process.env, HOME: tmp, TMPDIR: tmp, GIT_CEILING_DIRECTORIES: tmp };
  const outside = await runGroup([path.join(repo, 'scripts/platform-table.mjs'), '--check'], { cwd: tmp, env });
  assert.equal(outside.status, 1, outside.stderr);
  assert.equal(outside.stderr, `✗ git 저장소 안에서 실행해야 한다: ${realpathSync(tmp)}\n`);
  const bare = path.join(tmp, 'bare');
  spawnSync('git', ['init', '-q', bare]);
  const noTable = await runGroup([path.join(repo, 'scripts/platform-table.mjs'), '--check'], { cwd: bare, env });
  assert.equal(noTable.status, 1, noTable.stderr);
  assert.equal(noTable.stderr, `✗ docs/platforms.md 가 없다: ${path.join(realpathSync(bare), 'docs/platforms.md')}\n`);
  rmSync(bare, { recursive: true, force: true });
  const probe = await runGroup(['scripts/probe-worktrunk.mjs', '--wt', path.join(tmp, 'nope', 'wt')], { env });
  assert.equal(probe.status, 1, probe.stderr);
  assert.equal(probe.stderr, `✗ wt 실행 파일이 없다: ${path.join(tmp, 'nope', 'wt')}\n`);
  assert.deepEqual(readdirSync(tmp), [], 'TMPDIR 에 남긴 것이 없다');
});

test('phase 요청 오류는 코드는 영어 그대로, 원인은 받은 값을 담은 한국어로 낸다', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cli-usage-phase-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const checkpoint = { attempt: 1, id: 'cp1' };
  const cases = [
    ['issue-merge', { apiVersion: 'issue-phase/v1', checkpoint, contractId: 'bogus-contract', data: {}, phaseId: 'issue-merge.inventory' }, /지원하지 않는 contractId 다: bogus-contract/],
    ['issue-merge', { apiVersion: 'issue-phase/v1', checkpoint, contractId: 'issue-merge-phase-api-v1', data: { bogusField: 1 }, phaseId: 'issue-merge.inventory' }, /모르는 data 속성이다: bogusField/],
    ['issue-start', { apiVersion: 'issue-phase/v1', checkpoint, contractId: 'bogus-contract', input: {}, phaseId: 'issue-start.fetch' }, /의 키는 정확히 .* 여야 한다/],
    ['issue-end', { apiVersion: 'issue-phase/v1', contractId: 'issue-end-phase-api-v1' }, /request 의 키는 정확히 apiVersion, checkpoint, contractId, input, phaseId 여야 한다/],
  ];
  for (const [i, [skill, body, reason]] of cases.entries()) {
    const file = path.join(dir, `${i}.json`);
    writeFileSync(file, JSON.stringify(body));
    const r = spawnSync('node', [`skills/${skill}/scripts/${skill}.mjs`, 'phase', '--request', file], { cwd: repo, encoding: 'utf8', env: { ...process.env, HOME: dir } });
    assert.equal(r.status, 2, `${skill} ${i}: ${r.stderr}`);
    assert.match(r.stderr, /^✗ [A-Z_]+: /, `${skill} ${i}`);
    assert.match(r.stderr, reason, `${skill} ${i}`);
    assert.doesNotMatch(r.stderr, /\b(Unsupported|Unknown|must|exactly)\b/, `${skill} ${i}`);
  }
});

test('phase 요청 파일을 읽지 못하거나 값이 빠지면 Node 원문·undefined 없이 한국어 원인과 exit 2 로 알린다', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cli-usage-phase-read-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const deep = path.join(dir, 'deep.json');
  writeFileSync(deep, '['.repeat(20000));
  const noIssue = path.join(dir, 'no-issue.json');
  writeFileSync(noIssue, JSON.stringify({
    apiVersion: 'issue-phase/v1',
    checkpoint: { attempt: 1, id: 'cp1' },
    contractId: 'issue-merge-phase-api-v1',
    data: { action: 'cleanup', autoProceed: true, worktree: '/nope' },
    phaseId: 'issue-merge.close-cleanup',
  }));
  const cases = [['issue-merge', noIssue, /issue 가 필요하다/]];
  for (const skill of ['issue-start', 'issue-merge', 'issue-end']) {
    cases.push(
      [skill, path.join(dir, 'missing.json'), /--request 파일이 없다: .*missing\.json$/m],
      [skill, dir, /--request 경로가 파일이 아니라 폴더다: /],
      [skill, deep, /중첩이 256 단계를 넘는다/],
    );
  }
  for (const [skill, file, reason] of cases) {
    const r = spawnSync('node', [`skills/${skill}/scripts/${skill}.mjs`, 'phase', '--request', file], { cwd: repo, encoding: 'utf8', env: { ...process.env, HOME: dir } });
    const label = `${skill} ${path.basename(file)}`;
    assert.equal(r.status, 2, `${label}: ${r.stderr}`);
    assert.equal(r.stdout, '', label);
    assert.match(r.stderr, /^✗ [A-Z_]+: [^\n]+\n$/, label);
    assert.match(r.stderr, reason, label);
    assert.doesNotMatch(r.stderr, /ENOENT|EISDIR|no such file|illegal operation|undefined|Maximum call stack/, label);
    assert.doesNotMatch(r.stderr, /^✗ ([A-Z_]+): \1\b/, `${label}: 코드가 겹치지 않는다`);
  }
});

test('capture 는 모르는 옵션·값 없는 옵션·앞선 --box 없는 --box-label 을 사용법과 exit 2 로 알린다', (t) => {
  const { run } = sandbox(t);
  for (const [args, reason] of [
    [['--url', 'http://x', '--out', 'a.webp', '--bogus', 'y'], /알 수 없는 옵션: --bogus/],
    [['--url', 'http://x', '--out'], /--out 에 값이 필요하다/],
    [['--box-label', 'x', '--url', 'http://x', '--out', 'a.webp'], /--box-label 은 --box 또는 --box-rect 뒤에 와야 한다/],
    [['--box', '--full', '--url', 'http://x', '--out', 'a.webp'], /--box 에 값이 필요하다/],
    [['--url', 'http://x', '--out', 'a.webp', '--box-rect'], /--box-rect 에 값이 필요하다/],
    [['--box', 'main', '--box-label', '--url', 'http://x', '--out', 'a.webp'], /--box-label 에 값이 필요하다/],
    [['--box-rect', '-5,0,10,10', '--box', '-x', '--url', 'http://x', '--out', 'a.webp'], /--box 에 값이 필요하다/],
  ]) {
    const r = run('node', ['tools/shared/capture.mjs', ...args]);
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, new RegExp(`^✗ ${reason.source}\\n\\n사용법:`), args.join(' '));
    assert.equal(r.stdout, '', args.join(' '));
  }
});
