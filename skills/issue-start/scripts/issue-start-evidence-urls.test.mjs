import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * 이슈 #208 (R-06). evidence-urls 는 원격에 없는 미러 ref 로 URL 을 만들지 않는다.
 */
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'issue-start.mjs');

function world(t) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'evidence-urls-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const git = (cwd, ...args) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  };
  const bin = path.join(tmp, 'bin');
  const origin = path.join(tmp, 'origin.git');
  const repo = path.join(tmp, 'repo');
  mkdirSync(bin);
  git(tmp, 'init', '-q', '--bare', '-b', 'main', origin);
  git(tmp, 'clone', '-q', origin, repo);
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
  git(repo, 'push', '-q', 'origin', 'main');
  mkdirSync(path.join(repo, '.issue', '7', 'evidence', 'after'), { recursive: true });
  writeFileSync(path.join(repo, '.issue', '7', 'evidence', 'after', 'a.webp'), 'RIFF');
  writeFileSync(path.join(bin, 'gh'), `#!/bin/sh
case "$1 $2" in
  "repo view") echo '{"nameWithOwner":"o/r","isPrivate":false}';;
esac
exit 0
`);
  chmodSync(path.join(bin, 'gh'), 0o755);
  const env = { ...process.env, HOME: tmp, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  return (...args) => spawnSync('node', [SCRIPT, 'evidence-urls', '7', ...args], { cwd: repo, env, encoding: 'utf8' });
}

test('원격에 있는 미러 ref 면 그 ref 로 raw URL 을 만든다', (t) => {
  const r = world(t)('--mirrorRef', 'main');
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.images[0].inlineUrl, 'https://raw.githubusercontent.com/o/r/main/.issue/7/evidence/after/a.webp');
});

test('push 되지 않은 미러 ref 와 원격에 없는 ref 는 URL 을 만들지 않고 실패한다', (t) => {
  const urls = world(t);
  for (const ref of ['issue-mirror/7 (local only)', 'evidence/issue-7']) {
    const r = urls('--mirrorRef', ref);
    assert.notEqual(r.status, 0, ref);
    assert.equal(r.stdout, '', `${ref}: URL 을 출력하지 않는다`);
    assert.match(r.stderr, /origin 에 없다/);
  }
});
