/**
 * #619 전후 비교 시나리오. 임시 저장소와 가짜 gh 만 쓰고 실제 저장소·이슈는 건드리지 않는다.
 *   node .issue/619/evidence/scenario.mjs <issue-merge.mjs 경로>
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const script = path.resolve(process.argv[2]);
const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'scenario-619-')));
const [bin, origin, repo, other] = ['bin', 'origin.git', 'repo', 'other'].map((n) => path.join(tmp, n));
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
mkdirSync(bin);
git(tmp, 'init', '-q', '--bare', '-b', 'main', origin);
git(tmp, 'clone', '-q', origin, repo);
git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
git(repo, 'push', '-q', 'origin', 'main');
git(tmp, 'clone', '-q', origin, other);
git(other, 'commit', '-q', '--allow-empty', '-m', 'merge #10');
git(other, 'commit', '-q', '--allow-empty', '-m', 'merge #20 (웹에서 merge)');
git(other, 'push', '-q', 'origin', 'main');
const sha = git(other, 'rev-parse', 'HEAD');

const issue = (title, state, body, label, parent = null) => ({ title, state, body, labels: [label], parent, comments: [] });
writeFileSync(file, JSON.stringify({
  issues: {
    1: issue('에픽: 완료 기준을 모두 체크함', 'OPEN', '## 완료 기준\n\n- [x] 끝남\n', 'status:open', 2),
    2: issue('상위 에픽: 완료 기준이 남음', 'OPEN', '## 완료 기준\n\n- [x] 끝남\n- [ ] 운영 확인\n', 'status:open'),
    10: issue('마지막 하위 이슈(방금 close)', 'CLOSED', '', 'status:close', 1),
    20: issue('웹에서 merge 된 이슈', 'OPEN', '', 'status:review'),
  },
  prs: [{ number: 120, state: 'MERGED', url: 'https://github.com/o/r/pull/120', isDraft: false, headRefName: 'fix/20-x',
    headRefOid: sha, baseRefName: 'main', baseRefOid: sha, body: '', mergeCommit: { oid: sha } }],
}));
writeFileSync(path.join(bin, 'gh'), `#!${process.execPath}
const fs = require('node:fs');
const a = process.argv.slice(2);
const s = JSON.parse(fs.readFileSync(${JSON.stringify(file)}, 'utf8'));
const out = (v) => console.log(JSON.stringify(v));
const url = (n) => 'https://github.com/o/r/issues/' + n;
const view = (n) => ({ ...s.issues[n], number: Number(n), url: url(n), labels: s.issues[n].labels.map((name) => ({ name })), stateReason: '' });
const node = (n) => ({ number: Number(n), state: s.issues[n].state, url: url(n), title: s.issues[n].title });
const list = (nodes) => ({ nodes, totalCount: nodes.length });
const all = (flag) => a.flatMap((v, i) => (v === flag ? [a[i + 1]] : []));
const it = s.issues[a[2]];
if (a[0] === 'issue' && a[1] === 'view') {
  if (a.at(-1).includes('subIssues')) out({ url: url(a[2]), parent: it.parent ? node(it.parent) : null,
    subIssues: list(Object.keys(s.issues).filter((n) => String(s.issues[n].parent) === a[2]).map(node)), blockedBy: list([]), blocking: list([]) });
  else out(view(a[2]));
} else if (a[0] === 'issue' && a[1] === 'list') out(Object.keys(s.issues).filter((n) => s.issues[n].state === 'OPEN').map(view));
else if (a[0] === 'issue' && a[1] === 'edit') it.labels = it.labels.filter((l) => !all('--remove-label').includes(l)).concat(all('--add-label'));
else if (a[0] === 'issue' && a[1] === 'comment') it.comments.push({ body: fs.readFileSync(a[a.indexOf('--body-file') + 1], 'utf8') });
else if (a[0] === 'issue' && a[1] === 'close') it.state = 'CLOSED';
else if (a[0] === 'pr' && a[1] === 'list') out(a.includes('--head') ? s.prs.filter((p) => p.headRefName === a[a.indexOf('--head') + 1]) : s.prs);
else if (a[0] === 'pr' && a[1] === 'view') out(s.prs.find((p) => String(p.number) === a[2]));
fs.writeFileSync(${JSON.stringify(file)}, JSON.stringify(s));
`, { mode: 0o755 });

const show = (title) => {
  const s = JSON.parse(readFileSync(file, 'utf8'));
  git(repo, 'fetch', '-q');
  console.log(`\n== ${title}`);
  console.log(`메인 체크아웃이 뒤처진 커밋: ${git(repo, 'rev-list', '--count', 'HEAD..origin/main')}`);
  for (const [n, i] of Object.entries(s.issues)) console.log(`#${n} ${i.state} ${i.labels.join(',')} — ${i.title}`);
  for (const [n, i] of Object.entries(s.issues)) for (const c of i.comments) console.log(`#${n} 코멘트:\n${c.body.trim().replace(/^/gm, '  ')}`);
};
show('close --issue 10 직후');
for (const args of [['sync-base'], ['close-parents', '10'], ['external-merged'], ['external-merged', '--close', 'https://github.com/o/r/issues/20', 'https://github.com/o/r/pull/120']]) {
  const r = spawnSync(process.execPath, [script, ...args], { cwd: repo, env, encoding: 'utf8' });
  console.log(`\n$ issue-merge.mjs ${args.join(' ')}   (exit ${r.status})`);
  console.log(r.stderr.trim().split('\n').slice(0, r.status === 2 ? 1 : undefined).join('\n').replaceAll(tmp, '<tmp>'));
}
show('마무리 뒤');
rmSync(tmp, { recursive: true, force: true });
