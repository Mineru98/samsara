import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pluginCacheCopy, verifyDistribution } from './verify-distribution.mjs';

// TMPDIR 이 다른 git 저장소 안에 있어도 테스트가 만든 임시 폴더에서 그 저장소를 찾지 않게 한다.
process.env.GIT_CEILING_DIRECTORIES = tmpdir();

const byId = (report) => Object.fromEntries(report.results.map((r) => [r.id, r]));
const NOT_RUN = ['marketplace-install', 'other-platforms', 'security-tests'];

test('저장소의 설치본 사본은 배포 항목을 모두 통과하고, 돌리지 않은 항목은 사유와 함께 not-run 이다', async () => {
  const report = byId(await verifyDistribution({ skipTests: true }));
  for (const [id, r] of Object.entries(report)) {
    assert.equal(r.status, NOT_RUN.includes(id) ? 'not-run' : 'pass', `${id}: ${r.detail}`);
    assert.ok(r.detail, id);
  }
});

test('버전 불일치, 스킬 밖 import, 로드 중 예외, 빠진 검증기, 깨진 hook 경로는 각자의 항목에서 실패한다', async () => {
  const work = mkdtempSync(path.join(tmpdir(), 'verify-broken-'));
  try {
    const plugin = pluginCacheCopy(work);
    const edit = (rel, change) => writeFileSync(path.join(plugin, rel), change(readFileSync(path.join(plugin, rel), 'utf8')));
    edit('.codex-plugin/plugin.json', (text) => text.replace(/"version": "[^"]+"/, '"version": "9.9.9"'));
    edit('skills/issue-review/scripts/issue-review.mjs', (text) => `import '../../issue-start/scripts/issue-common.mjs';\n${text}`);
    edit('hooks/hooks.json', (text) => text.replace('hooks/check-cli.sh', 'hooks/missing.sh'));
    rmSync(path.join(plugin, 'tools/issue-ontology/validate.mjs'));
    writeFileSync(path.join(plugin, 'skills/issue-watch/scripts/boom.mjs'), 'const settings = null;\nexport const mode = settings.mode;\n');

    const report = byId(await verifyDistribution({ plugin, skipTests: true }));
    for (const id of ['manifest-version', 'manifest-paths', 'standalone-imports', 'standalone-load', 'guard-plugin', 'guard-standalone', 'hook']) {
      assert.equal(report[id].status, 'fail', `${id}: ${report[id].detail}`);
    }
    assert.match(report['manifest-version'].detail, /9\.9\.9/);
    assert.match(report['standalone-imports'].detail, /issue-review\/scripts\/issue-review\.mjs: 스킬 밖 import/);
    assert.match(report['guard-plugin'].detail, /기대 ok:true/);
    assert.match(report['standalone-load'].detail, /issue-watch\/scripts\/boom\.mjs: TypeError/);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('설치본의 cache 복사가 .issue 나 secret 을 옮기면 cache-copy-policy 가 실패한다(T49)', async () => {
  const work = mkdtempSync(path.join(tmpdir(), 'verify-cache-'));
  try {
    const cases = [
      { name: 'issue', edits: [['worktree-environment.mjs', "WORKSPACE_DIR, '.git',", "'.git',"]], copied: /복사됨: .*node_modules\/\.issue\/9\/evidence\/old\.txt/, accepted: /승인이 거부되지 않음: \.issue, \.issue\/7/ },
      { name: 'secret', edits: [['commit-check.mjs', 'if (/^\\.env\\./.test(name))', 'if (false)'], ['worktree-environment.mjs', ', /^\\.env\\./]', ']']], copied: /복사됨: .*node_modules\/pkg\/\.env\.local/, accepted: /승인이 거부되지 않음: config\/\.env\.local/ },
    ];
    for (const c of cases) {
      const plugin = pluginCacheCopy(path.join(work, c.name));
      for (const [name, from, to] of c.edits) {
        const file = path.join(plugin, 'skills/issue-start/scripts', name);
        const source = readFileSync(file, 'utf8');
        assert.ok(source.includes(from), `${c.name}: 금지 규칙 위치를 찾지 못했다(${name})`);
        writeFileSync(file, source.replace(from, to));
      }

      const r = byId(await verifyDistribution({ plugin, skipTests: true }))['cache-copy-policy'];
      assert.equal(r.status, 'fail', `${c.name}: ${r.detail}`);
      assert.match(r.detail, c.copied, c.name);
      assert.match(r.detail, c.accepted, c.name);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
