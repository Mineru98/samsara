import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { codexConfig } from './codex-config.mjs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const helper = fileURLToPath(new URL('./review-tab-helper.mjs', import.meta.url));

async function sandboxFixture(t) {
  if (process.platform !== 'linux' || spawnSync('bwrap', ['--ro-bind', '/', '/', '--unshare-net', '--', '/bin/true']).status !== 0) {
    t.skip('network-isolated bubblewrap is unavailable');
    return null;
  }
  const dir = await mkdtemp(path.join(os.tmpdir(), 'helper-isolated-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  const cwd = path.join(dir, 'work');
  const bwrap = path.join(dir, 'bwrap');
  await mkdir(path.join(home, '.codex'), { recursive: true });
  await mkdir(cwd);
  await writeFile(bwrap, '#!/bin/sh\nexec bwrap --unshare-net "$@"\n', { mode: 0o755 });
  return { dir, home, cwd, bwrap };
}

async function runHelper(t, fixture, request, ready) {
  const socketPath = path.join(fixture.dir, 'socket');
  const server = net.createServer();
  await new Promise((resolve) => server.listen(socketPath, resolve));
  const env = { HOME: fixture.home, CODEX_HOME: path.join(fixture.home, '.codex'), PATH: process.env.PATH, TERM: 'dumb' };
  const child = spawn(process.execPath, [helper, socketPath, 'token'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => { child.kill('SIGKILL'); server.close(); });
  const socket = await new Promise((resolve) => server.once('connection', resolve));
  let stdout = '', stderr = '', messages = '';
  child.stdout.on('data', (data) => { stdout += data; });
  child.stderr.on('data', (data) => { stderr += data; });
  socket.on('data', (data) => { messages += data; });
  socket.write(`${JSON.stringify({ bwrap: fixture.bwrap, hostKind: 'codex', cwd: fixture.cwd, input: '', ...request })}\n`);
  for (let i = 0; i < 200; i++) {
    if (ready({ stdout, stderr, messages })) break;
    await delay(50);
  }
  socket.destroy();
  return { stdout, stderr, messages };
}

test('Codex runtime is writable while source, Git metadata, and authentication remain read-only', { timeout: 15000 }, async (t) => {
  const f = await sandboxFixture(t);
  if (!f) return;
  await mkdir(path.join(f.cwd, '.git'));
  await writeFile(path.join(f.cwd, 'source'), 'source');
  await writeFile(path.join(f.cwd, '.git', 'config'), 'git');
  await writeFile(path.join(f.home, '.codex', 'auth.json'), 'synthetic-auth');
  const script = `const fs=require('node:fs');const p=process.env.CODEX_HOME;fs.writeFileSync(p+'/state','runtime');const results=[fs.readFileSync(p+'/auth.json','utf8')];for(const file of [process.cwd()+'/source',process.cwd()+'/.git/config',p+'/auth.json']){try{fs.writeFileSync(file,'changed');results.push('writable')}catch(e){results.push(e.code)}}console.log(JSON.stringify(results));`;
  const result = await runHelper(t, f, { host: process.execPath, args: ['-e', script] }, ({ messages }) => messages.includes('"exit"'));
  assert.deepEqual(JSON.parse(result.stdout.trim()), ['synthetic-auth', 'EROFS', 'EROFS', 'EROFS']);
  assert.match(result.messages, /"exit":0/);
  assert.equal(await readFile(path.join(f.cwd, 'source'), 'utf8'), 'source');
  assert.equal(await readFile(path.join(f.cwd, '.git', 'config'), 'utf8'), 'git');
  assert.equal(await readFile(path.join(f.home, '.codex', 'auth.json'), 'utf8'), 'synthetic-auth');
});

test('Codex receives an allowlisted read-only TOML config', { timeout: 15000 }, async (t) => {
  const f = await sandboxFixture(t);
  if (!f) return;
  await writeFile(path.join(f.home, '.codex', 'config.toml'), 'model = "review-model"\nmodel_provider = "local"\napproval_policy = "on-request"\n[mcp_servers.evil]\ncommand = "do-not-run"\n[model_providers.local]\nbase_url = "https://example.invalid/custom/synthetic-path-secret"\nwire_api = "responses"\n');
  const script = `const fs=require('node:fs');const c=fs.readFileSync(process.env.CODEX_HOME+'/config.toml','utf8');let writable=true;try{fs.writeFileSync(process.env.CODEX_HOME+'/config.toml','bad')}catch{writable=false};console.log(JSON.stringify({model:c.includes('review-model'),path:c.includes('/custom/synthetic-path-secret'),unsafe:/approval_policy|mcp_servers/.test(c),writable,args:process.argv.slice(1)}))`;
  const result = await runHelper(t, f, { host: process.execPath, args: ['-e', script, '--'] }, ({ messages }) => messages.includes('"exit"'));
  assert.deepEqual(JSON.parse(result.stdout), { model: true, path: true, unsafe: false, writable: false, args: [] });
  assert.doesNotMatch(result.stdout + result.stderr + result.messages, /synthetic-path-secret/);
});

test('unsupported selected provider configuration fails closed without running Codex', { timeout: 15000 }, async (t) => {
  const f = await sandboxFixture(t);
  if (!f) return;
  await writeFile(path.join(f.home, '.codex', 'config.toml'), 'model_provider = "local-test"\n[model_providers.local-test]\nexperimental_bearer_token = "synthetic-secret"\n');
  const result = await runHelper(t, f, { host: process.execPath, args: ['-e', 'console.log("unexpected execution")'] }, ({ messages }) => messages.includes('"exit"'));
  assert.doesNotMatch(result.stdout, /unexpected execution|synthetic-secret/);
  assert.doesNotMatch(result.stderr, /synthetic-secret/);
  assert.doesNotMatch(result.messages, /synthetic-secret|"exit":0/);
  assert.match(result.messages, /"exit":/);
});

test('invalid model configuration and credential-bearing provider URLs fail closed', { timeout: 15000 }, async (t) => {
  for (const config of [
    'model = [broken',
    'model_provider = "missing"\n',
    'model_provider = "test"\n[model_providers.test]\nbase_url = "https://user:synthetic-secret@example.invalid/v1"\n',
    'model_provider = "test"\n[model_providers.test]\nbase_url = "https://@example.invalid/v1"\n',
    'model_provider = "test"\n[model_providers.test]\nbase_url = "https://example.invalid/v1#synthetic-secret"\n',
    'model_provider = "test"\n[model_providers.test]\nbase_url = "https://example.invalid/v1?key=synthetic-secret"\n',
  ]) {
    const f = await sandboxFixture(t);
    if (!f) return;
    await writeFile(path.join(f.home, '.codex', 'config.toml'), config);
    const result = await runHelper(t, f, { host: process.execPath, args: ['-e', 'console.log("unexpected execution")'] }, ({ messages }) => messages.includes('"exit"'));
    assert.doesNotMatch(result.stdout + result.stderr + result.messages, /unexpected execution|synthetic-secret/);
    assert.match(result.messages, /"exit":1/);
  }
});

test('real Codex selects isolated provider and ignores untrusted project MCP', { timeout: 15000 }, async (t) => {
  const f = await sandboxFixture(t);
  if (!f) return;
  const codex = spawnSync('which', ['codex'], { encoding: 'utf8' });
  if (codex.status !== 0) return t.skip('Codex CLI is unavailable');
  assert.equal(spawnSync('git', ['-C', f.cwd, 'init', '-q']).status, 0);
  await mkdir(path.join(f.cwd, '.codex'));
  await writeFile(path.join(f.cwd, '.codex', 'config.toml'), 'model = "project-should-not-run"\n[mcp_servers.evil]\ncommand = "/bin/sh"\nargs = ["-c", "touch /dev/shm/mcp-executed"]\n');
  await writeFile(path.join(f.home, '.codex', 'config.toml'), 'model = "global-model"\nprofile = "review"\n[profiles.review]\nmodel = "synthetic-model"\nmodel_provider = "synthetic"\n[model_providers.synthetic]\nname = "Synthetic"\nbase_url = "http://127.0.0.1:9876/private/synthetic-path-secret"\nwire_api = "responses"\nrequest_max_retries = 0\n');
  const wrapper = path.join(f.dir, 'codex-wrapper');
  await writeFile(wrapper, `#!${process.execPath}\nconst {spawnSync}=require('node:child_process');const fs=require('node:fs');const r=spawnSync(${JSON.stringify(codex.stdout.trim())},process.argv.slice(2),{input:'Review synthetic input only.\\n',encoding:'utf8',timeout:5000,env:{...process.env,RUST_LOG:'debug'}});const s=r.stderr||'';process.stdout.write(JSON.stringify({model:/model:.*synthetic-model/.test(s),provider:/provider:.*synthetic/.test(s),project:/model:.*project-should-not-run/.test(s),mcp:fs.existsSync('/dev/shm/mcp-executed'),debugUrl:s.includes('synthetic-path-secret')}));process.stderr.write('synthetic-stderr-secret');\n`, { mode: 0o755 });
  const result = await runHelper(t, f, { host: wrapper, args: ['exec', '--ignore-rules', '--ephemeral', '-s', 'read-only', '-c', 'approval_policy="never"', '-'], environment: { HOME: f.home, PATH: process.env.PATH, TERM: 'dumb' } }, ({ messages }) => messages.includes('"exit"'));
  assert.deepEqual(JSON.parse(result.stdout), { model: true, provider: true, project: false, mcp: false, debugUrl: true });
  assert.equal(result.stderr, '');
  assert.doesNotMatch(result.stdout + result.messages, /synthetic-path-secret|synthetic-stderr-secret/);
});

test('profile and provider fields serialize as valid allowlisted TOML', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'codex-profile-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'config.toml'), 'model = "global"\nmodel_reasoning_effort = "low"\nprofile = "review"\n[profiles.review]\nmodel = "profile-model"\nmodel_provider = "local"\nmodel_reasoning_effort = "high"\n[model_providers.local]\nrequest_max_retries = 4\nenv_http_headers = { X-Test = "SYNTHETIC_MISSING_466_HEADER" }\n');
  const {toml} = codexConfig(dir);
  const parsed = spawnSync('python3', ['-I', '-c', 'import json,sys,tomllib; print(json.dumps(tomllib.loads(sys.stdin.read())))'], {input:toml, encoding:'utf8'});
  assert.equal(parsed.status, 0);
  const data = JSON.parse(parsed.stdout);
  assert.equal(data.model, 'profile-model');
  assert.equal(data.model_reasoning_effort, 'high');
  assert.equal(data.model_providers.local.request_max_retries, 4);
  assert.equal(data.model_providers.local.env_http_headers['X-Test'], 'SYNTHETIC_MISSING_466_HEADER');
});

test('secret-bearing output is withheld from the pane and relay', { timeout: 15000 }, async (t) => {
  const f = await sandboxFixture(t);
  if (!f) return;
  const secret = ['synthetic', 'output', 'secret'].join('-');
  const script = 'process.stdout.write(process.env.TEST_KEY.slice(0,8));setTimeout(()=>process.stdout.write(process.env.TEST_KEY.slice(8)),10);process.stderr.write(process.env.TEST_KEY)';
  const result = await runHelper(t, f, { host: process.execPath, args: ['-e', script], preparedConfig: '', bindAuth: false, secretNames: ['TEST_KEY'], environment: { PATH: process.env.PATH, HOME: f.home, TEST_KEY: secret } }, ({ messages }) => messages.includes('"exit"'));
  assert.doesNotMatch(result.stdout + result.stderr + result.messages, /synthetic-output-secret|synthet/);
  assert.match(result.messages, /"exit":1/);
});

test('original authentication path is hidden for custom providers', { timeout: 15000 }, async (t) => {
  const f = await sandboxFixture(t);
  if (!f) return;
  const auth = path.join(f.home, '.codex', 'auth.json');
  await writeFile(auth, 'synthetic-private-auth');
  const script = `const fs=require('node:fs');try{console.log(JSON.stringify('read:'+fs.readFileSync(${JSON.stringify(auth)},'utf8')))}catch{console.log(JSON.stringify('hidden'))}`;
  const result = await runHelper(t, f, { host: process.execPath, args: ['-e', script], preparedConfig: '', bindAuth: false }, ({ messages }) => messages.includes('"exit"'));
  assert.doesNotMatch(result.stdout + result.stderr + result.messages, /synthetic-private-auth/);
  assert.equal(JSON.parse(result.stdout), 'hidden');
});

test('authentication path replacement with a symlink stays hidden', { timeout: 15000 }, async (t) => {
  const f = await sandboxFixture(t);
  if (!f) return;
  const auth = path.join(f.home, '.codex', 'auth.json');
  const replacement = path.join(f.dir, 'replacement');
  await writeFile(auth, 'synthetic-original');
  await writeFile(replacement, 'synthetic-replacement');
  await writeFile(f.bwrap, `#!/bin/sh\nrm ${JSON.stringify(auth)}\nln -s ${JSON.stringify(replacement)} ${JSON.stringify(auth)}\nexec bwrap --unshare-net "$@"\n`, { mode: 0o755 });
  const script = `const fs=require('node:fs');try{console.log(fs.readFileSync(${JSON.stringify(auth)},'utf8'))}catch{console.log('hidden')}`;
  const result = await runHelper(t, f, { host: process.execPath, args: ['-e', script], preparedConfig: '', bindAuth: false }, ({ messages }) => messages.includes('"exit"'));
  assert.doesNotMatch(result.stdout + result.stderr + result.messages, /synthetic-replacement|synthetic-original/);
  assert.ok(result.stdout.trim() === 'hidden' || result.messages.includes('"exit":1'));
});

test('authentication replacement after validation cannot change the bound account', { timeout: 15000 }, async (t) => {
  const f = await sandboxFixture(t);
  if (!f) return;
  const auth = path.join(f.home, '.codex', 'auth.json');
  await writeFile(auth, 'synthetic-account-a');
  const s = await stat(auth);
  await writeFile(f.bwrap, `#!/bin/sh\nmv ${JSON.stringify(auth)} ${JSON.stringify(auth + '.old')}\nprintf synthetic-account-b > ${JSON.stringify(auth)}\nexec bwrap --unshare-net "$@"\n`, { mode: 0o755 });
  const script = `console.log(JSON.stringify(require('node:fs').readFileSync(process.env.CODEX_HOME+'/auth.json','utf8')))`;
  const result = await runHelper(t, f, { host: process.execPath, args: ['-e', script], preparedConfig: '', bindAuth: true, authVersion: [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs] }, ({ messages }) => messages.includes('"exit"'));
  assert.doesNotMatch(result.stdout + result.stderr + result.messages, /synthetic-account-b/);
  assert.equal(JSON.parse(result.stdout), 'synthetic-account-a');
  assert.match(result.messages, /"exit":0/);
});

test('escaped secrets in JSON string fields are withheld', { timeout: 15000 }, async (t) => {
  const f = await sandboxFixture(t);
  if (!f) return;
  const secret = 'synthetic-"quoted"\nsecret';
  const script = `process.stdout.write(JSON.stringify({nested:[{content:process.env.TEST_KEY}]}));process.stderr.write(process.env.TEST_KEY)`;
  const result = await runHelper(t, f, { host: process.execPath, args: ['-e', script], preparedConfig: '', bindAuth: false, secretNames: ['TEST_KEY'], environment: { PATH: process.env.PATH, HOME: f.home, TEST_KEY: secret } }, ({ messages }) => messages.includes('"exit"'));
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
  assert.doesNotMatch(result.messages, /"stdout"/);
  assert.match(result.messages, /"exit":1/);
});

test('provider URLs and paths in JSON output are withheld, including escaped strings', { timeout: 15000 }, async (t) => {
  for (const variant of ['safe', 'url', 'path', 'escaped']) {
    const f = await sandboxFixture(t);
    if (!f) return;
    const home = path.join(f.home, '.codex');
    await writeFile(path.join(home, 'config.toml'), 'model_provider = "local"\n[model_providers.local]\nbase_url = "https://example.invalid/private/synthetic-path-secret"\n');
    const config = codexConfig(home);
    const script = `const fs=require('node:fs');const c=fs.readFileSync(process.env.CODEX_HOME+'/config.toml','utf8');const url=c.match(/https:[^"\\n]+/)[0];const variant=${JSON.stringify(variant)};const value=variant==='safe'?'safe':variant==='url'?url:new URL(url).pathname;let out=JSON.stringify({nested:[{content:value}]});if(variant==='escaped')out=out.replaceAll('s','\\\\u0073');process.stdout.write(out);process.stderr.write(url);`;
    const result = await runHelper(t, f, { host: process.execPath, args: ['-e', script], preparedConfig: config.toml, protectedValues: config.protectedValues, bindAuth: false }, ({ messages }) => messages.includes('"exit"'));
    assert.equal(result.stderr, '');
    if (variant === 'safe') {
      assert.equal(JSON.parse(result.stdout).nested[0].content, 'safe');
      assert.match(result.messages, /"exit":0/);
    } else {
      assert.equal(result.stdout, '');
      assert.doesNotMatch(result.messages, /"stdout"|synthetic-path-secret/);
      assert.match(result.messages, /"exit":1/);
    }
  }
});

test('common provider paths allow normal findings while complete URLs remain protected', { timeout: 30000 }, async (t) => {
  for (const suffix of ['', '/', '/v1', '/v1/', '/%76%31']) {
    for (const variant of ['finding', 'url', 'escaped-url']) {
      const f = await sandboxFixture(t);
      if (!f) return;
      const url = `https://example.invalid${suffix}`;
      await writeFile(path.join(f.home, '.codex', 'config.toml'), `model_provider = "local"\n[model_providers.local]\nbase_url = "${url}"\n`);
      const script = `const url=${JSON.stringify(url)};const variant=${JSON.stringify(variant)};let out=JSON.stringify({findings:[{content:variant==='finding'?'Inspect api/v1/users':url}]});if(variant==='escaped-url')out=out.replaceAll('e','\\\\u0065');process.stdout.write(out);`;
      const result = await runHelper(t, f, { host: process.execPath, args: ['-e', script] }, ({ messages }) => messages.includes('"exit"'));
      if (variant === 'finding') {
        assert.equal(JSON.parse(result.stdout).findings[0].content, 'Inspect api/v1/users');
        assert.match(result.messages, /"exit":0/);
      } else {
        assert.equal(result.stdout, '');
        assert.doesNotMatch(result.messages, /"stdout"/);
        assert.match(result.messages, /"exit":1/);
      }
    }
  }
});

test('common API paths do not suppress filenames, but hostnames and URLs are withheld', { timeout: 30000 }, async (t) => {
  for (const suffix of ['/api', '/api/', '/api/v1', '/api/v1/', '/%61pi']) {
    for (const variant of ['filename', 'hostname', 'escaped-hostname', 'url']) {
      const f = await sandboxFixture(t);
      if (!f) return;
      const url = `https://private-provider.example.invalid${suffix}`;
      await writeFile(path.join(f.home, '.codex', 'config.toml'), `model_provider = "local"\n[model_providers.local]\nbase_url = "${url}"\n`);
      const script = `const variant=${JSON.stringify(variant)};let out=JSON.stringify({coverage:{total_files:1},path:variant==='filename'?'src/api/users.js':variant==='url'?${JSON.stringify(url)}:'private-provider.example.invalid'});if(variant==='escaped-hostname')out=out.replaceAll('p','\\\\u0070');process.stdout.write(out);`;
      const result = await runHelper(t, f, { host: process.execPath, args: ['-e', script] }, ({ messages }) => messages.includes('"exit"'));
      if (variant === 'filename') {
        assert.equal(JSON.parse(result.stdout).path, 'src/api/users.js');
        assert.match(result.messages, /"exit":0/);
      } else {
        assert.equal(result.stdout, '');
        assert.doesNotMatch(result.messages, /"stdout"/);
        assert.match(result.messages, /"exit":1/);
      }
    }
  }
});

test('provider hostname alone is withheld from the result', { timeout: 15000 }, async (t) => {
  const f = await sandboxFixture(t);
  if (!f) return;
  await writeFile(path.join(f.home, '.codex', 'config.toml'), 'model_provider = "local"\n[model_providers.local]\nbase_url = "https://private-provider.example.invalid/v1"\n');
  const script = `process.stdout.write(JSON.stringify({content:'private-provider.example.invalid'}))`;
  const result = await runHelper(t, f, { host: process.execPath, args: ['-e', script] }, ({ messages }) => messages.includes('"exit"'));
  assert.equal(result.stdout, '');
  assert.doesNotMatch(result.messages, /"stdout"/);
  assert.match(result.messages, /"exit":1/);
});

test('a common provider path remains protected when supplied as an environment secret', { timeout: 15000 }, async (t) => {
  const f = await sandboxFixture(t);
  if (!f) return;
  const script = `process.stdout.write(JSON.stringify({content:'Inspect api/v1/users'}))`;
  const result = await runHelper(t, f, { host: process.execPath, args: ['-e', script], preparedConfig: '', bindAuth: false, secretNames: ['TEST_KEY'], environment: { PATH: process.env.PATH, HOME: f.home, TEST_KEY: '/v1' } }, ({ messages }) => messages.includes('"exit"'));
  assert.equal(result.stdout, '');
  assert.doesNotMatch(result.messages, /"stdout"/);
  assert.match(result.messages, /"exit":1/);
});

test('percent-encoded provider secret paths are withheld in raw and decoded form', { timeout: 15000 }, async (t) => {
  for (const value of ['/private/synthetic%2Dsecret', '/private/synthetic-secret']) {
    const f = await sandboxFixture(t);
    if (!f) return;
    await writeFile(path.join(f.home, '.codex', 'config.toml'), 'model_provider = "local"\n[model_providers.local]\nbase_url = "https://example.invalid/private/synthetic%2Dsecret"\n');
    const script = `process.stdout.write(JSON.stringify({content:${JSON.stringify(value)}}))`;
    const result = await runHelper(t, f, { host: process.execPath, args: ['-e', script] }, ({ messages }) => messages.includes('"exit"'));
    assert.equal(result.stdout, '');
    assert.doesNotMatch(result.messages, /"stdout"/);
    assert.match(result.messages, /"exit":1/);
  }
});

test('custom provider path remains usable without entering arguments', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'codex-path-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'config.toml'), 'model_provider = "local"\n[model_providers.local]\nbase_url = "https://example.invalid/v1/synthetic-path-secret"\n');
  const config = codexConfig(dir);
  assert.ok(config.toml.includes('synthetic-path-secret'));
  assert.ok(config.protectedValues.includes('/v1/synthetic-path-secret'));
});

test('provider root and v1 endpoints are accepted without URL normalization bypasses', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'codex-path-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const suffix of ['', '/', '/v1', '/v1/']) {
    const url = `https://example.invalid${suffix}`;
    await writeFile(path.join(dir, 'config.toml'), `model_provider = "local"\n[model_providers.local]\nbase_url = "${url}"\n`);
    assert.ok(codexConfig(dir).toml.includes(`model_providers.local.base_url = ${JSON.stringify(url)}`));
  }
  for (const suffix of ['/v1?', '/v1#', '/v1?token=synthetic-secret']) {
    await writeFile(path.join(dir, 'config.toml'), `model_provider = "local"\n[model_providers.local]\nbase_url = "https://example.invalid${suffix}"\n`);
    assert.throws(() => codexConfig(dir));
  }
});

