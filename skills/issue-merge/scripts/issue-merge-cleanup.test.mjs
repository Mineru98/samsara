import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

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

/*
 * 이슈 #237. bare origin 과 가짜 gh 로 원격 작업 브랜치 삭제 조건을 확인한다.
 */
function setupRemote({
  branch = 'feat/185-x', prState = 'MERGED', prBody = 'merged', issueBody = '', comments = [],
  pushAfterMerge = false, rejectDelete = false, prViewFails = false, noOrigin = false,
} = {}) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'issue-merge-remote-'));
  const bin = path.join(tmp, 'bin');
  const origin = path.join(tmp, 'origin.git');
  const repo = path.join(tmp, 'repo');
  const wt = path.join(tmp, 'wt');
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
  if (pushAfterMerge) {
    commit(wt, 'after merge');
    sh(wt, 'git', 'push', '-q', 'origin', branch);
  }
  if (rejectDelete) {
    writeFileSync(path.join(origin, 'hooks', 'pre-receive'), '#!/bin/sh\necho "deletion denied" >&2\nexit 1\n');
    chmodSync(path.join(origin, 'hooks', 'pre-receive'), 0o755);
  }
  if (noOrigin) sh(repo, 'git', 'remote', 'remove', 'origin');
  const ghLog = path.join(tmp, 'gh.log');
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
  "pr view") ${prViewFails ? 'exit 1' : `cat <<'JSON'
${JSON.stringify({ headRefOid: head, body: prBody })}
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
  return { wt, exec, runCleanup, approve, deleteRemote, remoteHas, localHas, ghCalls, cleanup: () => rmSync(tmp, { recursive: true, force: true }) };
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
      assert.equal(dry.auto, false, reason);
      assert.ok(dry.askReasons.includes(reason), JSON.stringify(dry.askReasons));

      t.approve('--branch', 'feat/185-x');
      const r = t.runCleanup('--force');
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
    assert.deepEqual(dry.askReasons, ['PR 이 merge 되지 않음']);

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

test('merge.autoProceed 를 읽지 못하면 commit 뒤에도 멈추지 않고 false 로 알린다', () => {
  const t = setup();
  try {
    mkdirSync(path.join(t.repo, '.issue', 'settings.json'), { recursive: true });
    const r = spawnSync('node', [SCRIPT, 'resolve', '--worktree', t.wt, '--continue', '--base', 'main'], {
      cwd: t.repo, env: { ...t.env, GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t' }, encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.deepEqual([out.committed, out.autoProceed], [true, false]);
    assert.match(r.stderr, /EISDIR.*merge\.autoProceed 를 false 로 보고 매번 묻습니다/);
  } finally {
    t.cleanup();
  }
});
