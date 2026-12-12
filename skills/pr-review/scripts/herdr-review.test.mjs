import '../../../tests/isolate-git-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawn, execFileSync } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createHerdrReview } from './herdr-review.mjs';
import { createReviewRunner } from './review-runner.mjs';

const init = JSON.stringify({type:'system', subtype:'init', tools:[], mcp_servers:[]});
const result = JSON.stringify({type:'result', subtype:'success', is_error:false, result:'{}'});

async function fixture(t, program) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'herdr-test-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const binary = path.join(dir, 'claude');
  await writeFile(binary, `#!${process.execPath}\n${program}\n`, {mode:0o755});
  return dir;
}

function launcher(dir, commands) {
  return {
    available: async () => true,
    launch: async command => {
      commands.push(command);
      const workerDir = /--worker '([^']+)'$/.exec(command)[1];
      const child = spawn(process.execPath, [new URL('./herdr-review.mjs', import.meta.url).pathname, '--worker', workerDir], {env:{...process.env}, stdio:['ignore','pipe','pipe']});
      child.stdout.on('data', data => commands.push(data.toString()));
      child.stderr.on('data', data => commands.push(data.toString()));
    },
  };
}

const namespace = (() => { try { execFileSync('bwrap',['--unshare-pid','--dev-bind','/','/','--','/bin/true'],{stdio:'ignore'}); return true; } catch { return false; } })();

test('authenticated worker returns real runClaude completion without exposing input', {skip: !namespace}, async t => {
  const dir = await fixture(t, `process.stdin.resume(); process.stdin.on('end', () => { console.log(${JSON.stringify(init)}); console.log(${JSON.stringify(result)}); });`);
  const previousPath = process.env.PATH;
  process.env.PATH = `${dir}:${previousPath}`;
  t.after(() => { process.env.PATH = previousPath; });
  const seen = [];
  const underlying = launcher(dir, seen);
  let key;
  const transport = { ...underlying, launch: async command => {
    key = await readFile(path.join(/--worker '([^']+)'$/.exec(command)[1], 'key'));
    await underlying.launch(command);
  } };
  const run = createHerdrReview({transport, timeoutMs:5000});
  const outcome = await run('SECRET_SYNTHETIC_PR_CONTENT', dir);
  assert.equal(outcome.agentExited, true);
  assert.equal(outcome.ok, true);
  assert.ok(outcome.stdout.includes(result));
  assert.equal(seen.join('').includes('SECRET_SYNTHETIC_PR_CONTENT'), false);
  assert.equal(seen.join('').includes(key.toString('hex')), false);
  assert.equal(seen.join('').includes(key.toString('base64')), false);
});

test('worker rejects tool events via existing runClaude', {skip: !namespace}, async t => {
  const dir = await fixture(t, `process.stdin.resume(); process.stdin.on('end', () => { console.log(${JSON.stringify(init)}); console.log(JSON.stringify({type:'assistant',message:{content:[{type:'tool_use',name:'Bash'}]}})); });`);
  const previousPath = process.env.PATH;
  process.env.PATH = `${dir}:${previousPath}`;
  t.after(() => { process.env.PATH = previousPath; });
  const outcome = await createHerdrReview({transport:launcher(dir, []), timeoutMs:5000})('input', dir);
  assert.equal(outcome.ok, false);
});

test('old herdr rejects --json before launch and falls back, while unrelated failures hold', async t => {
  const dir = await fixture(t, '');
  const script = path.join(dir, 'check.mjs');
  const module = new URL('./herdr-review.mjs', import.meta.url).href;
  await writeFile(script, `import { createHerdrReview } from ${JSON.stringify(module)}; const run = createHerdrReview({fallback:async () => ({stdout:'fallback',ok:true,agentExited:true}),timeoutMs:500}); console.log(JSON.stringify(await run('input',${JSON.stringify(dir)})));`);
  const herdr = path.join(dir, 'herdr');
  for (const [message, expected] of [["error: unknown option '--json'", true], ['connection refused', false], ["error: unknown option '--workspace'", false]]) {
    await writeFile(herdr, `#!${process.execPath}\nprocess.stderr.write(${JSON.stringify(message)}); process.exit(2);\n`, {mode:0o755});
    const output = execFileSync(process.execPath, [script], {env:{...process.env, PATH:`${dir}:${process.env.PATH}`}, encoding:'utf8'});
    assert.equal(JSON.parse(output).agentExited, expected, message);
  }
});

