import '../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * 이슈 #352. 증거 미러(issue-end mirror·issue-start evidence-mirror)와 branch-push 가 실제 CLI 로
 * secret·검사하지 못한 파일·기본 브랜치를 원격에 올리지 않는지 확인한다. 원격은 로컬 bare 저장소다.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const END = path.join(ROOT, 'skills/issue-end/scripts/issue-end.mjs');
const START = path.join(ROOT, 'skills/issue-start/scripts/issue-start.mjs');
const TOKEN = `ghp_${'Qa7'.repeat(12)}`;

function fixture(t) {
  const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'evidence-push-guard-')));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const bin = path.join(tmp, 'bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\necho "gh must not be called: $*" >&2\nexit 1\n');
  // 검출 없음 리포트만 쓰는 gitleaks. 실제 gitleaks 처럼 바이너리 diff 는 보지 않는다.
  writeFileSync(path.join(bin, 'gitleaks'), '#!/bin/sh\n[ "$1" = version ] && exit 0\nwhile [ $# -gt 0 ]; do [ "$1" = --report-path ] && echo "[]" > "$2"; shift; done\nexit 0\n');
  for (const name of ['gh', 'gitleaks']) chmodSync(path.join(bin, name), 0o755);
  const env = {
    ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: tmp, GIT_CONFIG_GLOBAL: path.join(tmp, '.gitconfig'), GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
  };
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  const git = (cwd, ...args) => {
    const r = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const origin = path.join(tmp, 'origin.git');
  const repo = path.join(tmp, 'repo');
  git(tmp, 'init', '-q', '--bare', '-b', 'main', origin);
  git(tmp, 'clone', '-q', origin, repo);
  writeFileSync(path.join(repo, 'a.txt'), 'base\n');
  writeFileSync(path.join(repo, '.gitignore'), '.issue/\n');
  git(repo, 'add', 'a.txt', '.gitignore');
  git(repo, 'commit', '-q', '-m', 'base');
  git(repo, 'push', '-q', 'origin', 'main');
  const head = (branch) => {
    const r = spawnSync('git', ['--git-dir', origin, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { env, encoding: 'utf8' });
    return r.status === 0 ? r.stdout.trim() : null;
  };
  const evidence = (file, content) => {
    const dest = path.join(repo, '.issue/7/evidence/after', file);
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, content);
  };
  const cli = (script, ...args) => {
    const r = spawnSync(process.execPath, [script, ...args], { cwd: repo, env, encoding: 'utf8' });
    let json = null;
    try { json = JSON.parse(r.stdout); } catch { /* 사람용 출력 */ }
    return { ...r, json };
  };
  return { tmp, bin, origin, repo, git, head, evidence, cli, env };
}

const MIRRORS = [
  ['issue-end mirror', (f) => f.cli(END, 'mirror', '--issue', '7', '--push')],
  ['issue-start evidence-mirror', (f) => f.cli(START, 'evidence-mirror', '7', '--push')],
];

