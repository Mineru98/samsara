import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./watch-tab.sh', import.meta.url));
const WATCHDOG = fileURLToPath(new URL('../../issue-watch/scripts/watchdog.sh', import.meta.url));
const scratch = mkdtempSync(path.join(realpathSync(tmpdir()), 'watch-tab-test-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

const HERDR_STUB = `#!/usr/bin/env bash
echo "herdr $*" >> "$STUB_FIX/calls.log"
case "$1 $2" in
  "tab list") cat "$STUB_FIX/tabs.json";;
  "tab create") [ -e "$STUB_FIX/no-pane" ] && { echo '{"result":{"tab":{"tab_id":"w9:tNEW"}}}'; exit 0; }; echo '{"result":{"tab":{"tab_id":"w9:tNEW"},"root_pane":{"pane_id":"w9:pNEW"}}}';;
  "pane run") [ -e "$STUB_FIX/fail-run" ] && exit 1; printf '%s' "$4" > "$STUB_FIX/run.txt";;
  *) :;;
esac
`;

function argv(cmd) {
  assert.match(cmd, /^bash .*; exit$/);
  const r = spawnSync('bash', ['-c', `set -- ${cmd.slice(5, -6)}; printf '%s\\n' "$@"`], { encoding: 'utf8' });
  return r.stdout.trimEnd().split('\n');
}

function run(tabs, args, failRun = false, noPane = false) {
  const root = mkdtempSync(path.join(scratch, 'watch-tab-'));
  const bin = path.join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'herdr'), HERDR_STUB, { mode: 0o755 });
  writeFileSync(path.join(root, 'tabs.json'), JSON.stringify({ result: { tabs } }));
  if (failRun) writeFileSync(path.join(root, 'fail-run'), '');
  if (noPane) writeFileSync(path.join(root, 'no-pane'), '');
  const r = spawnSync('bash', [SCRIPT, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, STUB_FIX: root, HERDR_WORKSPACE_ID: 'w9', HERDR_PANE_ID: 'w9:pORCH' },
  });
  const read = (f) => { try { return readFileSync(path.join(root, f), 'utf8'); } catch { return ''; } };
  return { ...r, root, calls: read('calls.log'), cmd: read('run.txt') };
}

test('starts one watchdog tab with the batch arguments and exits the shell after it', () => {
  const r = run([{ tab_id: 'w9:t1', label: '1', workspace_id: 'w9' }], ['0.3.13', 'orch-0313', '233,234']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'STARTED w9:tNEW w9:pNEW');
  assert.match(r.calls, /herdr agent rename w9:pORCH orch-0313/);
  assert.match(r.calls, /herdr tab create --workspace w9 --cwd \S+ --label watchdog 0\.3\.13 --no-focus/);
  assert.deepEqual(argv(r.cmd), [
    WATCHDOG, '--repo', r.root, '--version', '0.3.13', '--orch', 'orch-0313', '--workspace', 'w9', '--issues', '233,234',
  ]);
});

test('reuses an open watchdog tab for the same version instead of opening another', () => {
  const r = run([{ tab_id: 'w9:t7', label: 'watchdog 0.3.13', workspace_id: 'w9' }], ['0.3.13', 'orch-0313', '233']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'EXISTS w9:t7');
  assert.doesNotMatch(r.calls, /tab create|pane run/);
  assert.match(r.calls, /herdr agent rename w9:pORCH orch-0313/, 'a restarted orchestrator still takes the watched name');
});

test('a watchdog tab for another version does not block a new batch', () => {
  const r = run([{ tab_id: 'w9:t7', label: 'watchdog 0.3.12', workspace_id: 'w9' }], ['0.3.13', 'orch-0313']);
  assert.equal(r.stdout.trim(), 'STARTED w9:tNEW w9:pNEW');
  assert.ok(!argv(r.cmd).includes('--issues'));
});

test('closes the new tab when the watchdog cannot be started, so a later call is not stuck on EXISTS', () => {
  const r = run([], ['0.3.13', 'orch-0313'], true);
  assert.notEqual(r.status, 0);
  assert.match(r.calls, /herdr tab close w9:tNEW/);
});

test('closes the new tab when the create response has no pane id', () => {
  const r = run([], ['0.3.13', 'orch-0313'], false, true);
  assert.notEqual(r.status, 0);
  assert.match(r.calls, /herdr tab close w9:tNEW/);
});

test('#591 --issues-only opens one single-issue watchdog tab with its own state dir', () => {
  const r = run([{ tab_id: 'w9:t7', label: 'watchdog 0.4.9', workspace_id: 'w9' }], ['--issues-only', 'orch-issues', '591']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'STARTED w9:tNEW w9:pNEW', 'a version batch tab is not reused for single-issue watch');
  assert.match(r.calls, /herdr agent rename w9:pORCH orch-issues/);
  assert.match(r.calls, /herdr tab create --workspace w9 --cwd \S+ --label watchdog issues --no-focus/);
  assert.deepEqual(argv(r.cmd), [
    WATCHDOG, '--issues-only', '--repo', r.root, '--orch', 'orch-issues', '--workspace', 'w9',
    '--state-dir', path.join(r.root, '.issue', 'watchdog-issues'), '--issues', '591',
  ]);
});

test('#591 --issues-only reuses the open single-issue tab and keeps the caller pane name', () => {
  const r = run([{ tab_id: 'w9:t8', label: 'watchdog issues', workspace_id: 'w9' }], ['--issues-only', 'orch-issues', '592']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'EXISTS w9:t8');
  assert.doesNotMatch(r.calls, /agent rename|tab create|pane run/);
});

test('#591 --issues-only needs an orchestrator name and an issue list', () => {
  for (const args of [['--issues-only'], ['--issues-only', 'orch-issues'], ['--issues-only', 'orch-issues', 'x'], ['--issues-only', 'o', '1', '2']]) {
    const r = run([], args);
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /사용법: watch-tab\.sh/);
    assert.doesNotMatch(r.calls, /tab create/);
  }
});

test('missing arguments print usage and exit 2', () => {
  const r = run([], ['0.3.13']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /사용법: watch-tab\.sh/);
});
