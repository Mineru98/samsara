import '../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { updateSettingsFile } from '../tools/shared/issue-settings.mjs';

/*
 * 이슈 #264. 0.4.0 이 남기는 기록(Journal, 승인 레코드, lock, 설정)과 조회 명령 출력에 토큰·환경변수 값이 남지 않는지
 * 실제 CLI 를 돌려 확인한다. 외부 명령 stderr 를 옮겨 적는 곳은 Journal 의 errorSummary 뿐이라, gh 가 토큰을 섞은 오류를
 * 내는 경우를 일부러 만든다.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MERGE = path.join(ROOT, 'skills/issue-merge/scripts/issue-merge.mjs');
const START = path.join(ROOT, 'skills/issue-start/scripts/issue-start.mjs');
const HOOK = path.join(ROOT, 'hooks/check-cli.sh');

const SECRETS = {
  GH_TOKEN: `ghp_${'Zx9'.repeat(12)}`,
  GITHUB_TOKEN: `github_pat_${'Qw8'.repeat(10)}`,
  SAMSARA_JIRA_TOKEN: 'jira-api-token-Lm7Lm7Lm7Lm7',
};
const PUSH_URL_SECRET = `ghs_${'Pk3'.repeat(12)}`;
/** 환경변수에 없는 토큰. 값 대조가 아니라 토큰 형식으로 가려야 한다. */
const UNLISTED_TOKEN = `ghp_${'Rt5'.repeat(12)}`;

const FAKE_GH = `#!/usr/bin/env node
const fs = require('node:fs');
const s = JSON.parse(fs.readFileSync(process.env.GH_STATE, 'utf8'));
const argv = process.argv.slice(2);
const out = (v) => process.stdout.write(JSON.stringify(v) + '\\n');
switch (argv.slice(0, 2).join(' ')) {
  case 'auth status': process.exit(0);
  case 'auth token': process.stdout.write(process.env.GH_TOKEN + '\\n'); break;
  case 'pr view': out(s.pr); break;
  case 'pr list':
    if (s.failPrList) {
      process.stderr.write('HTTP 401: Bad credentials (Authorization: token ' + process.env.GH_TOKEN + ')\\n');
      process.exit(1);
    }
    out([]);
    break;
  case 'pr checks': out([{ name: 'test', bucket: 'pass' }]); break;
  case 'pr merge':
    process.stderr.write('HTTP 401: Bad credentials (Authorization: token ' + process.env.GH_TOKEN + ') via https://x-access-token:' + process.env.GITHUB_TOKEN + '@github.com/acme/demo; cached ${UNLISTED_TOKEN}\\n');
    process.exit(1);
  case 'issue view':
    // 착수 게이트(#471)는 관계 필드를 따로 묻는다. 빈 관계로 답해 ready 를 받는다.
    if (argv.join(' ').includes('blockedBy')) {
      const none = { nodes: [], totalCount: 0 };
      out({ url: 'https://github.com/acme/demo/issues/7', parent: null, subIssues: none, blockedBy: none, blocking: none });
    } else out({ number: 7, title: 't', state: 'OPEN', labels: [], comments: [], body: '', url: 'https://github.com/acme/demo/issues/7' });
    break;
  case 'issue list': out([]); break;
  case 'repo view': out({ nameWithOwner: 'acme/demo', visibility: 'PUBLIC', defaultBranchRef: { name: 'main' } }); break;
  default: process.stderr.write('unsupported in fake gh: ' + argv.join(' ') + ' token=' + process.env.GH_TOKEN + '\\n'); process.exit(1);
}
`;

function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

function files(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return files(full);
    return entry.isFile() ? [full] : [];
  });
}

function leaks(text) {
  return [...Object.values(SECRETS), PUSH_URL_SECRET, UNLISTED_TOKEN].filter((secret) => text.includes(secret));
}

