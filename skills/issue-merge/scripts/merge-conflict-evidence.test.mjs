import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { mergeEditAllowed, recordMergeConflictEvidence } from './merge-conflict-evidence.mjs';

const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
Object.assign(cleanEnv, {
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
});

function git(root, args, options = {}) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', env: cleanEnv, ...options });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function withEnv(values, fn) {
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  try {
    Object.assign(process.env, values);
    return fn();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'merge-evidence-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, ['init', '-q', '-b', 'main']);
  writeFileSync(path.join(root, 'conflict.txt'), 'base\n');
  writeFileSync(path.join(root, 'clean.txt'), 'clean\n');
  git(root, ['add', '.']);
  git(root, ['commit', '-qm', 'base']);
  git(root, ['checkout', '-qb', 'incoming']);
  writeFileSync(path.join(root, 'conflict.txt'), 'incoming\n');
  git(root, ['commit', '-qam', 'incoming']);
  git(root, ['checkout', '-q', 'main']);
  writeFileSync(path.join(root, 'conflict.txt'), 'ours\n');
  git(root, ['commit', '-qam', 'ours']);
  const merge = spawnSync('git', ['merge', '--no-edit', 'incoming'], { cwd: root, env: cleanEnv });
  assert.equal(merge.status, 1);
  return root;
}

test('hook evidence ignores inherited Git repository and index overrides', (t) => {
  const root = fixture(t);
  const index = path.join(root, 'alternate-index');
  const env = { ...cleanEnv, GIT_INDEX_FILE: index };
  git(root, ['read-tree', '--empty'], { env });
  const oid = git(root, ['rev-parse', 'HEAD:clean.txt']);
  git(root, ['update-index', '--index-info'], { env, input: `100644 ${oid} 1\tclean.txt\n100644 ${oid} 2\tclean.txt\n100644 ${oid} 3\tclean.txt\n` });
  assert.equal(mergeEditAllowed(root, 'conflict.txt'), true);
  assert.equal(mergeEditAllowed(root, 'clean.txt'), false);
  withEnv({ GIT_INDEX_FILE: index }, () => {
    assert.equal(mergeEditAllowed(root, 'conflict.txt'), true);
    assert.equal(mergeEditAllowed(root, 'clean.txt'), false);
  });
  withEnv({ GIT_DIR: path.join(root, 'missing-git-dir'), GIT_WORK_TREE: root }, () => {
    assert.equal(mergeEditAllowed(root, 'conflict.txt'), true);
  });
  withEnv({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.bare', GIT_CONFIG_VALUE_0: 'true' }, () => {
    assert.equal(mergeEditAllowed(root, 'conflict.txt'), true);
  });
  assert.equal(mergeEditAllowed(root, 'conflict.txt', { deadline: Date.now() - 1 }), false);
});

test('resolver evidence continues to use the Git index selected by its environment', (t) => {
  const root = fixture(t);
  const index = path.join(root, 'alternate-index');
  const env = { ...cleanEnv, GIT_INDEX_FILE: index };
  git(root, ['read-tree', 'HEAD'], { env });
  withEnv({ GIT_INDEX_FILE: index }, () => {
    assert.throws(() => recordMergeConflictEvidence(root), /no unmerged paths/);
  });
  assert.doesNotThrow(() => recordMergeConflictEvidence(root));
  git(root, ['add', 'conflict.txt']);
  withEnv({ GIT_INDEX_FILE: index, GIT_DIR: path.join(root, 'missing-git-dir') }, () => {
    assert.equal(mergeEditAllowed(root, 'conflict.txt', { deadline: Date.now() + 5000 }), true);
    assert.equal(mergeEditAllowed(root, 'clean.txt', { deadline: Date.now() + 5000 }), false);
  });
});
