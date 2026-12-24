// 임시 저장소와 가짜 gh 로 merge 방식별 워크트리를 만들고 issue-merge.mjs 를 실행한다. 실제 저장소·herdr 는 건드리지 않는다.
// 사용: node scenario.mjs <issue-merge.mjs 경로>
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const script = path.resolve(process.argv[2]);
const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'sweep-scenario-')));
const [bin, origin, repo, merger] = ['bin', 'origin.git', 'repo', 'merger'].map((n) => path.join(tmp, n));
const env = {
  ...process.env, HOME: tmp, SAMSARA_DISABLE_HERDR: '1', PATH: `${bin}${path.delimiter}${process.env.PATH}`,
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
};
for (const k of Object.keys(env)) if (/^(HERDR_.*|GIT_(DIR|WORK_TREE|INDEX_FILE))$/.test(k)) delete env[k];
const git = (cwd, ...a) => {
  const r = spawnSync('git', a, { cwd, env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
mkdirSync(bin);
mkdirSync(path.join(tmp, '.issue'));
writeFileSync(path.join(tmp, '.issue', 'settings.json'), '{"git":{"provider":"native"}}');
git(tmp, 'init', '-q', '--bare', '-b', 'main', origin);
git(tmp, 'clone', '-q', origin, repo);
git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
git(repo, 'push', '-q', 'origin', 'main');
git(tmp, 'clone', '-q', origin, merger);

const prs = {};
const wt = (n) => path.join(tmp, `repo-issue-${n}`);
const commit = (cwd, file) => {
  writeFileSync(path.join(cwd, file), `${file}\n`);
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-q', '-m', file);
};
function work(n, state) {
  const branch = `feat/${n}-x`;
  git(repo, 'worktree', 'add', '-q', '--no-track', '-b', branch, wt(n), 'origin/main');
  commit(wt(n), `f${n}.txt`);
  git(wt(n), 'push', '-q', 'origin', branch);
  if (state) prs[branch] = { number: 100 + n, state, url: `https://github.com/o/r/pull/${100 + n}`, headRefOid: git(wt(n), 'rev-parse', 'HEAD') };
  return branch;
}
function merge(branch, how) {
  git(merger, 'fetch', '-q');
  if (how === 'squash') {
    git(merger, 'merge', '-q', '--squash', `origin/${branch}`);
    git(merger, 'commit', '-q', '-m', `squash ${branch}`);
  } else git(merger, 'merge', '-q', '--no-ff', '-m', `merge ${branch}`, `origin/${branch}`);
  git(merger, 'push', '-q', 'origin', 'main');
}

merge(work(1, 'MERGED'), 'merge');
const squashed = work(2, 'MERGED');
merge(squashed, 'squash');
git(merger, 'push', '-q', 'origin', '--delete', squashed);
work(3, 'OPEN');
work(4, null);
merge(work(5, 'MERGED'), 'merge');
writeFileSync(path.join(wt(5), 'wip.txt'), 'wip\n');
merge(work(6, 'MERGED'), 'squash');
commit(wt(6), 'later.txt');
git(wt(6), 'push', '-q', 'origin', 'feat/6-x');
merge(work(7, 'MERGED'), 'merge');
rmSync(wt(7), { recursive: true });
git(repo, 'fetch', '-q', '--prune');

writeFileSync(path.join(bin, 'gh'), `#!${process.execPath}
const a = process.argv.slice(2);
const prs = ${JSON.stringify(prs)};
const out = (v) => console.log(JSON.stringify(v));
if (a[0] === 'issue') out({ number: Number(a[2]), state: ['3', '4'].includes(a[2]) ? 'OPEN' : 'CLOSED', title: 'x', body: '', labels: [], comments: [], url: 'https://github.com/o/r/issues/' + a[2] });
else if (a[0] === 'pr' && a[1] === 'list') { const p = prs[a[a.indexOf('--head') + 1]]; out(p ? [p] : []); }
else if (a[0] === 'pr' && a[1] === 'view') out({ ...Object.values(prs).find((p) => String(p.number) === a[2]), body: '', comments: [] });
`, { mode: 0o755 });

const lines = (text) => text.split('\n').filter(Boolean);
const show = () => {
  console.log(`워크트리 등록: ${lines(git(repo, 'worktree', 'list', '--porcelain')).filter((l) => l.startsWith('worktree ')).slice(1).map((l) => path.basename(l)).join(' ')}`);
  console.log(`폴더: ${[1, 2, 3, 4, 5, 6, 7].filter((n) => existsSync(wt(n))).map((n) => `#${n}`).join(' ')}`);
  console.log(`로컬 브랜치: ${lines(git(repo, 'branch', '--format=%(refname:short)')).join(' ')}`);
  console.log(`원격 브랜치: ${lines(git(repo, 'ls-remote', '--heads', 'origin')).map((l) => l.split('refs/heads/')[1]).join(' ')}`);
};
const run = (...a) => {
  const r = spawnSync('node', [script, ...a], { cwd: repo, env, encoding: 'utf8' });
  console.log(`\n$ issue-merge.mjs ${a.join(' ')}\nexit ${r.status}`);
  return r;
};

console.log('준비: #1 merge commit, #2 squash+원격 삭제, #3 PR 열림, #4 PR 없음, #5 merge 뒤 미커밋 변경, #6 merge 뒤 추가 커밋, #7 merge 뒤 폴더 사라짐\n');
show();
const inventory = JSON.parse(run('inventory').stdout);
for (const w of inventory.worktrees) console.log(`후보 ${w.branch} pr=${w.pr?.state ?? '없음'} ahead=${w.ahead}`);
for (const w of inventory.excluded) console.log(`제외 ${w.branch}: ${w.reason}`);
for (const args of [['cleanup-merged', '--dry-run'], ['cleanup-merged']]) {
  const r = run(...args);
  console.log(lines(r.stderr.replaceAll(tmp, '<tmp>')).slice(0, 12).join('\n'));
  show();
}
rmSync(tmp, { recursive: true, force: true });
