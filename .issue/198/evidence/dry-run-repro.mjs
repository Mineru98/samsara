import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const SCRIPT = path.resolve(process.argv[2]);
const { IGNORE_BLOCK } = await import(path.join(path.dirname(SCRIPT), 'issue-common.mjs'));

function run(cwd, cmd, args, env) {
  const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

function files(dir, skip = new Set()) {
  if (!existsSync(dir)) return [];
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      const p = path.join(d, name);
      if (skip.has(p)) continue;
      if (statSync(p).isDirectory()) { out.push(`${path.relative(dir, p)}/`); walk(p); }
      else out.push(`${path.relative(dir, p)} ${createHash('sha256').update(readFileSync(p)).digest('hex').slice(0, 12)}`);
    }
  };
  walk(dir);
  return out;
}

function fixture({ layout, legacyOnly, block }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dryrun-repro-'));
  const home = path.join(dir, 'home');
  const settingsDir = path.join(home, legacyOnly ? '.issue-plugin' : '.issue');
  mkdirSync(settingsDir, { recursive: true });
  if (layout) writeFileSync(path.join(settingsDir, 'settings.json'), `${JSON.stringify({ worktree: { layout } })}\n`);
  const env = { ...process.env, HOME: home, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const repo = path.join(dir, 'repo');
  run(dir, 'git', ['init', '-q', '--bare', '-b', 'main', path.join(dir, 'origin.git')], env);
  run(dir, 'git', ['init', '-q', '-b', 'main', repo], env);
  writeFileSync(path.join(repo, 'README.md'), 'x\n');
  if (block) writeFileSync(path.join(repo, '.gitignore'), `${IGNORE_BLOCK.join('\n')}\n`);
  for (const args of [['add', '-A'], ['commit', '-qm', 'init'], ['remote', 'add', 'origin', path.join(dir, 'origin.git')], ['push', '-q', 'origin', 'main'], ['fetch', '-q', 'origin'], ['remote', 'set-head', 'origin', 'main']]) {
    const r = run(repo, 'git', args, env);
    if (r.code !== 0) throw new Error(`git ${args.join(' ')}: ${r.err}`);
  }
  const snapshot = () => ({
    tree: files(repo, new Set([path.join(repo, '.git')])).join('\n'),
    status: run(repo, 'git', ['status', '--porcelain', '--ignored'], env).out,
    refs: run(repo, 'git', ['for-each-ref'], env).out,
    home: files(home).join('\n'),
    parent: readdirSync(dir).sort().join(' '),
  });
  const dryRun = () => run(repo, process.execPath, [SCRIPT, 'worktree', '902', '--slug', 'x', '--no-status', '--dry-run'], env);
  return { dir, snapshot, dryRun };
}

function diff(before, after) {
  const changed = [];
  for (const key of Object.keys(before)) {
    if (before[key] === after[key]) continue;
    const a = new Set(before[key].split('\n'));
    const b = new Set(after[key].split('\n'));
    const lines = [...[...a].filter((l) => !b.has(l)).map((l) => `- ${l}`), ...[...b].filter((l) => !a.has(l)).map((l) => `+ ${l}`)];
    changed.push(`  [${key}]\n${lines.map((l) => `    ${l}`).join('\n')}`);
  }
  return changed;
}

const scenarios = [
  ['① sibling, 무시 블록 커밋됨, baseBranch 미기록', { layout: 'sibling', block: true }, 1],
  ['② children, .gitignore 블록 없음', { layout: 'children', block: false }, 1],
  ['③ ② 를 한 번 더 dry-run', { layout: 'children', block: false }, 2],
  ['④ legacy ~/.issue-plugin/settings.json 만 있는 HOME', { layout: 'sibling', block: true, legacyOnly: true }, 1],
  ['⑤ layout 미결정', { layout: null, block: true }, 1],
];

console.log(`script: ${path.relative(process.cwd(), SCRIPT) || SCRIPT}`);
let total = 0;
for (const [name, cfg, times] of scenarios) {
  const f = fixture(cfg);
  try {
    const before = f.snapshot();
    let r;
    for (let i = 0; i < times; i += 1) r = f.dryRun();
    const changes = diff(before, f.snapshot());
    total += changes.length;
    const keys = (r.out.match(/^(WORKTREE_PATH|WORKTREE_DISPLAY|BRANCH|WORKTREE_LAYOUT_UNSET)=/gm) ?? []).map((k) => k.slice(0, -1));
    console.log(`\n${name}`);
    console.log(`  exit=${r.code} stdout keys=${keys.join(',') || '-'}`);
    console.log(changes.length ? `  변경 ${changes.length}건\n${changes.join('\n')}` : '  변경 없음');
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
}
console.log(`\n합계: 바뀐 스냅샷 항목 ${total}건`);
