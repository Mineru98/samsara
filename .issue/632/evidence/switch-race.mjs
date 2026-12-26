/**
 * #632 `git switch -c` 와 겹치는 순간. `git switch -c feature` 가 지금 커밋을 읽은 뒤 브랜치를 쓰기 전에 sync-base 가 끝나게 만든다. 임시 폴더만 쓴다.
 *   node .issue/632/evidence/switch-race.mjs <로컬 커밋 수> <이름=tools/shared 폴더>...
 *
 * 브랜치를 쓰는 트랜잭션을 reference-transaction 훅으로 붙잡아 순서를 고정한다.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
const [locals, ...mods] = process.argv.slice(2);
for (const k of Object.keys(process.env)) if (/^(GIT_|HERDR)/.test(k)) delete process.env[k];
const top = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'switch-632-')));
Object.assign(process.env, { HOME: top, LC_ALL: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', SAMSARA_DISABLE_HERDR: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' });
const git = (cwd, ...a) => { const r = spawnSync('git', a, { cwd, encoding: 'utf8' }); if (r.status !== 0) throw new Error(`${a.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
for (const mod of mods) {
  const [label, dir] = mod.split('=');
  const root = path.join(top, label); fs.mkdirSync(root);
  const [o, r, w] = ['o.git', 'r', 'w'].map((x) => path.join(root, x));
  git(root, 'init', '-q', '--bare', '-b', 'main', o); git(root, 'clone', '-q', o, r);
  fs.writeFileSync(path.join(r, 'a'), 'a\n'); git(r, 'add', '-A'); git(r, 'commit', '-qm', 'base'); git(r, 'push', '-q', 'origin', 'main');
  git(root, 'clone', '-q', o, w); fs.writeFileSync(path.join(w, 'new'), 'theirs\n'); git(w, 'add', '-A'); git(w, 'commit', '-qm', 'remote'); git(w, 'push', '-q', 'origin', 'main');
  for (let i = 0; i < Number(locals); i += 1) { fs.writeFileSync(path.join(r, `l${i}`), 'l\n'); git(r, 'add', '-A'); git(r, 'commit', '-qm', `l${i}`); }
  fs.writeFileSync(path.join(r, 'work.txt'), 'mine\n');
  // feature 를 만드는 트랜잭션만 붙잡아 둔다. HEAD 는 이미 읽은 뒤다.
  fs.writeFileSync(path.join(r, '.git/hooks/reference-transaction'), `#!/bin/sh\nif [ "$1" = prepared ] && grep -q refs/heads/feature; then : > '${root}/held'; while [ ! -e '${root}/go' ]; do sleep 0.02; done; fi\nexit 0\n`, { mode: 0o755 });
  const sw = spawn('git', ['switch', '-qc', 'feature'], { cwd: r, stdio: ['ignore', 'pipe', 'pipe'] });
  let err = ''; sw.stderr.on('data', (d) => { err += d; });
  const ended = new Promise((done) => sw.on('close', done));
  while (!fs.existsSync(path.join(root, 'held'))) await new Promise((d) => { setTimeout(d, 10); });
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', `const { syncBaseCheckout } = await import(${JSON.stringify(path.resolve(dir, 'issue-common.mjs'))}); console.log(JSON.stringify(syncBaseCheckout({ root: process.cwd(), base: 'main' })));`], { cwd: r, encoding: 'utf8' });
  fs.writeFileSync(path.join(root, 'go'), '');
  const code = await ended;
  const j = JSON.parse(res.stdout);
  console.log(`- 로컬 커밋 ${locals}개, ${label}: sync-base ${j.ok ? 'ok' : `${j.skipped} ${j.reason}`} | switch exit ${code} ${err.trim()} | 지금 브랜치 ${git(r, 'branch', '--show-current')} | main 이 원격을 담음 ${spawnSync('git', ['merge-base', '--is-ancestor', 'origin/main', 'main'], { cwd: r }).status === 0} | status ${JSON.stringify(git(r, 'status', '--porcelain'))} | work.txt ${JSON.stringify(fs.readFileSync(path.join(r, 'work.txt'), 'utf8'))}`);
}
fs.rmSync(top, { recursive: true, force: true });
