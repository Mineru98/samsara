#!/usr/bin/env node
// 워크트리 생성을 실제 SIGKILL·SIGTERM 으로 끊은 뒤 다시 실행했을 때의 관측 로그.
//   node .issue/205/evidence/probe.mjs <issue-start.mjs 경로>
// PATH 앞에 둔 git wrapper 가 정해진 순간에 issue-start 프로세스(부모)를 죽인다.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const SCRIPT = path.resolve(process.argv[2]);
const scripts = path.dirname(SCRIPT);
const journal = await import(path.join(scripts, 'issue-journal.mjs'));
const recovery = existsSync(path.join(scripts, 'issue-recovery.mjs')) ? await import(path.join(scripts, 'issue-recovery.mjs')) : null;
const REAL_GIT = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
const BRANCH = 'fix/129-herdr-tab';

const WRAPPER = `#!/bin/sh
REAL=${REAL_GIT}
case "$SAMSARA_FAULT" in
after-branch)
  if [ "$1" = worktree ] && [ "$2" = add ]; then
    shift 2; [ "$1" = --track ] && shift
    if [ "$1" = -b ]; then "$REAL" branch "$2" "$4" >/dev/null 2>&1; kill -9 $PPID; exit 137; fi
    exec "$REAL" worktree add "$@"
  fi;;
after-add)
  if [ "$1" = worktree ] && [ "$2" = add ]; then "$REAL" "$@"; kill -\${SAMSARA_FAULT_SIGNAL:-9} $PPID; exit 137; fi;;
before-metadata)
  if [ "$1" = worktree ] && [ "$2" = add ]; then "$REAL" "$@"; s=$?; [ $s = 0 ] && : > "$SAMSARA_FAULT_MARK"; exit $s; fi
  if [ "$1" = worktree ] && [ "$2" = list ] && [ -e "$SAMSARA_FAULT_MARK" ]; then rm -f "$SAMSARA_FAULT_MARK"; "$REAL" "$@"; kill -9 $PPID; exit 137; fi;;
fail-status)
  if [ "$1" = status ] || [ "$2" = status ]; then echo "fatal: injected" >&2; exit 128; fi;;
esac
exec "$REAL" "$@"
`;

function sh(cwd, cmd, args, env) {
  const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8' });
  return { code: r.status ?? `signal ${r.signal}`, out: r.stdout ?? '', err: r.stderr ?? '' };
}

function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), 'probe-205-'));
  const home = path.join(dir, 'home');
  const bin = path.join(dir, 'bin');
  mkdirSync(path.join(home, '.issue'), { recursive: true });
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'git'), WRAPPER);
  chmodSync(path.join(bin, 'git'), 0o755);
  writeFileSync(path.join(home, '.issue', 'settings.json'), '{"worktree":{"layout":"sibling"}}\n');
  const env = {
    ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, SAMSARA_FAULT_MARK: path.join(dir, 'mark'),
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
  };
  const repo = path.join(dir, 'repo');
  const g = (...args) => sh(repo, REAL_GIT, args, env);
  sh(dir, REAL_GIT, ['init', '-q', '--bare', '-b', 'main', path.join(dir, 'origin.git')], env);
  sh(dir, REAL_GIT, ['init', '-q', '-b', 'main', repo], env);
  writeFileSync(path.join(repo, '.gitignore'), '.issue/**\n');
  writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  g('add', '-A'); g('commit', '-qm', 'init');
  g('remote', 'add', 'origin', path.join(dir, 'origin.git'));
  g('push', '-q', 'origin', 'main'); g('fetch', '-q', 'origin'); g('remote', 'set-head', 'origin', 'main');
  mkdirSync(path.join(repo, '.issue/129'), { recursive: true });
  writeFileSync(path.join(repo, '.issue/129/issue.json'), JSON.stringify({ number: 129, labels: [{ name: 'bug' }], body: '본문\n' }));
  writeFileSync(path.join(repo, '.issue/settings.json'), JSON.stringify({ git: { baseBranch: 'main' } }));
  const wt = path.join(dir, 'repo-issue-129');
  const run = (fault, ...args) => sh(repo, process.execPath, [SCRIPT, 'worktree', '129', '--slug', 'herdr-tab', '--no-status', ...args],
    { ...env, ...(fault ? { SAMSARA_FAULT: fault.name, SAMSARA_FAULT_SIGNAL: fault.signal ?? '9' } : {}) });
  return { dir, repo, wt, g, run, env };
}

function summarize(label, r) {
  const lines = `${r.out}\n${r.err}`.split('\n');
  const keep = lines.filter((l) => /^(RECOVERY|WORKTREE_PATH=)|✗|ERROR|✓|알 수 없는/.test(l)).map((l) => `      ${l.trim()}`);
  return [`    ${label}: exit=${r.code}`, ...keep].join('\n');
}

function state(f) {
  const branches = f.g('for-each-ref', '--format=%(refname:short)', 'refs/heads/fix/').out.trim().split('\n').filter(Boolean);
  const wts = f.g('worktree', 'list', '--porcelain').out.split('\n').filter((l) => l === `branch refs/heads/${BRANCH}`).length;
  let ops;
  try {
    ops = journal.listOperations(f.repo).map((o) => (o.record ? `${o.record.status}${o.record.errorCode ? `(${o.record.errorCode})` : ''}` : `unreadable(${o.error})`));
  } catch (error) {
    ops = [`journal 읽기 실패 ${error.message}`];
  }
  return [
    `    branches=${branches.length} [${branches.join(', ')}] worktrees(${BRANCH})=${wts} path=${existsSync(f.wt)}`,
    `    metadata=${existsSync(path.join(f.wt, '.issue/129/issue.json'))} journal=[${ops.join(', ')}]`,
  ].join('\n');
}

