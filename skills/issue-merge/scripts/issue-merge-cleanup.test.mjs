import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import '../../../scripts/test-helpers/disable-herdr.mjs';
import { recordResolverPass } from './issue-merge-resolver.mjs';
import { canonicalJsonBytes } from './issue-phase-contract.mjs';

/*
 * 이슈 #185. `cleanup --dry-run` 이 묻지 않고 지워도 되는 워크트리만 `auto: true` 로 판정하는지,
 * `merge.autoProceed: false` 로 끄면 전부 질문으로 돌아가는지 가짜 gh 로 확인한다.
 */
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'issue-merge.mjs');

function sh(cwd, cmd, ...args) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `${cmd} ${args.join(' ')}: ${r.stderr}`);
}

function setup({ issueState = 'CLOSED', prState = 'MERGED', labels = [], settings } = {}) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'issue-merge-cleanup-'));
  const bin = path.join(tmp, 'bin');
  const repo = path.join(tmp, 'repo');
  const wt = path.join(tmp, 'wt');
  mkdirSync(bin);
  mkdirSync(repo);
  writeFileSync(path.join(bin, 'gh'), `#!/bin/sh
case "$1 $2" in
  "auth status") exit 0;;
  "issue view") echo '{"number":185,"state":"${issueState}","labels":${JSON.stringify(labels)}}';;
  "pr list") echo '[{"number":9,"state":"${prState}"}]';;
esac
exit 0
`);
  chmodSync(path.join(bin, 'gh'), 0o755);
  if (settings) {
    mkdirSync(path.join(tmp, '.issue'));
    writeFileSync(path.join(tmp, '.issue', 'settings.json'), JSON.stringify(settings));
  }

  sh(repo, 'git', 'init', '-q', '-b', 'main');
  sh(repo, 'git', '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base');
  sh(repo, 'git', 'worktree', 'add', '-q', '-b', 'feat/185-x', wt);

  const env = { ...process.env, HOME: tmp, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  const dryRun = (cwd = repo) => {
    const r = spawnSync('node', [SCRIPT, 'cleanup', '--worktree', wt, '--branch', 'feat/185-x', '--dry-run'], { cwd, env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  return { repo, wt, env, dryRun, cleanup: () => rmSync(tmp, { recursive: true, force: true }) };
}

test('merge 되고 닫힌 깨끗한 워크트리는 auto 이고 dry-run 은 지우지 않는다', () => {
  const t = setup();
  try {
    const r = t.dryRun();
    assert.equal(r.auto, true, JSON.stringify(r));
    assert.match(r.headSha, /^[0-9a-f]{40}$/, 'dry-run 은 판정한 HEAD 를 함께 낸다');
    assert.deepEqual(r.askReasons, []);
    assert.equal(r.autoProceed, true);
    assert.ok(existsSync(t.wt), 'dry-run 이 워크트리를 지우지 않는다');
  } finally {
    t.cleanup();
  }
});

test('조건 밖의 워크트리는 사유와 함께 질문으로 남는다', () => {
  const cases = [
    [{ issueState: 'OPEN' }, '이슈가 열려 있음'],
    [{ issueState: 'OPEN', labels: [{ name: 'status:close' }] }, '이슈가 열려 있음'],
    [{ prState: 'OPEN' }, 'PR 이 merge 되지 않음'],
    [{ settings: { merge: { autoProceed: false } } }, 'merge.autoProceed 가 false'],
    [{ settings: { merge: { autoProceed: 'no' } } }, 'merge.autoProceed 가 false'],
  ];
  for (const [opts, reason] of cases) {
    const t = setup(opts);
    try {
      const r = t.dryRun();
      assert.equal(r.auto, false, reason);
      assert.ok(r.askReasons.includes(reason), JSON.stringify(r.askReasons));
    } finally {
      t.cleanup();
    }
  }
});

test('미커밋 변경과 작업 중인 워크트리는 질문으로 남는다', () => {
  const t = setup();
  try {
    writeFileSync(path.join(t.wt, 'wip.txt'), 'wip\n');
    const dirty = t.dryRun();
    assert.equal(dirty.auto, false);
    assert.ok(dirty.askReasons.includes('미커밋 변경 있음'));

    rmSync(path.join(t.wt, 'wip.txt'));
    const here = t.dryRun(t.wt);
    assert.equal(here.auto, false);
    assert.ok(here.askReasons.includes('현재 작업 중인 워크트리'));
  } finally {
    t.cleanup();
  }
});

/**
 * Worktrunk v0.83.0 처럼 행동하는 가짜 wt. 제거는 git 으로 하고 받은 인자를 기록한다.
 * `SAMSARA_TEST_WT=<wt 경로>` 를 주면 setupRemote 가 이 대신 실제 wt 를 쓴다.
 */
function fakeWt(log, versionLine) {
  return `#!${process.execPath}
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const all = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, all.join(' ') + '\\n');
const at = all.indexOf('--config');
const args = at >= 0 ? all.filter((_, i) => i !== at && i !== at + 1) : all;
if (args.includes('--version')) { console.log(${JSON.stringify(versionLine)}); process.exit(0); }
if (args[0] !== 'remove') process.exit(2);
const branch = args[1];
const block = spawnSync('git', ['worktree', 'list', '--porcelain'], { encoding: 'utf8' }).stdout.split('\\n\\n')
  .find((b) => b.includes('branch refs/heads/' + branch));
const p = block.split('\\n')[0].slice('worktree '.length);
const r = spawnSync('git', ['worktree', 'remove', p], { encoding: 'utf8' });
if (r.status !== 0) { process.stderr.write(r.stderr); process.exit(1); }
console.log(JSON.stringify([{ kind: 'worktree', branch, path: p, branch_outcome: 'not_attempted', branch_checked_out_at: null }]));
`;
}

/*
 * 이슈 #237. bare origin 과 가짜 gh 로 원격 작업 브랜치 삭제 조건을 확인한다.
 */
function setupRemote({
  branch = 'feat/185-x', prState = 'MERGED', prBody = 'merged', issueBody = '', comments = [], prComments = [],
  pushAfterMerge = false, rejectDelete = false, prViewFails = false, noOrigin = false, wtName = 'wt', evidenceBranch = false,
  provider = 'native', wtVersion = 'wt v0.83.0', issueData = false, raceOnPrView = 0,
} = {}) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'issue-merge-remote-'));
  const bin = path.join(tmp, 'bin');
  const origin = path.join(tmp, 'origin.git');
  const repo = path.join(tmp, 'repo');
  const wt = path.join(tmp, wtName);
  mkdirSync(bin);
  sh(tmp, 'git', 'init', '-q', '--bare', '-b', 'main', origin);
  sh(tmp, 'git', 'clone', '-q', origin, repo);
  const commit = (cwd, m) => sh(cwd, 'git', '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', m);
  commit(repo, 'base');
  sh(repo, 'git', 'push', '-q', 'origin', 'main');
  sh(repo, 'git', 'worktree', 'add', '-q', '-b', branch, wt);
  commit(wt, 'work');
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: wt, encoding: 'utf8' }).stdout.trim();
  sh(wt, 'git', 'push', '-q', 'origin', branch);
  sh(repo, 'git', 'merge', '-q', '--ff-only', branch);
  if (evidenceBranch) {
    sh(repo, 'git', 'branch', 'evidence/issue-185', 'main');
    sh(repo, 'git', 'push', '-q', 'origin', 'evidence/issue-185');
  }
  if (pushAfterMerge) {
    commit(wt, 'after merge');
    sh(wt, 'git', 'push', '-q', 'origin', branch);
  }
  if (rejectDelete) {
    writeFileSync(path.join(origin, 'hooks', 'pre-receive'), '#!/bin/sh\necho "deletion denied" >&2\nexit 1\n');
    chmodSync(path.join(origin, 'hooks', 'pre-receive'), 0o755);
  }
  if (issueData) {
    writeFileSync(path.join(repo, '.git', 'info', 'exclude'), '.issue/\n');
    mkdirSync(path.join(wt, '.issue', '185'), { recursive: true });
    writeFileSync(path.join(wt, '.issue', '185', 'plan.md'), 'issue-start 가 복사한 사본\n');
  }
  const racer = path.join(tmp, 'racer');
  if (raceOnPrView) {
    sh(tmp, 'git', 'clone', '-q', '-b', branch, origin, racer);
    commit(racer, 'pushed by someone else');
  }
  const wtLog = path.join(tmp, 'wt.log');
  // provider 'default' 는 git.provider 를 적지 않는다(#435). native 는 장비의 wt 와 무관하도록 명시한다.
  if (provider !== 'default') {
    mkdirSync(path.join(tmp, '.issue'), { recursive: true });
    writeFileSync(path.join(tmp, '.issue', 'settings.json'), JSON.stringify({ git: { provider } }));
  }
  if (provider !== 'native') {
    writeFileSync(path.join(bin, 'wt'), process.env.SAMSARA_TEST_WT && !wtVersion.endsWith('0.80.0')
      ? `#!/bin/sh\necho "$@" >> '${wtLog}'\nexec '${process.env.SAMSARA_TEST_WT}' "$@"\n`
      : fakeWt(wtLog, wtVersion), { mode: 0o755 });
  }
  if (noOrigin) sh(repo, 'git', 'remote', 'remove', 'origin');
  const ghLog = path.join(tmp, 'gh.log');
  const baseSha = spawnSync('git', ['rev-parse', 'origin/main'], { cwd: repo, encoding: 'utf8' }).stdout.trim();
  const sha = (body) => body.replaceAll('<HEAD>', head).replaceAll('<BASE>', baseSha);
  const fill = (list) => list.map((body) => ({ body: sha(body) }));
  comments = comments.map(sha);
  const issueJson = JSON.stringify({ number: 185, state: 'CLOSED', body: issueBody, labels: [], comments: comments.map((body) => ({ body })) });
  writeFileSync(path.join(bin, 'gh'), `#!/bin/sh
echo "$@" >> '${ghLog}'
case "$1 $2" in
  "auth status") exit 0;;
  "issue view") cat <<'JSON'
${issueJson}
JSON
;;
  "pr list") echo '[{"number":9,"state":"${prState}"}]';;
  "pr view") ${raceOnPrView ? `n=$(cat '${tmp}/pr-view.count' 2>/dev/null || echo 0); n=$((n+1)); echo $n > '${tmp}/pr-view.count'
    [ "$n" = "${raceOnPrView}" ] && git -C '${racer}' push -q origin '${branch}'
` : ''}${prViewFails ? 'exit 1' : `cat <<'JSON'
${JSON.stringify({ headRefOid: head, body: sha(prBody), comments: fill(prComments) })}
JSON`}
;;
esac
exit 0
`);
  chmodSync(path.join(bin, 'gh'), 0o755);

  const env = { ...process.env, HOME: tmp, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  const exec = (...extra) => {
    const r = spawnSync('node', [SCRIPT, 'cleanup', '--worktree', wt, ...extra], { cwd: repo, env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  // exit code 와 출력을 그대로 돌려준다. held(exit 3) 를 보는 #208 테스트가 쓴다.
  const cli = (args, cwd = repo) => {
    const r = spawnSync('node', [SCRIPT, ...args], { cwd, env, encoding: 'utf8' });
    let json = null;
    try { json = JSON.parse(r.stdout); } catch { json = null; }
    return { code: r.status, json, stderr: r.stderr };
  };
  const runCleanup = (...extra) => exec('--branch', branch, ...extra);
  // #206: dry-run 이 auto 가 아닌 워크트리는 사용자 승인을 기록해야 지울 수 있다.
  const approve = (...extra) => {
    const r = spawnSync('node', [SCRIPT, 'approve', '--operation', 'worktree-cleanup', '--worktree', wt, ...extra], { cwd: repo, env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
  };
  const deleteRemote = () => sh(repo, 'git', 'push', '-q', 'origin', '--delete', branch);
  const remoteHas = () => spawnSync('git', ['ls-remote', origin, `refs/heads/${branch}`], { encoding: 'utf8' }).stdout.trim() !== '';
  const localHas = () => spawnSync('git', ['branch', '--list', branch], { cwd: repo, encoding: 'utf8' }).stdout.trim() !== '';
  const ghCalls = () => (existsSync(ghLog) ? readFileSync(ghLog, 'utf8').split('\n').filter(Boolean) : []);
  const refHas = (ref) => spawnSync('git', ['show-ref', '--verify', '--quiet', ref], { cwd: repo }).status === 0;
  const remoteRefHas = (name) => spawnSync('git', ['ls-remote', origin, `refs/heads/${name}`], { encoding: 'utf8' }).stdout.trim() !== '';
  const remoteHead = () => spawnSync('git', ['ls-remote', origin, `refs/heads/${branch}`], { encoding: 'utf8' }).stdout.split(/\s/)[0];
  const wtCalls = () => (existsSync(wtLog) ? readFileSync(wtLog, 'utf8').split('\n').filter(Boolean) : []);
  return {
    tmp, repo, wt, head, exec, cli, runCleanup, approve, deleteRemote, remoteHas, localHas, ghCalls, refHas, remoteRefHas, remoteHead, wtCalls,
    cleanup: () => rmSync(tmp, { recursive: true, force: true }),
  };
}

test('조건을 통과한 작업 브랜치는 로컬과 원격에서 모두 지운다', () => {
  const t = setupRemote({ comments: [
    '![후](https://raw.githubusercontent.com/o/r/main/.issue/185/evidence/after/a.webp)',
    '[다른 브랜치](https://github.com/o/r/tree/feat/185-x.y)',
  ] });
  try {
    const dry = t.runCleanup('--dry-run');
    assert.equal(dry.auto, true, JSON.stringify(dry));
    assert.ok(t.remoteHas(), 'dry-run 은 원격을 지우지 않는다');

    const r = t.runCleanup();
    assert.equal(r.worktreeRemoved, true);
    assert.equal(r.branchDeleted, true);
    assert.equal(r.remoteBranchDeleted, true, JSON.stringify(r));
    assert.equal(r.remoteBranchReason, null);
    assert.equal(t.localHas(), false);
    assert.equal(t.remoteHas(), false);
  } finally {
    t.cleanup();
  }
});

test('#354 issue-end 가 남긴 pr-body.md 만 untracked 면 auto 이고 승인 없이 지운다', () => {
  for (const provider of ['native', 'worktrunk']) {
    const t = setupRemote({ provider });
    try {
      mkdirSync(path.join(t.wt, '.issue', '185', 'evidence'), { recursive: true });
      writeFileSync(path.join(t.wt, '.issue', '185', 'evidence', 'pr-body.md'), '본문\n');
      const dry = t.runCleanup('--dry-run');
      assert.equal(dry.auto, true, `${provider}: ${JSON.stringify(dry)}`);
      assert.deepEqual(dry.dirty, []);
      assert.deepEqual(dry.workFiles, ['.issue/185/evidence/pr-body.md']);

      const r = t.runCleanup();
      assert.equal(r.worktreeRemoved, true, `${provider}: ${JSON.stringify(r)}`);
      assert.equal(existsSync(t.wt), false);
      assert.equal(t.localHas(), false);
    } finally {
      t.cleanup();
    }
  }
});

test('#354 작업 파일 밖의 미커밋 변경은 작업 파일이 함께 있어도 질문으로 남는다', () => {
  const t = setupRemote();
  try {
    mkdirSync(path.join(t.wt, '.issue', '185', 'evidence'), { recursive: true });
    writeFileSync(path.join(t.wt, '.issue', '185', 'evidence', 'pr-body.md'), '본문\n');
    writeFileSync(path.join(t.wt, 'wip.txt'), 'wip\n');
    const dry = t.runCleanup('--dry-run');
    assert.equal(dry.auto, false);
    assert.deepEqual(dry.dirty, ['?? wip.txt']);
    assert.ok(dry.askReasons.includes('미커밋 변경 있음'), JSON.stringify(dry.askReasons));
  } finally {
    t.cleanup();
  }
});

test('#354 커밋 안 된 증거는 작업 파일이 아니라 pr-body.md 와 함께 있어도 승인 없이 지우지 않는다', () => {
  const t = setupRemote();
  try {
    const ev = path.join(t.wt, '.issue', '185', 'evidence');
    mkdirSync(path.join(ev, 'after'), { recursive: true });
    writeFileSync(path.join(ev, 'pr-body.md'), '본문\n');
    writeFileSync(path.join(ev, 'after', 'a.webp'), 'x');
    const dry = t.runCleanup('--dry-run');
    assert.equal(dry.auto, false);
    assert.deepEqual(dry.dirty, ['?? .issue/185/evidence/after/a.webp']);
    assert.deepEqual(dry.workFiles, ['.issue/185/evidence/pr-body.md']);

    const r = t.cli(['cleanup', '--worktree', t.wt]);
    assert.equal(r.code, 3, r.stderr);
    assert.ok(existsSync(path.join(ev, 'after', 'a.webp')));
    assert.ok(existsSync(path.join(ev, 'pr-body.md')), '멈추면 작업 파일도 건드리지 않는다');
  } finally {
    t.cleanup();
  }
});

test('#354 워크트리 HEAD 가 원격 브랜치와 다르면(push 안 된 커밋) 승인 없이 지우지 않는다', () => {
  const t = setupRemote();
  try {
    sh(t.wt, 'git', '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'local only');
    const dry = t.runCleanup('--dry-run');
    assert.equal(dry.auto, false);
    assert.notEqual(dry.headSha, dry.remoteHead);
    assert.deepEqual(dry.askReasons, ['워크트리 HEAD 가 원격 브랜치 HEAD 와 다름']);

    const r = t.cli(['cleanup', '--worktree', t.wt, '--head', dry.headSha]);
    assert.equal(r.code, 3, r.stderr);
    assert.equal(r.json.holdCode, 'CLEANUP_APPROVAL_REQUIRED');
    assert.ok(existsSync(t.wt));
    assert.ok(t.remoteHas());
  } finally {
    t.cleanup();
  }
});

test('#354 base 에도 merge 된 PR head 에도 없는 로컬 브랜치를 남기면 reason 에 사유를 적는다', () => {
  const t = setupRemote({ prViewFails: true });
  try {
    sh(t.repo, 'git', 'reset', '-q', '--hard', 'origin/main');
    t.deleteRemote();
    t.approve();
    const r = t.runCleanup();
    assert.equal(r.worktreeRemoved, true);
    assert.equal(r.branchDeleted, false);
    assert.ok(t.localHas());
    assert.match(r.reason, /^로컬 브랜치를 남김: .*not fully merged/);
  } finally {
    t.cleanup();
  }
});

test('워크트리 제거 명령이 실패하면 경로가 사라져도 로컬·원격 브랜치를 보존한다', () => {
  const t = setupRemote();
  try {
    const wrapper = path.join(t.tmp, 'bin', 'git');
    writeFileSync(wrapper, `#!/bin/sh
export PATH="\${PATH#*:}"
if [ "$1 $2" = "worktree remove" ]; then
  git "$@" || exit $?
  echo 'simulated failure after worktree removal' >&2
  exit 1
fi
exec git "$@"
`, { mode: 0o755 });

    const r = t.runCleanup();
    assert.equal(existsSync(t.wt), false, '실제 git 명령이 워크트리를 지웠다');
    assert.ok(t.localHas(), '로컬 브랜치가 남아 있다');
    assert.ok(t.remoteHas(), '원격 브랜치가 남아 있다');
    assert.deepEqual(
      [r.worktreeRemoved, r.branchDeleted, r.remoteBranchDeleted, r.verified, r.recoveryRequired, r.errorCode],
      [false, false, false, false, true, 'REMOVE_FAILED'],
    );
  } finally {
    t.cleanup();
  }
});

test('증거 URL 이 브랜치를 참조하거나 원격 HEAD 가 다르면 원격을 남기고 사유를 보고한다', () => {
  const cases = [
    [{ comments: ['![후](https://raw.githubusercontent.com/o/r/feat/185-x/.issue/185/evidence/after/a.webp)'] }, '증거 URL 이 원격 브랜치를 참조함'],
    [{ prBody: '[로그](https://github.com/o/r/blob/feat%2F185-x/log.txt)' }, '증거 URL 이 원격 브랜치를 참조함'],
    [{ comments: ['[로그](https://github.com/o/r/contents/log.txt?ref=feat/185-x)'] }, '증거 URL 이 원격 브랜치를 참조함'],
    [{ prBody: '[비교](https://github.com/o/r/compare/main...feat/185-x)' }, '증거 URL 이 원격 브랜치를 참조함'],
    [{ issueBody: '![후](https://github.com/o/r/raw/feat%2f185-x/a.webp)' }, '증거 URL 이 원격 브랜치를 참조함'],
    [{ prBody: '[비교](https://github.com/o/r/compare/feat/185-x...main)' }, '증거 URL 이 원격 브랜치를 참조함'],
    [{ comments: ['증거는 https://github.com/o/r/tree/feat/185-x.'] }, '증거 URL 이 원격 브랜치를 참조함'],
    [{ pushAfterMerge: true }, '원격 브랜치 HEAD 가 merge 된 head 와 다름'],
  ];
  for (const [opts, reason] of cases) {
    const t = setupRemote(opts);
    try {
      const dry = t.runCleanup('--dry-run');
      assert.equal(dry.auto, true, reason);
      assert.deepEqual(dry.askReasons, []);
      assert.ok(dry.remoteKeepReasons.includes(reason), JSON.stringify(dry.remoteKeepReasons));

      const r = t.runCleanup();
      assert.equal(r.worktreeRemoved, true);
      assert.equal(r.remoteBranchDeleted, false);
      assert.ok(r.remoteBranchReason.includes(reason), r.remoteBranchReason);
      assert.ok(t.remoteHas(), `${reason}: 원격 브랜치가 남아 있어야 한다`);
    } finally {
      t.cleanup();
    }
  }
});

test('evidence/issue-* 브랜치는 로컬과 원격 모두 지우지 않는다', () => {
  const t = setupRemote({ branch: 'evidence/issue-185' });
  try {
    t.approve();
    const r = t.runCleanup();
    assert.equal(r.branchDeleted, false);
    assert.ok(t.localHas());
    assert.equal(r.remoteBranchDeleted, false);
    assert.match(r.remoteBranchReason, /evidence\/issue-\*/);
    assert.ok(t.remoteHas());
  } finally {
    t.cleanup();
  }
});

test('원격 삭제가 실패해도 정리는 끝까지 진행하고 결과만 보고한다', () => {
  const t = setupRemote({ rejectDelete: true });
  try {
    const r = t.runCleanup();
    assert.equal(r.worktreeRemoved, true);
    assert.equal(r.branchDeleted, true);
    assert.equal(r.remoteBranchDeleted, false);
    assert.match(r.remoteBranchReason, /^원격 삭제 실패/);
    assert.equal(existsSync(t.wt), false);
    assert.ok(t.remoteHas());
  } finally {
    t.cleanup();
  }
});

test('--branch 없이 실행해도 워크트리의 브랜치로 원격을 판정한다', () => {
  const t = setupRemote({ comments: ['![후](https://raw.githubusercontent.com/o/r/feat/185-x/a.webp)'] });
  try {
    t.approve();
    const r = t.exec('--force');
    assert.equal(r.worktreeRemoved, true);
    assert.equal(r.remoteBranchDeleted, false);
    assert.equal(r.remoteBranchReason, '증거 URL 이 원격 브랜치를 참조함');
    assert.ok(t.remoteHas());
  } finally {
    t.cleanup();
  }
});

test('--branch 없이 조건을 통과하면 로컬과 원격 브랜치를 모두 지운다', () => {
  const t = setupRemote();
  try {
    const r = t.exec();
    assert.equal(r.worktreeRemoved, true);
    assert.equal(r.branchDeleted, true, JSON.stringify(r));
    assert.equal(r.remoteBranchDeleted, true, JSON.stringify(r));
    assert.equal(t.localHas(), false);
    assert.equal(t.remoteHas(), false);
    assert.ok(t.ghCalls().length > 0, '원격 판정을 끝까지 가면 gh 를 부른다');
  } finally {
    t.cleanup();
  }
});

test('evidence/issue-* 브랜치와 origin 없음은 gh 를 부르지 않고 끝난다', () => {
  for (const [opts, reason] of [
    [{ branch: 'evidence/issue-185' }, 'evidence/issue-* 브랜치는 지우지 않음'],
    [{ noOrigin: true }, '원격 브랜치가 없음'],
  ]) {
    const t = setupRemote(opts);
    try {
      t.approve();
      const r = t.runCleanup();
      assert.equal(r.worktreeRemoved, true);
      assert.equal(r.remoteBranchReason, reason);
      assert.deepEqual(t.ghCalls(), []);
    } finally {
      t.cleanup();
    }
  }
});

test('merge 되지 않은 PR 은 같은 원인을 한 번만 보고하고 원격을 남긴다', () => {
  const t = setupRemote({ prState: 'OPEN' });
  try {
    const dry = t.runCleanup('--dry-run');
    assert.equal(dry.auto, false);
    assert.deepEqual([dry.askReasons, dry.remoteKeepReasons], [['PR 이 merge 되지 않음'], ['PR 이 merge 되지 않음']]);

    t.approve();
    const r = t.runCleanup('--force');
    assert.equal(r.remoteBranchDeleted, false);
    assert.equal(r.remoteBranchReason, 'PR 이 merge 되지 않음');
    assert.ok(t.remoteHas());
  } finally {
    t.cleanup();
  }
});

test('원격이 이미 지워졌으면 로컬만 정리하고 원격 없음으로 보고한다', () => {
  const t = setupRemote();
  try {
    t.deleteRemote();
    const r = t.runCleanup();
    assert.equal(r.worktreeRemoved, true);
    assert.equal(r.branchDeleted, true);
    assert.equal(r.remoteBranchDeleted, false);
    assert.equal(r.remoteBranchReason, '원격 브랜치가 없음');
  } finally {
    t.cleanup();
  }
});

test('gh pr view 가 실패하면 원격을 남기고 사유를 보고한다', () => {
  const t = setupRemote({ prViewFails: true });
  try {
    t.approve();
    const r = t.runCleanup();
    assert.equal(r.worktreeRemoved, true);
    assert.equal(r.remoteBranchDeleted, false);
    assert.equal(r.remoteBranchReason, 'PR·이슈 본문을 확인하지 못해 원격 브랜치를 남김');
    assert.ok(t.remoteHas());
  } finally {
    t.cleanup();
  }
});

/*
 * 이슈 #208. 제거 전 대상 검증(등록 워크트리·symlink·경로 소유), 승인에 묶인 미커밋 상태, 증거 보존 확인.
 */
const HELD = 3;

test('T08 승인 없는 --force 와 승인 뒤 생긴 미커밋 변경은 지우지 않는다', () => {
  const t = setupRemote();
  try {
    writeFileSync(path.join(t.wt, 'wip.txt'), 'wip\n');
    const unapproved = t.cli(['cleanup', '--worktree', t.wt, '--force']);
    assert.equal(unapproved.code, HELD, unapproved.stderr);
    assert.equal(unapproved.json.holdCode, 'CLEANUP_APPROVAL_REQUIRED');
    assert.ok(unapproved.json.askReasons.includes('--force 는 승인 레코드가 있어야 함'), JSON.stringify(unapproved.json.askReasons));
    rmSync(path.join(t.wt, 'wip.txt'));

    t.approve();
    writeFileSync(path.join(t.wt, 'unsaved.txt'), 'after approval\n');
    const r = t.cli(['cleanup', '--worktree', t.wt, '--force']);
    assert.equal(r.code, HELD);
    assert.equal(r.json.holdCode, 'CLEANUP_APPROVAL_MISMATCH');
    assert.ok(existsSync(path.join(t.wt, 'unsaved.txt')), '승인하지 않은 미커밋 파일이 남는다');
  } finally {
    t.cleanup();
  }
});

test('T08 승인한 미커밋 변경은 --force 가 있을 때만 버린다', () => {
  const t = setupRemote();
  try {
    writeFileSync(path.join(t.wt, 'wip.txt'), 'wip\n');
    t.approve();
    writeFileSync(path.join(t.wt, 'wip.txt'), 'wip changed after approval\n');
    const changed = t.cli(['cleanup', '--worktree', t.wt, '--force']);
    assert.equal(changed.code, HELD);
    assert.equal(changed.json.holdCode, 'CLEANUP_APPROVAL_MISMATCH', '승인한 뒤 바뀐 미커밋 내용은 버리지 않는다');
    writeFileSync(path.join(t.wt, 'wip.txt'), 'wip\n');

    const noForce = t.cli(['cleanup', '--worktree', t.wt]);
    assert.equal(noForce.code, HELD);
    assert.equal(noForce.json.holdCode, 'CLEANUP_FORCE_REQUIRED');
    assert.ok(existsSync(path.join(t.wt, 'wip.txt')));

    const r = t.exec('--force');
    assert.equal(r.worktreeRemoved, true);
    assert.equal(r.verified, true);
    assert.equal(existsSync(t.wt), false);
  } finally {
    t.cleanup();
  }
});

test('다른 이슈 몫 경로(<repo>-issue-<n>)의 워크트리는 승인이 있어도 지우지 않는다', () => {
  const t = setupRemote({ wtName: 'repo-issue-12' });
  try {
    const dry = t.runCleanup('--dry-run');
    assert.equal(dry.auto, false);
    assert.ok(dry.askReasons.includes('워크트리 경로의 이슈와 브랜치의 이슈가 다름'), JSON.stringify(dry.askReasons));

    const refused = t.cli(['approve', '--operation', 'worktree-cleanup', '--worktree', t.wt]);
    assert.equal(refused.code, HELD);
    assert.equal(refused.json.recorded, false);
    assert.equal(refused.json.refused[0].refused, 'CLEANUP_TARGET_INVALID');

    const r = t.cli(['cleanup', '--worktree', t.wt]);
    assert.equal(r.code, HELD);
    assert.equal(r.json.holdCode, 'CLEANUP_TARGET_INVALID');
    assert.ok(existsSync(t.wt));
    assert.ok(t.remoteHas());
  } finally {
    t.cleanup();
  }
});

test('T37 symlink 경로와 .. 로 벗어난 경로는 거부하고 바깥 파일을 건드리지 않는다', () => {
  const t = setupRemote();
  try {
    const link = path.join(t.tmp, 'link');
    symlinkSync(t.wt, link);
    const refused = t.cli(['approve', '--operation', 'worktree-cleanup', '--worktree', link]);
    assert.equal(refused.json.refused[0].refused, 'CLEANUP_TARGET_INVALID');
    const viaLink = t.cli(['cleanup', '--worktree', link]);
    assert.equal(viaLink.code, HELD);
    assert.equal(viaLink.json.holdCode, 'CLEANUP_TARGET_INVALID');
    assert.deepEqual(viaLink.json.blockers, ['경로가 심볼릭 링크임']);
    assert.ok(existsSync(t.wt));

    const outside = path.join(t.tmp, 'outside');
    mkdirSync(outside);
    writeFileSync(path.join(outside, 'keep.txt'), 'keep\n');
    const escaped = t.cli(['cleanup', '--worktree', path.join(t.wt, '..', 'outside'), '--force']);
    assert.equal(escaped.code, HELD);
    assert.equal(escaped.json.holdCode, 'CLEANUP_TARGET_INVALID');
    assert.deepEqual(escaped.json.blockers, ['이 저장소에 등록된 워크트리가 아님']);
    assert.ok(existsSync(path.join(outside, 'keep.txt')));

    const main = t.cli(['cleanup', '--worktree', path.join(t.wt, '..', 'repo')]);
    assert.equal(main.json.holdCode, 'CLEANUP_TARGET_INVALID');
    assert.ok(main.json.blockers.includes('주 체크아웃임'), JSON.stringify(main.json.blockers));
  } finally {
    t.cleanup();
  }
});

test('R-06 작업 브랜치에만 있는 커밋의 SHA URL 이나 PR 코멘트의 브랜치 URL 이 있으면 원격을 남긴다', () => {
  const cases = [
    [{ comments: ['![후](https://github.com/o/r/blob/<HEAD>/.issue/185/evidence/after/a.webp)'] }, '증거 URL 이 원격 브랜치에만 있는 커밋을 참조함'],
    [{ prComments: ['![후](https://raw.githubusercontent.com/o/r/<HEAD>/a.webp)'] }, '증거 URL 이 원격 브랜치에만 있는 커밋을 참조함'],
    [{ prBody: '[비교](https://github.com/o/r/compare/<BASE>...<HEAD>)' }, '증거 URL 이 원격 브랜치에만 있는 커밋을 참조함'],
    [{ prComments: ['![후](https://raw.githubusercontent.com/o/r/feat/185-x/a.webp)'] }, '증거 URL 이 원격 브랜치를 참조함'],
  ];
  for (const [opts, reason] of cases) {
    const t = setupRemote(opts);
    try {
      const dry = t.runCleanup('--dry-run');
      assert.equal(dry.auto, true, reason);
      assert.deepEqual([dry.askReasons, dry.remoteKeepReasons], [[], [reason]]);

      const r = t.runCleanup();
      assert.equal(r.worktreeRemoved, true);
      assert.equal(r.remoteBranchDeleted, false);
      assert.equal(r.remoteBranchReason, reason);
      assert.equal(r.evidencePreserved, true, '증거 URL 이 가리키는 원격 브랜치가 남은 것을 확인한다');
      assert.ok(t.remoteHas());
    } finally {
      t.cleanup();
    }
  }
});

test('base 에 들어간 커밋의 SHA URL 은 원격 삭제를 막지 않는다', () => {
  const t = setupRemote({ comments: ['[기준](https://github.com/o/r/commit/<BASE>)'] });
  try {
    assert.equal(t.runCleanup('--dry-run').auto, true);
    const r = t.runCleanup();
    assert.equal(r.remoteBranchDeleted, true, JSON.stringify(r));
    assert.equal(t.remoteHas(), false);
  } finally {
    t.cleanup();
  }
});

test('원격에서 이미 지워진 브랜치의 낡은 추적 ref 는 SHA URL 커밋을 담은 것으로 보지 않는다', () => {
  const t = setupRemote({ comments: ['![후](https://github.com/o/r/blob/<HEAD>/a.webp)'] });
  try {
    sh(t.repo, 'git', 'push', '-q', 'origin', 'feat/185-x:refs/heads/stacked');
    sh(t.repo, 'git', 'push', '-q', 'origin', '--delete', 'stacked');
    sh(t.repo, 'git', 'update-ref', 'refs/remotes/origin/stacked', t.head);
    const dry = t.runCleanup('--dry-run');
    assert.deepEqual(dry.remoteKeepReasons, ['증거 URL 이 원격 브랜치에만 있는 커밋을 참조함']);
  } finally {
    t.cleanup();
  }
});

test('T13 제거 뒤 evidence/issue-* 브랜치가 로컬·원격에 남고 evidencePreserved 로 확인된다', () => {
  const t = setupRemote({ evidenceBranch: true });
  try {
    const r = t.runCleanup();
    assert.equal(r.worktreeRemoved, true);
    assert.equal(r.remoteBranchDeleted, true);
    assert.equal(r.evidencePreserved, true);
    assert.deepEqual(r.remainingFiles, []);
    assert.equal(r.verified, true);
    assert.ok(t.refHas('refs/heads/evidence/issue-185'));
    assert.ok(t.remoteRefHas('evidence/issue-185'));
  } finally {
    t.cleanup();
  }
});

test('현재 작업 중인 워크트리에서 부른 cleanup 은 승인 없이 지우지 않는다', () => {
  const t = setupRemote();
  try {
    const r = t.cli(['cleanup', '--worktree', t.wt, '--branch', 'feat/185-x'], t.wt);
    assert.equal(r.code, HELD, r.stderr);
    assert.deepEqual(r.json.askReasons, ['현재 작업 중인 워크트리']);
    assert.ok(existsSync(t.wt));
  } finally {
    t.cleanup();
  }
});

test('merge.autoProceed 를 읽지 못하면 commit 뒤에도 멈추지 않고 false 로 알린다', () => {
  const t = setup();
  try {
    mkdirSync(path.join(t.repo, '.issue', 'settings.json'), { recursive: true });
    // resolver 대역: 정상 완료했다고 기록한다. 이 기록이 없으면 --continue 가 진행하지 않는다.
    recordResolverPass(t.wt, 'claude');
    const r = spawnSync('node', [SCRIPT, 'resolve', '--worktree', t.wt, '--continue', '--base', 'main'], {
      cwd: t.repo, env: { ...t.env, GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t' }, encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.deepEqual([out.committed, out.autoProceed], [true, false]);
    assert.match(r.stderr, /SETTINGS_UNREADABLE.*디렉터리다.*merge\.autoProceed 를 false 로 보고 매번 묻는다/);
  } finally {
    t.cleanup();
  }
});

/*
 * 이슈 #256. 0.3.15 브랜치 삭제 계약(#237·#238·#244)이 #208 제거 전 검증, #210 Provider, #212 lease 규칙 위에서도 유지되는지.
 */
const OTHER_SHA = '0'.repeat(40);

test('실제 제거 경로에서 브랜치·HEAD 불일치, 다른 이슈 소유, dirty 워크트리는 지우지 않고 로컬·원격 브랜치도 남긴다', () => {
  const cases = [
    ['브랜치 불일치', {}, (t) => t.cli(['cleanup', '--worktree', t.wt, '--branch', 'feat/185-other']), 'CLEANUP_APPROVAL_REQUIRED'],
    ['HEAD 불일치', {}, (t) => t.cli(['cleanup', '--worktree', t.wt, '--head', OTHER_SHA]), 'CLEANUP_APPROVAL_REQUIRED'],
    ['승인 뒤 HEAD 불일치', {}, (t) => {
      t.approve();
      return t.cli(['cleanup', '--worktree', t.wt, '--head', OTHER_SHA]);
    }, 'CLEANUP_APPROVAL_MISMATCH'],
    ['다른 이슈 소유', { wtName: 'repo-issue-12' }, (t) => t.cli(['cleanup', '--worktree', t.wt]), 'CLEANUP_TARGET_INVALID'],
    ['dirty', {}, (t) => {
      writeFileSync(path.join(t.wt, 'wip.txt'), 'wip\n');
      return t.cli(['cleanup', '--worktree', t.wt]);
    }, 'CLEANUP_APPROVAL_REQUIRED'],
  ];
  for (const [label, opts, run, holdCode] of cases) {
    const t = setupRemote(opts);
    try {
      const remoteBefore = t.remoteHead();
      const r = run(t);
      assert.equal(r.code, HELD, `${label}: ${r.stderr}`);
      assert.equal(r.json.holdCode, holdCode, label);
      assert.equal(r.json.worktreeRemoved, false, label);
      assert.ok(existsSync(t.wt), `${label}: 워크트리가 남는다`);
      assert.ok(t.localHas(), `${label}: 로컬 브랜치가 남는다`);
      assert.equal(t.remoteHead(), remoteBefore, `${label}: 원격 브랜치가 그대로다`);
    } finally {
      t.cleanup();
    }
  }
});

test('dry-run 이 판정한 HEAD 를 --head 로 주면 그대로일 때만 지우고 브랜치 삭제 계약은 같다', () => {
  const t = setupRemote({ evidenceBranch: true });
  try {
    const dry = t.runCleanup('--dry-run', '--head', t.head);
    assert.equal(dry.auto, true, JSON.stringify(dry.askReasons));
    const r = t.runCleanup('--head', dry.headSha);
    assert.deepEqual(
      [r.worktreeRemoved, r.branchDeleted, r.remoteBranchDeleted, r.remoteBranchReason, r.evidencePreserved],
      [true, true, true, null, true],
    );
    assert.ok(t.refHas('refs/heads/evidence/issue-185') && t.remoteRefHas('evidence/issue-185'), 'T13 증거 브랜치는 남는다');
  } finally {
    t.cleanup();
  }
});

test('#212 lease: 원격 head 를 읽은 뒤 누가 push 하면 원격을 지우지 않고 remoteBranchReason 에 사유를 남긴다', () => {
  const t = setupRemote({ raceOnPrView: 2 });
  try {
    const r = t.runCleanup();
    assert.equal(r.worktreeRemoved, true);
    assert.equal(r.branchDeleted, true);
    assert.equal(r.remoteBranchDeleted, false);
    assert.match(r.remoteBranchReason, /^원격 삭제 실패: .*stale info/s);
    assert.notEqual(t.remoteHead(), t.head, '다른 사람이 올린 원격 head 가 남는다');
  } finally {
    t.cleanup();
  }
});

/** 두 Provider 결과에서 실행마다 달라지는 값(임시 경로, 저장소별 approvalId)과 Provider 이름을 지운다. */
function comparable(r, t) {
  const { provider, approvalId, ...rest } = r.json ?? {};
  return JSON.parse(JSON.stringify({ code: r.code, ...rest }).replaceAll(t.tmp, '<tmp>'));
}

const PARITY = [
  ['조건 통과: 로컬·원격 삭제, T13', { evidenceBranch: true }, (t) => t.cli(['cleanup', '--worktree', t.wt])],
  ['증거 URL 이 원격 브랜치를 참조', { comments: ['![후](https://raw.githubusercontent.com/o/r/feat/185-x/a.webp)'] }, (t) => {
    t.approve();
    return t.cli(['cleanup', '--worktree', t.wt]);
  }],
  ['원격 head 가 merge 된 head 와 다름', { pushAfterMerge: true }, (t) => {
    t.approve();
    return t.cli(['cleanup', '--worktree', t.wt]);
  }],
  ['원격 head 경쟁(lease)', { raceOnPrView: 2 }, (t) => t.cli(['cleanup', '--worktree', t.wt])],
  ['evidence/issue-* 브랜치', { branch: 'evidence/issue-185' }, (t) => {
    t.approve();
    return t.cli(['cleanup', '--worktree', t.wt]);
  }],
  ['HEAD 불일치', {}, (t) => t.cli(['cleanup', '--worktree', t.wt, '--head', OTHER_SHA])],
  ['dirty', {}, (t) => {
    writeFileSync(path.join(t.wt, 'wip.txt'), 'wip\n');
    return t.cli(['cleanup', '--worktree', t.wt]);
  }],
];

test('native·worktrunk Provider 는 issue-start 워크트리(.issue 사본 포함)에서 같은 cleanup 결과와 exit code 를 낸다', () => {
  for (const [label, opts, run] of PARITY) {
    const results = {};
    for (const provider of ['native', 'worktrunk']) {
      const t = setupRemote({ ...opts, provider, issueData: true });
      try {
        const r = run(t);
        results[provider] = comparable(r, t);
        if (r.json?.worktreeRemoved) {
          assert.equal(r.json.provider, provider, `${label}: ${provider} 로 지웠다`);
          assert.equal(t.wtCalls().some((c) => c.includes('remove feat/185-x') || c.includes('remove evidence/issue-185')), provider === 'worktrunk', `${label}: wt remove 호출`);
          assert.ok(t.wtCalls().every((c) => !c.includes('--force')), `${label}: wt 에 --force 를 주지 않는다`);
        }
      } finally {
        t.cleanup();
      }
    }
    assert.deepEqual(results.worktrunk, results.native, label);
  }
});

test('#435 git.provider 미설정이면 쓸 수 있는 wt 로 native 가 만든 워크트리를 지우고, 버전 미달 wt 는 native 로 대체한다', () => {
  for (const [wtVersion, expected] of [['wt v0.83.0', 'worktrunk'], ['wt v0.80.0', 'native']]) {
    const t = setupRemote({ provider: 'default', wtVersion });
    try {
      const r = t.cli(['cleanup', '--worktree', t.wt]);
      assert.equal(r.code, 0, r.stderr);
      assert.equal(r.json.worktreeRemoved, true, JSON.stringify(r.json));
      assert.equal(r.json.provider, expected, wtVersion);
      assert.equal(t.wtCalls().some((c) => c.includes('remove feat/185-x')), expected === 'worktrunk', `${wtVersion}: wt remove 호출`);
      assert.equal(existsSync(t.wt), false);
    } finally {
      t.cleanup();
    }
  }
});

test('#438 git.provider 미설정에서 --version 이 실패하는 wt 면 native 로 지우고 대체 사유를 dry-run 과 결과에 남긴다', () => {
  const t = setupRemote({ provider: 'default' });
  try {
    writeFileSync(path.join(t.tmp, 'bin', 'wt'), '#!/bin/sh\necho "error: broken install" >&2\nexit 1\n', { mode: 0o755 });
    const dry = t.cli(['cleanup', '--worktree', t.wt, '--dry-run']);
    assert.equal(dry.code, 0, dry.stderr);
    assert.equal(dry.json.provider, 'native');
    assert.equal(dry.json.providerFallback?.errorCode, 'PROVIDER_UNAVAILABLE', JSON.stringify(dry.json));
    const r = t.cli(['cleanup', '--worktree', t.wt]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.json.worktreeRemoved, true, JSON.stringify(r.json));
    assert.equal(r.json.provider, 'native');
    assert.equal(r.json.providerFallback?.errorCode, 'PROVIDER_UNAVAILABLE');
  } finally {
    t.cleanup();
  }
});

test('Worktrunk Provider 는 승인한 미커밋 변경을 --force 로 지우지 않고, 쓸 수 없으면 아무것도 지우지 않는다', () => {
  const forced = setupRemote({ provider: 'worktrunk' });
  try {
    writeFileSync(path.join(forced.wt, 'wip.txt'), 'wip\n');
    forced.approve();
    for (const args of [[], ['--force']]) {
      const r = forced.cli(['cleanup', '--worktree', forced.wt, ...args]);
      assert.equal(r.code, HELD, r.stderr);
      assert.equal(r.json.holdCode, 'CLEANUP_FORCE_UNSUPPORTED', `--force 를 붙이라고 안내하지 않는다 (${args.join(' ') || '인자 없음'})`);
    }
    assert.ok(existsSync(path.join(forced.wt, 'wip.txt')));
    assert.ok(forced.localHas() && forced.remoteHas());
  } finally {
    forced.cleanup();
  }

  const old = setupRemote({ provider: 'worktrunk', wtVersion: 'wt v0.80.0' });
  try {
    for (const args of [['cleanup', '--worktree', old.wt], ['cleanup', '--worktree', old.wt, '--dry-run']]) {
      const r = old.cli(args);
      assert.equal(r.code, HELD, r.stderr);
      assert.equal(r.json.holdCode, 'CLEANUP_PROVIDER_HOLD');
      assert.equal(r.json.providerMode, 'worktrunk');
    }
    assert.ok(existsSync(old.wt) && old.localHas() && old.remoteHas(), 'native 로 대신 지우지 않는다');
    assert.ok(old.wtCalls().every((c) => !c.includes('remove')));
  } finally {
    old.cleanup();
  }
});

/*
 * 이슈 #616. 원격 브랜치 보존 사유는 원격 삭제만 막는다. 로컬 보류 사유는 하나씩 워크트리를 지킨다.
 */
test('#616 squash merge 뒤 증거 URL 이 원격을 붙잡아도 워크트리와 로컬 브랜치는 지우고 원격만 남긴다', () => {
  for (const provider of ['native', 'worktrunk']) {
    const t = setupRemote({ provider, comments: ['![후](https://github.com/o/r/blob/<HEAD>/a.webp)'] });
    try {
      sh(t.repo, 'git', 'reset', '-q', '--hard', 'origin/main');
      const r = t.runCleanup();
      assert.deepEqual([r.worktreeRemoved, r.branchDeleted, r.remoteBranchDeleted], [true, true, false], JSON.stringify(r));
      assert.equal(r.remoteBranchReason, '증거 URL 이 원격 브랜치에만 있는 커밋을 참조함');
      assert.equal(existsSync(t.wt), false);
      assert.equal(t.localHas(), false);
      assert.equal(t.remoteHead(), t.head);
    } finally {
      t.cleanup();
    }
  }
});

test('#616 원격 보존 사유가 있어도 로컬 보류 사유는 각각 워크트리를 남긴다', () => {
  const localCommit = (t) => sh(t.wt, 'git', '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'local only');
  const cases = [
    ['미커밋 변경 있음', (t) => writeFileSync(path.join(t.wt, 'wip.txt'), 'wip\n')],
    ['워크트리 HEAD 가 원격 브랜치 HEAD 와 다름', localCommit],
    ['push 했는지 확인되지 않은 커밋 있음', (t) => { t.deleteRemote(); localCommit(t); }, []],
    ['잠긴 워크트리', (t) => sh(t.repo, 'git', 'worktree', 'lock', t.wt)],
    ['현재 작업 중인 워크트리', () => {}, undefined, (t) => t.wt],
  ];
  const kept = '증거 URL 이 원격 브랜치를 참조함';
  for (const [reason, prepare, remoteKeepReasons = [kept], cwd = (t) => t.repo] of cases) {
    const t = setupRemote({ comments: ['![후](https://raw.githubusercontent.com/o/r/feat/185-x/a.webp)'] });
    try {
      prepare(t);
      const args = ['cleanup', '--worktree', t.wt, '--branch', 'feat/185-x'];
      const dry = t.cli([...args, '--dry-run'], cwd(t));
      assert.deepEqual([dry.json.auto, dry.json.askReasons, dry.json.remoteKeepReasons], [false, [reason], remoteKeepReasons]);
      const r = t.cli(args, cwd(t));
      assert.equal(r.code, HELD, reason);
      assert.deepEqual([r.json.holdCode, r.json.askReasons], ['CLEANUP_APPROVAL_REQUIRED', [reason]]);
      assert.ok(existsSync(t.wt) && t.localHas(), reason);
    } finally {
      t.cleanup();
    }
  }
});

test('#616 원격 브랜치가 지워졌고 squash merge 라도 HEAD 가 merge 된 PR head 면 묻지 않고 지운다', () => {
  const t = setupRemote();
  try {
    sh(t.repo, 'git', 'reset', '-q', '--hard', 'origin/main');
    t.deleteRemote();
    const r = t.runCleanup();
    assert.equal(r.worktreeRemoved, true);
    assert.equal(existsSync(t.wt), false);
    assert.equal(r.branchDeleted, true, '#617 merge 된 PR head 가 담은 커밋이면 upstream 기록이 없어도 로컬 브랜치를 지운다');
  } finally {
    t.cleanup();
  }
});

test('#616 phase 자동 정리는 원격 보존 사유가 있는 dry-run 판정을 승인 없이 받고 로컬 보류 사유는 승인을 요구한다', () => {
  const t = setupRemote({ comments: ['![후](https://github.com/o/r/blob/<HEAD>/a.webp)'], wtName: 'repo-issue-185' });
  try {
    const tmp = realpathSync(t.tmp);
    const phase = () => {
      const { auto, worktree, headSha } = t.runCleanup('--dry-run');
      const request = path.join(tmp, 'request.json');
      writeFileSync(request, canonicalJsonBytes({
        apiVersion: 'issue-phase/v1', contractId: 'issue-merge-phase-api-v1', phaseId: 'issue-merge.close-cleanup',
        checkpoint: { id: 'cleanup-616', attempt: 1 },
        data: {
          subcheckpoint: 'cleanup', issue: 185, integrationPassed: true, issueClosed: true, branch: 'feat/185-x',
          repositoryRoot: path.join(tmp, 'repo'), worktreeRoot: tmp, worktree: path.join(tmp, 'repo-issue-185'),
          registeredWorktree: path.join(tmp, 'repo-issue-185'), autoProceed: true, cleanupAuto: { auto, worktree: realpathSync(worktree), headSha },
        },
      }));
      return t.cli(['phase', '--request', request]);
    };
    const allowed = phase();
    assert.equal(allowed.json?.data.holdCode, 'EFFECT_PROPOSED', allowed.stderr);
    assert.equal(allowed.json.proposedEffect.approvalId, null);
    writeFileSync(path.join(t.wt, 'wip.txt'), 'wip\n');
    assert.equal(phase().json.data.holdCode, 'CLEANUP_APPROVAL_REQUIRED');
  } finally {
    t.cleanup();
  }
});

test('#616 워크트리만 지워지고 끊긴 정리를 --recover 로 이으면 연결된 herdr workspace 도 닫는다', () => {
  const t = setupRemote();
  try {
    const bin = path.join(t.tmp, 'bin');
    const log = path.join(t.tmp, 'herdr.log');
    const workspace = { workspace_id: 'w7', worktree: { is_linked_worktree: true, checkout_path: realpathSync(t.wt), repo_key: realpathSync(path.join(t.repo, '.git')) } };
    writeFileSync(path.join(bin, 'git'), `#!/bin/sh
export PATH="\${PATH#*:}"
if [ "$1 $2" = "worktree remove" ]; then git "$@"; exit 1; fi
exec git "$@"
`, { mode: 0o755 });
    writeFileSync(path.join(bin, 'herdr'), `#!/bin/sh
echo "$@" >> '${log}'
case "$1 $2" in
  "status --json") echo '{"server":{"running":true}}';;
  "workspace list") echo '${JSON.stringify({ result: { workspaces: [workspace] } })}';;
  "agent list") echo '{"result":{"agents":[]}}';;
esac
`, { mode: 0o755 });
    const env = { ...process.env, HOME: t.tmp, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
    for (const key of ['SAMSARA_DISABLE_HERDR', 'NODE_TEST_CONTEXT', 'HERDR_WORKSPACE_ID']) delete env[key];
    const cleanup = (...extra) => JSON.parse(spawnSync('node', [SCRIPT, 'cleanup', '--worktree', t.wt, '--branch', 'feat/185-x', ...extra], { cwd: t.repo, env, encoding: 'utf8' }).stdout);

    const broken = cleanup();
    assert.deepEqual([broken.recoveryRequired, broken.herdrWorkspace, existsSync(t.wt)], [true, null, false]);
    assert.equal(existsSync(log), false, '제거를 확인하지 못했으면 herdr 를 부르지 않는다');

    const recovered = cleanup('--recover');
    assert.deepEqual(recovered.herdrWorkspace, { id: 'w7', closed: true, reason: null }, JSON.stringify(recovered));
    assert.match(readFileSync(log, 'utf8'), /^workspace close w7$/m);
  } finally {
    t.cleanup();
  }
});

test('#616 push 하지 않은 커밋은 로컬 base 에 있어도 묻고, 승인해 정리해도 그 커밋의 로컬 브랜치는 -D 로 지우지 않는다', () => {
  const t = setupRemote({ comments: ['![후](https://raw.githubusercontent.com/o/r/feat/185-x/a.webp)'] });
  try {
    sh(t.wt, 'git', '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'local only');
    sh(t.repo, 'git', 'merge', '-q', '--ff-only', 'feat/185-x');
    assert.deepEqual(t.runCleanup('--dry-run').askReasons, ['워크트리 HEAD 가 원격 브랜치 HEAD 와 다름']);

    sh(t.repo, 'git', 'reset', '-q', '--hard', 'origin/main');
    t.approve();
    const r = t.runCleanup();
    assert.deepEqual([r.worktreeRemoved, r.branchDeleted, r.remoteBranchDeleted], [true, false, false], JSON.stringify(r));
    assert.ok(t.localHas(), 'push 하지 않은 커밋이 로컬 브랜치에 남는다');
  } finally {
    t.cleanup();
  }
});
