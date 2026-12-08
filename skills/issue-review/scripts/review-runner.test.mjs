import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile as execFileCallback } from 'node:child_process';
import { access, chmod, mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createReviewRunner, finishFallback as finish } from './review-runner.mjs';

const finishFallback = (request, token) => finish(request, token, { agentExited: true });
const execFile = promisify(execFileCallback);
const moduleUrl = new URL('./review-runner.mjs', import.meta.url).href;

async function fixture(t, options = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'review-runner-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = path.join(root, 'source');
  await mkdir(workspace);
  await execFile('git', ['init', '-q', workspace]);
  await execFile('git', ['-C', workspace, 'config', 'user.name', 'Test']);
  await execFile('git', ['-C', workspace, 'config', 'user.email', 'test@example.invalid']);
  await writeFile(path.join(workspace, 'source.js'), 'original');
  await execFile('git', ['-C', workspace, 'add', 'source.js']);
  await execFile('git', ['-C', workspace, 'commit', '-qm', 'initial']);
  const targetSha = (await execFile('git', ['-C', workspace, 'rev-parse', 'HEAD'])).stdout.trim();
  const log = path.join(root, 'calls');
  const binary = path.join(root, 'herdr');
  const config = {
    status: { server: { running: true, compatible: true, endpoint_compatible: true } },
    workspaces: [{ workspace_id: 'w1' }],
    tab: { result: { tab: { tab_id: 'w1:t2' }, root_pane: { pane_id: 'w1:p2' } } },
    ...options,
  };
  await writeFile(binary, `#!${process.execPath}\nconst fs = require('node:fs');\nconst c = ${JSON.stringify(config)};\nconst args = process.argv.slice(2);\nfs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args)+'\\n');\nconst k = args.slice(0, 2).join(' ');\nif (c.delay === k) setTimeout(output, 1000); else output();\nfunction output() {\n  if (c.fail === k) process.exit(1);\n  if (c.invalid === k) { process.stdout.write('not json'); return; }\n  if (k === 'tab create' && c.replaceOnTab) { fs.writeFileSync(process.env.CODEX_HOME + '/auth.json', 'synthetic-account-b'); fs.writeFileSync(process.env.CODEX_HOME + '/config.toml', 'model = "new"\\n'); }\n  if (k === 'pane run' && c.execute) { const child = require('node:child_process').spawn('/bin/sh', ['-c', args[3]], { detached:true, stdio:'ignore', env:{...process.env,...c.paneEnv} }); child.unref(); return; }\n  const x = k === 'status --json' ? c.status : k === 'workspace list' ? {result:{workspaces:c.workspaces}} : k === 'tab create' ? c.tab : {result:{ok:true}};\n  process.stdout.write(JSON.stringify(x));\n}\n`, { mode: 0o755 });
  const request = { issue: 7, runId: 'run-1', targetSha, input: { targetSha, preview: { to: targetSha, reviewable_count: 1, reviewable_files: [{ path: 'source.js' }] }, files: ['source.js'] },
    resultPath: path.join(root, 'result.json'), workspacePath: workspace, workspaceId: 'w1', host: 'claude' };
  const calls = async () => { try { return (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse); } catch (error) { if (error.code === 'ENOENT') return []; throw error; } };
  return { root, binary, request, calls };
}

const starter = async ({ invoke }) => {
  await invoke(['agent', 'start', 'review-run-1']);
  return { state: 'started' };
};

test('both host requests use one isolated tab without changing focus when a secure starter is supplied', async (t) => {
  for (const host of ['claude', 'codex']) {
    const f = await fixture(t);
    const request = { ...f.request, host };
    let seen;
    const run = createReviewRunner({ herdr: f.binary, secureStarter: async (args) => { seen = args; return starter(args); } });
    assert.deepEqual(await run(request), { state: 'started', tabId: 'w1:t2', paneId: 'w1:p2' });
    assert.deepEqual(seen.request, request);
    assert.deepEqual(await f.calls(), [ ['status', '--json'], ['workspace', 'list'],
      ['tab', 'create', '--workspace', 'w1', '--cwd', request.workspacePath, '--label', 'review-run-1', '--no-focus'],
      ['agent', 'start', 'review-run-1'] ]);
  }
});