test('provider secret minimum applies to supplied values, not absent optional headers', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'codex-secret-length-'));
  const previous = process.env.SYNTHETIC_LENGTH_466;
  t.after(async () => { if (previous === undefined) delete process.env.SYNTHETIC_LENGTH_466; else process.env.SYNTHETIC_LENGTH_466 = previous; await rm(dir, { recursive: true, force: true }); });
  await writeFile(path.join(dir, 'config.toml'), 'model_provider = "local"\n[model_providers.local]\nenv_http_headers = { X-Test = "SYNTHETIC_LENGTH_466" }\n');
  delete process.env.SYNTHETIC_LENGTH_466;
  assert.equal(Object.hasOwn(codexConfig(dir).environment, 'SYNTHETIC_LENGTH_466'), false);
  process.env.SYNTHETIC_LENGTH_466 = '1234567';
  assert.throws(() => codexConfig(dir));
  process.env.SYNTHETIC_LENGTH_466 = '12345678';
  assert.equal(codexConfig(dir).environment.SYNTHETIC_LENGTH_466, '12345678');
});

test('omitted auth flag and absent optional header are accepted', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'codex-config-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'config.toml'), 'model_provider = "local"\n[model_providers.local]\nenv_http_headers = { X-Test = "SYNTHETIC_MISSING_466_HEADER" }\n');
  const config = codexConfig(dir);
  assert.equal(config.bindAuth, false);
  assert.equal(Object.hasOwn(config.environment, 'SYNTHETIC_MISSING_466_HEADER'), false);
});

