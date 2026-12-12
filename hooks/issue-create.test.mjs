import '../tests/isolate-git-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const hook = fileURLToPath(new URL('./issue-create.mjs', import.meta.url));

test('gh issue create와 new는 같은 설정에서 같은 판정을 받는다', t => {
  const repo = mkdtempSync(path.join(tmpdir(), 'issue-create-alias-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  assert.equal(spawnSync('git', ['init', '-q', repo]).status, 0);
  mkdirSync(path.join(repo, '.issue'));
  const run = verb => spawnSync(process.execPath, [hook], {
    encoding: 'utf8', input: JSON.stringify({ cwd: repo, tool_name: 'Bash', tool_input: { command: `gh issue ${verb} --title test` } }),
  });
  for (const mode of ['issue-first', 'direct']) {
    writeFileSync(path.join(repo, '.issue', 'settings.json'), JSON.stringify({ issue: { createMode: mode } }));
    const create = run('create');
    const alias = run('new');
    assert.equal(create.status, 0, create.stderr);
    assert.equal(alias.status, 0, alias.stderr);
    assert.equal(alias.stdout, create.stdout);
    assert.equal(alias.stderr, create.stderr);
    assert.equal(create.stdout ? JSON.parse(create.stdout).hookSpecificOutput.permissionDecision : 'delegate', mode === 'direct' ? 'delegate' : 'deny');
  }
});