test('unparseable Codex configuration falls back before creating a tab', async (t) => {
  const f = await fixture(t);
  const old = process.env.CODEX_HOME;
  t.after(() => { if (old === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = old; });
  process.env.CODEX_HOME = path.join(f.root, 'codex');
  await mkdir(process.env.CODEX_HOME);
  const configs = [
    'model = [broken',
    'model_provider = "local"\n[model_providers.local]\nexperimental_bearer_token = "synthetic-secret"\n',
    'profile = "missing"\n',
    'profile = "review"\n[profiles.review]\nmodel_unknown_option = true\n',
    'model_provider = "local"\n[model_providers.local]\nenv_http_headers = { X-Test = "not a variable" }\n',
    'model_provider = "local"\n[model_providers.local]\nwire_api = "unsupported"\n',
  ];
  for (const [index, config] of configs.entries()) {
    await writeFile(path.join(process.env.CODEX_HOME, 'config.toml'), config);
    const run = createReviewRunner({ herdr: f.binary, bwrap: '/bin/true', hostBinaries: { codex: process.execPath }, reviewTimeoutMs: 100 });
    const request = { ...f.request, host: 'codex', runId: `run-${index}`, resultPath: path.join(f.root, `result-${index}`) };
    const result = await run(request);
    assert.equal(result.state, 'fallback');
    assert.equal(result.reason, 'codex_config_unsupported');
    assert.equal((await f.calls()).some((x) => x[0] === 'tab'), false);
    assert.equal((await finishFallback(request, result.token)).state, 'failed');
  }
});

test('custom path is used without entering arguments or results', async (t) => {
  const f = await fixture(t, { execute: true });
  const previous = process.env.CODEX_HOME;
  t.after(() => { if (previous === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = previous; });
  process.env.CODEX_HOME = path.join(f.root, 'codex-home');
  await mkdir(process.env.CODEX_HOME);
  await writeFile(path.join(process.env.CODEX_HOME, 'config.toml'), 'model_provider = "local"\n[model_providers.local]\nbase_url = "https://example.invalid/v1/synthetic-path-secret"\n');
  const mock = path.join(f.root, 'codex-mock');
  await writeFile(mock, `#!${process.execPath}\nconst fs=require('node:fs');const c=fs.readFileSync(process.env.CODEX_HOME+'/config.toml','utf8');process.stdin.resume();process.stdin.on('end',()=>process.stdout.write(JSON.stringify({coverage:{total_files:1,reviewed_files:1,reviewed_paths:['source.js'],skipped_files:[]},findings:[{path:'source.js',severity:'low',start_line:1,end_line:1,category:'bug',content:JSON.stringify({selected:c.includes('/v1/synthetic-path-secret'),args:process.argv.slice(2)})}]})));process.stderr.write(c);\n`, {mode:0o755});
  const request = { ...f.request, host:'codex' };
  const outcome = await createReviewRunner({herdr:f.binary,hostBinaries:{codex:mock},reviewTimeoutMs:5000})(request);
  assert.equal(outcome.state, 'completed');
  const result = await readFile(request.resultPath,'utf8');
  const observed = JSON.parse(JSON.parse(result).findings[0].content);
  assert.equal(observed.selected, true);
  assert.doesNotMatch(JSON.stringify(observed.args) + result + JSON.stringify(await f.calls()), /synthetic-path-secret/);
});

test('a normal v1 file path in a finding is saved for a v1 provider endpoint', async (t) => {
  const f = await fixture(t, { execute: true });
  const previous = process.env.CODEX_HOME;
  t.after(() => { if (previous === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = previous; });
  process.env.CODEX_HOME = path.join(f.root, 'codex-home');
  await mkdir(process.env.CODEX_HOME);
  await writeFile(path.join(process.env.CODEX_HOME, 'config.toml'), 'model_provider = "local"\n[model_providers.local]\nbase_url = "https://example.invalid/v1"\n');
  const mock = path.join(f.root, 'codex-mock');
  await writeFile(mock, `#!${process.execPath}\nprocess.stdout.write(JSON.stringify({coverage:{total_files:1,reviewed_files:1,reviewed_paths:['source.js'],skipped_files:[]},findings:[{path:'source.js',severity:'low',start_line:1,end_line:1,category:'bug',content:'Inspect api/v1/users'}]}));\n`, { mode: 0o755 });
  const request = { ...f.request, host: 'codex' };
  const outcome = await createReviewRunner({ herdr: f.binary, hostBinaries: { codex: mock }, reviewTimeoutMs: 5000 })(request);
  assert.equal(outcome.state, 'completed');
  assert.equal(JSON.parse(await readFile(request.resultPath, 'utf8')).findings[0].content, 'Inspect api/v1/users');
});

test('provider path in a finding fails without saving a result', async (t) => {
  const f = await fixture(t, { execute: true });
  const previous = process.env.CODEX_HOME;
  t.after(() => { if (previous === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = previous; });
  process.env.CODEX_HOME = path.join(f.root, 'codex-home');
  await mkdir(process.env.CODEX_HOME);
  await writeFile(path.join(process.env.CODEX_HOME, 'config.toml'), 'model_provider = "local"\n[model_providers.local]\nbase_url = "https://example.invalid/private/synthetic-path-secret"\n');
  const mock = path.join(f.root, 'codex-mock');
  await writeFile(mock, `#!${process.execPath}\nconst c=require('node:fs').readFileSync(process.env.CODEX_HOME+'/config.toml','utf8');const url=c.match(/https:[^"\\n]+/)[0];process.stdout.write(JSON.stringify({coverage:{total_files:1,reviewed_files:1,reviewed_paths:['source.js'],skipped_files:[]},findings:[{path:'source.js',severity:'low',start_line:1,end_line:1,category:'bug',content:new URL(url).pathname}]}));process.stderr.write(url);\n`, { mode: 0o755 });
  const request = { ...f.request, host: 'codex' };
  const outcome = await createReviewRunner({ herdr: f.binary, hostBinaries: { codex: mock }, reviewTimeoutMs: 5000 })(request);
  assert.equal(outcome.state, 'failed');
  await assert.rejects(access(request.resultPath), { code: 'ENOENT' });
  assert.doesNotMatch(JSON.stringify(outcome) + JSON.stringify(await f.calls()), /synthetic-path-secret/);
});

test('provider credentials come from the parent rather than the pane', async (t) => {
  const f = await fixture(t, { execute: true, replaceOnTab: true, paneEnv: { SYNTHETIC_KEY: 'synthetic-stale-key', SYNTHETIC_HEADER: 'synthetic-stale-header' } });
  const previous = { home: process.env.CODEX_HOME, key: process.env.SYNTHETIC_KEY, header: process.env.SYNTHETIC_HEADER };
  t.after(() => { for (const [key, value] of Object.entries({ CODEX_HOME: previous.home, SYNTHETIC_KEY: previous.key, SYNTHETIC_HEADER: previous.header })) value === undefined ? delete process.env[key] : process.env[key] = value; });
  process.env.CODEX_HOME = path.join(f.root, 'codex');
  process.env.SYNTHETIC_KEY = 'synthetic-parent-key';
  process.env.SYNTHETIC_HEADER = 'synthetic-parent-header';
  await mkdir(process.env.CODEX_HOME);
  await writeFile(path.join(process.env.CODEX_HOME, 'auth.json'), 'synthetic-unrelated-auth');
  await writeFile(path.join(process.env.CODEX_HOME, 'config.toml'), 'model = "custom-model"\nmodel_provider = "local"\n[model_providers.local]\nbase_url = "http://127.0.0.1:9876/v1"\nenv_key = "SYNTHETIC_KEY"\nenv_http_headers = { X-Test = "SYNTHETIC_HEADER" }\nrequires_openai_auth = false\n');
  const mock = path.join(f.root, 'codex-mock');
  await writeFile(mock, `#!${process.execPath}\nconst fs=require('node:fs');process.stdin.resume();process.stdin.on('end',()=>process.stdout.write(JSON.stringify({coverage:{total_files:1,reviewed_files:1,reviewed_paths:['source.js'],skipped_files:[]},findings:[{path:'source.js',severity:'low',start_line:1,end_line:1,category:'bug',content:JSON.stringify({key:process.env.SYNTHETIC_KEY==='synthetic-parent-key',header:process.env.SYNTHETIC_HEADER==='synthetic-parent-header',auth:fs.existsSync(process.env.CODEX_HOME+'/auth.json'),args:process.argv.slice(2)})}]})));\n`, { mode: 0o755 });
  const request = { ...f.request, host: 'codex' };
  const outcome = await createReviewRunner({ herdr: f.binary, hostBinaries: { codex: mock }, reviewTimeoutMs: 5000 })(request);
  assert.equal(outcome.state, 'completed');
  const result = await readFile(request.resultPath, 'utf8');
  const observed = JSON.parse(JSON.parse(result).findings[0].content);
  assert.equal(observed.key, true);
  assert.equal(observed.header, true);
  assert.equal(observed.auth, false);
  assert.equal(await readFile(path.join(process.env.CODEX_HOME, 'auth.json'), 'utf8'), 'synthetic-account-b');
  assert.equal(await readFile(path.join(process.env.CODEX_HOME, 'config.toml'), 'utf8'), 'model = "new"\n');
  assert.doesNotMatch(JSON.stringify(observed.args), /custom-model|127\.0\.0\.1/);
  assert.doesNotMatch(JSON.stringify(await f.calls()) + result, /synthetic-(parent|stale|unrelated)/);
});

test('provider secrets in mock CLI output are not recorded or logged', async (t) => {
  const f = await fixture(t, { execute: true });
  const previous = { home: process.env.CODEX_HOME, key: process.env.SYNTHETIC_KEY };
  t.after(() => { for (const [key, value] of Object.entries({ CODEX_HOME: previous.home, SYNTHETIC_KEY: previous.key })) value === undefined ? delete process.env[key] : process.env[key] = value; });
  process.env.CODEX_HOME = path.join(f.root, 'codex-home');
  process.env.SYNTHETIC_KEY = 'synthetic-parent-secret';
  await mkdir(process.env.CODEX_HOME);
  await writeFile(path.join(process.env.CODEX_HOME, 'config.toml'), 'model_provider = "local"\n[model_providers.local]\nrequires_openai_auth = false\nenv_key = "SYNTHETIC_KEY"\n');
  const mock = path.join(f.root, 'mock');
  await writeFile(mock, `#!${process.execPath}\nprocess.stdout.write(process.env.SYNTHETIC_KEY.slice(0,8));setTimeout(()=>process.stdout.write(process.env.SYNTHETIC_KEY.slice(8)),10);process.stderr.write(process.env.SYNTHETIC_KEY);\n`, { mode: 0o755 });
  const request = { ...f.request, host: 'codex' };
  const outcome = await createReviewRunner({ herdr: f.binary, hostBinaries: { codex: mock }, reviewTimeoutMs: 5000 })(request);
  assert.equal(outcome.state, 'failed');
  await assert.rejects(access(request.resultPath), { code: 'ENOENT' });
  assert.doesNotMatch(JSON.stringify(await f.calls()), /synthetic-parent-secret/);
});

test('JSON-escaped provider secrets never reach the result or launcher log', async (t) => {
  const f = await fixture(t, { execute: true });
  const previous = { home: process.env.CODEX_HOME, key: process.env.SYNTHETIC_KEY };
  t.after(() => { for (const [key, value] of Object.entries({ CODEX_HOME: previous.home, SYNTHETIC_KEY: previous.key })) value === undefined ? delete process.env[key] : process.env[key] = value; });
  process.env.CODEX_HOME = path.join(f.root, 'codex-home');
  process.env.SYNTHETIC_KEY = 'synthetic-"escaped"\nsecret';
  await mkdir(process.env.CODEX_HOME);
  await writeFile(path.join(process.env.CODEX_HOME, 'config.toml'), 'model_provider = "local"\n[model_providers.local]\nenv_key = "SYNTHETIC_KEY"\n');
  const mock = path.join(f.root, 'mock');
  await writeFile(mock, `#!${process.execPath}\nprocess.stdout.write(JSON.stringify({coverage:{total_files:1,reviewed_files:1,reviewed_paths:['source.js'],skipped_files:[]},findings:[{path:'source.js',severity:'low',start_line:1,end_line:1,category:'bug',content:process.env.SYNTHETIC_KEY}]}));process.stderr.write(process.env.SYNTHETIC_KEY);\n`, { mode: 0o755 });
  const request = { ...f.request, host: 'codex' };
  const outcome = await createReviewRunner({ herdr: f.binary, hostBinaries: { codex: mock }, reviewTimeoutMs: 5000 })(request);
  assert.equal(outcome.state, 'failed');
  await assert.rejects(access(request.resultPath), { code: 'ENOENT' });
  assert.doesNotMatch(JSON.stringify(await f.calls()), /synthetic-/);
});

test('custom endpoint with replaceable authentication falls back before tab creation', async (t) => {
  const f = await fixture(t, { execute: true, replaceOnTab: true });
  const previous = process.env.CODEX_HOME;
  t.after(() => { if (previous === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = previous; });
  process.env.CODEX_HOME = path.join(f.root, 'codex');
  await mkdir(process.env.CODEX_HOME);
  await writeFile(path.join(process.env.CODEX_HOME, 'auth.json'), 'synthetic-account-a');
  await writeFile(path.join(process.env.CODEX_HOME, 'config.toml'), 'model_provider = "custom"\n[model_providers.custom]\nbase_url = "https://example.invalid/v1"\nrequires_openai_auth = true\n');
  const outcome = await createReviewRunner({ herdr: f.binary, bwrap: '/bin/true', hostBinaries: { codex: process.execPath }, reviewTimeoutMs: 100 })({ ...f.request, host: 'codex' });
  assert.equal(outcome.state, 'fallback');
  assert.doesNotMatch(JSON.stringify(await f.calls()), /tab|synthetic-account-a/);
  assert.equal(await readFile(path.join(process.env.CODEX_HOME, 'auth.json'), 'utf8'), 'synthetic-account-a');
});

test('a missing Codex home falls back before tab creation', async (t) => {
  const f = await fixture(t);
  const previous = process.env.CODEX_HOME;
  t.after(() => { if (previous === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = previous; });
  process.env.CODEX_HOME = path.join(f.root, 'missing-home');
  const result = await createReviewRunner({ herdr: f.binary, bwrap: '/bin/true', hostBinaries: { codex: process.execPath } })({ ...f.request, host: 'codex' });
  assert.equal(result.state, 'fallback');
  assert.equal((await f.calls()).some((call) => call[0] === 'tab'), false);
});

test('short provider secrets fall back before tab creation', async (t) => {
  const f = await fixture(t);
  const previous = { home: process.env.CODEX_HOME, header: process.env.SYNTHETIC_SHORT_466 };
  t.after(() => { for (const [key, value] of Object.entries({ CODEX_HOME: previous.home, SYNTHETIC_SHORT_466: previous.header })) value === undefined ? delete process.env[key] : process.env[key] = value; });
  process.env.CODEX_HOME = path.join(f.root, 'codex');
  await mkdir(process.env.CODEX_HOME);
  for (const [index, entry] of ['env_http_headers = { X-Test = "SYNTHETIC_SHORT_466" }', 'env_key = "SYNTHETIC_SHORT_466"', 'base_url = "http://intra/api"'].entries()) {
    process.env.SYNTHETIC_SHORT_466 = '1';
    await writeFile(path.join(process.env.CODEX_HOME, 'config.toml'), `model_provider = "local"\n[model_providers.local]\n${entry}\n`);
    const request = { ...f.request, host: 'codex', runId: `short-${index}`, resultPath: path.join(f.root, `short-result-${index}`) };
    const result = await createReviewRunner({ herdr: f.binary, bwrap: '/bin/true', hostBinaries: { codex: process.execPath }, reviewTimeoutMs: 100 })(request);
    assert.equal(result.state, 'fallback');
    assert.equal(result.reason, 'codex_config_unsupported');
    assert.equal((await f.calls()).some((call) => call[0] === 'tab'), false);
    assert.equal((await finishFallback(request, result.token)).state, 'failed');
  }
});

test('a missing provider environment value falls back before tab creation', async (t) => {
  const f = await fixture(t);
  const previous = process.env.CODEX_HOME;
  t.after(() => { if (previous === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = previous; });
  process.env.CODEX_HOME = path.join(f.root, 'codex');
  await mkdir(process.env.CODEX_HOME);
  await writeFile(path.join(process.env.CODEX_HOME, 'config.toml'), 'model_provider = "local"\n[model_providers.local]\nrequires_openai_auth = false\nenv_key = "SYNTHETIC_MISSING_466"\n');
  const result = await createReviewRunner({ herdr: f.binary, bwrap: '/bin/true', hostBinaries: { codex: process.execPath } })({ ...f.request, host: 'codex' });
  assert.equal(result.state, 'fallback');
  assert.equal((await f.calls()).some((call) => call[0] === 'tab'), false);
});

test('replacement of default authentication after preflight is rejected', async (t) => {
  const f = await fixture(t, { execute: true, replaceOnTab: true });
  const previous = process.env.CODEX_HOME;
  t.after(() => { if (previous === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = previous; });
  process.env.CODEX_HOME = path.join(f.root, 'codex');
  await mkdir(process.env.CODEX_HOME);
  await writeFile(path.join(process.env.CODEX_HOME, 'auth.json'), 'synthetic-account-a');
  await writeFile(path.join(process.env.CODEX_HOME, 'config.toml'), 'model = "old"\n');
  const marker = path.join(f.root, 'started');
  const mock = path.join(f.root, 'codex-mock');
  await writeFile(mock, `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(marker)},'started');\n`, { mode: 0o755 });
  const result = await createReviewRunner({ herdr: f.binary, hostBinaries: { codex: mock }, reviewTimeoutMs: 5000 })({ ...f.request, host: 'codex' });
  assert.equal(result.state, 'failed');
  await assert.rejects(access(marker), { code: 'ENOENT' });
  assert.doesNotMatch(JSON.stringify(await f.calls()), /synthetic-account/);
});

test('missing Python or tomllib falls back before creating a tab', async (t) => {
  for (const mode of ['missing', 'no-tomllib']) {
    const f = await fixture(t);
    const home = path.join(f.root, 'codex');
    const bin = path.join(f.root, 'bin');
    await mkdir(home);
    await mkdir(bin);
    await writeFile(path.join(home, 'config.toml'), 'model = "synthetic"\n');
    await (await import('node:fs/promises')).symlink('/usr/bin/git', path.join(bin, 'git'));
    if (mode === 'no-tomllib') await writeFile(path.join(bin, 'python3'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const script = `import {createReviewRunner} from ${JSON.stringify(moduleUrl)}; const [herdr, request] = process.argv.slice(1); console.log(JSON.stringify(await createReviewRunner({herdr,bwrap:'/bin/true',hostBinaries:{codex:process.execPath},reviewTimeoutMs:100})(JSON.parse(request))));`;
    const { stdout } = await execFile(process.execPath, ['--input-type=module', '-e', script, f.binary, JSON.stringify({ ...f.request, host: 'codex' })], { env: { ...process.env, PATH: bin, CODEX_HOME: home } });
    assert.equal(JSON.parse(stdout).state, 'fallback', mode);
    assert.equal((await f.calls()).some((x) => x[0] === 'tab'), false, mode);
  }
});

test('without a working sandbox the fallback retains its claim', async (t) => {
  const f = await fixture(t);
  const run = createReviewRunner({ herdr: f.binary, bwrap: path.join(f.root, 'missing') });
  assert.equal((await run(f.request)).state, 'fallback');
  assert.deepEqual(await run(f.request), { state: 'hold', reason: 'launch_conflict' });
  assert.equal((await f.calls()).some((x) => x[0] === 'tab'), false);
});

test('proven pre-creation unavailability permits one fallback only', async (t) => {
  for (const host of ['claude', 'codex']) {
    for (const options of [{ status: { server: { running: false } } }, { status: { server: { compatible: false } } }, { workspaces: [] }]) {
      const f = await fixture(t, options);
      const run = createReviewRunner({ herdr: f.binary, secureStarter: starter });
      assert.equal((await run({ ...f.request, host })).state, 'fallback');
      assert.equal((await run({ ...f.request, host, runId: 'run-2' })).reason, 'launch_conflict');
      assert.equal((await f.calls()).some((x) => x[0] === 'tab'), false);
    }
  }
  const f = await fixture(t);
  const missing = await createReviewRunner({ herdr: path.join(f.root, 'missing') })(f.request);
  assert.equal(missing.state, 'fallback');
  assert.equal(missing.reason, 'herdr_missing');
});

test('pre-creation lookup failures allow a retry but uncertain creation remains reserved', async (t) => {
  for (const [options, reason] of [
    [{ invalid: 'status --json' }, 'status_unknown'],
    [{ fail: 'workspace list' }, 'workspace_unknown'],
    [{ workspaces: [null] }, 'workspace_unknown'],
    [{ fail: 'tab create' }, 'tab_creation_unknown'],
    [{ tab: { result: { tab: { tab_id: 'w1:t2' } } } }, 'tab_creation_unknown'],
    [{ delay: 'tab create' }, 'tab_creation_unknown'],
  ]) {
    const f = await fixture(t, options);
    const run = createReviewRunner({ herdr: f.binary, timeoutMs: options.delay ? 200 : 5000, secureStarter: starter });
    assert.deepEqual(await run(f.request), { state: 'hold', reason });
    const retryReason = ['status_unknown', 'workspace_unknown'].includes(reason) ? reason : 'launch_conflict';
    assert.deepEqual(await run(f.request), { state: 'hold', reason: retryReason });
    assert.equal((await f.calls()).some((x) => x[0] === 'agent'), false);
  }
});

test('a transient pre-creation lookup failure permits a successful retry', async (t) => {
  for (const failed of ['status --json', 'workspace list']) {
    const f = await fixture(t, { fail: failed });
    const run = createReviewRunner({ herdr: f.binary, secureStarter: starter });
    assert.equal((await run(f.request)).reason, failed === 'status --json' ? 'status_unknown' : 'workspace_unknown');
    const script = await readFile(f.binary, 'utf8');
    await writeFile(f.binary, script.replace(`"fail":"${failed}"`, '"fail":"none"'));
    assert.equal((await run(f.request)).state, 'started');
  }
});

test('blocked or failed startup holds the created tab and never falls back', async (t) => {
  for (const launch of [async () => ({ state: 'hold', reason: 'approval_pending' }), async () => { throw new Error('failed'); }, () => new Promise(() => {})]) {
    const f = await fixture(t);
    const run = createReviewRunner({ herdr: f.binary, timeoutMs: 300, secureStarter: launch });
    const result = await run(f.request);
    assert.equal(result.state, 'hold');
    assert.equal(result.tabId, 'w1:t2');
    assert.equal((await run(f.request)).reason, 'launch_conflict');
    assert.equal((await f.calls()).some((x) => x[1] === 'close'), false);
  }
});

test('independent processes atomically reserve one workspace for fallback or start', async (t) => {
  const f = await fixture(t);
  const script = `import {createReviewRunner} from ${JSON.stringify(moduleUrl)};\nconst [binary, request] = process.argv.slice(1);\nconst run = createReviewRunner({herdr:binary, secureStarter:async ({invoke}) => {await invoke(['agent','start','review']); return {state:'started'};}});\nconsole.log(JSON.stringify(await run(JSON.parse(request))));`;
  const results = await Promise.all(['run-1', 'run-2'].map(async (runId) => {
    const { stdout } = await execFile(process.execPath, ['--input-type=module', '-e', script, f.binary, JSON.stringify({ ...f.request, runId })]);
    return JSON.parse(stdout);
  }));
  assert.deepEqual(results.map((x) => x.state).sort(), ['hold', 'started']);
  assert.equal((await f.calls()).filter((x) => x[0] === 'tab' && x[1] === 'create').length, 1);
  assert.equal((await f.calls()).filter((x) => x[0] === 'agent' && x[1] === 'start').length, 1);
});

test('real sandbox blocks source writes and parent collects successful output for each host', { skip: process.platform !== 'linux' }, async (t) => {
  const previousCodexHome = process.env.CODEX_HOME;
  t.after(() => { if (previousCodexHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = previousCodexHome; });
  for (const host of ['claude', 'codex']) {
    const f = await fixture(t, { execute: true });
    process.env.CODEX_HOME = path.join(f.root, 'empty-codex-home');
    await mkdir(process.env.CODEX_HOME);
    const source = path.join(f.request.workspacePath, 'source.js');
    await writeFile(source, 'original');
    const mock = path.join(f.root, host);
    await writeFile(mock, `#!${process.execPath}\nconst fs = require('node:fs');\nlet input='';process.stdin.on('data', x=>input+=x);process.stdin.on('end',()=>{let blocked=false;try{fs.writeFileSync(${JSON.stringify(source)},'changed')}catch(e){blocked=['EROFS','EACCES','EPERM'].includes(e.code)};process.stdout.write(JSON.stringify({coverage:{total_files:1,reviewed_files:1,reviewed_paths:['source.js'],skipped_files:[]},findings:[{path:'source.js',severity:'low',start_line:1,end_line:1,category:'bug',content:JSON.stringify({blocked,args:process.argv.slice(2),input})}]}))});\n`, { mode: 0o755 });
    const request = { ...f.request, host };
    const run = createReviewRunner({ herdr: f.binary, hostBinaries: { [host]: mock }, reviewTimeoutMs: 10000 });
    const outcome = await run(request);
    assert.equal(outcome.state, 'completed', JSON.stringify(outcome));
    assert.equal(await readFile(source, 'utf8'), 'original');
    const result = JSON.parse(await readFile(request.resultPath, 'utf8'));
    assert.equal(result.runId, request.runId);
    assert.equal(result.targetSha, request.targetSha);
    const observed = JSON.parse(result.findings[0].content);
    assert.equal(observed.blocked, true);
    assert.ok(observed.input.includes(JSON.stringify(request.input)));
    assert.ok(observed.input.includes('reviewed_paths'));
    for (const field of ['start_line', 'end_line', 'category', 'security', 'documentation']) assert.ok(observed.input.includes(field));
    assert.deepEqual(observed.args, host === 'claude'
      ? ['-p', '--restricted', '--tools', 'Read,Glob,Grep', '--strict-mcp-config', '--permission-mode', 'dontAsk', '--permission-prompts', 'none', '--no-session-persistence', '--output-format', 'text']
      : ['exec', '--ignore-rules', '--ephemeral', '-s', 'read-only', '-c', 'approval_policy="never"', '-']);
    assert.equal((await run({ ...request, resultPath: path.join(f.root, 'second.json') })).reason, 'launch_conflict');
  }
});

test('runner passes the preflight profile selection to the isolated Codex process', { skip: process.platform !== 'linux' }, async (t) => {
  const f = await fixture(t, { execute: true });
  const previous = process.env.CODEX_HOME;
  t.after(() => { if (previous === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = previous; });
  process.env.CODEX_HOME = path.join(f.root, 'codex-home');
  await mkdir(process.env.CODEX_HOME);
  await writeFile(path.join(process.env.CODEX_HOME, 'config.toml'), 'model = "global"\nmodel_provider = "openai"\nmodel_reasoning_effort = "low"\nprofile = "review"\n[profiles.review]\nmodel = "selected"\nmodel_reasoning_effort = "high"\n');
  const mock = path.join(f.root, 'codex-mock');
  await writeFile(mock, `#!${process.execPath}\nprocess.stdin.resume();process.stdin.on('end',()=>process.stdout.write(JSON.stringify({coverage:{total_files:1,reviewed_files:1,reviewed_paths:['source.js'],skipped_files:[]},findings:[{path:'source.js',severity:'low',start_line:1,end_line:1,category:'bug',content:require('node:fs').readFileSync(process.env.CODEX_HOME+'/config.toml','utf8')}]})));\n`, { mode: 0o755 });
  const request = { ...f.request, host: 'codex' };
  const result = await createReviewRunner({ herdr: f.binary, hostBinaries: { codex: mock }, reviewTimeoutMs: 5000 })(request);
  assert.equal(result.state, 'completed');
  const config = JSON.parse(await readFile(request.resultPath, 'utf8')).findings[0].content;
  for (const value of ['model = "selected"', 'model_provider = "openai"', 'model_reasoning_effort = "high"']) assert.ok(config.includes(value), value);
  assert.ok(!config.includes('model = "global"'));
});

test('Codex ignores different pane credentials and endpoint overrides', { skip: process.platform !== 'linux' }, async (t) => {
  const f = await fixture(t, { execute: true, paneEnv: { OPENAI_API_KEY: 'synthetic-stale-key', OPENAI_BASE_URL: 'https://example.invalid' } });
  const saved = Object.fromEntries(['CODEX_HOME', 'OPENAI_API_KEY', 'OPENAI_BASE_URL'].map((key) => [key, process.env[key]]));
  t.after(() => { for (const [key, value] of Object.entries(saved)) value === undefined ? delete process.env[key] : process.env[key] = value; });
  delete process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_BASE_URL;
  process.env.CODEX_HOME = path.join(f.root, 'codex-home');
  await mkdir(process.env.CODEX_HOME);
  await writeFile(path.join(process.env.CODEX_HOME, 'config.toml'), 'model = "selected"\n');
  const mock = path.join(f.root, 'codex-mock');
  await writeFile(mock, `#!${process.execPath}\nprocess.stdin.resume();process.stdin.on('end',()=>process.stdout.write(JSON.stringify({coverage:{total_files:1,reviewed_files:1,reviewed_paths:['source.js'],skipped_files:[]},findings:[{path:'source.js',severity:'low',start_line:1,end_line:1,category:'bug',content:JSON.stringify({key:process.env.OPENAI_API_KEY ?? null, endpoint:process.env.OPENAI_BASE_URL ?? null,args:process.argv.slice(2)})}]})));\n`, { mode: 0o755 });
  const request = { ...f.request, host: 'codex' };
  const result = await createReviewRunner({ herdr: f.binary, hostBinaries: { codex: mock }, reviewTimeoutMs: 5000 })(request);
  assert.equal(result.state, 'completed');
  const content = JSON.parse(JSON.parse(await readFile(request.resultPath, 'utf8')).findings[0].content);
  assert.equal(content.key, null);
  assert.equal(content.endpoint, null);
  assert.ok(!content.args.includes('model="selected"'));
  assert.doesNotMatch(JSON.stringify(await f.calls()) + await readFile(request.resultPath, 'utf8'), /synthetic-stale-key/);
});

test('source changed during a tab review cannot produce a completed result', { skip: process.platform !== 'linux' }, async (t) => {
  const f = await fixture(t, { execute: true });
  const mock = path.join(f.root, 'mock');
  await writeFile(mock, `#!${process.execPath}\nsetTimeout(()=>process.stdout.write(JSON.stringify({coverage:{total_files:1,reviewed_files:1,reviewed_paths:['source.js'],skipped_files:[]},findings:[]})),1200);\n`, { mode: 0o755 });
  const run = createReviewRunner({ herdr: f.binary, hostBinaries: { claude: mock }, reviewTimeoutMs: 5000 });
  const pending = run(f.request);
  for (let i = 0; i < 100; i++) {
    if ((await f.calls()).some((call) => call[0] === 'pane')) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok((await f.calls()).some((call) => call[0] === 'pane'));
  await writeFile(path.join(f.request.workspacePath, 'source.js'), 'changed');
  assert.equal((await pending).state, 'failed');
  await assert.rejects(readFile(f.request.resultPath), { code: 'ENOENT' });
  await execFile('git', ['-C', f.request.workspacePath, 'add', 'source.js']);
  await execFile('git', ['-C', f.request.workspacePath, 'commit', '-qm', 'new target']);
  const targetSha = (await execFile('git', ['-C', f.request.workspacePath, 'rev-parse', 'HEAD'])).stdout.trim();
  const request = structuredClone(f.request);
  request.runId = 'run-2';
  request.targetSha = targetSha;
  request.input.targetSha = targetSha;
  request.input.preview.to = targetSha;
  assert.equal((await run(request)).state, 'completed');
});

test('failed or timed-out sandbox commands cannot produce a completed result', { skip: process.platform !== 'linux' }, async (t) => {
  for (const behavior of ['failure', 'timeout']) {
    const f = await fixture(t, { execute: true });
    const mock = path.join(f.root, 'mock');
    await writeFile(mock, `#!${process.execPath}\nprocess.stdout.write(JSON.stringify({coverage:{total_files:0,reviewed_files:0,reviewed_paths:[],skipped_files:[]},findings:[]}));\n${behavior === 'failure' ? 'process.exit(1);' : 'setTimeout(()=>process.exit(0), 2000);'}\n`, { mode: 0o755 });
    const run = createReviewRunner({ herdr: f.binary, hostBinaries: { claude: mock }, reviewTimeoutMs: 700 });
    const result = await run(f.request);
    assert.equal(result.state, behavior === 'failure' ? 'failed' : 'hold');
    if (behavior === 'timeout') {
      assert.equal(await readFile(f.request.resultPath, 'utf8'), '');
      assert.equal((await stat(f.request.resultPath)).mode & 0o777, 0o600);
      await writeFile(path.join(f.request.workspacePath, 'source.js'), 'new target');
      await execFile('git', ['-C', f.request.workspacePath, 'add', 'source.js']);
      await execFile('git', ['-C', f.request.workspacePath, 'commit', '-qm', 'new target']);
      const targetSha = (await execFile('git', ['-C', f.request.workspacePath, 'rev-parse', 'HEAD'])).stdout.trim();
      const next = structuredClone(f.request);
      next.runId = 'run-2';
      next.targetSha = targetSha;
      next.input.targetSha = targetSha;
      next.input.preview.to = targetSha;
      assert.equal((await run(next)).reason, 'launch_conflict');
      assert.equal((await f.calls()).filter((x) => x[0] === 'pane').length, 1);
    } else {
      await assert.rejects(readFile(f.request.resultPath), { code: 'ENOENT' });
      assert.notEqual((await run(f.request)).reason, 'launch_conflict');
    }
  }
});

test('fallback excludes a second parent until the owner finishes', async (t) => {
  const f = await fixture(t, { status: { server: { running: false } } });
  const run = createReviewRunner({ herdr: f.binary });
  const script = `import {createReviewRunner} from ${JSON.stringify(moduleUrl)}; const [binary, request] = process.argv.slice(1); console.log(JSON.stringify(await createReviewRunner({herdr: binary})(JSON.parse(request))));`;
  const outcomes = await Promise.all(['run-1', 'run-2'].map(async (runId) => {
    const { stdout } = await execFile(process.execPath, ['--input-type=module', '-e', script, f.binary, JSON.stringify({ ...f.request, runId })]);
    return JSON.parse(stdout);
  }));
  assert.deepEqual(outcomes.map((result) => result.state).sort(), ['fallback', 'hold']);
  assert.equal((await run({ ...f.request, runId: 'run-3' })).reason, 'launch_conflict');
  const ownerIndex = outcomes.findIndex((result) => result.state === 'fallback');
  const request = { ...f.request, runId: ownerIndex === 0 ? 'run-1' : 'run-2' };
  assert.equal((await finishFallback(request, 'wrong')).state, 'hold');
  assert.equal((await run({ ...f.request, runId: 'run-3' })).reason, 'launch_conflict');
  await writeFile(request.resultPath, JSON.stringify({ runId: request.runId, targetSha: request.targetSha,
    coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['source.js'], skipped_files: [] }, findings: [] }));
  assert.equal((await finishFallback(request, outcomes[ownerIndex].token)).state, 'completed');
  assert.equal((await run({ ...f.request, runId: 'run-3' })).reason, 'launch_conflict');
});

test('only the owner can release a finished fallback with missing or malformed output', async (t) => {
  for (const output of [null, '{broken', JSON.stringify({ findings: [] })]) {
    const f = await fixture(t);
    const request = { ...f.request, host: 'agy' };
    const run = createReviewRunner();
    const owner = await run(request);
    if (output !== null) await writeFile(request.resultPath, output);
    assert.equal((await finishFallback(request, 'wrong')).state, 'hold');
    assert.equal((await finishFallback({ ...request, runId: 'other' }, owner.token)).state, 'hold');
    assert.equal((await run({ ...request, runId: 'next' })).reason, 'launch_conflict');
    assert.deepEqual(await finishFallback(request, owner.token), { state: 'failed', reason: 'fallback_result_invalid' });
    assert.equal((await run({ ...request, runId: 'next', resultPath: path.join(f.root, 'next.json') })).state, 'fallback');
  }
});

test('agy uses the same exclusive fallback without querying Herdr', async (t) => {
  const f = await fixture(t);
  const request = { ...f.request, host: 'agy' };
  const run = createReviewRunner({ herdr: f.binary });
  const outcome = await run(request);
  assert.equal(outcome.state, 'fallback');
  assert.equal(outcome.reason, 'host_fallback');
  assert.equal((await run({ ...request, runId: 'other' })).reason, 'launch_conflict');
  await writeFile(request.resultPath, JSON.stringify({ runId: request.runId, targetSha: request.targetSha,
    coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['source.js'], skipped_files: [] }, findings: [] }));
  assert.equal((await finishFallback(request, outcome.token)).state, 'completed');
  assert.deepEqual(await f.calls(), []);
});

test('CLI preserves the fallback claim until finish-fallback succeeds', async (t) => {
  const f = await fixture(t);
  const request = { ...f.request, host: 'agy' };
  const requestPath = path.join(f.root, 'request.json');
  const cli = fileURLToPath(new URL('./run-review.mjs', import.meta.url));
  await writeFile(requestPath, JSON.stringify(request));
  const start = JSON.parse((await execFile(process.execPath, [cli, requestPath])).stdout);
  assert.equal(start.state, 'fallback');
  assert.equal(JSON.parse((await execFile(process.execPath, [cli, requestPath])).stdout).reason, 'launch_conflict');
  await writeFile(request.resultPath, JSON.stringify({ runId: request.runId, targetSha: request.targetSha,
    coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['source.js'], skipped_files: [] }, findings: [] }));
  const finish = JSON.parse((await execFile(process.execPath, [cli, 'finish-fallback', requestPath, start.token, '--agent-exited'])).stdout);
  assert.deepEqual(finish, { state: 'completed', resultPath: request.resultPath, token: start.token });
  assert.equal(JSON.parse((await execFile(process.execPath, [cli, requestPath])).stdout).reason, 'launch_conflict');
});

test('CLI reports failed results with exit zero and releases the finished reservation', async (t) => {
  const f = await fixture(t);
  const request = { ...f.request, host: 'agy' };
  const requestPath = path.join(f.root, 'request.json');
  const cli = fileURLToPath(new URL('./run-review.mjs', import.meta.url));
  await writeFile(requestPath, JSON.stringify(request));
  const start = JSON.parse((await execFile(process.execPath, [cli, requestPath])).stdout);
  const blocked = await execFile(process.execPath, [cli, requestPath]);
  assert.deepEqual(JSON.parse(blocked.stdout), { state: 'hold', reason: 'launch_conflict' });
  const finish = await execFile(process.execPath, [cli, 'finish-fallback', requestPath, start.token, '--agent-exited']);
  assert.deepEqual(JSON.parse(finish.stdout), { state: 'failed', reason: 'fallback_result_invalid' });
  assert.equal(JSON.parse((await execFile(process.execPath, [cli, requestPath])).stdout).reason, 'result_exists');
});

test('fallback rejects source changes during review and accepts evidence-only commits', async (t) => {
  for (const change of ['dirty', 'code-commit', 'evidence-commit']) {
    const f = await fixture(t);
    const request = { ...f.request, host: 'agy' };
    const run = createReviewRunner();
    const outcome = await run(request);
    assert.equal(outcome.state, 'fallback');
    if (change === 'evidence-commit') {
      await mkdir(path.join(request.workspacePath, '.issue', 'evidence'), { recursive: true });
      await writeFile(path.join(request.workspacePath, '.issue', 'evidence', 'note'), 'evidence');
      await execFile('git', ['-C', request.workspacePath, 'add', '.issue/evidence/note']);
      await execFile('git', ['-C', request.workspacePath, 'commit', '-qm', 'evidence']);
    } else {
      await writeFile(path.join(request.workspacePath, 'source.js'), 'changed');
      if (change === 'code-commit') {
        await execFile('git', ['-C', request.workspacePath, 'add', 'source.js']);
        await execFile('git', ['-C', request.workspacePath, 'commit', '-qm', 'change code']);
      }
    }
    await writeFile(request.resultPath, JSON.stringify({ runId: request.runId, targetSha: request.targetSha,
      coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['source.js'], skipped_files: [] }, findings: [] }));
    const result = await finishFallback(request, outcome.token);
    assert.equal(result.state, change === 'evidence-commit' ? 'completed' : 'failed', change);
    if (change !== 'evidence-commit') {
      assert.equal(result.reason, 'target_mismatch');
      if (change === 'dirty') {
        await execFile('git', ['-C', request.workspacePath, 'add', 'source.js']);
        await execFile('git', ['-C', request.workspacePath, 'commit', '-qm', 'change code']);
      }
      const targetSha = (await execFile('git', ['-C', request.workspacePath, 'rev-parse', 'HEAD'])).stdout.trim();
      const next = structuredClone(request);
      next.runId = 'run-2';
      next.targetSha = targetSha;
      next.input.targetSha = targetSha;
      next.input.preview.to = targetSha;
      next.resultPath = path.join(f.root, 'next.json');
      assert.equal((await run(next)).state, 'fallback');
    }
  }
});

for (const route of ['fallback', 'tab']) {
  test(`${route} reviewers reject unrecordable findings and accept all record severities`, { skip: process.platform !== 'linux' }, async (t) => {
    const f = await fixture(t, { execute: true });
    await execFile('git', ['-C', f.request.workspacePath, 'branch', 'base', f.request.targetSha]);
    f.request.input.preview.merge_base = f.request.targetSha;
    const previewPath = path.join(f.root, 'preview.json');
    await writeFile(previewPath, JSON.stringify(f.request.input.preview));
    const record = fileURLToPath(new URL('./issue-review.mjs', import.meta.url));
    const good = { path: 'source.js', severity: 'low', content: 'problem', start_line: 1, end_line: 2, category: 'bug' };
    const findings = [
      [{ ...good, severity: 'urgent' }],
      [{ ...good, content: '  ' }],
      [{ ...good, path: {} }],
      ...[
        { start_line: undefined }, { end_line: undefined }, { category: undefined },
        { start_line: 0 }, { start_line: -1 }, { start_line: 1.5 }, { start_line: '1' },
        { start_line: Number.MAX_SAFE_INTEGER + 1 }, { end_line: 0 }, { end_line: 1.5 },
        { start_line: 3, end_line: 2 }, { category: '' }, { category: 'BUG' }, { category: 'unknown' },
      ].map((change) => [{ ...good, ...change }]),
      ['bug', 'security', 'performance', 'maintainability', 'test', 'style', 'documentation', 'other']
        .map((category, index) => ({ ...good, category, severity: ['critical', 'high', 'medium', 'low'][index % 4] })),
    ];
    for (const [index, items] of findings.entries()) {
      const request = structuredClone(f.request);
      request.runId = `run-${index}`;
      request.resultPath = path.join(f.root, `result-${index}.json`);
      const body = { runId: request.runId, targetSha: request.targetSha,
        coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['source.js'], skipped_files: [] }, findings: items };
      let outcome;
      if (route === 'fallback') {
        request.host = 'agy';
        const start = await createReviewRunner()(request);
        assert.equal(start.state, 'fallback');
        await writeFile(request.resultPath, JSON.stringify(body));
        outcome = await finishFallback(request, start.token);
      } else {
        const mock = path.join(f.root, `mock-${index}`);
        await writeFile(mock, `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(JSON.stringify(body))});\n`, { mode: 0o755 });
        outcome = await createReviewRunner({ herdr: f.binary, hostBinaries: { claude: mock }, reviewTimeoutMs: 5000 })(request);
      }
      const valid = index === findings.length - 1;
      assert.equal(outcome.state, valid ? 'completed' : 'failed', `${route} ${index} ${JSON.stringify(outcome)}`);
      if (route === 'tab' && !valid) await writeFile(request.resultPath, JSON.stringify(body));
      const args = [record, 'record', '--issue', '7', '--target', request.targetSha, '--input', request.resultPath,
        '--run-id', request.runId, '--preview', previewPath, ...(valid ? ['--token', outcome.token] : []), '--base', 'base'];
      if (valid) {
        await execFile(process.execPath, args, { cwd: request.workspacePath });
        const saved = JSON.parse(await readFile(path.join(request.workspacePath, '.issue/7/evidence/review.json'), 'utf8'));
        assert.deepEqual(saved.findings, items);
      } else {
        await assert.rejects(execFile(process.execPath, args, { cwd: request.workspacePath }), { code: 2 });
      }
    }
  });
}

test('different target, preview, or uncommitted source cannot start a review', async (t) => {
  for (const change of ['target', 'preview', 'dirty']) {
    const f = await fixture(t);
    const request = structuredClone(f.request);
    if (change === 'target') request.targetSha = 'a'.repeat(40);
    if (change === 'preview') request.input.preview.to = 'a'.repeat(40);
    if (change === 'dirty') await writeFile(path.join(request.workspacePath, 'source.js'), 'modified');
    const result = await createReviewRunner({ herdr: f.binary, secureStarter: starter })(request);
    assert.equal(result.state, 'hold', change);
    assert.equal((await f.calls()).some((call) => call[0] === 'tab'), false);
  }
});

test('ownership continues through record and stale owners cannot overwrite later evidence', async (t) => {
  const f = await fixture(t);
  await execFile('git', ['-C', f.request.workspacePath, 'branch', 'base', f.request.targetSha]);
  const request = { ...f.request, host: 'agy' };
  request.input.preview.merge_base = request.targetSha;
  const preview = path.join(f.root, 'preview.json');
  await writeFile(preview, JSON.stringify(request.input.preview));
  const run = createReviewRunner();
  const owner = await run(request);
  assert.equal(owner.state, 'fallback');
  assert.equal((await stat(request.resultPath)).mode & 0o777, 0o600);
  assert.deepEqual(await finish(request, owner.token), { state: 'hold', reason: 'agent_exit_unconfirmed' });
  assert.equal((await run({ ...request, runId: 'run-2', resultPath: path.join(f.root, 'next.json') })).reason, 'launch_conflict');
  const body = (r, content) => JSON.stringify({ runId: r.runId, targetSha: r.targetSha,
    coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['source.js'], skipped_files: [] },
    findings: [{ path: 'source.js', severity: 'low', content, start_line: 1, end_line: 1, category: 'bug' }] });
  await writeFile(request.resultPath, body(request, 'first'));
  assert.equal((await finishFallback(request, owner.token)).state, 'completed');
  const next = { ...request, runId: 'run-2', resultPath: path.join(f.root, 'next.json') };
  const nextPath = path.join(f.root, 'next-request.json');
  await writeFile(nextPath, JSON.stringify(next));
  const runnerCli = fileURLToPath(new URL('./run-review.mjs', import.meta.url));
  assert.equal(JSON.parse((await execFile(process.execPath, [runnerCli, nextPath])).stdout).reason, 'launch_conflict');
  const cli = fileURLToPath(new URL('./issue-review.mjs', import.meta.url));
  const args = (r, token) => [cli, 'record', '--issue', '7', '--target', r.targetSha, '--input', r.resultPath,
    '--run-id', r.runId, '--preview', preview, '--token', token, '--base', 'base'];
  await assert.rejects(execFile(process.execPath, args(request, 'incorrect'), { cwd: request.workspacePath }));
  await execFile(process.execPath, args(request, owner.token), { cwd: request.workspacePath });
  const retry = await createReviewRunner({ herdr: f.binary, secureStarter: starter })({ ...request, host: 'claude' });
  assert.deepEqual(retry, { state: 'hold', reason: 'result_exists' });
  assert.equal((await f.calls()).some((call) => call[0] === 'tab'), false);
  const second = JSON.parse((await execFile(process.execPath, [runnerCli, nextPath])).stdout);
  assert.equal(second.state, 'fallback');
  await writeFile(next.resultPath, body(next, 'second'));
  assert.equal((await finishFallback(next, second.token)).state, 'completed');
  const savedPath = path.join(request.workspacePath, '.issue/7/evidence/review.json');
  const firstEvidence = await readFile(savedPath, 'utf8');
  await writeFile(path.join(request.workspacePath, 'source.js'), 'changed');
  await assert.rejects(execFile(process.execPath, args(next, second.token), { cwd: request.workspacePath }));
  assert.equal(await readFile(savedPath, 'utf8'), firstEvidence);
  await writeFile(path.join(request.workspacePath, 'source.js'), 'original');
  await execFile(process.execPath, args(next, second.token), { cwd: request.workspacePath });
  const saved = await readFile(savedPath, 'utf8');
  await assert.rejects(execFile(process.execPath, args(request, owner.token), { cwd: request.workspacePath }));
  assert.equal(await readFile(savedPath, 'utf8'), saved);
  assert.equal(JSON.parse(saved).findings[0].content, 'second');
});

test('completed owner can discard after failed record without modifying evidence', async (t) => {
  const f = await fixture(t);
  const request = { ...f.request, host: 'agy' };
  const run = createReviewRunner();
  const owner = await run(request);
  const cli = fileURLToPath(new URL('./run-review.mjs', import.meta.url));
  const requestPath = path.join(f.root, 'request.json');
  await writeFile(requestPath, JSON.stringify(request));
  const discard = async (token) => JSON.parse((await execFile(process.execPath, [cli, 'discard-completed', requestPath, token])).stdout);
  assert.equal((await discard(owner.token)).state, 'hold');
  await writeFile(request.resultPath, JSON.stringify({ runId: request.runId, targetSha: request.targetSha,
    coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['source.js'], skipped_files: [] }, findings: [] }));
  assert.equal((await finishFallback(request, owner.token)).state, 'completed');
  assert.equal((await discard('wrong')).state, 'hold');
  assert.deepEqual(await discard(owner.token), { state: 'discarded' });
  assert.equal((await run({ ...request, runId: 'next', resultPath: path.join(f.root, 'next.json') })).state, 'fallback');
});

test('fallback rejects a result that is no longer private', async (t) => {
  const f = await fixture(t);
  const request = { ...f.request, host: 'agy' };
  const owner = await createReviewRunner()(request);
  await writeFile(request.resultPath, JSON.stringify({ runId: request.runId, targetSha: request.targetSha,
    coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['source.js'], skipped_files: [] }, findings: [] }));
  await chmod(request.resultPath, 0o644);
  assert.deepEqual(await finishFallback(request, owner.token), { state: 'failed', reason: 'fallback_result_invalid' });
});

test('fallback refuses an existing result even if its envelope matches', async (t) => {
  const f = await fixture(t);
  const request = { ...f.request, host: 'agy' };
  const result = { runId: request.runId, targetSha: request.targetSha,
    coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['source.js'], skipped_files: [] }, findings: [] };
  await writeFile(request.resultPath, JSON.stringify(result));
  const outcome = await createReviewRunner()(request);
  assert.notEqual(outcome.state, 'fallback');
  assert.deepEqual(JSON.parse(await readFile(request.resultPath, 'utf8')), result);
});

test('active ownership excludes legacy writes and binds the issue', async (t) => {
  const f = await fixture(t);
  await execFile('git', ['-C', f.request.workspacePath, 'branch', 'base', f.request.targetSha]);
  const request = { ...f.request, host: 'agy' };
  request.input.preview.merge_base = request.targetSha;
  const preview = path.join(f.root, 'preview.json');
  await writeFile(preview, JSON.stringify(request.input.preview));
  const runner = createReviewRunner();
  const owner = await runner(request);
  const cli = fileURLToPath(new URL('./issue-review.mjs', import.meta.url));
  const legacy = path.join(f.root, 'legacy.json');
  await writeFile(legacy, JSON.stringify({ coverage: { total_files: 1, reviewed_files: 1, skipped_files: [] }, findings: [] }));
  const invoke = (args) => execFile(process.execPath, [cli, ...args, '--base', 'base'], { cwd: request.workspacePath });
  const attempts = await Promise.allSettled([
    invoke(['record', '--issue', '7', '--target', request.targetSha, '--input', legacy]),
    invoke(['skip', '--issue', '7', '--reason', 'skip']),
  ]);
  assert.deepEqual(attempts.map((result) => result.status), ['rejected', 'rejected']);
  await writeFile(request.resultPath, JSON.stringify({ runId: request.runId, targetSha: request.targetSha,
    coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['source.js'], skipped_files: [] }, findings: [] }));
  assert.equal((await finishFallback(request, owner.token)).state, 'completed');
  await assert.rejects(invoke(['record', '--issue', '8', '--target', request.targetSha, '--input', request.resultPath,
    '--run-id', request.runId, '--preview', preview, '--token', owner.token]));
  await assert.rejects(readFile(path.join(request.workspacePath, '.issue/8/evidence/review.json')), { code: 'ENOENT' });
  await invoke(['record', '--issue', '7', '--target', request.targetSha, '--input', request.resultPath,
    '--run-id', request.runId, '--preview', preview, '--token', owner.token]);
  await invoke(['skip', '--issue', '7', '--reason', 'skip']);
  await invoke(['record', '--issue', '7', '--target', request.targetSha, '--input', legacy]);
});

test('a runner cannot start while a legacy record or skip is writing', async (t) => {
  for (const operation of ['record', 'skip']) {
    const f = await fixture(t);
    await execFile('git', ['-C', f.request.workspacePath, 'branch', 'base', f.request.targetSha]);
    const marker = path.join(f.root, 'writing');
    const release = path.join(f.root, 'release');
    const hook = path.join(f.root, 'pause.mjs');
    await writeFile(hook, `import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module';
const rename = fs.renameSync;
fs.renameSync = (...args) => { fs.writeFileSync(${JSON.stringify(marker)}, ''); while (!fs.existsSync(${JSON.stringify(release)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10); return rename(...args); };
syncBuiltinESMExports();`);
    const legacy = path.join(f.root, 'legacy.json');
    await writeFile(legacy, JSON.stringify({ coverage: { total_files: 1, reviewed_files: 1, skipped_files: [] }, findings: [] }));
    const cli = fileURLToPath(new URL('./issue-review.mjs', import.meta.url));
    const args = operation === 'record' ? ['record', '--issue', '7', '--target', f.request.targetSha, '--input', legacy]
      : ['skip', '--issue', '7', '--reason', 'skip'];
    const pending = execFile(process.execPath, ['--import', hook, cli, ...args, '--base', 'base'], { cwd: f.request.workspacePath, timeout: 10000 });
    try {
      let writing = false;
      for (let i = 0; i < 200; i++) {
        try { await access(marker); writing = true; break; } catch {}
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(writing, true);
      assert.deepEqual(await createReviewRunner()({ ...f.request, host: 'agy' }), { state: 'hold', reason: 'launch_conflict' });
    } finally {
      await writeFile(release, '');
      await pending;
    }
    assert.equal((await createReviewRunner()({ ...f.request, host: 'agy' })).state, 'fallback');
  }
});

test('completed result cannot be recorded for another issue', async (t) => {
  const f = await fixture(t);
  await execFile('git', ['-C', f.request.workspacePath, 'branch', 'base', f.request.targetSha]);
  const request = { ...f.request, host: 'agy' };
  request.input.preview.merge_base = request.targetSha;
  const preview = path.join(f.root, 'preview.json');
  await writeFile(preview, JSON.stringify(request.input.preview));
  const owner = await createReviewRunner()(request);
  await writeFile(request.resultPath, JSON.stringify({ runId: request.runId, targetSha: request.targetSha,
    coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['source.js'], skipped_files: [] }, findings: [] }));
  assert.equal((await finishFallback(request, owner.token)).state, 'completed');
  const cli = fileURLToPath(new URL('./issue-review.mjs', import.meta.url));
  await assert.rejects(execFile(process.execPath, [cli, 'record', '--issue', '8', '--target', request.targetSha,
    '--input', request.resultPath, '--run-id', request.runId, '--preview', preview, '--token', owner.token, '--base', 'base'], { cwd: request.workspacePath }));
});

test('existing result is rejected before tab creation', async (t) => {
  const f = await fixture(t);
  await writeFile(f.request.resultPath, 'existing');
  const outcome = await createReviewRunner({ herdr: f.binary, secureStarter: starter })(f.request);
  assert.deepEqual(outcome, { state: 'hold', reason: 'result_exists' });
  assert.equal((await f.calls()).some((call) => call[0] === 'tab'), false);
  assert.equal(await readFile(f.request.resultPath, 'utf8'), 'existing');
});

test('rejects malformed requests before invoking Herdr', async (t) => {
  const f = await fixture(t);
  const run = createReviewRunner({ herdr: f.binary });
  for (const bad of [{ issue: undefined }, { issue: 0 }, { issue: '7' }, { issue: Number.MAX_SAFE_INTEGER + 1 },
    { targetSha: 'short' }, { host: 'shell' }, { resultPath: 'relative' }, { runId: '../x' }]) {
    await assert.rejects(run({ ...f.request, ...bad }), TypeError);
  }
  assert.deepEqual(await f.calls(), []);
});