test('fallback only when unavailable before launch', async () => {
  let calls = 0;
  const run = createHerdrReview({transport:{available:async () => false, launch:async () => {throw Error();}}, fallback:async () => {calls++; return {stdout:'fallback', ok:true, agentExited:true};}});
  assert.equal((await run('input', os.tmpdir())).stdout, 'fallback');
  assert.equal(calls, 1);
});

test('unknown launch outcome holds without fallback or resubmission', async () => {
  let launches = 0, fallbacks = 0;
  const run = createHerdrReview({transport:{available:async () => true, launch:async () => {launches++; throw Error('unknown');}}, fallback:async () => {fallbacks++;}, timeoutMs:100});
  assert.equal((await run('input', os.tmpdir())).agentExited, false);
  assert.equal(launches, 1);
  assert.equal(fallbacks, 0);
});

test('unauthenticated socket cannot receive the input', async () => {
  let observed = '';
  const transport = {
    available: async () => true,
    launch: async command => {
      const dir = /--worker '([^']+)'$/.exec(command)[1];
      const socket = net.createConnection(path.join(dir, 's'));
      socket.setEncoding('utf8');
      socket.on('data', chunk => {
        observed += chunk;
        socket.write(`${JSON.stringify({nonce:'a'.repeat(64), proof:'b'.repeat(64)})}\n`);
      });
      socket.on('error', () => {});
    },
  };
  const outcome = await createHerdrReview({transport, timeoutMs:1000})('SYNTHETIC_PRIVATE_DATA', os.tmpdir());
  assert.equal(outcome.agentExited, false);
  assert.equal(observed.includes('SYNTHETIC_PRIVATE_DATA'), false);
});

test('preflight error holds without launching or falling back', async () => {
  let effects = 0;
  const run = createHerdrReview({transport:{available:async () => {throw Error();}, launch:async () => {effects++;}}, fallback:async () => {effects++;}});
  assert.equal((await run('input', os.tmpdir())).agentExited, false);
  assert.equal(effects, 0);
});

test('common runner reservation blocks another caller and survives an unknown launch', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'herdr-claim-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], {encoding:'utf8'}).trim();
  git('init', '-q'); git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.invalid');
  await writeFile(path.join(dir, 'a'), 'base\n'); git('add', 'a'); git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  await writeFile(path.join(dir, 'a'), 'head\n'); git('commit', '-qam', 'head');
  const head = git('rev-parse', 'HEAD');
  const request = { target:{kind:'pr', headSha:head, baseSha:base}, runId:'synthetic', targetSha:head, host:'claude', workspaceId:'synthetic', workspacePath:dir, resultPath:path.join(dir, '.issue', 'result.json'), input:{targetSha:head, preview:{to:head, merge_base:base, reviewable_count:1, reviewable_files:[{path:'a'}]}} };
  const runner = createReviewRunner();
  const reserved = await runner(request);
  assert.equal(reserved.state, 'fallback');
  const run = createHerdrReview({transport:{available:async () => true, launch:async () => {}}, timeoutMs:100});
  const pending = run('SYNTHETIC', dir);
  const duplicate = await runner(request);
  assert.equal(duplicate.reason, 'launch_conflict');
  assert.equal((await pending).agentExited, false);
  assert.ok((await lstat(path.join(dir, '.issue', 'review-runner', 'active'))).isDirectory());
});

test('duplicate request while launch is pending is held', async () => {
  let launches = 0;
  const run = createHerdrReview({transport:{available:async () => true, launch:async () => {launches++;}}, timeoutMs:200});
  const first = run('input', os.tmpdir());
  const second = await run('input', os.tmpdir());
  assert.equal(second.agentExited, false);
  assert.equal((await first).agentExited, false);
  assert.equal(launches, 1);
});