test('중복 착수는 다른 원격 브랜치와 브랜치 이름에 번호가 없는 열린 PR을 찾는다', (t) => {
  const f = fixture(t);
  const module = path.join(path.dirname(START), 'issue-tracker.mjs');
  const check = (tracker = 'github:github.com/example/repo', number = 7) => {
    const code = `import { gitHost } from ${JSON.stringify(module)}; console.log(gitHost.duplicateStart(process.cwd(), ${number}, 'origin', 'fix/7-current', ${JSON.stringify(tracker)})?.detail ?? null);`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: f.repo, env: f.env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  f.git(f.repo, 'push', 'origin', 'HEAD:refs/heads/fix/70-other', 'HEAD:refs/heads/fix/7-current');
  assert.equal(check(), 'PR 저장소 확인 실패');
  f.git(f.repo, 'push', 'origin', 'HEAD:refs/heads/fix/issue-7-existing');
  assert.equal(check(), '원격 브랜치 fix/issue-7-existing');
  f.git(f.repo, 'remote', 'set-url', 'origin', 'https://github.com/example/repo.git');
  f.git(f.repo, 'config', `url.${f.origin}.insteadOf`, 'https://github.com/example/repo.git');
  f.git(f.repo, 'push', 'origin', ':refs/heads/fix/issue-7-existing', 'HEAD:refs/heads/evidence/issue-7');
  writeFileSync(path.join(f.bin, 'gh'), `#!/bin/sh\nprintf '%s\\n' '[31,"fix/other","change","Refs #7"]'\n`);
  assert.equal(check(), '열린 PR #31');
  const reply = (body, linked = '', title = 'change') => writeFileSync(path.join(f.bin, 'gh'), `#!/bin/sh
case "$*" in *graphql*closedByPullRequestsReferences*) printf '%s\\n' '${linked}';; *) printf '%s\\n' '${JSON.stringify([31, 'fix/other', title, body])}';; esac
`);
  f.git(f.repo, 'push', 'origin', 'HEAD:refs/heads/evidence/7-collect-artifacts');
  assert.equal(check(), '원격 브랜치 evidence/7-collect-artifacts');
  f.git(f.repo, 'push', 'origin', ':refs/heads/evidence/7-collect-artifacts');
  writeFileSync(path.join(f.bin, 'gh'), `#!/bin/sh\ncase "$*" in *graphql*) exit 0;; esac\nprintf '%s\\n' '[31,"fix/other","Implement #7: restore session",""]'\n`);
  assert.equal(check(), '열린 PR #31');
  assert.equal(check('github:github.com/example/other'), 'null');
  reply('설명');
  f.git(f.repo, 'push', 'origin', 'HEAD:refs/heads/issue-mirror/7', 'HEAD:refs/heads/fix/070-restore');
  assert.equal(check(), 'null');
  for (const branch of ['issue-mirror/7-collect', 'fix/007-restore']) {
    f.git(f.repo, 'push', 'origin', `HEAD:refs/heads/${branch}`);
    assert.equal(check(), `원격 브랜치 ${branch}`);
    f.git(f.repo, 'push', 'origin', `:refs/heads/${branch}`);
  }
  writeFileSync(path.join(f.bin, 'gh'), `#!/bin/sh\ncase "$*" in *graphql*) exit 0;; esac\nprintf '%s\\n' '[31,"fix/other","Restore session (example/repo#7)",""]'\n`);
  assert.equal(check(), '열린 PR #31');
  assert.equal(check('github:github.com/other/repo'), 'null');
  reply('설명', '31');
  assert.equal(check(), '열린 PR #31');
  reply('관련 이슈: [#7 설명](https://github.com/example/repo/issues/7)');
  assert.equal(check(), '열린 PR #31');
  assert.equal(check('github:github.com/example/other'), 'null');
  reply('', '', 'Related to GH-7');
  assert.equal(check(), '열린 PR #31', 'PR title: Related to GH-7');
  for (const [body, tracker, expected] of [
    ['Related to GH-7', 'github:github.com/example/repo', '열린 PR #31'],
    ['Related to GH-70 or MYGH-7', 'github:github.com/example/repo', 'null'],
    ['Related to GH-7', 'github:github.com/example/other', 'null'],
    ['Related to GH-7', 'jira:https://jira.example/DEV', 'null'],
    ['This change addresses #7.', 'github:github.com/example/repo', '열린 PR #31'],
    ['Related to #7', 'github:github.com/example/repo', '열린 PR #31'],
    ['Related to **#7**', 'github:github.com/example/repo', '열린 PR #31'],
    ['Related to _#7_', 'github:github.com/example/repo', '열린 PR #31'],
    ['Refs _example/repo#7_', 'github:github.com/example/repo', '열린 PR #31'],
    ['Refs __example/repo_#7__', 'github:github.com/example/repo_', '열린 PR #31'],
    ['Refs **https://github.com/example/repo/issues/7**', 'github:github.com/example/repo', '열린 PR #31'],
    ['Refs _https://github.com/other/repo/issues/7_', 'github:github.com/example/repo', 'null'],
    ['Related to __#7__', 'github:github.com/example/repo', '열린 PR #31'],
    ['Related to example/repo_#7', 'github:github.com/example/repo_', '열린 PR #31'],
    ['Related to example/repo_#7_', 'github:github.com/example/repo', 'null'],
    ['Related: https://github.com/example/repo/issues/6,#7', 'github:github.com/example/repo', 'null'],
    ['Related: https://github.com/example/repo/issues/6, #7', 'github:github.com/example/repo', '열린 PR #31'],
    ['Related to #6,#7', 'github:github.com/example/repo', '열린 PR #31'],
    ['Related to **example/other#7**,#70', 'github:github.com/example/repo', 'null'],
    ['Related to #7', 'github:github.com/example/other', 'null'],
    ['This change addresses #70.', 'github:github.com/example/repo', 'null'],
    ['Fixes: #7', 'github:github.com/example/repo', '열린 PR #31'],
    ['See https://github.com/example/repo/issues/7.', 'github:github.com/example/repo', '열린 PR #31'],
    ['Fixes example/repo#7', 'github:github.com/example/repo', '열린 PR #31'],
    ['Fixes example/other#7', 'github:github.com/example/other', '열린 PR #31'],
    ['관련 이슈: [#7 설명](https://github.com/other/repo/issues/7)', 'github:github.com/example/repo', 'null'],
    ['[DEV-7](https://other.example/browse/DEV-7)', 'jira:https://jira.example/DEV', 'null'],
    ['https://jira.example/browse/DEV-7', 'jira:https://jira.example/DEV', '열린 PR #31'],
  ]) {
    reply(body);
    assert.equal(check(tracker), expected, body);
  }
  reply('Related: _#7 and #8_');
  assert.deepEqual([check(), check(undefined, 8)], ['열린 PR #31', '열린 PR #31']);
  f.git(f.repo, 'push', 'origin', 'HEAD:refs/heads/fix/82-backport-7');
  reply('Refs #7');
  assert.equal(check('jira:https://jira.example/DEV'), 'null');
  reply('Refs DEV-7');
  assert.equal(check('jira:https://jira.example/DEV'), '열린 PR #31');
  f.git(f.repo, 'remote', 'set-url', 'origin', 'git@ghe.example:example/repo.git');
  f.git(f.repo, 'config', '--add', `url.${f.origin}.insteadOf`, 'git@ghe.example:example/repo.git');
  reply('Refs #7');
  assert.equal(check('github:https://ghe.example/example/repo'), '열린 PR #31');
  assert.equal(check('github:https://ghe.example:8443/example/repo'), 'null');
  assert.equal(check('github:https://other.example/example/repo'), 'null');
  const ssh = 'ssh://git@ghe.example:2222/example/repo.git';
  f.git(f.repo, 'remote', 'set-url', 'origin', ssh);
  f.git(f.repo, 'config', '--add', `url.${f.origin}.insteadOf`, ssh);
  writeFileSync(path.join(f.bin, 'gh'), `#!/bin/sh
case "$*" in *'--hostname ghe.example '*) exit 0;; *) exit 1;; esac
`);
  assert.equal(check('github:https://ghe.example/example/repo'), 'null');
  f.git(f.repo, 'remote', 'set-url', 'origin', 'https://ghe.example:8443/example/repo.git');
  f.git(f.repo, 'config', '--add', `url.${f.origin}.insteadOf`, 'https://ghe.example:8443/example/repo.git');
  writeFileSync(path.join(f.bin, 'gh'), `#!/bin/sh
case "$*" in *--paginate*) exit 1;; esac
case "$*" in *'--hostname ghe.example:8443 '*'page=1'*) printf '%s\\n' '[31,"fix/7-pr","",""]';; *) exit 1;; esac
`);
  assert.equal(check(), '열린 PR #31');
});

test('다른 작업 브랜치는 이미 미러된 같은 이슈 증거를 바꿀 수 없다', (t) => {
  const f = fixture(t);
  f.git(f.repo, 'switch', '-c', 'fix/7-first');
  f.evidence('note.txt', 'first');
  const mirror = () => f.cli(START, 'evidence-mirror', '7', '--push');
  assert.equal(mirror().status, 0);
  f.evidence('note.txt', 'same branch update');
  assert.equal(mirror().status, 0);
  const before = f.head('main');
  f.git(f.repo, 'switch', '-c', 'fix/7-second');
  f.evidence('note.txt', 'second');
  const held = mirror();
  assert.equal(held.status, 3, held.stderr);
  assert.equal(held.json.holdCode, 'EVIDENCE_OWNER_CONFLICT');
  assert.equal(f.head('main'), before);
  assert.equal(f.head('evidence/issue-7'), null);
});

for (const ref of ['main', 'evidence/issue-7']) {
  test(`소유 기록이 없거나 다른 ${ref} 증거를 보존한다`, (t) => {
    const f = fixture(t);
    f.evidence('note.txt', 'published');
    f.git(f.repo, 'add', '-f', '.issue/7/evidence');
    const trailer = ref === 'main' ? [] : ['-m', 'Evidence-Branch: fix/7-other'];
    f.git(f.repo, 'commit', '-m', 'published', ...trailer);
    f.git(f.repo, 'push', 'origin', `HEAD:refs/heads/${ref}`);
    writeFileSync(path.join(f.origin, 'hooks/update'), '#!/bin/sh\n[ "$1" != refs/heads/main ]\n', { mode: 0o755 });
    const before = [f.head('main'), f.head('evidence/issue-7')];
    f.evidence('note.txt', 'replacement');
    const held = f.cli(START, 'evidence-mirror', '7', '--push');
    assert.equal(held.status, 3, held.stderr);
    assert.equal(held.json.holdCode, 'EVIDENCE_OWNER_CONFLICT');
    assert.deepEqual([f.head('main'), f.head('evidence/issue-7')], before);
  });
}

for (const [name, mirror] of MIRRORS) {
  test(`${name} --push 는 토큰이 든 증거를 올리지 않고 exit 3 SUSPECTED_SECRET 로 끝난다`, (t) => {
    const f = fixture(t);
    const before = f.head('main');
    f.evidence('env-dump.txt', `GH_TOKEN=${TOKEN}\n`);
    const r = mirror(f);
    assert.equal(r.status, 3, r.stderr);
    assert.equal(r.json.holdCode, 'SUSPECTED_SECRET');
    assert.equal(r.json.pushed, false);
    assert.deepEqual(r.json.secrets.findings.map((x) => x.rule), ['github-token']);
    assert.ok(!r.stdout.includes(TOKEN), 'token not echoed');
    assert.equal(f.head('main'), before, 'origin main untouched');
    assert.equal(f.head('evidence/issue-7'), null, 'no fallback branch');
  });

  test(`${name} --push 는 검사하지 못한 이미지는 올리고 그 밖의 바이너리는 exit 3 UNSCANNED_FILE 로 보류한다`, (t) => {
    const f = fixture(t);
    f.evidence('shot.webp', Buffer.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]));
    const ok = mirror(f);
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(ok.json.pushed, true);
    assert.deepEqual(ok.json.secrets.scanner.notScanned, ['.issue/7/evidence/after/shot.webp']);
    f.git(f.tmp, '--git-dir', f.origin, 'cat-file', '-e', 'main:.issue/7/evidence/after/shot.webp');

    const before = f.head('main');
    const zip = Buffer.from([0x50, 0x4b, 3, 4, 0, 0, 0, 0, 0x41]);
    f.evidence('trace.zip', zip);
    const held = mirror(f);
    assert.equal(held.status, 3, held.stderr);
    assert.equal(held.json.holdCode, 'UNSCANNED_FILE');
    assert.deepEqual(held.json.unscanned, ['.issue/7/evidence/after/trace.zip']);
    assert.equal(f.head('main'), before, 'origin main untouched');

    rmSync(path.join(f.repo, '.issue/7/evidence/after/trace.zip'));
    f.evidence('disguised.png', zip);
    const renamed = mirror(f);
    assert.equal(renamed.status, 3, renamed.stderr);
    assert.equal(renamed.json.holdCode, 'UNSCANNED_FILE', 'extension alone is not an image');
    assert.deepEqual(renamed.json.unscanned, ['.issue/7/evidence/after/disguised.png']);
    assert.equal(f.head('main'), before, 'origin main untouched');
  });

  test(`${name} --push 는 gitleaks 를 쓰는 저장소에서도 이미지 아닌 바이너리를 보류한다`, (t) => {
    const f = fixture(t);
    writeFileSync(path.join(f.repo, '.gitleaks.toml'), '');
    f.git(f.repo, 'add', '.gitleaks.toml');
    f.git(f.repo, 'commit', '-q', '-m', 'gitleaks');
    f.git(f.repo, 'push', '-q', 'origin', 'main');
    const before = f.head('main');
    f.evidence('trace.zip', Buffer.from([0x50, 0x4b, 3, 4, 0, 0, 0, 0, 0x41]));
    const r = mirror(f);
    assert.equal(r.status, 3, r.stderr);
    assert.equal(r.json.secrets.scanner.name, 'gitleaks');
    assert.equal(r.json.holdCode, 'UNSCANNED_FILE');
    assert.deepEqual(r.json.unscanned, ['.issue/7/evidence/after/trace.zip']);
    assert.equal(f.head('main'), before, 'origin main untouched');
  });

  test(`${name} --push 는 기존 증거 브랜치에 새로 생기는 미검사 파일도 보류한다`, (t) => {
    const f = fixture(t);
    const fallback = 'evidence/issue-7';
    f.git(f.repo, 'push', '-q', 'origin', `HEAD:refs/heads/${fallback}`);
    const beforeFallback = f.head(fallback);
    f.evidence('trace.zip', Buffer.from([0x50, 0x4b, 3, 4, 0, 0, 0, 0, 0x41]));
    const evidencePath = '.issue/7/evidence/after/trace.zip';
    f.git(f.repo, 'add', '-f', evidencePath);
    f.git(f.repo, 'commit', '-q', '-m', 'existing evidence on main', '-m', 'Evidence-Branch: main');
    f.git(f.repo, 'push', '-q', 'origin', 'main');
    const beforeMain = f.head('main');
    const updateHook = path.join(f.origin, 'hooks/update');
    writeFileSync(updateHook, '#!/bin/sh\n[ "$1" != refs/heads/main ]\n', { mode: 0o755 });
    f.evidence('note.txt', 'safe evidence\n');

    const r = mirror(f);
    assert.equal(r.status, 3, r.stderr);
    assert.equal(r.json.holdCode, 'UNSCANNED_FILE');
    assert.deepEqual(r.json.unscanned, [evidencePath]);
    assert.equal(f.head('main'), beforeMain);
    assert.equal(f.head(fallback), beforeFallback);
  });
}