test('Journal·승인 레코드·설정·조회 출력에 토큰과 환경변수 값이 남지 않는다', () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'samsara-secrets-'));
  try {
    const home = path.join(tmp, 'home');
    const bin = path.join(tmp, 'bin');
    const origin = path.join(tmp, 'origin.git');
    const repo = path.join(tmp, 'repo');
    mkdirSync(home);
    mkdirSync(bin);
    writeFileSync(path.join(bin, 'gh'), FAKE_GH);
    chmodSync(path.join(bin, 'gh'), 0o755);

    git(tmp, 'init', '-q', '--bare', '-b', 'main', origin);
    git(tmp, 'clone', '-q', origin, repo);
    // gate 기록은 origin 설정값을 판정 대상으로 본다(#518). 가짜 gh 의 acme/demo 로 적고 실제 전송은 로컬 bare 로 보낸다.
    git(repo, 'remote', 'set-url', 'origin', 'https://github.com/acme/demo.git');
    git(repo, 'config', `url.${origin}.insteadOf`, 'https://github.com/acme/demo.git');
    writeFileSync(path.join(repo, 'a.txt'), 'base\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'base');
    git(repo, 'push', '-q', 'origin', 'main');
    git(repo, 'checkout', '-q', '-b', 'feat/7-x');
    writeFileSync(path.join(repo, 'b.txt'), 'work\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'work');
    const evidenceDir = path.join(repo, '.issue', '7', 'evidence');
    mkdirSync(evidenceDir, { recursive: true });
    const review = path.join(evidenceDir, 'review.json');
    writeFileSync(review, JSON.stringify({
      schemaVersion: 1, issue: 7, mode: 'delegate', status: 'reviewed', base: 'main', mergeBase: null,
      reviewedSha: git(repo, 'rev-parse', 'HEAD'),
      coverage: { total_files: 1, reviewed_files: 1, skipped_files: [] }, findings: [],
    }) + '\n');
    git(repo, 'add', '-f', review);
    git(repo, 'commit', '-qm', 'docs(issue-7): review');
    git(repo, 'push', '-q', 'origin', 'feat/7-x');
    git(repo, 'checkout', '-q', 'main');
    git(repo, 'remote', 'set-url', '--push', 'origin', `https://x-access-token:${PUSH_URL_SECRET}@github.com/acme/demo.git`);
    mkdirSync(evidenceDir, { recursive: true });
    writeFileSync(path.join(evidenceDir, 'comment.md'), '# report\n');

    const state = path.join(tmp, 'gh-state.json');
    const head = git(repo, 'rev-parse', 'feat/7-x');
    writeFileSync(state, JSON.stringify({
      pr: {
        number: 42, state: 'OPEN', headRefName: 'feat/7-x', baseRefName: 'main', headRefOid: head,
        baseRefOid: git(repo, 'rev-parse', 'main'), title: 'feat: work', body: '작업 요약', commits: [], mergeCommit: null, closingIssuesReferences: [],
      },
    }));
    const env = {
      ...process.env, ...SECRETS, HOME: home, GH_STATE: state, PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
    };
    const outputs = [];
    const cli = (cmd, args) => {
      const r = spawnSync(cmd, args, { cwd: repo, env, encoding: 'utf8' });
      outputs.push({ args: args.slice(1).join(' '), text: r.stdout + r.stderr });
      return r;
    };

    assert.equal(cli('sh', [HOOK]).status, 0);
    const settingsFile = path.join(home, '.issue', 'settings.json');
    assert.ok(JSON.parse(readFileSync(settingsFile, 'utf8')).cli, 'hook 이 cli 점검 결과를 기록했다');

    const userLock = [[{ scope: 'global-user-settings' }], { home }];
    updateSettingsFile(settingsFile, { provider: { jira: { tokenEnv: 'SAMSARA_JIRA_TOKEN' } } }, ...userLock);
    assert.throws(
      () => updateSettingsFile(settingsFile, { provider: { jira: { apiToken: SECRETS.SAMSARA_JIRA_TOKEN } } }, ...userLock),
      (error) => error.code === 'SETTINGS_SECRET' && leaks(error.message).length === 0,
    );

    const batch = path.join(tmp, 'batch.txt');
    writeFileSync(batch, `MERGE-BATCH pr=#42 head=${head} preflight=clean ci=success critic=proceed\nMERGE-BATCH integration=1/1\n`);
    assert.equal(cli('node', [MERGE, 'approve', '--operation', 'pr-merge', '--batch-file', batch]).status, 0);
    const failed = cli('node', [MERGE, 'merge', '--pr', '42', '--head', head, '--method', 'squash']);
    assert.notEqual(failed.status, 0, 'gh pr merge 실패가 성공으로 보고되지 않는다');
    assert.match(failed.stdout, /"reason": "HTTP 401: Bad credentials .*\[REDACTED\]/, 'gh 오류는 원인을 남기고 토큰만 가린다 (#321)');

    const common = path.join(ROOT, 'skills/issue-merge/scripts/issue-common.mjs');
    const failed2 = cli('node', ['--input-type=module', '-e',
      `const { fail } = await import(${JSON.stringify(pathToFileURL(common).href)}); fail('push 실패: ' + process.env.GH_TOKEN + ' ${UNLISTED_TOKEN}');`]);
    assert.equal(failed2.status, 1);
    assert.match(failed2.stderr, /^✗ push 실패: \[REDACTED\] \[REDACTED\]$/m, '공통 fail() 도 같은 규칙으로 가린다');

    const duplicate = cli('node', [START, 'worktree', '7', '--slug', 'x', '--layout', 'sibling', '--dry-run']);
    assert.equal(duplicate.status, 10);
    assert.match(duplicate.stderr, /DUPLICATE_START_HOLD=원격 브랜치 feat\/7-x/);
    for (const args of [[MERGE, 'inventory'], [START, 'base']]) {
      const r = cli('node', args);
      assert.equal(r.status, 0, `${args.slice(1).join(' ')}: ${r.stderr}`);
    }

    writeFileSync(state, JSON.stringify({ failPrList: true }));
    for (const subcommand of ['candidates', 'schedule']) {
      const r = cli('node', [MERGE, subcommand, '--base', 'main']);
      assert.equal(r.status, 2, subcommand);
      assert.match(r.stderr, /^✗ GH_QUERY_FAILED: gh pr list: HTTP 401: Bad credentials .*\[REDACTED\]/m);
    }

    const commonDir = path.join(repo, '.git', 'samsara');
    const journal = files(path.join(commonDir, 'journal'));
    assert.equal(journal.length, 1, 'merge 시도가 Journal 에 남는다');
    assert.match(readFileSync(journal[0], 'utf8'), /REDACTED/, 'gh 오류는 가린 채 남는다');

    const stored = [...files(home), ...files(commonDir)];
    assert.ok(stored.some((file) => file.includes(`${path.sep}approvals${path.sep}`)), '승인 레코드도 검사 대상이다');
    for (const file of stored) {
      assert.deepEqual(leaks(readFileSync(file, 'utf8')), [], file);
      if (process.platform !== 'win32' && file.startsWith(commonDir)) {
        assert.equal(lstatSync(file).mode & 0o077, 0, `소유자 전용 권한: ${file}`);
      }
    }
    for (const { args, text } of outputs) {
      assert.deepEqual(leaks(text), [], `조회·실행 명령 출력: ${args}`);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