test('worker routing mismatch holds before any input and hides environment secrets', async t => {
  const dir = await fixture(t, '');
  const secret = ['SYNTHETIC', 'PASSWORD', 'DO', 'NOT', 'SHOW'].join('_');
  const seen = [];
  const transport = { available: async () => true, launch: async command => {
    seen.push(command);
    const workerDir = /--worker '([^']+)'$/.exec(command)[1];
    const child = spawn(process.execPath, [new URL('./herdr-review.mjs', import.meta.url).pathname, '--worker', workerDir], {env:{...process.env, ANTHROPIC_CUSTOM_HEADERS:secret}, stdio:['ignore','pipe','pipe']});
    child.stdout.on('data', x => seen.push(x.toString()));
    child.stderr.on('data', x => seen.push(x.toString()));
  }};
  const outcome = await createHerdrReview({transport, timeoutMs:2000})('SYNTHETIC_PRIVATE_INPUT', dir);
  assert.equal(outcome.agentExited, false);
  assert.equal(outcome.reason, 'routing_environment_changed');
  assert.equal(seen.join('').includes(secret), false);
  assert.equal(seen.join('').includes('SYNTHETIC_PRIVATE_INPUT'), false);
});

test('matching worker environment delivers input to the CLI', async t => {
  const dir = await fixture(t, '');
  const marker = path.join(dir, 'received');
  await writeFile(path.join(dir, 'bwrap'), `#!${process.execPath}\nlet data=''; process.stdin.on('data', c => data += c); process.stdin.on('end', () => { require('fs').writeFileSync(process.env.SYNTHETIC_MARKER, JSON.stringify({input:data, argv:process.argv.slice(2)})); console.log(${JSON.stringify(init)}); console.log(${JSON.stringify(result)}); });\n`, {mode:0o755});
  const savedPath = process.env.PATH, savedMarker = process.env.SYNTHETIC_MARKER;
  process.env.PATH = `${dir}:${savedPath}`; process.env.SYNTHETIC_MARKER = marker;
  try {
    const transport = {available:async () => true, launch:async command => {
      const workerDir = /--worker '([^']+)'$/.exec(command)[1];
      const child = spawn(process.execPath, [new URL('./herdr-review.mjs', import.meta.url).pathname, '--worker', workerDir], {env:{...process.env}, stdio:'ignore'});
      child.unref();
    }};
    const outcome = await createHerdrReview({transport, timeoutMs:5000})('SYNTHETIC_MATCHED_INPUT', dir);
    assert.equal(outcome.ok, true);
    const received = JSON.parse(await readFile(marker, 'utf8'));
    assert.equal(received.input, 'SYNTHETIC_MATCHED_INPUT');
    assert.equal(received.argv[received.argv.indexOf('--') + 1], path.join(dir, 'claude'));
  } finally { process.env.PATH = savedPath; if (savedMarker === undefined) delete process.env.SYNTHETIC_MARKER; else process.env.SYNTHETIC_MARKER = savedMarker; }
});