for (const [name, script] of [['issue-end', END], ['issue-start', START]]) {
  test(`${name} branch-push 는 기본 브랜치에서 push 하지 않고 exit 1 BASE_BRANCH 로 끝난다(--base 로 바꿔도 같다)`, (t) => {
    const f = fixture(t);
    const before = f.head('main');
    writeFileSync(path.join(f.repo, 'a.txt'), 'local\n');
    f.git(f.repo, 'commit', '-q', '-am', 'local on main');
    for (const args of [[], ['--base', 'other']]) {
      const r = f.cli(script, 'branch-push', ...args);
      assert.equal(r.status, 1, r.stderr);
      assert.equal(r.json.errorCode, 'BASE_BRANCH', args.join(' '));
      assert.equal(r.json.pushed, false);
    }
    assert.equal(f.head('main'), before, 'origin main untouched');
  });

  test(`${name} branch-push 는 저장소 기록과 달라도 원격의 실제 기본 브랜치로 push 하지 않는다`, (t) => {
    const f = fixture(t);
    f.git(f.repo, 'checkout', '-q', '-b', 'develop');
    f.git(f.repo, 'push', '-q', 'origin', 'develop');
    f.git(f.tmp, '--git-dir', f.origin, 'symbolic-ref', 'HEAD', 'refs/heads/develop');
    writeFileSync(path.join(f.repo, 'a.txt'), 'local\n');
    f.git(f.repo, 'commit', '-q', '-am', 'local on develop');
    const before = f.head('develop');
    const r = f.cli(script, 'branch-push');
    assert.equal(r.status, 1, r.stderr);
    assert.equal(r.json.errorCode, 'BASE_BRANCH');
    assert.equal(f.head('develop'), before, 'origin develop untouched');
  });

  test(`${name} branch-push 는 --base 로 준 기준 브랜치에서도 push 하지 않는다`, (t) => {
    const f = fixture(t);
    f.git(f.repo, 'checkout', '-q', '-b', 'release');
    const r = f.cli(script, 'branch-push', '--base', 'release');
    assert.equal(r.status, 1, r.stderr);
    assert.equal(r.json.errorCode, 'BASE_BRANCH');
    assert.equal(f.head('release'), null, 'nothing pushed');
  });

  test(`${name} branch-push 는 원격 기본 브랜치를 판별하지 못하면 push 하지 않는다`, (t) => {
    const f = fixture(t);
    f.git(f.tmp, '--git-dir', f.origin, 'symbolic-ref', 'HEAD', 'refs/heads/gone');
    f.git(f.repo, 'checkout', '-q', '-b', 'fix/7-x');
    const r = f.cli(script, 'branch-push');
    assert.equal(r.status, 1, r.stderr);
    assert.equal(r.json.errorCode, 'BASE_BRANCH_UNKNOWN');
    assert.equal(f.head('fix/7-x'), null, 'nothing pushed');
  });

  test(`${name} branch-push 는 작업 브랜치를 올리고 push 전후 원격 head 를 나눠 보인다. 기준 브랜치를 기록하지 않는다`, (t) => {
    const f = fixture(t);
    f.git(f.repo, 'checkout', '-q', '-b', 'fix/7-x');
    writeFileSync(path.join(f.repo, 'b.txt'), 'work\n');
    f.git(f.repo, 'add', 'b.txt');
    f.git(f.repo, 'commit', '-q', '-m', 'work');
    const sha = f.git(f.repo, 'rev-parse', 'HEAD');
    const r = f.cli(script, 'branch-push');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.json.pushed, true);
    assert.equal(r.json.remoteShaBefore, null);
    assert.equal(r.json.remoteShaAfter, sha);
    assert.equal(r.json.remoteSha, undefined);
    assert.equal(f.head('fix/7-x'), sha);
    assert.equal(existsSync(path.join(f.repo, '.issue/settings.json')), false, 'settings not written');
  });
}
