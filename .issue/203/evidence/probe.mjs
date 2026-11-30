// Usage: node probe.mjs <path/to/issue-start.mjs>
// Runs `worktree` against a throwaway repo and prints what the Journal directory holds.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const script = path.resolve(process.argv[2]);
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'journal-probe-')));
const home = path.join(dir, 'home');
fs.mkdirSync(path.join(home, '.issue'), { recursive: true });
fs.writeFileSync(path.join(home, '.issue', 'settings.json'), '{"worktree":{"layout":"sibling"}}\n');
const SECRET = `${'ghp'}_probeSecretValue0123456789abcdefABCD`;
const env = {
  ...process.env, HOME: home, GH_TOKEN: SECRET, SAMSARA_PROBE_API_KEY: 'probe-api-key-value-42',
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
};
const sh = (cwd, cmd, args) => spawnSync(cmd, args, { cwd, env, encoding: 'utf8' });
const repo = path.join(dir, 'repo');
sh(dir, 'git', ['init', '-q', '--bare', '-b', 'main', path.join(dir, 'origin.git')]);
sh(dir, 'git', ['init', '-q', '-b', 'main', repo]);
fs.writeFileSync(path.join(repo, '.gitignore'), '.issue/**\n');
sh(repo, 'git', ['add', '-A']);
sh(repo, 'git', ['commit', '-q', '-m', 'init']);
sh(repo, 'git', ['remote', 'add', 'origin', path.join(dir, 'origin.git')]);
sh(repo, 'git', ['push', '-q', 'origin', 'main']);
sh(repo, 'git', ['fetch', '-q', 'origin']);
sh(repo, 'git', ['remote', 'set-head', 'origin', 'main']);

const common = sh(repo, 'git', ['rev-parse', '--path-format=absolute', '--git-common-dir']).stdout.trim();
const journal = path.join(common, 'samsara', 'journal');
const snapshot = () => {
  if (!fs.existsSync(journal)) return 'absent';
  const files = fs.readdirSync(journal).sort();
  const hash = createHash('sha256');
  for (const f of files) hash.update(f).update(fs.readFileSync(path.join(journal, f)));
  return `${files.length} files sha256:${hash.digest('hex').slice(0, 12)}`;
};
const records = () => (fs.existsSync(journal) ? fs.readdirSync(journal).filter((f) => f.endsWith('.json')).sort() : [])
  .map((f) => JSON.parse(fs.readFileSync(path.join(journal, f), 'utf8')));
const run = (label, ...args) => {
  const r = sh(repo, process.execPath, [script, ...args]);
  console.log(`$ worktree ${args.slice(1).join(' ')}  # ${label}\n  exit=${r.status}  journal=${snapshot()}`);
};

console.log(`journal dir: <git-common-dir>/samsara/journal  (exists before any run: ${fs.existsSync(journal)})\n`);
const beforeDry = snapshot();
run('dry-run', 'worktree', '11', '--slug', 'ok', '--no-status', '--dry-run');
console.log(`  dry-run unchanged: ${beforeDry === snapshot()}`);
run('success', 'worktree', '11', '--slug', 'ok', '--no-status');
fs.mkdirSync(path.join(dir, 'repo-issue-12'));
run('path exists (fails before running)', 'worktree', '12', '--slug', 'taken', '--no-status');
sh(repo, 'git', ['config', 'core.hooksPath', path.join(dir, 'hooks')]);
fs.mkdirSync(path.join(dir, 'hooks'));
fs.writeFileSync(path.join(dir, 'hooks', 'post-checkout'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
run('git worktree add fails after creating the branch', 'worktree', '13', '--slug', 'hook', '--no-status');
const beforeDry2 = snapshot();
run('dry-run again', 'worktree', '14', '--slug', 'dry', '--no-status', '--dry-run');
console.log(`  dry-run unchanged: ${beforeDry2 === snapshot()}`);

console.log('\nrecords:');
for (const r of records()) {
  console.log(`  issue ${r.issueId}  ${r.status.padEnd(17)} errorCode=${r.errorCode ?? '-'}  recoveryRequired=${r.recoveryRequired}  history=${r.history.map((h) => h.status).join('>')}`);
}
const raw = fs.existsSync(journal) ? fs.readdirSync(journal).map((f) => fs.readFileSync(path.join(journal, f), 'utf8')).join('\n') : '';
console.log(`\nsecret values in journal: GH_TOKEN=${raw.includes(SECRET)}  SAMSARA_PROBE_API_KEY=${raw.includes('probe-api-key-value-42')}`);
if (fs.existsSync(journal)) {
  const mode = (p) => (fs.statSync(p).mode & 0o777).toString(8);
  console.log(`permissions: journal dir ${mode(journal)}, files ${[...new Set(fs.readdirSync(journal).map((f) => mode(path.join(journal, f))))].join(',')}`);
}
fs.rmSync(dir, { recursive: true, force: true });
