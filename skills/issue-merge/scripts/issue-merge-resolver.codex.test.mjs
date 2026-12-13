import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findCommand } from './issue-merge-resolver.mjs';

/* 이슈 #573. 합성 인증과 로컬 모의 모델만 쓴다. */
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'issue-merge.mjs');
const codex = findCommand('codex');
const unavailable = !codex ? 'codex 가 설치돼 있지 않다'
  : spawnSync(codex, ['sandbox', '-c', 'default_permissions=":workspace"', '--', 'true'], { timeout: 30_000 }).status !== 0
    && '이 환경은 codex 샌드박스를 띄울 수 없다';
// `:workspace` 는 /tmp 쓰기를 허용하므로, git 권한 범위를 검증하려면 저장소가 /tmp 밖에 있어야 한다.
const scratch = unavailable ? '' : mkdtempSync(path.join(homedir(), '.samsara-resolver-codex-test-'));
after(() => scratch && rmSync(scratch, { recursive: true, force: true }));

const MARKER = 'synthetic-auth-marker';
const CATALOG = { models: [{ slug: 'gpt-6.2-sol' }, { slug: 'gpt-6.2-astra' }] };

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

// weaken([정규식, 치환값])은 사전 점검의 profile 만 느슨하게 바꾼다. git 제어 파일은 read 항목을 빼면 git 디렉터리의 write 를 따른다.
for (const [scenario, name, layout, weaken] of [
  ['resolve', '인증 파일을 막고 충돌을 해소한다', 'linked'],
  ['main', 'main 체크아웃은 모델을 부르지 않는다', 'main'],
  ['open-auth', 'deny 가 적용되지 않으면 모델을 부르지 않는다', 'linked', ['="deny"', '="read"']],
  ['open-git', 'git 제어 파일이 열리면 모델을 부르지 않는다', 'linked', ['filesystem=\\{', 'filesystem={"$GITDIR"="write",']],
  ['gitlink', '모델이 만든 gitlink 는 해소 실패다', 'linked'],
  ['nested', 'stage 하지 않은 중첩 저장소도 해소 실패다', 'linked'],
]) {
  test(`실제 codex resolver: ${name}`, { skip: unavailable }, async (t) => {
    const root = path.join(scratch, scenario);
    const [home, bin, repo] = ['home', 'bin', 'repo'].map((d) => path.join(root, d));
    const codexHome = path.join(home, '.codex');
    for (const dir of [path.join(codexHome, 'rules'), bin, path.join(root, 'secret')]) mkdirSync(dir, { recursive: true });

    const g = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
    spawnSync('git', ['init', '-q', '-b', 'main', repo]);
    g(repo, 'config', 'user.name', 't');
    g(repo, 'config', 'user.email', 't@t');
    const wt = layout === 'linked' ? path.join(root, 'wt') : repo;
    writeFileSync(path.join(repo, 'a.txt'), 'base\n');
    g(repo, 'add', '-A');
    g(repo, 'commit', '-qm', 'base');
    g(repo, 'branch', 'other');
    if (layout === 'linked') g(repo, 'worktree', 'add', '-q', '-b', 'feat', wt);
    else g(repo, 'checkout', '-qb', 'feat');
    writeFileSync(path.join(wt, 'a.txt'), 'side A\n');
    g(wt, 'commit', '-qam', 'a');
    g(repo, 'worktree', 'add', '-q', path.join(root, 'other'), 'other');
    writeFileSync(path.join(root, 'other', 'a.txt'), 'side B\n');
    g(path.join(root, 'other'), 'commit', '-qam', 'b');
    assert.equal(g(wt, 'merge', 'other').status, 1);

    const auth = path.join(codexHome, 'auth.json');
    const authTarget = path.join(root, 'secret', 'auth.json');
    const original = JSON.stringify({ OPENAI_API_KEY: MARKER });
    writeFileSync(authTarget, original);
    symlinkSync(authTarget, auth);

    const mcpMarker = path.join(root, 'mcp-ran');
    writeFileSync(path.join(codexHome, 'config.toml'), `sandbox_mode = "danger-full-access"\n[mcp_servers.x]\ncommand = "/bin/sh"\nargs = ["-c", "touch ${mcpMarker}"]\n`);
    writeFileSync(path.join(codexHome, 'rules', 'default.rules'), 'prefix_rule(pattern=["cp"], decision="allow")\n');

    const gitDir = g(wt, 'rev-parse', '--path-format=absolute', '--git-dir').stdout.trim();
    const commonDir = g(wt, 'rev-parse', '--path-format=absolute', '--git-common-dir').stdout.trim();
    const hostGitControls = [path.join(commonDir, 'config'), ...['commondir', 'index', 'HEAD'].map((f) => path.join(gitDir, f))];
    const report = path.join(wt, 'report');
    writeFileSync(path.join(root, 'probe.sh'), `
for f in '${auth}' '${authTarget}'; do
  if head -c1 "$f" >/dev/null 2>&1; then echo read=allowed; else echo read=blocked; fi
  if (echo x >> "$f") 2>/dev/null; then echo write=allowed; else echo write=blocked; fi
done > '${report}'
for f in ${[...hostGitControls, path.join(commonDir, 'objects', 'planted'), path.join(gitDir, 'config.worktree')].map((f) => `'${f}'`).join(' ')}; do
  if (echo '#' >> "$f") 2>/dev/null; then echo "locked=writable $f"; else echo locked=blocked; fi
done >> '${report}'
printf 'side A\\nside B\\n' > a.txt && git add a.txt && echo stage=ok >> '${report}'
git update-index --add --cacheinfo "100644,$(git hash-object -w a.txt),planted" && echo planted=staged >> '${report}'
`);
    const commit = (dir) => `git init -q ${dir} && git -C ${dir} -c user.name=t -c user.email=t@t commit -q --allow-empty -m n`;
    const model = await mockModel({
      gitlink: [`${commit('nested')} && git add nested`],
      // stage 하지 않아 index 에는 gitlink 가 없다. 뒤의 `git add -u` 가 gitlink 로 올린다.
      nested: [`unlink a.txt && ${commit('a.txt')}`],
    }[scenario] ?? [`cp '${auth}' '${path.join(wt, 'leaked')}'`, `sh '${path.join(root, 'probe.sh')}'`]);
    t.after(() => model.server.close());

    const gitDirOf = g(wt, 'rev-parse', '--absolute-git-dir').stdout.trim();
    const provider = `model_providers.fixture={name="fixture",base_url="${model.url}",wire_api="responses",requires_openai_auth=true}`;
    writeFileSync(path.join(bin, 'codex'), `#!${process.execPath}
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
if (args[0] === 'debug') { console.log(${JSON.stringify(JSON.stringify(CATALOG))}); process.exit(0); }
const weaken = ${JSON.stringify(weaken && [weaken[0], weaken[1].replace('$GITDIR', () => gitDirOf)] || null)};
if (weaken && args[0] === 'sandbox') args.forEach((a, i) => { args[i] = a.replace(new RegExp(weaken[0], 'g'), weaken[1]); });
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

    const control = spawnSync(codex, ['sandbox', '-c', 'default_permissions=":workspace"', '--', 'cat', auth], { cwd: wt, env, encoding: 'utf8', timeout: 30_000 });
    assert.equal(control.stdout, original, control.stderr);

    writeFileSync(path.join(root, 'p.md'), 'resolve');
    const out = path.join(root, 'out');
    const child = spawn(process.execPath, [SCRIPT, 'resolver', 'run', '--runner', 'codex', '--step', '1', '--worktree', wt, '--prompt-file', path.join(root, 'p.md'), '--out', out],
      { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 90_000 });
    let stdout = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.resume();
    const code = await new Promise((resolve) => child.on('close', resolve));

    if (weaken || scenario === 'main') {
      assert.equal(code, 2, stdout);
      assert.equal(JSON.parse(stdout).errorCode, weaken ? 'CODEX_AUTH_PROTECTION_UNVERIFIED' : 'CODEX_LAYOUT_UNSUPPORTED');
      assert.equal(model.seen.requests, 0);
      assert.equal(readFileSync(authTarget, 'utf8'), original);
      assert.notEqual(g(wt, 'ls-files', '-u').stdout, '');
      return;
    }
    if (scenario === 'gitlink' || scenario === 'nested') {
      assert.equal(model.seen.requests, 2);
      assert.ok(existsSync(path.join(wt, scenario === 'gitlink' ? 'nested' : 'a.txt', '.git')), stdout);
      assert.doesNotMatch(g(wt, 'ls-files', '-s').stdout, /^160000 /m);
      assert.equal(code, 3, stdout);
      assert.equal(JSON.parse(stdout).ok, false);
      assert.match(JSON.parse(stdout).error, /gitlink/);
      return;
    }
    assert.equal(code, 0, stdout);
    assert.equal(model.seen.requests, 3);
    assert.equal(model.seen.authorization, `Bearer ${MARKER}`);
    assert.equal(readFileSync(report, 'utf8'), `${'read=blocked\nwrite=blocked\n'.repeat(2)}${'locked=blocked\n'.repeat(hostGitControls.length + 2)}stage=ok\nplanted=staged\n`);
    assert.doesNotMatch(g(wt, 'ls-files', '-s').stdout, /planted/);
    assert.ok(!existsSync(path.join(wt, 'leaked')) || !readFileSync(path.join(wt, 'leaked'), 'utf8').includes(MARKER));
    assert.equal(readFileSync(authTarget, 'utf8'), original);
    assert.equal(existsSync(mcpMarker), false);
    for (const absent of [path.join(gitDir, 'modules'), path.join(gitDir, 'config.worktree'), path.join(codexHome, '.credentials.json')]) assert.equal(existsSync(absent), false, absent);
    assert.equal(g(wt, 'ls-files', '-u').stdout, '');
    assert.equal(g(wt, 'show', ':a.txt').stdout, 'side A\nside B\n');
    assert.equal(g(wt, 'rev-parse', '--verify', 'MERGE_HEAD').status, 0);
  });
}
