/**
 * #619 완료 기준 6. close 가 성공한 뒤 마무리 명령 세 개가 모두 실패해도 이슈 상태·라벨·Journal 과 close 출력이 그대로인지 본다.
 * 임시 저장소와 가짜 gh 만 쓰고 실제 저장소·이슈는 건드리지 않는다.
 *   node .issue/619/evidence/scenario-failure.mjs <issue-merge.mjs 경로>
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const script = path.resolve(process.argv[2]);
const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'scenario-619-failure-')));
const [bin, origin, repo, wt] = ['bin', 'origin.git', 'repo', 'wt'].map((n) => path.join(tmp, n));
const file = path.join(tmp, 'gh.json');
const env = {
  ...process.env, HOME: tmp, PATH: `${bin}${path.delimiter}${process.env.PATH}`, GH_REPO: 'o/r',
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
};
const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const run = (...args) => {
  const r = spawnSync(process.execPath, [script, ...args], { cwd: repo, env, encoding: 'utf8' });
  console.log(`\n$ issue-merge.mjs ${args.join(' ').replaceAll(tmp, '<tmp>')}   (exit ${r.status})`);
  return r;
};
const print = (text) => console.log(text.trim().replaceAll(tmp, '<tmp>'));

mkdirSync(bin);
git(tmp, 'init', '-q', '--bare', '-b', 'main', origin);
git(tmp, 'clone', '-q', origin, repo);
git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
git(repo, 'push', '-q', 'origin', 'main');
git(repo, 'worktree', 'add', '-q', '-b', 'feat/7-x', wt);
writeFileSync(path.join(wt, 'b.txt'), 'work\n');
git(wt, 'add', 'b.txt');
git(wt, 'commit', '-q', '-m', 'work');
for (const at of [wt, repo]) mkdirSync(path.join(at, '.issue', '7', 'evidence'), { recursive: true });
writeFileSync(path.join(wt, '.issue', '7', 'evidence', 'review.json'), JSON.stringify({
  schemaVersion: 1, issue: 7, mode: 'delegate', status: 'reviewed', base: 'main', mergeBase: null, reviewedSha: git(wt, 'rev-parse', 'HEAD'),
  coverage: { total_files: 1, reviewed_files: 1, skipped_files: [] }, findings: [],
}));
git(wt, 'add', '-f', '.issue');
git(wt, 'commit', '-q', '-m', 'docs(issue-7): review');
git(wt, 'push', '-q', 'origin', 'feat/7-x');
writeFileSync(path.join(repo, '.issue', '7', 'evidence', 'comment.md'), '# report\n');
const head = git(wt, 'rev-parse', 'HEAD');
writeFileSync(file, JSON.stringify({
  issue: { number: 7, title: '하위 이슈', state: 'OPEN', url: 'https://github.com/o/r/issues/7', body: '', labels: [{ name: 'status:review' }], comments: [] },
  pr: { number: 42, state: 'OPEN', url: 'https://github.com/o/r/pull/42', isDraft: false, headRefName: 'feat/7-x', headRefOid: head, baseRefName: 'main',
    baseRefOid: git(repo, 'rev-parse', 'HEAD'), title: 'feat: work', body: '작업 요약', commits: [], mergeCommit: null, closingIssuesReferences: [] },
}));
// 관계, 이슈 목록, 전체 PR 목록 조회는 HTTP 502 로 실패한다.
writeFileSync(path.join(bin, 'gh'), `#!${process.execPath}
const fs = require('node:fs');
const a = process.argv.slice(2);
const s = JSON.parse(fs.readFileSync(${JSON.stringify(file)}, 'utf8'));
const out = (v) => console.log(JSON.stringify(v));
const all = (flag) => a.flatMap((v, i) => (v === flag ? [a[i + 1]] : []));
const call = a.slice(0, 2).join(' ');
if (a.at(-1).includes('subIssues') || call === 'issue list' || (call === 'pr list' && !a.includes('--head'))) { console.error('HTTP 502'); process.exit(1); }
if (call === 'issue view') out(s.issue);
else if (call === 'issue edit') s.issue.labels = s.issue.labels.filter((l) => !all('--remove-label').includes(l.name)).concat(all('--add-label').map((name) => ({ name })));
else if (call === 'issue close') s.issue.state = 'CLOSED';
else if (call === 'pr view') out(s.pr);
else if (call === 'pr list') out([s.pr]);
else if (call === 'pr checks') out([{ name: 'test', bucket: 'pass' }]);
else if (call === 'pr merge') { s.pr.state = 'MERGED'; s.pr.mergeCommit = { oid: 'f'.repeat(40) }; }
fs.writeFileSync(${JSON.stringify(file)}, JSON.stringify(s));
`, { mode: 0o755 });

const journalDir = path.join(repo, '.git', 'samsara', 'journal');
const journal = () => readdirSync(journalDir).filter((f) => f.endsWith('.json')).sort().map((f) => readFileSync(path.join(journalDir, f), 'utf8'));
const snapshot = () => JSON.stringify([readFileSync(file, 'utf8'), journal()]);
const show = (title) => {
  const { issue, pr } = JSON.parse(readFileSync(file, 'utf8'));
  console.log(`\n== ${title}`);
  console.log(`PR #42 ${pr.state} / 이슈 #7 ${issue.state} ${issue.labels.map((l) => l.name).join(',')} / 코멘트 ${issue.comments.length}개`);
  for (const op of journal().map((text) => JSON.parse(text))) console.log(`Journal ${op.operationType} ${op.status}`);
};

const batch = path.join(tmp, 'batch.txt');
writeFileSync(batch, `MERGE-BATCH pr=#42 head=${head} preflight=clean ci=success critic=proceed\nMERGE-BATCH integration=1/1\n`);
const approved = run('approve', '--operation', 'pr-merge', '--batch-file', batch);
const merged = run('merge', '--pr', '42', '--head', head, '--method', 'squash');
if (approved.status || merged.status) throw new Error(`${approved.stderr}${merged.stderr}`);
const closed = run('close', '--issue', '7');
print(closed.stdout);
show('close 직후');
const before = snapshot();
git(repo, 'remote', 'set-url', 'origin', path.join(tmp, 'none'));
for (const args of [['sync-base'], ['close-parents', '7'], ['external-merged']]) print(run(...args).stderr);
show('마무리 명령이 모두 실패한 뒤');
console.log(`\n이슈·PR·라벨·코멘트와 Journal 파일 내용이 close 직후와 같은가: ${snapshot() === before ? '예' : '아니오'}`);
rmSync(tmp, { recursive: true, force: true });
