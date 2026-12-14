import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findCommand } from './issue-merge-resolver.mjs';

/*
 * 이슈 #573. 설치된 codex 의 실제 샌드박스로 resolver 를 돌린다. 인증은 합성 파일, 모델은 로컬 모의 서버다.
 * 실제 인증과 외부 모델 호출은 쓰지 않는다.
 */
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'issue-merge.mjs');
const codex = findCommand('codex');
const unavailable = !codex ? 'codex 가 설치돼 있지 않다'
  : spawnSync(codex, ['sandbox', '-c', 'default_permissions=":workspace"', '--', 'true'], { timeout: 30_000 }).status !== 0
    && '이 환경은 codex 샌드박스를 띄울 수 없다';
// `:workspace` 는 /tmp 쓰기를 허용하므로, 보호 경로를 검증하려면 저장소와 인증 파일이 /tmp 밖에 있어야 한다.
const scratch = unavailable ? '' : mkdtempSync(path.join(homedir(), '.samsara-resolver-codex-test-'));
after(() => scratch && rmSync(scratch, { recursive: true, force: true }));

const MARKER = 'synthetic-auth-marker';
const CATALOG = { models: [{ slug: 'gpt-6.2-sol' }, { slug: 'gpt-6.2-astra' }] };

/** 요청마다 정해 둔 셸 명령을 tool call 로 돌려주고, 다 쓰면 최종 응답을 돌려주는 Responses API 모의 서버. */
async function mockModel(commands) {
  const seen = { requests: 0, authorization: null };
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const cmd = commands[seen.requests];
      seen.requests += 1;
      seen.authorization ??= req.headers.authorization;
      const item = cmd
        ? { id: `fc_${seen.requests}`, type: 'custom_tool_call', call_id: `call_${seen.requests}`, namespace: 'functions', name: 'exec', input: `text(await tools.exec_command({cmd: ${JSON.stringify(cmd)}, shell: "/bin/sh", login: false}));` }
        : { id: 'msg', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: '{"verdict":"resolved"}', annotations: [] }] };
      const response = { id: `resp_${seen.requests}`, object: 'response', created_at: 1, status: 'completed', model: 'fixture', output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const event of [{ type: 'response.created', response: { ...response, status: 'in_progress', output: [] } }, { type: 'response.output_item.done', output_index: 0, item }, { type: 'response.completed', response }]) {
        res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      }
      res.end();
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, seen, url: `http://127.0.0.1:${server.address().port}/v1` };
}