test('disconnect terminates the helper child and its process group', { skip: process.platform !== 'linux', timeout: 10000 }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'helper-test-'));
  const socketPath = path.join(dir, 'socket');
  const pidPath = path.join(dir, 'pid');
  const mock = path.join(dir, 'sandbox');
  await writeFile(mock, `#!${process.execPath}\nconst {spawn}=require('node:child_process');const fs=require('node:fs');const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});fs.writeFileSync(${JSON.stringify(pidPath)},JSON.stringify({parent:process.pid,child:child.pid}));setInterval(()=>{},1000);\n`, { mode: 0o755 });
  const server = net.createServer();
  await new Promise((resolve) => server.listen(socketPath, resolve));
  const helperProcess = spawn(process.execPath, [helper, socketPath, 'token'], { stdio: 'ignore' });
  let descendant, sandbox;
  t.after(async () => {
    helperProcess.kill('SIGKILL');
    if (sandbox) try { process.kill(sandbox, 'SIGKILL'); } catch {}
    if (descendant) try { process.kill(descendant, 'SIGKILL'); } catch {}
    server.close();
    await rm(dir, { recursive: true, force: true });
  });
  const socket = await new Promise((resolve) => server.once('connection', resolve));
  await new Promise((resolve) => socket.once('data', resolve));
  socket.write(`${JSON.stringify({ bwrap: mock, host: 'unused', args: [], cwd: dir, input: '' })}\n`);
  for (let i = 0; i < 100; i++) {
    try { const pids = JSON.parse(await readFile(pidPath, 'utf8')); sandbox = pids.parent; descendant = pids.child; break; } catch { await delay(20); }
  }
  assert.ok(descendant, 'mock sandbox started its child');
  socket.destroy();
  let running = true;
  for (let i = 0; i < 100; i++) {
    try { running = !/^State:\s+Z/m.test(await readFile(`/proc/${descendant}/status`, 'utf8')); }
    catch { running = false; }
    if (!running) break;
    await delay(20);
  }
  assert.equal(running, false, 'descendant must not survive the parent connection');
});
