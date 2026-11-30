import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const [moduleDir, wtCommand] = process.argv.slice(2);
const { nativeGitProvider, createWorktrunkProvider } = await import(path.join(moduleDir, 'worktree-provider.mjs'));
const providers = { native: nativeGitProvider, worktrunk: createWorktrunkProvider({ command: wtCommand }) };
const run = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });

for (const [name, p] of Object.entries(providers)) {
  const dir = mkdtempSync(path.join(tmpdir(), `parity-${name}-`));
  try {
    const repo = path.join(dir, 'repo');
    run(dir, 'init', '-q', '-b', 'main', repo);
    run(repo, 'config', 'user.email', 'p@x'); run(repo, 'config', 'user.name', 'p');
    writeFileSync(path.join(repo, '.gitignore'), '.issue/\n');
    run(repo, 'add', '.'); run(repo, 'commit', '-qm', 'base');
    const wt = path.join(dir, 'repo-issue-7');
    run(repo, 'worktree', 'add', '-q', '-b', 'feat/7-x', wt);
    mkdirSync(path.join(wt, '.issue/7'), { recursive: true });
    writeFileSync(path.join(wt, '.issue/7/plan.md'), 'plan\n');
    const plan = p.planRemove({ repositoryRoot: repo, worktreePath: wt, expectedBranch: 'feat/7-x', discardIssueData: true });
    const r = p.remove({ ...plan, preserveBranch: true });
    const branchLeft = run(repo, 'branch', '--list', 'feat/7-x').stdout.trim() !== '';
    console.log(JSON.stringify({ provider: name, blockers: plan.blockers, worktreeRemoved: r.worktreeRemoved, verified: r.verified, errorCode: r.errorCode, branchLeft }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
