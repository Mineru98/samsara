// Usage: node repro-208.mjs <path to issue-merge.mjs>
// Calls `cleanup` directly against a temp repo, a bare origin and a fake gh, one scenario per #208 completion item.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const SCRIPT = path.resolve(process.argv[2]);
const sh = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

function world({ branch = 'feat/7-x', wtName = 'wt', comments = [], prComments = [] } = {}) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'repro-208-'));
  const bin = path.join(tmp, 'bin');
  const origin = path.join(tmp, 'origin.git');
  const repo = path.join(tmp, 'repo');
  const wt = path.join(tmp, wtName);
  mkdirSync(bin);
  sh(tmp, 'init', '-q', '--bare', '-b', 'main', origin);
  sh(tmp, 'clone', '-q', origin, repo);
  sh(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
  sh(repo, 'push', '-q', 'origin', 'main');
  sh(repo, 'worktree', 'add', '-q', '-b', branch, wt);
  writeFileSync(path.join(wt, 'a.txt'), 'a\n');
  sh(wt, 'add', 'a.txt');
  sh(wt, 'commit', '-q', '-m', 'work');
  sh(wt, 'push', '-q', 'origin', branch);
  sh(repo, 'merge', '-q', '--ff-only', branch);
  const head = sh(wt, 'rev-parse', 'HEAD');
  const fill = (list) => list.map((body) => ({ body: body.replaceAll('<HEAD>', head) }));
  const issue = JSON.stringify({ number: 7, state: 'CLOSED', body: '', labels: [], comments: fill(comments) });
  const pr = JSON.stringify({ headRefOid: head, body: 'merged', comments: fill(prComments) });
  writeFileSync(path.join(bin, 'gh'), `#!/bin/sh
case "$1 $2" in
  "auth status") exit 0;;
  "issue view") cat <<'JSON'
${issue}
JSON
;;
  "pr list") echo '[{"number":9,"state":"MERGED"}]';;
  "pr view") cat <<'JSON'
${pr}
JSON
;;
esac
exit 0
`);
  chmodSync(path.join(bin, 'gh'), 0o755);
  const env = { ...process.env, HOME: tmp, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  const run = (...args) => {
    const r = spawnSync('node', [SCRIPT, ...args], { cwd: repo, env, encoding: 'utf8' });
    let out = null;
    try { out = JSON.parse(r.stdout); } catch { out = null; }
    return { code: r.status, out, stderr: r.stderr.trim() };
  };
  const remoteHas = () => sh(tmp, 'ls-remote', origin, `refs/heads/${branch}`) !== '';
  return { tmp, repo, wt, head, run, remoteHas, done: () => rmSync(tmp, { recursive: true, force: true }) };
}

const pick = (out) => (out ? Object.fromEntries(Object.entries(out).filter(([k]) => [
  'held', 'holdCode', 'worktreeRemoved', 'branchDeleted', 'remoteBranchDeleted', 'remoteBranchReason', 'askReasons',
  'evidencePreserved', 'remainingFiles', 'blockers',
].includes(k))) : null);
const report = (title, r, extra) => console.log(`## ${title}\nexit=${r.code} ${JSON.stringify(pick(r.out))}${r.out ? '' : ` stderr=${r.stderr.split('\n')[0]}`}\n${extra}\n`);

{
  const w = world();
  w.run('approve', '--operation', 'worktree-cleanup', '--worktree', w.wt);
  writeFileSync(path.join(w.wt, 'unsaved.txt'), 'written after approval\n');
  const r = w.run('cleanup', '--worktree', w.wt, '--force');
  report('T08 승인 뒤 생긴 미커밋 파일을 --force 로 지우려 함', r, `unsaved.txt 남음=${existsSync(path.join(w.wt, 'unsaved.txt'))}`);
  w.done();
}
{
  const w = world();
  writeFileSync(path.join(w.wt, 'wip.txt'), 'wip\n');
  const r = w.run('cleanup', '--worktree', w.wt, '--force');
  report('T08 승인 없이 dirty 워크트리를 --force 로 지우려 함', r, `wip.txt 남음=${existsSync(path.join(w.wt, 'wip.txt'))}`);
  w.done();
}
{
  const w = world({ branch: 'feat/13-x', wtName: 'repo-issue-12' });
  const r = w.run('cleanup', '--worktree', w.wt);
  report('소유 불일치 repo-issue-12 경로에 이슈 13 브랜치', r, `워크트리 남음=${existsSync(w.wt)}`);
  w.done();
}
{
  const w = world();
  const link = path.join(w.tmp, 'link');
  symlinkSync(w.wt, link);
  w.run('approve', '--operation', 'worktree-cleanup', '--worktree', link);
  const r = w.run('cleanup', '--worktree', link);
  report('T37 symlink 경로로 워크트리 지정', r, `워크트리 남음=${existsSync(w.wt)}`);
  w.done();
}
{
  const w = world();
  const outside = path.join(w.tmp, 'outside');
  mkdirSync(outside);
  writeFileSync(path.join(outside, 'keep.txt'), 'keep\n');
  const r = w.run('cleanup', '--worktree', path.join(w.wt, '..', 'outside'));
  report('T37 .. 로 워크트리 밖 디렉터리 지정', r, `outside/keep.txt 남음=${existsSync(path.join(outside, 'keep.txt'))}`);
  w.done();
}
{
  const w = world({ comments: ['![후](https://github.com/o/r/blob/<HEAD>/.issue/7/evidence/after/a.webp)'] });
  const dry = w.run('cleanup', '--worktree', w.wt, '--dry-run');
  const r = w.run('cleanup', '--worktree', w.wt);
  report('R-06 이슈 코멘트 증거 URL 이 작업 브랜치 커밋 SHA 를 가리킴', r, `dry-run askReasons=${JSON.stringify(dry.out?.askReasons)} 원격 브랜치 남음=${w.remoteHas()}`);
  w.done();
}
{
  const w = world({ prComments: ['![후](https://raw.githubusercontent.com/o/r/feat/7-x/.issue/7/evidence/after/a.webp)'] });
  const r = w.run('cleanup', '--worktree', w.wt);
  report('R-06 PR 코멘트 증거 URL 이 작업 브랜치를 가리킴', r, `원격 브랜치 남음=${w.remoteHas()}`);
  w.done();
}
{
  const w = world();
  const r = w.run('cleanup', '--worktree', w.wt);
  report('정상 흐름 merge·close 된 깨끗한 워크트리', r, `워크트리 남음=${existsSync(w.wt)} 원격 브랜치 남음=${w.remoteHas()}`);
  w.done();
}
