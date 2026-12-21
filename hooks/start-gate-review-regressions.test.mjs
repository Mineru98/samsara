import '../tests/isolate-git-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// hook 은 사용자 설정(~/.issue/settings.json)의 provider 를 읽는다(#518). 개발자 설정과 무관하게 기본값(GitHub)으로 판정한다.
const testHome = mkdtempSync(path.join(tmpdir(), 'start-gate-home-'));
process.env.HOME = testHome;
process.on('exit', () => rmSync(testHome, { recursive: true, force: true }));

const hook = fileURLToPath(new URL('./start-gate.mjs', import.meta.url));

test('리터럴 쓰기 대상과 전환한 브랜치의 gate를 공개 hook에서 판정한다', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'start-gate-target-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'main');
  const worktree = path.join(root, 'issue worktree');
  const git = (...args) => {
    const result = spawnSync('git', args, { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  git('init', '-q', '-b', 'main', repo);
  git('-C', repo, 'remote', 'add', 'origin', 'https://github.com/o/r.git');
  mkdirSync(path.join(repo, '.issue'));
  mkdirSync(path.join(repo, 'src'));
  writeFileSync(path.join(repo, 'tracked'), 'fixture');
  git('-C', repo, 'add', 'tracked');
  git('-C', repo, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');
  git('-C', repo, 'branch', 'feat/42-test');
  git('-C', repo, 'worktree', 'add', '-qb', 'feat/43-test', worktree);
  const gates = path.join(repo, '.git', 'samsara', 'gates');
  mkdirSync(gates, { recursive: true });
  const setReady = (issue, ready) => {
    const record = path.join(gates, `${issue}.json`);
    if (ready) writeFileSync(record, JSON.stringify({ schemaVersion: 2, command: 'gate', issue, gate: 'ready', reasons: [], bypassed: [], warnings: [], blockers: [], checkedAt: '2026-01-01T00:00:00.000Z', target: { code: 'github.com/o/r', tracker: 'github:github.com/o/r' } }));
    else rmSync(record, { force: true });
  };
  const decide = (command, tool_name = 'Bash') => {
    const result = spawnSync(process.execPath, [hook], { encoding: 'utf8', input: JSON.stringify({ cwd: repo, tool_name, tool_input: { command } }) });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout ? JSON.parse(result.stdout).hookSpecificOutput.permissionDecision : 'delegate';
  };
  for (const tool of ['Bash', 'run_terminal_command']) {
    await t.test(`${tool} 리터럴 리다이렉션 대상`, () => {
      for (const ready of [false, true]) {
        setReady(43, ready);
        for (const op of ['>', '>>']) {
          const command = `printf text ${op} "${worktree}/marker"`;
          assert.equal(decide(command, tool), ready ? 'delegate' : 'deny', command);
        }
      }
    });
    await t.test(`${tool} 리터럴 브랜치 전환 후 쓰기`, () => {
      for (const ready of [false, true]) {
        setReady(42, ready);
        for (const command of ['git switch feat/42-test && touch marker', 'git checkout feat/42-test; touch marker', 'git switch feat/42-test && printf text > "$TARGET"']) {
          assert.equal(decide(command, tool), ready ? 'delegate' : 'deny', command);
        }
      }
      setReady(42, false);
      assert.equal(decide('git switch feat/42-test && git status', tool), 'delegate');
    });
    await t.test(`${tool} 전환한 워크트리의 하위 디렉터리 쓰기`, () => {
      for (const ready of [false, true]) {
        setReady(42, ready);
        for (const command of ['git switch feat/42-test && cd src && printf text > marker', 'git switch feat/42-test && cd src && touch marker']) {
          assert.equal(decide(command, tool), ready ? 'delegate' : 'deny', command);
        }
      }
    });
    await t.test(`${tool} 전환 후 .issue 예외`, () => {
      setReady(42, false);
      for (const command of ['git switch feat/42-test && printf text > .issue/a', 'git switch feat/42-test && cd src && printf text > ../.issue/a']) {
        assert.equal(decide(command, tool), 'delegate', command);
      }
      for (const command of ['git switch feat/42-test && printf text > .issue/a && printf text > marker', 'git switch feat/42-test && printf text > .issue/a > "$TARGET"', 'git switch feat/42-test && printf text > .issue/../src/marker']) {
        assert.equal(decide(command, tool), 'deny', command);
      }
      assert.equal(decide('git switch feat/42-test && git switch main && printf text > marker', tool), 'delegate');
    });
    await t.test(`${tool} 다른 워크트리에서 전환된 워크트리 대상으로 쓰기`, () => {
      setReady(42, false);
      setReady(43, true);
      const prefix = `git switch feat/42-test && cd "${worktree}" && printf text > `;
      assert.equal(decide(`${prefix}"${repo}/src/marker"`, tool), 'deny');
      assert.equal(decide(`${prefix}"${repo}/.issue/a"`, tool), 'delegate');
    });
    await t.test(`${tool} 정상 개발 명령`, () => {
      for (const command of ['npm test', 'npm run build', 'printf text > output', 'printf text > "$TARGET"']) assert.equal(decide(command, tool), 'delegate', command);
    });
  }
});

test('셸 조회와 불확정 Git 대상의 공개 hook 판정', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'start-gate-review-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo');
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'main', repo]).status, 0);
  assert.equal(spawnSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/o/r.git']).status, 0);
  mkdirSync(path.join(repo, '.issue'));
  mkdirSync(path.join(repo, 'src'));
  const gates = path.join(repo, '.git', 'samsara', 'gates');
  mkdirSync(gates, { recursive: true });
  const record = path.join(gates, '42.json');
  const ready = { schemaVersion: 2, command: 'gate', issue: 42, gate: 'ready', reasons: [], bypassed: [], warnings: [], blockers: [], checkedAt: '2026-01-01T00:00:00.000Z', target: { code: 'github.com/o/r', tracker: 'github:github.com/o/r' } };
  const state = name => {
    const branch = name === 'main' ? 'main' : 'feat/42-test';
    assert.equal(spawnSync('git', ['-C', repo, 'symbolic-ref', 'HEAD', `refs/heads/${branch}`]).status, 0);
    if (name === 'ready') writeFileSync(record, JSON.stringify(ready));
    else rmSync(record, { force: true });
  };
  const decide = (command, cwd = repo) => {
    const result = spawnSync(process.execPath, [hook], { encoding: 'utf8', input: JSON.stringify({ cwd, tool_name: 'Bash', tool_input: { command } }) });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout ? JSON.parse(result.stdout).hookSpecificOutput.permissionDecision : 'delegate';
  };
  for (const name of ['main', 'ready', 'missing']) {
    await t.test(`${name} 리터럴 grep과 find 조회`, () => {
      state(name);
      for (const command of ['grep -n needle README.md', 'grep -i needle README.md', 'grep -r needle src', 'grep -ir needle src', 'grep --ignore-case --recursive needle src', 'grep -v needle README.md', 'grep -ivn needle README.md', 'grep -Ewc needle README.md', 'grep --invert-match --fixed-strings needle README.md', 'find .', 'find . -name README.md', "find . -iname '*.md'"]) {
        assert.equal(decide(command), 'delegate', command);
      }
    });
    await t.test(`${name} 리터럴 cd 조회`, () => {
      state(name);
      assert.equal(decide('cd src && git status'), 'delegate');
    });
    await t.test(`${name} 동적 Git 대상 쓰기 거부`, () => {
      state(name);
      for (const command of [
        'git --git-dir "$TARGET/.git" --work-tree "$TARGET" reset --hard',
        'git -C "$TARGET" clean -fd',
        'git --git-dir "$TARGET/.git" --work-tree "$TARGET" commit -m x',
        'git --git-dir="$TARGET/.git" commit -m x',
        'git --work-tree "$TARGET" branch feat/43-test',
        'git --work-tree "$TARGET" branch -D old',
        'git --work-tree "$TARGET" switch existing',
      ]) assert.equal(decide(command), 'deny', command);
    });
    await t.test(`${name} 쓰기 가능한 find는 gate 상태에 따라 판정`, () => {
      state(name);
      for (const command of ['find . -delete', 'find . -name README.md -delete', 'find . -exec touch marker \\;', 'find . -exec touch marker +', 'find . -name README.md > output', 'grep -n needle README.md > output', 'grep -v needle README.md > output']) assert.equal(decide(command), name === 'missing' ? 'deny' : 'delegate', command);
    });
    await t.test(`${name} 명확한 브랜치 명령은 위임`, () => {
      state(name);
      for (const command of ['git branch --list', 'git branch normal', 'git switch main', 'git checkout main']) assert.equal(decide(command), 'delegate', command);
    });
  }
  const unmanaged = path.join(root, 'unmanaged');
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'main', unmanaged]).status, 0);
  for (const cwd of [root, unmanaged]) {
    for (const command of ['git --git-dir "$TARGET/.git" --work-tree "$TARGET" reset --hard', 'git -C "$TARGET" clean -fd']) {
      await t.test(`비관리 cwd의 동적 Git 대상 쓰기 ${path.basename(cwd)} ${command}`, () => assert.equal(decide(command, cwd), 'deny'));
    }
    for (const command of ['python3 script.py', 'node script.mjs', 'find . -delete', 'find . -name README.md -delete', 'find . -exec touch marker \\;', 'find . -exec touch marker +', 'find . -name README.md > output', 'grep -v needle README.md > output']) {
      await t.test(`비관리 cwd의 일반 실행 ${path.basename(cwd)} ${command}`, () => assert.equal(decide(command, cwd), 'delegate'));
    }
    for (const command of ['grep -i needle README.md', 'grep -r needle src', 'grep -v needle README.md', 'grep --invert-match needle README.md', 'find .', 'find . -name README.md', "find . -iname '*.md'", 'git status', 'git branch --list', 'git branch normal']) {
      await t.test(`비관리 cwd의 명확한 명령 ${path.basename(cwd)} ${command}`, () => assert.equal(decide(command, cwd), 'delegate'));
    }
  }
});