function rerun(f, out) {
  const r = f.run(null);
  out.push(summarize('재실행', r));
  if (r.code === 7) out.push(summarize('재실행 --recover', f.run(null, '--recover')));
}

const scenarios = [
  ['S1 브랜치 생성 후 SIGKILL', (f, out) => {
    out.push(summarize('중단 실행', f.run({ name: 'after-branch' })));
    out.push(state(f));
    rerun(f, out);
  }],
  ['S2 worktree add 후 SIGKILL', (f, out) => {
    out.push(summarize('중단 실행', f.run({ name: 'after-add' })));
    out.push(state(f));
    rerun(f, out);
  }],
  ['S3 메타데이터 복사 전 SIGKILL', (f, out) => {
    out.push(summarize('중단 실행', f.run({ name: 'before-metadata' })));
    out.push(state(f));
    rerun(f, out);
  }],
  ['S4 브랜치 생성 후 중단, 다른 주체가 브랜치에 커밋', (f, out) => {
    out.push(summarize('중단 실행', f.run({ name: 'after-branch' })));
    const tree = f.g('rev-parse', `${BRANCH}^{tree}`).out.trim();
    const sha = f.g('commit-tree', tree, '-p', BRANCH, '-m', 'other agent').out.trim();
    f.g('update-ref', `refs/heads/${BRANCH}`, sha);
    out.push(`    외부 커밋 ${sha.slice(0, 7)}`);
    rerun(f, out);
    out.push(summarize('재실행 --recover(직접)', f.run(null, '--recover')));
    out.push(`    브랜치 HEAD 유지=${f.g('rev-parse', BRANCH).out.trim() === sha}`);
    out.push(state(f));
  }],
  ['S5 worktree add 후 중단, 사용자가 워크트리 파일 수정(dirty)', (f, out) => {
    out.push(summarize('중단 실행', f.run({ name: 'after-add' })));
    writeFileSync(path.join(f.wt, 'a.txt'), 'user edit\n');
    rerun(f, out);
    out.push(summarize('재실행 --recover(직접)', f.run(null, '--recover')));
    out.push(`    사용자 변경 보존=${readFileSync(path.join(f.wt, 'a.txt'), 'utf8') === 'user edit\n'}`);
    out.push(state(f));
  }],
  ['S6 worktree add 후 중단, 재실행 때 git status 조회 실패', (f, out) => {
    out.push(summarize('중단 실행', f.run({ name: 'after-add' })));
    const r = sh(f.repo, process.execPath, [SCRIPT, 'worktree', '129', '--slug', 'herdr-tab', '--no-status'], { ...f.env, SAMSARA_FAULT: 'fail-status' });
    out.push(summarize('재실행(status 실패)', r));
    out.push(state(f));
  }],
  ['S7 worktree add 후 SIGTERM', (f, out) => {
    out.push(summarize('중단 실행', f.run({ name: 'after-add', signal: 'TERM' })));
    out.push(state(f));
    rerun(f, out);
  }],
  ['S8 생성 완료 뒤 completed 기록 실패로 interrupted(PROCESS_EXITED) 가 남음', (f, out) => {
    const ok = f.run(null);
    out.push(summarize('정상 생성', ok));
    for (const name of journal.listOperations(f.repo).map((o) => o.record?.operationId).filter(Boolean)) {
      rmSync(path.join(journal.journalDir(f.repo), `${name}.json`));
    }
    const head = f.g('rev-parse', BRANCH).out.trim();
    let op = journal.beginOperation({
      cwd: f.repo, operationType: 'worktree-create', idempotencyKey: `worktree-create:129:${BRANCH}`,
      issueId: 129, provider: 'native', branch: BRANCH, worktreePath: f.wt, creationMode: 'new-branch',
    });
    op = journal.transition(op, 'prepared');
    op = journal.transition(op, 'running', { expectedBaseSha: head });
    journal.transition(op, 'interrupted', { errorCode: 'PROCESS_EXITED' });
    out.push(state(f));
    rerun(f, out);
  }],
];

const out = [`probe ${SCRIPT}`, `recovery 모듈: ${recovery ? '있음' : '없음'}`, ''];
for (const [name, fn] of scenarios) {
  const f = fixture();
  out.push(name);
  try {
    fn(f, out);
    out.push('  최종', state(f));
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
  out.push('');
}

out.push('S9 checkpoint ref 전송');
if (!recovery?.createCheckpoint) out.push('    checkpoint API 없음');
else {
  const f = fixture();
  try {
    const head = f.g('rev-parse', 'HEAD').out.trim();
    const ref = recovery.createCheckpoint(f.repo, { issueId: 129, operationId: 'probe-op', sha: head });
    out.push(`    생성 ${ref}`);
    f.g('branch', '-q', '-u', 'origin/main', 'main');
    for (const args of [['push'], ['push', '--all'], ['push', '--mirror']]) {
      const remote = path.join(f.dir, `remote-${args.length}-${args.at(-1).replace(/^--/, '')}.git`);
      sh(f.dir, REAL_GIT, ['init', '-q', '--bare', remote], f.env);
      f.g('remote', 'set-url', 'origin', remote);
      const r = f.g(...args);
      const refs = sh(remote, REAL_GIT, ['for-each-ref', '--format=%(refname)', 'refs/samsara/'], f.env).out.trim();
      out.push(`    git ${args.join(' ')}: exit=${r.code} 원격 refs/samsara=${refs || '없음'}`);
    }
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
}
console.log(out.join('\n'));
