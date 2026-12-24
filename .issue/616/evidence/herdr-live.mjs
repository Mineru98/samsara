// #616 실제 herdr 확인. 임시 저장소의 메인 체크아웃과 워크트리에 workspace 를 하나씩 만들고,
// 워크트리를 제거한 뒤 워크트리 workspace 만 닫히는지 본다. 이 스크립트가 만든 workspace 만 닫는다.
// 사용법: node herdr-live.mjs <저장소 루트>
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const module = path.join(path.resolve(process.argv[2]), 'skills/issue-merge/scripts/worktree-provider.mjs');
const { nativeGitProvider } = await import(pathToFileURL(module).href);
const tmp = mkdtempSync(path.join(realpathSync(tmpdir()), 'herdr-616-'));
const repo = path.join(tmp, 'repo');
const wt = path.join(tmp, 'wt');
const run = (cmd, ...args) => {
  const r = spawnSync(cmd, args, { cwd: repo, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
};
const workspaces = () => JSON.parse(run('herdr', 'workspace', 'list')).result.workspaces;
const mine = () => workspaces().filter((w) => w.worktree?.checkout_path?.startsWith(tmp));
const others = () => workspaces().filter((w) => !w.worktree?.checkout_path?.startsWith(tmp)).map((w) => `${w.workspace_id}:${w.tab_count}`).sort().join();
const show = (list) => list.map((w) => (w.worktree.is_linked_worktree ? '워크트리 workspace' : '메인 체크아웃 workspace')).sort();
try {
  mkdirSync(repo);
  run('git', 'init', '-q', '-b', 'main');
  run('git', '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base');
  run('git', 'worktree', 'add', '-q', '-b', 'feat/185-x', wt);
  const before = others();
  run('herdr', 'workspace', 'create', '--cwd', repo, '--no-focus');
  run('herdr', 'worktree', 'open', '--cwd', repo, '--path', wt, '--no-focus');
  console.log(run('herdr', '--version').trim());
  console.log('제거 전:', show(mine()));
  const { worktreeRemoved, herdrWorkspace } = nativeGitProvider.remove(nativeGitProvider.planRemove({ repositoryRoot: repo, worktreePath: wt }));
  console.log('결과:', { worktreeRemoved, closed: herdrWorkspace?.closed, reason: herdrWorkspace?.reason });
  console.log('제거 뒤:', show(mine()));
  console.log('다른 workspace 와 tab 수 그대로:', others() === before);
} finally {
  for (const w of mine()) run('herdr', 'workspace', 'close', w.workspace_id);
  console.log('정리 뒤 남은 임시 workspace:', mine().length);
  rmSync(tmp, { recursive: true, force: true });
}