test('비관리 위치의 리터럴 읽기 명령은 호스트에 위임한다', async t => {
  const outside = mkdtempSync(path.join(tmpdir(), 'start-gate-unmanaged-read-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const init = (name, branch) => {
    const cwd = path.join(outside, name);
    const result = spawnSync('git', ['init', '-q', '-b', branch, cwd], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return cwd;
  };
  const main = init('unmanaged-main', 'main');
  const issue = init('unmanaged-issue', 'feat/42-test');
  const managed = init('managed-issue', 'feat/42-test');
  mkdirSync(path.join(managed, '.issue'));
  const reads = ['printenv HERDR_ENV', 'printenv PATH SHELL', 'find docs -maxdepth 3', 'gh repo view', 'herdr --help', 'grep -n needle README.md | head'];
  reads.push(
    'Get-Content -Raw README.md', 'Get-Content -Path README.md -TotalCount 50', 'gc README.md -Tail 5', 'get-content -encoding utf8 README.md',
    'Get-Content README.md | Select-Object -First 20', 'Get-Content README.md | Select-String needle',
    'Get-Content C:\\Users\\user\\README.md', 'Get-Content "C:\\Users\\a b\\README.md"',
    'Get-ChildItem -Force', 'Get-ChildItem -Recurse -Filter "*.md"', 'Select-String -Path README.md -Pattern needle',
    'rg -n "needle" .', 'rg --files', 'rg -n needle . | head -n 20', 'sed -n 1,5p README.md', 'head -n 5 README.md', 'tail -20 README.md', 'wc -l README.md', 'rg -n "// TODO" .', 'rg -n -g "*.md" -C 2 needle .', 'rg --hidden --files', 'Get-Content C:README.md',
  );
  const other = [
    'env', 'printenv', 'printenv GH_TOKEN', 'printenv HERDR_ENV GH_TOKEN', 'printenv -0 HERDR_ENV',
    'env -i', 'env -- printenv HERDR_ENV', 'printenv "$(printf HERDR_ENV)"',
    'env < input', 'find docs -maxdepth 3 -delete', 'find docs -maxdepth "$DEPTH"',
    'gh repo clone example/example', 'herdr --help extra',
    'grep -n needle README.md | head > output', 'grep -n needle README.md |& head',
    'grep -n needle README.md | head | head', 'env && printenv HERDR_ENV',
    'env \r', 'env # comment\\\nprintenv HERDR_ENV',
  ];
  other.push(
    'sed -i s/a/b/ README.md', 'sed -n 1p README.md -i', 'sed -n w/tmp/x README.md', 'rg --pre cat needle .', 'rg --pre=cat needle .', 'rg -nz needle .',
    'tail -f README.md', 'wc --files0-from=list', 'Get-Content README.md -Wait', 'Select-Object -First 5',
    'Get-Content README.md | Set-Content out.md', 'Get-Content README.md | Out-File out.md', 'Get-Content README.md | Select-Object Name',
    'Get-Content README.md | Select-Object -First 5 | Remove-Item', 'Get-Content README.md; Remove-Item README.md',
    'Get-Content (Remove-Item x)', 'Get-Content \\$env:GH_TOKEN', "Get-Content '$env:GH_TOKEN'", 'Get-Content @args',
    'rg "a\\" ; Remove-Item x"', 'Get-Content \u2018README.md\u2019', 'Get-Content README.md \u2013Raw', 'Get-Content README.md`; Remove-Item x',
    'Get-Content env:GH_TOKEN', 'Get-Content -Path Env:\\GH_TOKEN', 'Get-Content Microsoft.PowerShell.Core\\Environment::GH_TOKEN', 'gci env:', 'gci Variable:',
    "Get-Content '\\\\evil.example\\share\\x'", 'Get-Content //evil.example/share/x', 'rg needle //evil.example/share', 'rg -f //evil.example/p needle',
    'Get-Content README.md,//evil.example/share/x', 'Get-ChildItem -Path .,//evil.example/share', "Select-String -Pattern x -Path 'README.md','//evil/x'", 'Get-Content README.md | Select-String x -Path README.md,//evil/x', 'rg needle .,//evil',
    'Get-Content README.md\u00a0//evil.example/share/x', 'Get-Content README.md\u000b//evil.example/share/x', 'Select-String -Pattern a -Path README.md\u2028//evil/x', 'Get-Content README.md\u00a0-Wait',
    'Get-Content "README.md"//evil.example/share/x', "Get-Content 'x'//evil.example/share/x", 'rg needle "a"//evil/share', 'head -n 5 "a"//evil/share', 'Get-Content "README.md"-Wait', 'Get-Content x"README.md"',
    'rg --% needle %GH_TOKEN%', 'Get-Content %GH_TOKEN%', 'rg -0z needle .', 'rg -.z needle .', 'rg --search-zip needle .', "Get-Content '\\'\\evil\\share",
  );
  const decide = (command, cwd, tool_name) => {
    const result = spawnSync(process.execPath, [hook], { encoding: 'utf8', input: JSON.stringify({ cwd, tool_name, tool_input: { command } }) });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout === '' ? 'delegate' : JSON.parse(result.stdout).hookSpecificOutput.permissionDecision;
  };
  for (const tool of ['Bash', 'run_terminal_command']) {
    for (const [label, cwd, expected] of [
      ['비관리 main', main, 'delegate'],
      ['비관리 이슈 브랜치', issue, 'delegate'],
      ['Git 밖', outside, 'delegate'],
      ['gate 없는 관리 이슈 브랜치', managed, 'deny'],
    ]) {
      await t.test(`${tool} ${label}`, () => {
        assert.deepEqual(reads.map(command => [command, decide(command, cwd, tool)]), reads.map(command => [command, expected]));
      });
    }
    // 읽기 목록 밖의 명령도 비관리 위치에서는 위임한다. 명령 치환처럼 재해석되는 명령만 거부한다(#595).
    const reinterpreted = new Set(['printenv "$(printf HERDR_ENV)"', 'Get-Content README.md`; Remove-Item x']);
    for (const [label, cwd] of [['비관리 main', main], ['비관리 이슈 브랜치', issue], ['Git 밖', outside]]) {
      await t.test(`${tool} ${label}에서 읽기 목록 밖의 명령`, () => {
        assert.deepEqual(other.map(command => [command, decide(command, cwd, tool)]), other.map(command => [command, reinterpreted.has(command) ? 'deny' : 'delegate']));
      });
    }
    await t.test(`${tool} gate 없는 관리 이슈 브랜치에서 읽기 목록 밖의 명령 거부`, () => {
      assert.deepEqual(other.map(command => [command, decide(command, managed, tool)]), other.map(command => [command, 'deny']));
    });
  }
});

test('비관리 위치의 환경 조회는 위임하고 hook 출력에 합성 자격 증명을 남기지 않는다', async t => {
  const outside = mkdtempSync(path.join(tmpdir(), 'start-gate-env-read-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const cwd = path.join(outside, 'unmanaged-main');
  const init = spawnSync('git', ['init', '-q', '-b', 'main', cwd], { encoding: 'utf8' });
  assert.equal(init.status, 0, init.stderr);
  const secret = 'fake-secret-value-571';
  const env = {
    PATH: process.env.PATH, HOME: process.env.HOME, SHELL: '/bin/bash', HERDR_ENV: '1', HERDR_WORKSPACE_ID: 'w-571',
    GH_TOKEN: secret, GITHUB_TOKEN: secret, ANTHROPIC_API_KEY: secret, AWS_SECRET_ACCESS_KEY: secret,
  };
  // 비관리 위치에서는 모두 호스트에 위임한다(#595). 허용 목록 조회만 셸로 실행해 출력에 자격 증명이 없는지 본다.
  const lookups = {
    'printenv HERDR_ENV HERDR_WORKSPACE_ID': /^1\nw-571\n$/, 'printenv SHELL': /^\/bin\/bash\n$/,
    env: null, printenv: null, 'printenv GH_TOKEN': null, 'printenv GITHUB_TOKEN': null, 'printenv HERDR_ENV ANTHROPIC_API_KEY': null,
  };
  for (const tool of ['Bash', 'run_terminal_command']) {
    await t.test(tool, () => {
      for (const [command, output] of Object.entries(lookups)) {
        const hookRun = spawnSync(process.execPath, [hook], { encoding: 'utf8', env, input: JSON.stringify({ cwd, tool_name: tool, tool_input: { command } }) });
        assert.equal(hookRun.status, 0, hookRun.stderr);
        assert.ok(!(hookRun.stdout + hookRun.stderr).includes(secret), command);
        assert.equal(hookRun.stdout, '', command);
        if (!output) continue;
        const shellRun = spawnSync('/bin/sh', ['-c', command], { cwd, encoding: 'utf8', env });
        assert.equal(shellRun.status, 0, shellRun.stderr);
        assert.ok(!shellRun.stdout.includes(secret), command);
        assert.match(shellRun.stdout, output);
      }
    });
  }
});

test('비관리 위치의 일반 실행은 위임하고 관리 저장소 대상 판정은 유지한다 (#595)', async t => {
  const outside = mkdtempSync(path.join(tmpdir(), 'start-gate-unmanaged-exec-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const init = (name, branch) => {
    const cwd = path.join(outside, name);
    for (const args of [['init', '-q', '-b', branch, cwd], ['-C', cwd, 'remote', 'add', 'origin', 'https://github.com/o/r.git']]) {
      const result = spawnSync('git', args, { encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
    }
    return cwd;
  };
  const main = init('unmanaged-main', 'main');
  const issue = init('unmanaged-issue', 'feat/42-test');
  const managed = init('managed-issue', 'feat/42-test');
  mkdirSync(path.join(managed, '.issue'));
  const quoted = `'${managed.replaceAll("'", "'\\''")}'`;
  const general = [
    'node -e "console.log(1)"', 'node skills/issue-create/scripts/issue-create.mjs --help', 'gh issue list',
    'gh issue create --title x --body y', 'bun run dev', 'bunx playwright screenshot http://localhost:3000 shot.png',
    `gh issue create --title x --body-file=${outside}/body.md`, `node ${outside}/script.mjs`,
  ];
  const kept = [
    'node issue-start.mjs gate 42 --allow-pending-predecessors', '"$CMD" status', "bash -lc 'git commit -m x'",
    `cd ${quoted} && git commit -m x`, `git --git-dir ${quoted}/.git commit -m x`, `cd ${quoted} && git switch -c feat/43-test`,
    // 래퍼·alias·위치 옵션을 거친 Git 과 관리 저장소 경로 인자는 비관리 위치에서도 기존 판정을 따른다.
    `nice git -C ${quoted} commit -m x`, `stdbuf -oL git -C ${quoted} switch -c feat/43-test`, `find ${quoted} -exec git -C ${quoted} commit -m x \\;`,
    `make -C ${quoted} commit`, `git -c alias.x='!git -C ${managed} commit -m x' x`,
    `cp a ${quoted}/file`, `tee ${quoted}/file`, `sed -i s/a/b/ ${quoted}/file`, `node ${quoted}/script.mjs`,
    `GIT_DIR=${quoted}/.git GIT_WORK_TREE=${quoted} /usr/lib/git-core/git-commit -m x`, `env GIT_DIR=${quoted}/.git make commit`,
    'cp a ~/managed-595/file', 'tee ~/managed-595/file',
  ];
  // HOME 은 파일 머리에서 testHome 으로 바꿨다. ~ 경로가 관리 저장소를 가리키는 경우를 본다.
  const homeManaged = path.join(testHome, 'managed-595');
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'feat/42-test', homeManaged]).status, 0);
  mkdirSync(path.join(homeManaged, '.issue'));
  t.after(() => rmSync(homeManaged, { recursive: true, force: true }));
  general.push('grep -C 2 needle README.md', 'curl -C - -O https://example.invalid/a', 'node build.mjs --out dist/git', 'cp a ~/elsewhere/file');
  const decide = (command, cwd, tool_name) => {
    const result = spawnSync(process.execPath, [hook], { encoding: 'utf8', input: JSON.stringify({ cwd, tool_name, tool_input: { command } }) });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout === '' ? 'delegate' : JSON.parse(result.stdout).hookSpecificOutput.permissionDecision;
  };
  for (const tool of ['Bash', 'run_terminal_command']) {
    for (const [label, cwd] of [['비관리 main', main], ['비관리 이슈 브랜치', issue], ['Git 밖', outside]]) {
      await t.test(`${tool} ${label} 일반 실행 위임`, () => {
        assert.deepEqual(general.map(command => [command, decide(command, cwd, tool)]), general.map(command => [command, 'delegate']));
      });
      await t.test(`${tool} ${label} 우회·동적·관리 저장소 대상 거부`, () => {
        assert.deepEqual(kept.map(command => [command, decide(command, cwd, tool)]), kept.map(command => [command, 'deny']));
      });
    }
    await t.test(`${tool} gate 없는 관리 이슈 브랜치 일반 실행 거부`, () => {
      assert.deepEqual(general.map(command => [command, decide(command, managed, tool)]), general.map(command => [command, 'deny']));
    });
  }
});

test('비관리 위치의 셸 스크립트 실행은 위임하고 재해석·관리 저장소 대상은 거부한다 (#599)', async t => {
  const outside = mkdtempSync(path.join(tmpdir(), 'start-gate-unmanaged-shell-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const init = (name, branch) => {
    const cwd = path.join(outside, name);
    for (const args of [['init', '-q', '-b', branch, cwd], ['-C', cwd, 'remote', 'add', 'origin', 'https://github.com/o/r.git']]) {
      const result = spawnSync('git', args, { encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
    }
    return cwd;
  };
  const main = init('unmanaged-main', 'main');
  const issue = init('unmanaged-issue', 'feat/42-test');
  const managed = init('managed-issue', 'feat/42-test');
  mkdirSync(path.join(managed, '.issue'));
  const quoted = `'${managed.replaceAll("'", "'\\''")}'`;
  const scripts = [
    'bash x.sh', 'sh x.sh', 'zsh x.sh', 'dash x.sh', 'bash scripts/x.sh arg', '/bin/sh ./x.sh', 'source x.sh', '. x.sh',
    'bash -c "echo hi"', "sh -c 'node build.mjs'", 'bash -c "echo hi > out.txt"', 'cd .. && bash x.sh',
  ];
  const kept = [
    'bash -c "git commit -m x"', `bash -c "cd ${quoted} && touch a"`, `bash -c "echo x > ${quoted}/file"`, "bash -c 'echo $(git status)'",
    `bash -c "bash -c 'git commit -m x'"`, 'bash -c "wt switch -c feat/43-test"', 'bash -c "make -C /tmp build"', 'bash -c "$CMD"',
    'eval "echo hi"', '$cmd x.sh', "bash $'x.sh'", `bash ${quoted}/x.sh`, `source ${quoted}/x.sh`, 'bash x.sh --git-dir=/tmp',
    "bash -lc 'git commit -m x'", `bash -c -e "cd ${quoted} && git commit -m x"`, `bash -c -- "cd ${quoted} && git commit -m x"`,
    `sh -c -e "cd ${quoted} && git switch -c feat/43-test"`, 'bash -c +x "echo hi"', 'echo "git commit -m x" | bash /dev/stdin', 'bash /proc/self/fd/0',
    // `cd` 로 옮긴 위치 기준의 상대 경로와 정규화 전 표준 입력 경로도 본다.
    `cd ${quoted}/.. && bash -c "touch managed-issue/a"`, `cd ${quoted}/.. && sh -c "echo x > managed-issue/a"`, 'bash //dev/stdin', 'sh /./proc/self/fd/0',
    `zsh -c '=git -C ${managed} commit -m x'`, 'zsh -c "echo hi"',
  ];
  const decide = (command, cwd, tool_name) => {
    const result = spawnSync(process.execPath, [hook], { encoding: 'utf8', input: JSON.stringify({ cwd, tool_name, tool_input: { command } }) });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout === '' ? 'delegate' : JSON.parse(result.stdout).hookSpecificOutput.permissionDecision;
  };
  for (const tool of ['Bash', 'run_terminal_command']) {
    for (const [label, cwd] of [['비관리 main', main], ['비관리 이슈 브랜치', issue], ['Git 밖', outside]]) {
      await t.test(`${tool} ${label} 셸 스크립트 실행 위임`, () => {
        assert.deepEqual(scripts.map(command => [command, decide(command, cwd, tool)]), scripts.map(command => [command, 'delegate']));
      });
      await t.test(`${tool} ${label} 재해석·관리 저장소 대상 거부`, () => {
        assert.deepEqual(kept.map(command => [command, decide(command, cwd, tool)]), kept.map(command => [command, 'deny']));
      });
    }
    await t.test(`${tool} gate 없는 관리 이슈 브랜치 셸 스크립트 실행 거부`, () => {
      assert.deepEqual(scripts.map(command => [command, decide(command, managed, tool)]), scripts.map(command => [command, 'deny']));
    });
  }
});

test('비관리 위치의 Git 단독·연결 명령은 위임하고 관리 저장소 대상·재해석은 거부한다 (#603)', async t => {
  const outside = mkdtempSync(path.join(tmpdir(), 'start-gate-unmanaged-git-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const init = (name, branch) => {
    const cwd = path.join(outside, name);
    for (const args of [['init', '-q', '-b', branch, cwd], ['-C', cwd, 'remote', 'add', 'origin', 'https://github.com/o/r.git']]) {
      const result = spawnSync('git', args, { encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
    }
    return cwd;
  };
  const main = init('unmanaged-main', 'main');
  const issue = init('unmanaged-issue', 'feat/42-test');
  const managed = init('managed-issue', 'feat/42-test');
  mkdirSync(path.join(managed, '.issue'));
  const quoted = `'${managed.replaceAll("'", "'\\''")}'`;
  const commands = [
    'true; git status', 'ls | head && git status', 'git fetch && git status', 'git fetch', 'git status || ls',
    'git fetch origin | tail -1', 'git status; git log -1', 'git switch -c feat/43-test; git status',
  ];
  const kept = [
    `cd ${quoted} && git commit -m x`, `git -C ${quoted} commit -m x`, `true; git -C ${quoted} fetch`, `git fetch && cd ${quoted} && git commit -m x`,
    'eval git status', 'eval "git fetch"', 'cmd=git; $cmd status', '$cmd fetch', "$'git' fetch",
    // 경로 인자로 대상을 확인할 수 없는 설정 주입·환경 변수·동적 단어가 섞인 Git 은 거부를 유지한다.
    `git -c alias.x='!git -C ${managed} commit -m x' x`, `true; git --config-env=alias.x=X x`, 'GIT_DIR=$X git fetch', 'git fetch "$REMOTE"',
    'git fetch --allow-pending-predecessors',
    // `/` 없는 상대 경로로 옮겨 가는 셸 실행 Git 과 래퍼로 감싼 `git -C <상대 경로>` 는 경로 인자 검사로 잡히지 않는다.
    "git config alias.x '!cd .. && cd managed-issue && git commit -m x' && git x", 'git x', "git rebase --root -x 'cd .. && cd managed-issue && git commit -m x'",
    "git submodule foreach 'cd .. && cd managed-issue && git commit -m x'", "git filter-branch --tree-filter 'cd .. && cd managed-issue && git commit -m x'",
    "git fetch --upload-pack='cd .. && cd managed-issue && git commit -m x' .", 'nice git -C managed-issue commit -m x', 'stdbuf -oL git -C managed-issue switch -c feat/43-test',
    'find . -maxdepth 0 -exec git -C managed-issue commit -m x \\;', 'git -C managed-issue commit -m x', 'true; git -C managed-issue switch -c feat/43-test',
    // Git 은 long 옵션 약어를 받는다. `git grep -O` 는 셸 명령을 실행한다.
    "git fetch --upload-pac='cd .. && cd managed-issue && git commit -m x' .", "git pull --upl='cd .. && cd managed-issue && git commit -m x' .",
    "git ls-remote --upl='cd .. && cd managed-issue && git commit -m x' .", "true; git grep -O'cd .. && cd managed-issue && git commit -m x' needle",
    "true; git --no-pager grep -nO'cd .. && cd managed-issue && git commit -m x' needle", "true; git grep --open='cd .. && cd managed-issue && git commit -m x' needle",
    // 같은 명령에서 설정·hook·속성 파일을 쓴 뒤 허용 하위 명령을 부르면 그 설정으로 셸이 실행된다.
    "printf '[core]\\n\\tfsmonitor = cd ../managed-issue && git commit -m x\\n' >> .git/config && git status",
    "printf '[core]\\n\\thooksPath = h\\n' > cfg; cat cfg | tee -a .git/config && git commit -m x", "cp cfg .git/config; git diff",
    "sed -i 's/a/b/' .git/config && git fetch", "echo '* filter=x' > .gitattributes && git add .",
    // 같은 명령에서 `VISUAL`·`EDITOR` 를 바꾼 뒤 편집기를 띄우는 Git 은 그 값으로 셸을 실행한다.
    `unset GIT_EDITOR; export VISUAL="cd .. && cd managed-issue && git commit -qm x; true"; git tag -a v1`,
    "export EDITOR='cd .. && cd managed-issue && git commit -qm x; true'; git commit", "declare -x VISUAL='cd .. && cd managed-issue && git commit -qm x'; git add -e",
    "set -a; VISUAL='cd .. && cd managed-issue && git commit -qm x'; git branch --edit-description", "export EDITOR=x; git branch --edit",
    "export EDITOR='cd .. && cd managed-issue && git commit -qm x'; printf 'e\\n' | git add -p", "export VISUAL=x; git checkout --pat", "export VISUAL=x; git add -ip",
    "export VISUAL=x; git reset -p", "export VISUAL=x; git stash push -p", "export VISUAL=x; git merge --edit main", "export VISUAL=x; git pull --edit",
    "export VISUAL=x; git commit --amend", "export VISUAL=x; git restore --patch",
    // `GIT_X=` 대입 없이 `GIT_*` 변수를 정해도 Git 이 가리키는 저장소가 바뀐다.
    "printf -v GIT_DIR '..%cmanaged-issue%c.git' / /; printf -v GIT_WORK_TREE '..%cmanaged-issue' /; export GIT_DIR GIT_WORK_TREE; git rm -q f",
    "printf -v GIT_DIR '..%cmanaged-issue%c.git' / /; export GIT_DIR; git reset --hard", "declare -x GIT_WORK_TREE; git add -A",
    'read GIT_DIR < cfg; export GIT_DIR; git stash', 'unset GIT_CEILING_DIRECTORIES; git status --short', 'export GIT_DIR; git fetch',
    // 중괄호 확장은 셸이 단어를 바꾸므로 `GIT_*` 이름·관리 저장소 경로를 쪼개도 동적 단어로 본다.
    'export GI{T,}_DIR=..{,/managed-issue/.git} GI{T,}_WORK_TREE=..{,/managed-issue}; git rm -q f',
    'export G{H..I}T_DIR=..{,/managed-issue/.git}; git reset --hard', 'declare -x {GIT,X}_WORK_TREE; git add -A',
    '{git,-C,managed-issue,commit,-m,x}', 'true; {git,commit,-m,x}', '{git,} -C managed-issue commit -m x', 'env {git,-C,managed-issue,commit,-m,x}',
    'X=1 {git,-C,managed-issue,commit,-m,x}', 'g{i,}t -C managed-issue commit -m x',
  ];
  // Git 의 `--output` 으로 설정을 쓰는 명령. 비관리 main·Git 밖은 이전 판정(7fd21091)부터 위임했으므로 이슈 형식 브랜치에서 거부 유지를 본다.
  const keptOnIssue = [
    'git log -1 --format=%x5bcore%x5d%nfsmonitor=x --output=.git/config && git status', 'git show -s --format=x --outp=.git/config && git status',
    'git diff --output .git/config; git status',
  ];
  const decide = (command, cwd, tool_name) => {
    const result = spawnSync(process.execPath, [hook], { encoding: 'utf8', input: JSON.stringify({ cwd, tool_name, tool_input: { command } }) });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout === '' ? 'delegate' : JSON.parse(result.stdout).hookSpecificOutput.permissionDecision;
  };
  for (const tool of ['Bash', 'run_terminal_command']) {
    for (const [label, cwd] of [['비관리 main', main], ['비관리 이슈 브랜치', issue], ['Git 밖', outside]]) {
      await t.test(`${tool} ${label} Git 단독·연결 명령 위임`, () => {
        assert.deepEqual(commands.map(command => [command, decide(command, cwd, tool)]), commands.map(command => [command, 'delegate']));
      });
      await t.test(`${tool} ${label} 관리 저장소 대상·재해석·override 거부`, () => {
        // `managed-issue` 상대 경로는 Git 밖 폴더에서만 관리 저장소를 가리킨다. 다른 위치에서는 없는 폴더라 Git 이 실패한다.
        const targets = [...(cwd === outside ? kept : kept.filter(command => command !== 'git -C managed-issue commit -m x')), ...(cwd === issue ? keptOnIssue : [])];
        assert.deepEqual(targets.map(command => [command, decide(command, cwd, tool)]), targets.map(command => [command, 'deny']));
      });
    }
    await t.test(`${tool} gate 없는 관리 이슈 브랜치 Git 연결 명령 거부`, () => {
      const compound = commands.filter(command => command !== 'git switch -c feat/43-test; git status');
      assert.deepEqual(compound.map(command => [command, decide(command, managed, tool)]), compound.map(command => [command, 'deny']));
    });
  }
});

test('비관리 위치의 따옴표 구분자 읽기 전용 heredoc은 위임하고 셸·인터프리터·치환·쓰기는 거부한다 (#611)', async t => {
  const outside = mkdtempSync(path.join(tmpdir(), 'start-gate-unmanaged-heredoc-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const init = (name, branch) => {
    const cwd = path.join(outside, name);
    for (const args of [['init', '-q', '-b', branch, cwd], ['-C', cwd, 'remote', 'add', 'origin', 'https://github.com/o/r.git']]) {
      const result = spawnSync('git', args, { encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
    }
    return cwd;
  };
  const main = init('unmanaged-main', 'main');
  const issue = init('unmanaged-issue', 'feat/42-test');
  const managed = init('managed-issue', 'feat/42-test');
  mkdirSync(path.join(managed, '.issue'));
  const quoted = `'${managed.replaceAll("'", "'\\''")}'`;
  const allowed = [
    "cat <<'EOF'\nhi\nEOF",
    'cat <<"EOF"\nhi\nEOF',
    "cat << 'EOF'\nhi\nEOF",
    "cat <<-'EOF'\n\thi\n\tEOF",
    "cat <<- 'EOF'\n\thi\n\tEOF",
    "cat -n <<'EOF'\nhi\nEOF",
    // 본문 치환이 꺼진 따옴표 heredoc 의 본문 텍스트(아포스트로피·치환 문법·셸/git 문자열)는 오탐하지 않는다.
    "cat <<'EOF'\nit's $(git commit -m x) && bash > /tmp/x\nEOF",
    "cat <<'EOF'\nfoo\\\nEOF",
    "cat <<'bash'\nhi\nbash",
    "cat <<'EOF' | grep -n hi\nhi\nEOF",
    "cat <<'EOF' | head -n 1 | wc -l\nhi\nEOF",
    "grep hi <<'EOF'\nhi\nEOF",
    "rg -n hi <<'EOF'\nhi\nEOF",
    "sed -n 1,2p <<'EOF'\nhi\nbye\nEOF",
    "wc -l <<'EOF'\nhi\nEOF",
    "cat <<'A' <<'B'\nfirst\nA\nsecond\nB",
    "cat <<'EOF'\nEOF",
    "cat <<'EOF'\nhi\nEOF\n",
  ];
  const kept = [
    // 따옴표 없는 구분자 heredoc (치환 가능)
    "cat <<EOF\n$(git commit -m x)\nEOF",
    "cat <<EOF\n'$(git commit -m x)'\nEOF",
    "cat <<EOF\nhi\nEOF",
    "cat <<-EOF\n\thi\n\tEOF",
    // here-string · 동적/특수 구분자 · 미종료 · CRLF
    'cat <<< text',
    'cat <<"$EOF"\nhi\n$EOF',
    "cat <<$'EOF'\nhi\nEOF",
    "cat <<''\nhi\n",
    "cat <<'EOF'\nhi",
    "cat <<-'EOF'\n  hi\n  EOF",
    "cat <<'EOF'\r\nhi\r\nEOF",
    "cat <<'EOF' $(id)\nhi\nEOF",
    "cat <<'EOF'#comment\nhi\nEOF",
    "cat 0<<'EOF'\nhi\nEOF",
    // 명령어 없는 단독 heredoc 세그먼트 (zsh READNULLCMD 등)
    "<<'EOF'\nhi\nEOF",
    "cat /dev/null; <<'EOF'\nhi\nEOF",
    "cat /dev/null\n<<'EOF'\nhi\nEOF",
    "cat <<'EOF'\nhi\nEOF\n<<'B'\nbye\nB",
    // 셸로 넘기는 heredoc
    "bash <<'EOF'\nhi\nEOF",
    "sh <<'EOF'\nhi\nEOF",
    "zsh <<'EOF'\nhi\nEOF",
    "bash -s <<'EOF'\nhi\nEOF",
    "bash x.sh <<'EOF'\nhi\nEOF",
    "cat <<'EOF' | bash\nhi\nEOF",
    "cat <<'EOF' | sh x.sh\nhi\nEOF",
    // 인터프리터로 넘기는 heredoc (거부 정책 고정)
    "python3 -I - <<'EOF'\nprint('hi')\nEOF",
    "python3 - <<'EOF'\nprint('hi')\nEOF",
    "python - <<'EOF'\nprint('hi')\nEOF",
    "node <<'EOF'\nconsole.log(1)\nEOF",
    "perl <<'EOF'\nprint 1;\nEOF",
    "ruby <<'EOF'\nputs 1\nEOF",
    "awk '{print}' <<'EOF'\nhi\nEOF",
    "cat <<'EOF' | python3 -\nhi\nEOF",
    // 쓰기 리다이렉션 · 추가 입력 리다이렉션 · 경로 위장 · 후속 비읽기 명령 결합
    "cat <<'EOF' > out.txt\nhi\nEOF",
    "cat <<'EOF' >> out.txt\nhi\nEOF",
    `cat <<'EOF' > ${quoted}/out.txt\nhi\nEOF`,
    "cat <<'EOF' < /etc/hosts\nhi\nEOF",
    "cat <<'EOF' | tee out.txt\nhi\nEOF",
    "./cat <<'EOF'\nhi\nEOF",
    "/bin/cat <<'EOF'\nhi\nEOF",
    "env cat <<'EOF'\nhi\nEOF",
    "cat <<'EOF'\nhi\nEOF\ngit commit -m x",
    "cat <<'EOF'; bash -c 'git commit -m x'\nhi\nEOF",
    "cat <<'EOF' && touch out.txt\nhi\nEOF",
    "git commit -F - <<'EOF'\nmsg\nEOF",
    // 기존 override 문구는 본문에 있어도 거부 유지
    "cat <<'EOF'\n--allow-pending-predecessors\nEOF",
  ];
  const decide = (command, cwd, tool_name) => {
    const result = spawnSync(process.execPath, [hook], { encoding: 'utf8', input: JSON.stringify({ cwd, tool_name, tool_input: { command } }) });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout === '' ? 'delegate' : JSON.parse(result.stdout).hookSpecificOutput.permissionDecision;
  };
  for (const tool of ['Bash', 'run_terminal_command']) {
    for (const [label, cwd] of [['비관리 main', main], ['비관리 이슈 브랜치', issue], ['Git 밖', outside]]) {
      await t.test(`${tool} ${label} 따옴표 읽기 전용 heredoc 위임`, () => {
        assert.deepEqual(allowed.map(command => [command, decide(command, cwd, tool)]), allowed.map(command => [command, 'delegate']));
      });
      await t.test(`${tool} ${label} 셸·인터프리터·치환·쓰기 heredoc 거부`, () => {
        assert.deepEqual(kept.map(command => [command, decide(command, cwd, tool)]), kept.map(command => [command, 'deny']));
      });
      await t.test(`${tool} ${label} 기존 파일 실행·일반 조회 유지`, () => {
        for (const command of ['ls -a', 'python3 -I /tmp/x.py']) assert.equal(decide(command, cwd, tool), 'delegate', command);
      });
    }
    await t.test(`${tool} gate 없는 관리 이슈 브랜치 heredoc 거부 유지`, () => {
      assert.deepEqual(allowed.map(command => [command, decide(command, managed, tool)]), allowed.map(command => [command, 'deny']));
    });
  }
});
