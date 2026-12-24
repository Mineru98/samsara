// #616 재현. 임시 저장소에서 squash merge 뒤 작업 브랜치에만 있는 증거 커밋 URL 이 있는 상태를 만들고 cleanup 을 돌린다.
// 사용법: node repro.mjs <저장소 루트>   (gh·herdr 는 가짜, git 은 실제)
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const script = path.join(path.resolve(process.argv[2]), 'skills/issue-merge/scripts/issue-merge.mjs');
const tmp = mkdtempSync(path.join(realpathSync(tmpdir()), 'repro-616-'));
const [bin, origin, repo, wt, log] = ['bin', 'origin.git', 'repo', 'wt', 'herdr.log'].map((n) => path.join(tmp, n));
const env = { ...process.env, HOME: tmp, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
for (const key of Object.keys(env)) if (/^(HERDR_|GIT_|SAMSARA_|NODE_TEST)/.test(key)) delete env[key];
Object.assign(env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' });
const run = (cwd, cmd, ...args) => spawnSync(cmd, args, { cwd, env, encoding: 'utf8' });
const git = (cwd, ...args) => {
  const r = run(cwd, 'git', ...args);
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
try {
  mkdirSync(bin);
  mkdirSync(path.join(tmp, '.issue'));
  writeFileSync(path.join(tmp, '.issue/settings.json'), '{"git":{"provider":"native"}}');
  git(tmp, 'init', '-q', '--bare', '-b', 'main', origin);
  git(tmp, 'clone', '-q', origin, repo);
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
  git(repo, 'push', '-q', 'origin', 'main');
  git(repo, 'worktree', 'add', '-q', '-b', 'feat/185-x', wt);
  writeFileSync(path.join(wt, 'a.txt'), 'work\n');
  git(wt, 'add', '-A');
  git(wt, 'commit', '-q', '-m', 'work + evidence');
  git(wt, 'push', '-q', 'origin', 'feat/185-x');
  const head = git(wt, 'rev-parse', 'HEAD');
  git(repo, 'merge', '-q', '--squash', 'feat/185-x');
  git(repo, 'commit', '-q', '-m', 'squash merge');
  git(repo, 'push', '-q', 'origin', 'main');
  const issue = { number: 185, state: 'CLOSED', body: '', labels: [], comments: [{ body: `![후](https://github.com/o/r/blob/${head}/a.webp)` }] };
  const answers = {
    'issue view': issue, 'pr list': [{ number: 9, state: 'MERGED' }], 'pr view': { headRefOid: head, body: '', comments: [] },
  };
  writeFileSync(path.join(bin, 'gh'), `#!${process.execPath}
const a = ${JSON.stringify(answers)}[process.argv.slice(2, 4).join(' ')];
if (a) console.log(JSON.stringify(a));
`, { mode: 0o755 });
  const ws = (workspace_id, checkout_path) => ({ workspace_id, worktree: { checkout_path, is_linked_worktree: true, repo_key: path.join(repo, '.git') } });
  writeFileSync(path.join(bin, 'herdr'), `#!${process.execPath}
const args = process.argv.slice(2).join(' ');
require('node:fs').appendFileSync(${JSON.stringify(log)}, args + '\\n');
const a = ${JSON.stringify({
    'status --json': { server: { running: true } },
    'workspace list': { result: { workspaces: [ws('w7', wt), ws('w8', `${wt}-other`)] } },
    'agent list': { result: { agents: [{ agent_status: 'working', workspace_id: 'w8' }] } },
    'workspace close w7': { result: {} },
  })}[args];
if (!a) process.exit(1);
console.log(JSON.stringify(a));
`, { mode: 0o755 });
  const cleanup = (...extra) => run(repo, process.execPath, script, 'cleanup', '--worktree', wt, '--branch', 'feat/185-x', ...extra);
  const show = (title, r) => {
    const { worktree, approvalId, note, ...json } = JSON.parse(r.stdout);
    console.log(`$ ${title}\nexit ${r.status}\n${JSON.stringify(json, null, 2)}\n${r.stderr}`.replaceAll(tmp, '<tmp>'));
  };
  show('cleanup --dry-run', cleanup('--dry-run'));
  show('cleanup', cleanup());
  console.log('$ 실행 뒤 상태');
  console.log(JSON.stringify({
    worktree: existsSync(wt) ? '남음' : '제거됨',
    localBranch: git(repo, 'branch', '--list', 'feat/185-x') ? '남음' : '제거됨',
    remoteBranch: git(repo, 'ls-remote', 'origin', 'refs/heads/feat/185-x') ? '남음' : '제거됨',
    herdrCalls: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [],
  }, null, 2));
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
