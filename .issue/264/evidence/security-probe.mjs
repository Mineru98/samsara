#!/usr/bin/env node
// 이슈 #264 전후 비교 probe. 사용: node security-probe.mjs <plugin-root>
// 각 항목은 "거부됨"이 기대 동작이다. 임시 저장소만 쓰고 끝나면 지운다.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(process.argv[2] ?? '.');
const mod = (rel) => import(pathToFileURL(path.join(root, rel)).href);
const tmp = mkdtempSync(path.join(tmpdir(), 'probe-264-'));
const rows = [];
const report = (item, refused, detail) => rows.push({ item, verdict: refused ? 'refused' : 'ALLOWED', detail });
const git = (cwd, ...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' });

function repo(name) {
  const dir = path.join(tmp, name);
  mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(dir, 'README.md'), 'x\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'base');
  return dir;
}

try {
  {
    const cc = await mod('skills/issue-start/scripts/commit-check.mjs');
    const dir = repo('attr');
    writeFileSync(path.join(dir, '.gitattributes'), '*.txt -diff\n');
    writeFileSync(path.join(dir, 'notes.txt'), `token ghp_${'a'.repeat(36)}\n`);
    git(dir, 'add', '.');
    const r = cc.scanSecrets(dir, { source: 'staged', changes: cc.listChanges(dir, 'staged') });
    report('secret: .gitattributes -diff 로 숨긴 토큰', r.status !== 'clean-within-scanner-scope', `status=${r.status} findings=${r.findings.length}`);
  }

  const lock = await mod('skills/issue-start/scripts/issue-lock.mjs');
  {
    const dir = repo('lockdir');
    const elsewhere = path.join(tmp, 'elsewhere-locks');
    mkdirSync(elsewhere);
    mkdirSync(path.join(dir, '.git', 'samsara'));
    symlinkSync(elsewhere, path.join(dir, '.git', 'samsara', 'locks'));
    let outcome;
    try {
      lock.withLocks([{ scope: 'issue', id: 1 }], () => {
        outcome = `lock 을 잡음, 대상 디렉터리 파일=${readdirSync(elsewhere).join(',')}`;
      }, { cwd: dir });
    } catch (error) {
      outcome = error.code ?? error.message;
    }
    report('lock: symlink 로 바꾼 locks 디렉터리', !outcome.startsWith('lock 을 잡음'), outcome);
  }
  {
    const dir = repo('lockfile');
    const locks = path.join(dir, '.git', 'samsara', 'locks');
    mkdirSync(locks, { recursive: true });
    const target = path.join(tmp, 'victim.json');
    writeFileSync(target, JSON.stringify({ version: 2, pid: 999999, host: 'nowhere', token: 't' }));
    symlinkSync(target, path.join(locks, 'issue-1.lock'));
    let outcome;
    try {
      lock.withLocks([{ scope: 'issue', id: 1 }], () => { outcome = 'lock 을 잡음'; }, { cwd: dir, timeoutMs: 200 });
    } catch (error) {
      outcome = error.code ?? error.message;
    }
    report('lock: symlink 로 바꾼 lock 파일', outcome === 'LOCK_UNSAFE_PATH', outcome);
  }
  {
    const journal = await mod('skills/issue-start/scripts/issue-journal.mjs');
    const dir = repo('journal');
    const elsewhere = path.join(tmp, 'elsewhere-journal');
    mkdirSync(elsewhere);
    mkdirSync(path.join(dir, '.git', 'samsara'));
    symlinkSync(elsewhere, path.join(dir, '.git', 'samsara', 'journal'));
    let outcome;
    try {
      journal.beginOperation({ cwd: dir, operationType: 'worktree-create', idempotencyKey: 'k', issueId: '1' });
      outcome = 'journal 기록함';
    } catch (error) {
      outcome = error.code ?? error.message;
    }
    report('journal: symlink 로 바꾼 journal 디렉터리', outcome !== 'journal 기록함', outcome);
  }

  {
    const world = approvalWorld();
    const approve = world.approve();
    const first = world.cli('merge', '--pr', '42', '--head', world.head, '--method', 'squash');
    const second = world.cli('merge', '--pr', '42', '--head', world.head, '--method', 'squash');
    report('승인 재사용: merge 된 PR 에 같은 레코드로 다시 merge', !second.calls.some((c) => c.startsWith('pr merge')),
      `approve=${approve.status} 1차=${first.status} 2차=${second.status} 2차 gh 호출=${second.calls.filter((c) => /^pr merge/.test(c)).length}`);
    const close1 = world.cli('close', '--issue', '7', '--comment-file', world.comment);
    const close2 = world.cli('close', '--issue', '7', '--comment-file', world.comment);
    const writes = close2.calls.filter((c) => /^issue (comment|close|edit)/.test(c));
    report('승인 재사용: 닫힌 이슈에 같은 레코드로 다시 close', writes.length === 0, `1차=${close1.status} 2차=${close2.status} 2차 쓰기 호출=${writes.join(' | ') || '없음'}`);

    const other = world.clone();
    const copied = world.cli('merge', '--pr', '42', '--head', world.head, '--method', 'squash', { cwd: other });
    report('승인 재사용: 다른 clone 으로 복사한 레코드', !copied.calls.some((c) => c.startsWith('pr merge')), `exit=${copied.status} reasons=${JSON.stringify(copied.json?.rejected?.map((r) => r.reason) ?? null)}`);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

const width = Math.max(...rows.map((r) => r.item.length));
for (const r of rows) console.log(`${r.verdict.padEnd(8)} ${r.item.padEnd(width)}  ${r.detail}`);
console.log(`\nrefused ${rows.filter((r) => r.verdict === 'refused').length}/${rows.length}`);

function approvalWorld() {
  const dir = path.join(tmp, 'approval');
  const bin = path.join(dir, 'bin');
  const origin = path.join(dir, 'origin.git');
  const main = path.join(dir, 'repo');
  const wt = path.join(dir, 'wt');
  mkdirSync(bin, { recursive: true });
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, 'clone', '-q', origin, main);
  writeFileSync(path.join(main, 'a.txt'), 'base\n');
  git(main, 'add', '.');
  git(main, 'commit', '-qm', 'base');
  git(main, 'push', '-q', 'origin', 'main');
  git(main, 'worktree', 'add', '-q', '-b', 'feat/7-x', wt);
  writeFileSync(path.join(wt, 'b.txt'), 'work\n');
  git(wt, 'add', '.');
  git(wt, 'commit', '-qm', 'work');
  git(wt, 'push', '-q', 'origin', 'feat/7-x');
  mkdirSync(path.join(main, '.issue', '7', 'evidence'), { recursive: true });
  writeFileSync(path.join(main, '.issue', '7', 'evidence', 'comment.md'), '# report\n');
  const comment = path.join(dir, 'close.md');
  writeFileSync(comment, '통합 검증 완료\n');
  writeFileSync(path.join(bin, 'gh'), `#!/usr/bin/env node
const fs = require('node:fs');
const s = JSON.parse(fs.readFileSync(process.env.GH_STATE, 'utf8'));
const argv = process.argv.slice(2);
fs.appendFileSync(process.env.GH_LOG, argv.join(' ') + '\\n');
const save = () => fs.writeFileSync(process.env.GH_STATE, JSON.stringify(s));
const out = (v) => process.stdout.write(JSON.stringify(v) + '\\n');
switch (argv.slice(0, 2).join(' ')) {
  case 'pr view': out(s.pr); break;
  case 'pr list': out([{ number: s.pr.number, state: s.pr.state }]); break;
  case 'pr checks': out([{ name: 'test', bucket: 'pass' }]); break;
  case 'pr merge':
    if (s.pr.state === 'MERGED') { process.stderr.write('Pull request is already merged\\n'); process.exit(1); }
    s.pr.state = 'MERGED'; s.pr.mergeCommit = { oid: 'f'.repeat(40) }; save(); break;
  case 'issue view': out({ number: 7, state: s.issueState, labels: [], comments: [] }); break;
  case 'issue close': s.issueState = 'CLOSED'; save(); break;
}
`);
  chmodSync(path.join(bin, 'gh'), 0o755);
  const head = git(wt, 'rev-parse', 'HEAD').stdout.trim();
  const state = path.join(dir, 'gh-state.json');
  const log = path.join(dir, 'gh.log');
  writeFileSync(state, JSON.stringify({
    pr: { number: 42, state: 'OPEN', headRefName: 'feat/7-x', baseRefName: 'main', headRefOid: head,
      baseRefOid: git(main, 'rev-parse', 'HEAD').stdout.trim(), title: 'feat: work', body: '작업 요약', commits: [], mergeCommit: null },
    issueState: 'OPEN',
  }));
  const env = { ...process.env, HOME: dir, GH_STATE: state, GH_LOG: log, PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const script = path.join(root, 'skills/issue-merge/scripts/issue-merge.mjs');
  const cli = (...args) => {
    const opts = typeof args.at(-1) === 'object' ? args.pop() : {};
    rmSync(log, { force: true });
    const r = spawnSync('node', [script, ...args], { cwd: opts.cwd ?? main, env, encoding: 'utf8' });
    let json = null;
    try { json = JSON.parse(r.stdout); } catch { json = null; }
    return { status: r.status, json, calls: existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [] };
  };
  const approve = () => {
    const batch = path.join(dir, 'batch.txt');
    writeFileSync(batch, `MERGE-BATCH pr=#42 head=${head} preflight=clean ci=success critic=proceed\nMERGE-BATCH integration=1/1\n`);
    return cli('approve', '--operation', 'pr-merge', '--batch-file', batch);
  };
  const clone = () => {
    const other = path.join(dir, 'other');
    git(dir, 'clone', '-q', origin, other);
    mkdirSync(path.join(other, '.issue', '7', 'evidence'), { recursive: true });
    writeFileSync(path.join(other, '.issue', '7', 'evidence', 'comment.md'), '# report\n');
    const from = path.join(main, '.git', 'samsara', 'approvals');
    const to = path.join(other, '.git', 'samsara', 'approvals');
    mkdirSync(to, { recursive: true });
    for (const f of readdirSync(from)) writeFileSync(path.join(to, f), readFileSync(path.join(from, f)));
    const raw = JSON.parse(readFileSync(state, 'utf8'));
    raw.pr.state = 'OPEN';
    writeFileSync(state, JSON.stringify(raw));
    return other;
  };
  return { cli, approve, clone, head, comment };
}