test('a new pane shell environment does not block worker input while routing and authentication changes do', async t => {
  const dir = await fixture(t, '');
  const marker = path.join(dir, 'received');
  const other = await mkdtemp(path.join(os.tmpdir(), 'herdr-other-'));
  t.after(() => rm(other, {recursive:true, force:true}));
  await writeFile(path.join(other, 'claude'), '#!/bin/sh\nexit 0\n', {mode:0o755});
  const otherWrapper = await mkdtemp(path.join(os.tmpdir(), 'herdr-wrapper-'));
  t.after(() => rm(otherWrapper, {recursive:true, force:true}));
  await writeFile(path.join(otherWrapper, 'bwrap'), `#!${process.execPath}\nlet data=''; process.stdin.on('data', c => data += c); process.stdin.on('end', () => { require('fs').writeFileSync(process.env.SYNTHETIC_MARKER, data); console.log(${JSON.stringify(init)}); console.log(${JSON.stringify(result)}); });\n`, {mode:0o755});
  await writeFile(path.join(dir, 'bwrap'), `#!${process.execPath}\nlet data=''; process.stdin.on('data', c => data += c); process.stdin.on('end', () => { require('fs').writeFileSync(process.env.SYNTHETIC_MARKER, JSON.stringify({input:data, pane:process.env.HERDR_PANE_ID, tab:process.env.HERDR_TAB_ID})); console.log(${JSON.stringify(init)}); console.log(${JSON.stringify(result)}); });\n`, {mode:0o755});
  const original = { PATH: process.env.PATH, SYNTHETIC_MARKER: process.env.SYNTHETIC_MARKER, HERDR_PANE_ID: process.env.HERDR_PANE_ID, HERDR_TAB_ID: process.env.HERDR_TAB_ID, SYNTHETIC_PARENT_ONLY: process.env.SYNTHETIC_PARENT_ONLY };
  process.env.PATH = `${dir}:${original.PATH}`; process.env.SYNTHETIC_MARKER = marker;
  process.env.HERDR_PANE_ID = 'parent-pane'; process.env.HERDR_TAB_ID = 'parent-tab'; process.env.SYNTHETIC_PARENT_ONLY = '1';
  t.after(() => { for (const [key, value] of Object.entries(original)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  for (const [name, extra, expected] of [
    ['matching', {}, true],
    ['endpoint', {ANTHROPIC_BASE_URL:'https://synthetic.invalid'}, false],
    ['authentication', {ANTHROPIC_API_KEY:'synthetic-auth-change'}, false],
    ['proxy', {HTTPS_PROXY:'http://synthetic.invalid:1'}, false],
    ['provider', {CLAUDE_CODE_USE_BEDROCK:'1'}, false],
    ['telemetry', {OTEL_EXPORTER_OTLP_ENDPOINT:'http://synthetic.invalid:1'}, false],
    ['TLS', {NODE_TLS_REJECT_UNAUTHORIZED:'0'}, false],
    ['different CLI realpath', {PATH:`${other}:${process.env.PATH}`}, false],
    ['different wrapper realpath', {PATH:`${otherWrapper}:${process.env.PATH}`}, false],
    ['different HOME', {HOME:other}, false],
    ['different CLI config', {CLAUDE_CONFIG_DIR:other}, false],
    ['different shell variables and PATH with same CLI', {PATH:`${process.env.PATH}:${other}`, _: '/synthetic', OLDPWD:'/synthetic', PWD:'/synthetic', SHLVL:'9', PS1:'$ ', SYNTHETIC_PANE_ONLY:'1', SYNTHETIC_PARENT_ONLY:undefined}, true],
  ]) await t.test(name, async () => {
    await rm(marker, {force:true});
    const transport = {available:async () => true, launch:async command => {
      const child = spawn('/bin/bash', ['-c', `: shell; ${command}`], {env:{...process.env, HERDR_PANE_ID:'child-pane', HERDR_TAB_ID:'child-tab', ...extra}, stdio:'ignore'});
      child.unref();
    }};
    const outcome = await createHerdrReview({transport, timeoutMs:5000})('SYNTHETIC_INPUT', dir);
    if (expected) {
      assert.equal(outcome.ok, true);
      assert.deepEqual(JSON.parse(await readFile(marker, 'utf8')), {input:'SYNTHETIC_INPUT', pane:'child-pane', tab:'child-tab'});
    } else {
      await assert.rejects(readFile(marker), {code:'ENOENT'});
      assert.equal(outcome.reason, 'routing_environment_changed');
    }
  });
});

test('worker routing hold permits a later matching retry', async t => {
  const dir = await fixture(t, '');
  const marker = path.join(dir, 'received');
  await writeFile(path.join(dir, 'bwrap'), `#!${process.execPath}\nlet data=''; process.stdin.on('data', c => data += c); process.stdin.on('end', () => { require('fs').writeFileSync(process.env.SYNTHETIC_MARKER, data); console.log(${JSON.stringify(init)}); console.log(${JSON.stringify(result)}); });\n`, {mode:0o755});
  const saved = {PATH:process.env.PATH, SYNTHETIC_MARKER:process.env.SYNTHETIC_MARKER};
  process.env.PATH = `${dir}:${saved.PATH}`; process.env.SYNTHETIC_MARKER = marker;
  let first = true;
  try {
    const transport = {available:async () => true, launch:async command => {
      const workerDir = /--worker '([^']+)'$/.exec(command)[1];
      const child = spawn(process.execPath, [new URL('./herdr-review.mjs', import.meta.url).pathname, '--worker', workerDir], {env:{...process.env, HOME:first ? dir : process.env.HOME}, stdio:'ignore'});
      first = false; child.unref();
    }};
    const run = createHerdrReview({transport, timeoutMs:5000});
    assert.equal((await run('private', dir)).reason, 'routing_environment_changed');
    await assert.rejects(readFile(marker), {code:'ENOENT'});
    assert.equal((await run('private', dir)).ok, true);
    assert.equal(await readFile(marker, 'utf8'), 'private');
  } finally { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
});

test('fallback holds on CLI or wrapper realpath or HOME change before calling CLI', async t => {
  const dir = await fixture(t, '');
  const other = await mkdtemp(path.join(os.tmpdir(), 'herdr-fallback-'));
  t.after(() => rm(other, {recursive:true, force:true}));
  await writeFile(path.join(other, 'claude'), '#!/bin/sh\nexit 0\n', {mode:0o755});
  const otherWrapper = await mkdtemp(path.join(os.tmpdir(), 'herdr-fallback-wrapper-'));
  t.after(() => rm(otherWrapper, {recursive:true, force:true}));
  for (const bin of [dir, otherWrapper]) await writeFile(path.join(bin, 'bwrap'), '#!/bin/sh\nexit 0\n', {mode:0o755});
  const saved = {PATH:process.env.PATH, HOME:process.env.HOME};
  try {
    for (const name of ['cli', 'wrapper', 'home']) {
      process.env.PATH = `${dir}:${saved.PATH}`; process.env.HOME = saved.HOME;
      let called = false, first = true;
      const run = createHerdrReview({transport:{available:async () => {
        if (first) {
          first = false;
          if (name === 'cli') process.env.PATH = `${other}:${process.env.PATH}`;
          else if (name === 'wrapper') process.env.PATH = `${otherWrapper}:${process.env.PATH}`;
          else process.env.HOME = other;
        }
        return false;
      }}, fallback:async () => {called = true; return {stdout:'', ok:true, agentExited:true};}});
      const outcome = await run('private', dir);
      assert.equal(outcome.reason, 'routing_environment_changed', name);
      assert.equal(called, false, name);
      process.env.PATH = `${dir}:${saved.PATH}`; process.env.HOME = saved.HOME;
      assert.equal((await run('private', dir)).ok, true, name);
      assert.equal(called, true, name);
    }
  } finally { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
});

test('fallback routing mismatch holds before calling CLI', async t => {
  const dir = path.resolve(await fixture(t, ''));
  await writeFile(path.join(dir, 'bwrap'), '#!/bin/sh\nexit 0\n', {mode:0o755});
  const saved = {PATH:process.env.PATH, HOME:process.env.HOME, ANTHROPIC_BASE_URL:process.env.ANTHROPIC_BASE_URL};
  t.after(() => { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  Object.assign(process.env, {PATH:dir, HOME:dir, ANTHROPIC_BASE_URL:'https://before.invalid'});
  let availabilityChecks = 0, fallbackCalls = 0;
  const run = createHerdrReview({
    transport:{available:async () => {
      availabilityChecks++;
      process.env.ANTHROPIC_BASE_URL = 'https://after.invalid';
      return false;
    }},
    fallback:async () => {fallbackCalls++;},
  });
  assert.deepEqual(await run('private', dir), {stdout:'', ok:false, agentExited:false, reason:'routing_environment_changed'});
  assert.equal(availabilityChecks, 1);
  assert.equal(fallbackCalls, 0);
});