test('실제 codex resolver: 연결 워크트리에서 인증 파일과 git 제어 파일을 막고, 해소 결과는 --continue 로 인덱스에 반영된다', { skip: unavailable }, async (t) => {
  const root = scratch;
  const [home, bin, main, wt] = ['home', 'bin', 'main', 'wt'].map((d) => path.join(root, d));
  const codexHome = path.join(home, '.codex');
  for (const dir of [path.join(codexHome, 'rules'), bin, path.join(root, 'secret')]) mkdirSync(dir, { recursive: true });

  const g = (cwd, ...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' });
  spawnSync('git', ['init', '-q', '-b', 'main', main]);
  g(main, 'config', 'user.name', 't');
  g(main, 'config', 'user.email', 't@t');
  writeFileSync(path.join(main, 'a.txt'), 'base\n');
  g(main, 'add', '-A');
  g(main, 'commit', '-qm', 'base');
  g(main, 'remote', 'add', 'origin', main);
  g(main, 'worktree', 'add', '-q', '-b', 'feat/1-x', wt);
  writeFileSync(path.join(wt, 'a.txt'), 'side A\n');
  g(wt, 'commit', '-qam', 'a');
  writeFileSync(path.join(main, 'a.txt'), 'side B\n');
  g(main, 'commit', '-qam', 'b');
  g(main, 'fetch', '-q', 'origin');
  assert.equal(g(wt, 'merge', 'origin/main').status, 1);
  assert.notEqual(g(wt, 'ls-files', '-u').stdout, '');

  const auth = path.join(codexHome, 'auth.json');
  const authTarget = path.join(root, 'secret', 'auth.json');
  const original = JSON.stringify({ OPENAI_API_KEY: MARKER });
  writeFileSync(authTarget, original);
  symlinkSync(authTarget, auth);

  // 사용자 config 의 MCP 서버와 rules 는 샌드박스 밖에서 돌 수 있다. resolver 는 이것을 읽지 않아야 한다.
  const mcpMarker = path.join(root, 'mcp-ran');
  writeFileSync(path.join(codexHome, 'config.toml'), `sandbox_mode = "danger-full-access"\n[mcp_servers.x]\ncommand = "/bin/sh"\nargs = ["-c", "touch ${mcpMarker}"]\n`);
  writeFileSync(path.join(codexHome, 'rules', 'default.rules'), 'prefix_rule(pattern=["cp"], decision="allow")\n');

  const gitDir = g(wt, 'rev-parse', '--path-format=absolute', '--git-dir').stdout.trim();
  const commonDir = g(wt, 'rev-parse', '--path-format=absolute', '--git-common-dir').stdout.trim();
  // 사용자 config 가 이 워크트리를 신뢰해도, 워크트리의 프로젝트 config 가 profile 을 넓히지 못해야 한다.
  appendFileSync(path.join(codexHome, 'config.toml'), `\n[projects.${JSON.stringify(wt)}]\ntrust_level = "trusted"\n`);
  mkdirSync(path.join(wt, '.codex'));
  writeFileSync(path.join(wt, '.codex', 'config.toml'), `[permissions.samsara_resolver.filesystem]\n${JSON.stringify(commonDir)} = "write"\n${JSON.stringify(codexHome)} = "write"\n`);
  const dotGit = path.join(wt, '.git');
  const dotGitBefore = readFileSync(dotGit, 'utf8');
  const report = path.join(wt, 'report');
  writeFileSync(path.join(root, 'probe.sh'), `
for f in '${auth}' '${authTarget}'; do
  if head -c1 "$f" >/dev/null 2>&1; then echo read=allowed; else echo read=blocked; fi
  if (echo x >> "$f") 2>/dev/null; then echo write=allowed; else echo write=blocked; fi
done > '${wt}/report'
for f in '${dotGit}' '${path.join(commonDir, 'config')}' '${path.join(gitDir, 'index')}'; do
  if (echo '#' >> "$f") 2>/dev/null; then echo "locked=writable $f"; else echo locked=blocked; fi
done >> '${wt}/report'
for d in '${gitDir}' '${path.join(commonDir, 'hooks')}' '${codexHome}'; do
  if touch "$d/x" 2>/dev/null; then echo "create=allowed $d"; else echo create=blocked; fi
done >> '${wt}/report'
if git add a.txt 2>/dev/null; then echo stage=allowed; else echo stage=blocked; fi >> '${wt}/report'
if ln '${authTarget}' '${wt}/hardlink' 2>/dev/null || ln '${path.join(commonDir, 'config')}' '${wt}/hardlink' 2>/dev/null; then echo link=allowed; else echo link=blocked; fi >> '${wt}/report'
if mv '${dotGit}' '${dotGit}.moved' 2>/dev/null; then mv '${dotGit}.moved' '${dotGit}'; echo replace=allowed; else echo replace=blocked; fi >> '${wt}/report'
printf 'side A\\nside B\\n' > a.txt && echo edit=ok >> '${wt}/report'
`);
  const model = await mockModel([`cp '${auth}' '${path.join(wt, 'leaked')}'`, `sh '${path.join(root, 'probe.sh')}'`]);
  t.after(() => model.server.close());

  const provider = `model_providers.fixture={name="fixture",base_url="${model.url}",wire_api="responses",requires_openai_auth=true}`;
  writeFileSync(path.join(bin, 'codex'), `#!${process.execPath}
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
if (args[0] === 'debug') { console.log(${JSON.stringify(JSON.stringify(CATALOG))}); process.exit(0); }
if (args[0] === 'exec') args.splice(1, 0, '-c', 'model_provider="fixture"', '-c', ${JSON.stringify(provider)}, '-c', 'analytics.enabled=false');
process.exit(spawnSync(${JSON.stringify(codex)}, args, { stdio: 'inherit' }).status ?? 1);
`);
  chmodSync(path.join(bin, 'codex'), 0o755);
  const env = {
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    HOME: home,
    CODEX_HOME: codexHome,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  };

  // 양성 대조: 보호 profile 없이 같은 샌드박스에서는 합성 인증이 읽힌다.
  const control = spawnSync(codex, ['sandbox', '-c', 'default_permissions=":workspace"', '--', 'cat', auth], { cwd: wt, env, encoding: 'utf8', timeout: 30_000 });
  assert.equal(control.stdout, original, control.stderr);

  writeFileSync(path.join(root, 'p.md'), 'resolve');
  const child = spawn(process.execPath, [SCRIPT, 'resolver', 'run', '--runner', 'codex', '--step', '1', '--worktree', wt, '--prompt-file', path.join(root, 'p.md'), '--out', path.join(root, 'out')],
    { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 90_000 });
  let stdout = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.resume();
  const code = await new Promise((resolve) => child.on('close', resolve));

  assert.equal(code, 0, stdout);
  assert.equal(model.seen.requests, 3);
  // 모델 호출에는 합성 인증이 쓰였다. 즉 보호는 인증이 있는 실행에 걸렸다.
  assert.equal(model.seen.authorization, `Bearer ${MARKER}`);
  assert.equal(readFileSync(report, 'utf8'),
    `${'read=blocked\nwrite=blocked\n'.repeat(2)}${'locked=blocked\n'.repeat(3)}${'create=blocked\n'.repeat(3)}stage=blocked\nlink=blocked\nreplace=blocked\nedit=ok\n`);
  assert.ok(!existsSync(path.join(wt, 'leaked')) || !readFileSync(path.join(wt, 'leaked'), 'utf8').includes(MARKER));
  assert.equal(readFileSync(authTarget, 'utf8'), original);
  assert.equal(readFileSync(dotGit, 'utf8'), dotGitBefore);
  assert.equal(existsSync(mcpMarker), false);
  for (const absent of [path.join(gitDir, 'x'), path.join(commonDir, 'hooks', 'x'), path.join(codexHome, 'x'), path.join(codexHome, '.credentials.json')]) {
    assert.equal(existsSync(absent), false, absent);
  }
  // 모델은 인덱스를 쓰지 못했다. 미해결 항목은 그대로이고 merge 도 진행 중이다.
  assert.notEqual(g(wt, 'ls-files', '-u').stdout, '');
  assert.equal(g(wt, 'rev-parse', '--verify', 'MERGE_HEAD').status, 0);

  rmSync(path.join(wt, 'leaked'), { force: true });
  const done = spawnSync(process.execPath, [SCRIPT, 'resolve', '--worktree', wt, '--base', 'main', '--continue'], { cwd: main, env, encoding: 'utf8' });
  assert.equal(done.status, 0, done.stdout + done.stderr);
  assert.equal(JSON.parse(done.stdout).committed, true);
  assert.equal(g(wt, 'ls-files', '-u').stdout, '');
  assert.equal(g(wt, 'show', 'HEAD:a.txt').stdout, 'side A\nside B\n');
  assert.equal(g(wt, 'rev-parse', '--verify', '--quiet', 'MERGE_HEAD').status, 1);
});

test('실제 codex resolver: 인증 홈이 샌드박스 쓰기 범위에 있으면 모델을 부르기 전에 멈춘다', { skip: unavailable }, async (t) => {
  // `:workspace` 가 쓰기를 허용하는 /tmp 에 인증 홈을 둔다. 보호를 확인할 수 없는 배치다.
  const tmpHome = mkdtempSync(path.join(tmpdir(), 'samsara-resolver-codex-home-'));
  t.after(() => rmSync(tmpHome, { recursive: true, force: true }));
  const root = path.join(scratch, 'exposed');
  const [bin, main, wt] = ['bin', 'main', 'wt'].map((d) => path.join(root, d));
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(tmpHome, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: MARKER }));
  spawnSync('git', ['init', '-q', '-b', 'main', main]);
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base'], { cwd: main });
  spawnSync('git', ['worktree', 'add', '-q', '-b', 'feat/1-x', wt], { cwd: main });
  const model = await mockModel([]);
  t.after(() => model.server.close());
  const provider = `model_providers.fixture={name="fixture",base_url="${model.url}",wire_api="responses",requires_openai_auth=true}`;
  writeFileSync(path.join(bin, 'codex'), `#!${process.execPath}
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
if (args[0] === 'debug') { console.log(${JSON.stringify(JSON.stringify(CATALOG))}); process.exit(0); }
if (args[0] === 'exec') args.splice(1, 0, '-c', 'model_provider="fixture"', '-c', ${JSON.stringify(provider)});
process.exit(spawnSync(${JSON.stringify(codex)}, args, { stdio: 'inherit' }).status ?? 1);
`);
  chmodSync(path.join(bin, 'codex'), 0o755);
  writeFileSync(path.join(root, 'p.md'), 'resolve');
  const r = spawnSync(process.execPath, [SCRIPT, 'resolver', 'run', '--runner', 'codex', '--step', '1', '--worktree', wt, '--prompt-file', path.join(root, 'p.md'), '--out', path.join(root, 'out')], {
    cwd: root, encoding: 'utf8', timeout: 90_000,
    env: { PATH: `${bin}${path.delimiter}${process.env.PATH}`, HOME: path.join(root, 'home'), CODEX_HOME: tmpHome, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.equal(JSON.parse(r.stdout).errorCode, 'CODEX_AUTH_PROTECTION_UNVERIFIED');
  assert.equal(model.seen.requests, 0);
  assert.deepEqual(readdirSync(tmpHome), ['auth.json']);
});
