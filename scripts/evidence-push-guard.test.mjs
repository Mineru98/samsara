import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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
  chmodSync(path.join(bin, 'gh'), 0o755);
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
  git(repo, 'add', 'a.txt');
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
  return { tmp, origin, repo, git, head, evidence, cli };
}

const MIRRORS = [
  ['issue-end mirror', (f) => f.cli(END, 'mirror', '--issue', '7', '--push')],
  ['issue-start evidence-mirror', (f) => f.cli(START, 'evidence-mirror', '7', '--push')],
];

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
    f.evidence('trace.zip', Buffer.from([0x50, 0x4b, 3, 4, 0, 0, 0, 0, 0x41]));
    const held = mirror(f);
    assert.equal(held.status, 3, held.stderr);
    assert.equal(held.json.holdCode, 'UNSCANNED_FILE');
    assert.deepEqual(held.json.unscanned, ['.issue/7/evidence/after/trace.zip']);
    assert.equal(f.head('main'), before, 'origin main untouched');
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
    assert.equal(spawnSync('test', ['-e', path.join(f.repo, '.issue/settings.json')]).status, 1, 'settings not written');
  });
}
