import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import { access, chmod, mkdtemp, mkdir, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createReviewRunner } from './review-runner.mjs';
import { isolatedReview, sandboxCommand } from './isolated-review.mjs';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('./run-review.mjs', import.meta.url));
const inherited = process.env;
let home, sandboxAvailable;
test.before(async () => {
  home = await mkdtemp(path.join(await realpath('/tmp'), 'it-'));
  process.env = { HOME:home, TMPDIR:home, PATH:'/usr/bin:/bin', GIT_CONFIG_GLOBAL:'/dev/null', GIT_CONFIG_NOSYSTEM:'1', HOST_CANARY:'synthetic' };
  sandboxAvailable = false;
  if (process.platform === 'linux') {
    const socket = path.join(home, 'probe.sock');
    const server = http.createServer();
    await new Promise((resolve, reject) => server.once('error', reject).listen(socket, resolve));
    try { await sandboxCommand(socket); sandboxAvailable = true; }
    catch {} finally { await new Promise(resolve => server.close(resolve)); }
  }
  if (inherited.SAMSARA_REQUIRE_ISOLATED_TAB === '1') assert.ok(sandboxAvailable, 'Linux isolated-tab integration is required');
});

async function unavailable(f, outcome) {
  assert.deepEqual(outcome, {state:'hold', reason:'isolated_tab_unavailable'});
  assert.equal(f.seen.length, 0);
  for (const name of [f.commandLog, f.request.resultPath, f.claim]) await assert.rejects(access(name), {code:'ENOENT'});
}
test.after(async () => { process.env = inherited; await rm(home, {recursive:true,force:true}); });
async function fixture(t, paneRun = '/bin/sh -c "$4"') {
  const root = await mkdtemp(path.join(home, 'ir-'));
  const workspace = path.join(root, 'repo');
  await mkdir(workspace);
  const git = async (...args) => (await exec('git', args, { cwd: workspace })).stdout.trim();
  await git('init', '-q');
  await writeFile(path.join(workspace, 'source'), 'text\n');
  await git('add', 'source');
  await git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture');
  await git('branch', 'baseline');
  const targetSha = await git('rev-parse', 'HEAD');
  const preview = { to: targetSha, merge_base: targetSha, reviewable_count: 1, reviewable_files: [{ path: 'source' }] };
  const request = { issue: 514, host: 'claude', runId: 'fixture', targetSha, workspaceId: 'w', workspacePath: workspace,
    resultPath: path.join(root, 'result'), input: { preview, targetSha, rules: 'Review changed lines', sources: 'text', diffs: 'diff', instructions: 'review',
      context:{workspacePath:workspace, issueSummary:'Protect the session', acceptanceCriteria:['Do not expose account files']} } };
  const reqFile = path.join(root, 'req');
  await writeFile(reqFile, JSON.stringify(request));
  const result = { runId: 'fixture', targetSha, coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['source'], skipped_files: [] }, findings: [] };
  const key = randomBytes(32).toString('hex');
  const keyFile = path.join(root, 'synthetic-key');
  await writeFile(keyFile, key, { mode: 0o600 });
  const gateway = path.join(root, 'gateway');
  await mkdir(gateway, {mode:0o700});
  const socket = path.join(gateway, 'up');
  const seen = [];
  let answer = result;
  const server = http.createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    seen.push([req.method, req.url, req.headers.authorization === `Bearer ${key}`, JSON.parse(body)]);
    res.setHeader('x-private', key);
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }));
  });
  await new Promise(resolve => server.listen(socket, resolve));
  t.after(() => server.close());
  const herdr = path.join(root, 'herdr');
  const commandLog = path.join(root, 'calls');
  await writeFile(herdr, `#!/bin/sh
root=\${0%/*}
printf '%s\\n' "$@" >> "$root/calls"
case "$1 $2" in
  'tab create') if test -f "$root/pause-create"; then while test -f "$root/pause-create"; do /bin/sleep 0.02; done; fi
    printf '{"result":{"tab":{"workspace_id":"w","tab_id":"t","label":"%s"},"root_pane":{"pane_id":"p","tab_id":"t"}}}' "$8" > "$root/tab-info"
    if test -f "$root/lose-create"; then printf '{'; else /bin/cat "$root/tab-info"; fi;;
  'tab list') test ! -f "$root/list-error" || exit 1
    /usr/bin/node -e 'const fs=require("node:fs"), p=process.argv[1]; const tabs=[{workspace_id:"w",tab_id:"unrelated",label:"other"}]; if(fs.existsSync(p)) tabs.push(JSON.parse(fs.readFileSync(p)).result.tab);console.log(JSON.stringify({result:{tabs}}))' "$root/tab-info";;
  'pane run') ${paneRun};;
  'tab get') if test -f "$root/closed"; then printf '{"error":{"code":"tab_not_found"}}' >&2; exit 1; fi; /bin/cat "$root/tab-info";;
  'tab close') test "$3" = t && test ! -f "$root/close-error" && rm "$root/tab-info" && touch "$root/closed";;
  *) exit 1;;
esac\n`, {mode:0o700});
  process.env.HERDR_SOCKET_PATH = socket; // Stable synthetic endpoint for the Herdr double.
  const opts = { socket, model: 'fixture-model', key, herdr, workspace:'w', timeoutMs: 4000 };
  const run = (extra={}) => createReviewRunner({
    isolatedTab: (req, claim, saveOwner) => isolatedReview(req, { claim, saveOwner, ...opts, ...extra }),
  })(request);
  const claim = path.join(workspace,'.issue/review-runner/active');
  const recheck = async token => JSON.parse((await exec(process.execPath, [cli, 'recheck-isolated-tab', reqFile, token],
    {env:{...process.env, PATH:`${root}:/usr/bin:/bin`, HERDR_WORKSPACE_ID:'w'}})).stdout);
  return { root, workspace, request, reqFile, result, keyFile, key, socket, seen, run, recheck, claim, commandLog, setAnswer: value => { answer = value; } };
}

const binary = inherited.SAMSARA_TEST_HERDR_BINARY;
async function privateHerdr(t, f, env) {
  assert.ok(path.isAbsolute(binary) && sandboxAvailable);
  Object.assign(env, {HOME:f.root, SHELL:'/bin/sh', TERM:'xterm-256color', XDG_RUNTIME_DIR:f.root, HERDR_SOCKET_PATH:path.join(f.root,'herdr.sock')});
  const server = spawn(binary, ['server'], {cwd:f.root, env, stdio:'ignore'});
  const stopped = once(server, 'exit');
  t.after(async () => { server.kill(); await stopped; });
  for (let i = 0; i < 100; ++i) {
    if (await access(env.HERDR_SOCKET_PATH).then(() => true, () => false)) break;
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  const call = async args => JSON.parse((await exec(binary, args, {env, cwd:f.root, timeout:3000})).stdout).result;
  const {workspace} = await call(['workspace','create','--cwd',f.root]);
  env.HERDR_WORKSPACE_ID = f.request.workspaceId = workspace.workspace_id;
  await writeFile(f.reqFile, JSON.stringify(f.request));
  return {call, listTabs:async () => (await call(['tab','list','--workspace',workspace.workspace_id])).tabs.map(tab => tab.tab_id)};
}

test('explicit CLI tab uses one authenticated local review and feeds record', async t => {
  const f = await fixture(t);
  const env = { ...process.env, PATH: `${f.root}:/usr/bin:/bin`, HOME:f.root, HERDR_WORKSPACE_ID:'w' };
  let listTabs, before;
  if (binary && sandboxAvailable) {
    ({listTabs} = await privateHerdr(t, f, env));
    await rm(path.join(f.root,'herdr'));
    await symlink(binary, path.join(f.root,'herdr'));
    before = await listTabs();
  }
  const {stdout, stderr} = await exec('/bin/sh', ['-c', 'exec "$1" "$2" --isolated-tab "$3" "$4" "$5" 3<"$6"', 'sh', process.execPath, cli, f.reqFile, f.socket, 'fixture-model', f.keyFile], {
    env: {...env, HOST_CANARY:f.key}, timeout:15000,
  });
  const out = JSON.parse(stdout);
  if (!sandboxAvailable) {
    await unavailable(f, out);
    t.diagnostic('isolated_tab_unavailable; no gateway request, tab, or reservation');
    return;
  }
  assert.equal(out.state, 'completed');
  const {recheckToken} = JSON.parse(await readFile(path.join(f.claim, 'tab-pending.json')));
  const replay = await exec(process.execPath, [cli, 'recheck-isolated-tab', f.reqFile, recheckToken], {env});
  assert.deepEqual(JSON.parse(replay.stdout), out);
  const commands = binary ? '' : await readFile(f.commandLog, 'utf8');
  if (binary) assert.deepEqual(await listTabs(), before);
  else assert.match(commands, /tab\nclose\nt\n$/);
  assert.equal(f.seen.length, 1);
  assert.deepEqual(f.seen[0].slice(0,3), ['POST', '/v1/chat/completions', true]);
  assert.equal(f.seen[0][3].model, 'fixture-model');
  const payload = JSON.parse(f.seen[0][3].messages[1].content);
  assert.equal(payload.sources, 'text');
  assert.deepEqual(payload.context, {issueSummary:'Protect the session', acceptanceCriteria:['Do not expose account files']});
  assert.ok(!JSON.stringify(f.seen).includes(f.workspace));
  assert.ok(!(stdout + stderr + commands + await readFile(f.request.resultPath, 'utf8')).includes(f.key));
  assert.deepEqual(JSON.parse(await readFile(f.request.resultPath)), f.result);
  const preview = path.join(f.root, 'preview');
  await writeFile(preview, JSON.stringify(f.request.input.preview));
  const record = fileURLToPath(new URL('./issue-review.mjs', import.meta.url));
  await exec(process.execPath, [record, 'record', '--issue','514','--base','baseline','--target',f.request.targetSha,'--input',f.request.resultPath,'--run-id','fixture','--preview',preview,'--token',out.token], {cwd:f.workspace});
  const saved = JSON.parse(await readFile(path.join(f.workspace,'.issue/514/evidence/review.json'), 'utf8'));
  assert.equal(saved.status, 'reviewed');
  assert.equal(saved.reviewedSha, f.request.targetSha);
  await assert.rejects(access(f.claim), {code:'ENOENT'});
  t.diagnostic(`${binary ? 'private Herdr server' : 'Herdr double'}; one gateway request, owned tab closed, record verified`);
});

if (binary) for (const lost of ['create', 'dispatch']) test(`private Herdr reconciles lost ${lost} reply`, async t => {
  const f = await fixture(t);
  if (!sandboxAvailable) return unavailable(f, await f.run());
  const env = {...process.env, PATH:`${f.root}:/usr/bin:/bin`};
  const {call, listTabs} = await privateHerdr(t, f, env);
  const before = await listTabs();
  const real = path.join(f.root, 'real-herdr');
  await symlink(binary, real);
  await writeFile(path.join(f.root, 'herdr'), `#!/bin/sh\nreal=\"\${0%/*}/real-herdr\"\n${lost === 'create'
    ? 'if test "$1 $2" = "tab create"; then "$real" "$@" >/dev/null && printf "{"; exit; fi'
    : 'if test "$1 $2" = "pane run"; then "$real" pane run "$3" true >/dev/null; exit 1; fi'}\nexec "$real" "$@"\n`);
  const {stdout} = await exec('/bin/sh', ['-c', 'exec "$1" "$2" --isolated-tab "$3" "$4" fixture-model 3<"$5"', 'sh', process.execPath, cli, f.reqFile, f.socket, f.keyFile], {env});
  const out = JSON.parse(stdout);
  if (lost === 'create') assert.deepEqual(out, {state:'hold', reason:'isolated_tab_unavailable'});
  else {
    assert.equal(out.reason, 'agent_exit_unconfirmed');
    assert.ok(!before.includes(out.tabId) && (await listTabs()).includes(out.tabId));
    const recheck = async () => JSON.parse((await exec(process.execPath, [cli,'recheck-isolated-tab', f.reqFile, out.recheckToken], {env})).stdout);
    assert.deepEqual(await recheck(), out);
    await call(['tab','close',out.tabId]);
    assert.deepEqual(await recheck(), {state:'failed',reason:'isolated_tab_failed'});
  }
  assert.deepEqual(await listTabs(), before);
  await assert.rejects(access(f.claim), {code:'ENOENT'});
  assert.equal(f.seen.length, 0);
});

if (binary) test('private Herdr stays unchanged when its live socket has no CLI on PATH', async t => {
  const f = await fixture(t);
  if (!sandboxAvailable) return unavailable(f, await f.run());
  const env = {...process.env};
  const {listTabs} = await privateHerdr(t, f, env);
  const before = await listTabs();
  const bin = path.join(f.root, 'bin');
  await mkdir(bin);
  await symlink('/usr/bin/git', path.join(bin, 'git'));
  const {stdout} = await exec('/bin/sh', ['-c', 'exec "$1" "$2" --isolated-tab "$3" "$4" fixture-model 3<"$5"', 'sh', process.execPath, cli, f.reqFile, f.socket, f.keyFile], {env:{...env, PATH:bin}});
  await unavailable(f, JSON.parse(stdout));
  assert.deepEqual(await listTabs(), before);
});

test('sandbox missing: no tab, no upstream, reservation released', async t => {
  const f = await fixture(t);
  assert.deepEqual(await f.run({ wrapper: path.join(f.root,'absent') }), {state:'hold', reason:'isolated_tab_unavailable'});
  assert.equal(f.seen.length, 0);
  await assert.rejects(access(f.commandLog), {code:'ENOENT'});
  await assert.rejects(access(f.request.resultPath), {code:'ENOENT'});
});

test('ambiguous pane dispatch holds the reservation and never starts fallback', async t => {
  const f = await fixture(t, 'exit 1');
  const out = await f.run();
  if (!sandboxAvailable) return unavailable(f, out);
  assert.equal(out.reason, 'agent_exit_unconfirmed');
  assert.equal(out.paneId, 'p');
  assert.deepEqual(await createReviewRunner()(f.request), {state:'hold',reason:'launch_conflict'});
  assert.equal(f.seen.length, 0);
});

test('sandbox client sees only runtime files and a one-use review capability', async t => {
  const f = await fixture(t);
  if (!sandboxAvailable) return unavailable(f, await f.run());
  const listener = http.createServer((req,res) => res.end());
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  t.after(() => listener.close());
  const probe = path.join(f.root,'probe.mjs');
  const hidden = [f.workspace, f.root, f.keyFile, f.socket, '/proc','/home','/run','/tmp','/usr/bin/env'];
  await writeFile(probe, `
    import assert from 'node:assert/strict';
    import {existsSync} from 'node:fs';
    import http from 'node:http';
    assert.ok(${JSON.stringify(hidden)}.every(p => !existsSync(p)));
    assert.ok(!process.env.HOME && !process.env.PATH && !process.env.HOST_CANARY);
    assert.ok(!process.stdin.isTTY && !process.stdout.isTTY && !process.stderr.isTTY);
    await assert.rejects(new Promise((resolve,reject) => http.get({host:'127.0.0.1',port:${listener.address().port}},resolve).on('error',reject)));
    function call(path, body) {
      return new Promise((resolve,reject) => {
        const req = http.request({socketPath:'/review.sock',method:'POST',path}, async res => {
          assert.equal(res.headers['x-private'], undefined);
          let data = ''; for await (const chunk of res) data += chunk;
          resolve([res.statusCode,data]);
        }); req.on('error',reject); req.end(body);
      });
    }
    assert.equal((await call('/other'))[0],403);
    assert.equal((await call('/review','different prompt'))[0],403);
    const [status,data] = await call('/review');
    assert.equal(status,200);
    assert.equal((await call('/review'))[0],403);
    process.stdout.write(data);
  `);
  assert.equal((await f.run({worker:probe})).state,'completed');
  assert.equal(f.seen.length,1);
  assert.deepEqual(JSON.parse(await readFile(f.request.resultPath)),f.result);
});

test('timeout revokes relay but retains owned tab and late exit evidence until recheck', async t => {
  const f = await fixture(t, 'true');
  const out = await f.run({timeoutMs:100});
  if (!sandboxAvailable) return unavailable(f, out);
  assert.equal(out.state, 'hold');
  assert.equal(out.reason, 'agent_exit_unconfirmed');
  assert.equal(out.paneId, 'p');
  assert.equal(out.tabId, 't');
  assert.deepEqual(await createReviewRunner()(f.request), {state:'hold',reason:'launch_conflict'});
  assert.equal(f.seen.length,0);
  assert.ok(!(await readdir(home)).some(name => name.startsWith('irt-')));
  assert.deepEqual(await f.recheck(out.recheckToken), out);
  assert.doesNotMatch(await readFile(f.commandLog,'utf8'), /tab\nclose\n/);
  assert.equal((await f.recheck('not-owner')).reason, 'ownership_invalid');
  await rm(path.join(f.root,'tab-info'));
  await writeFile(path.join(f.root,'closed'), '');
  // No exit marker ever arrives. Only an observation on the original server counts.
  const other = http.createServer();
  process.env.HERDR_SOCKET_PATH = path.join(f.root, 'other-server');
  await new Promise(resolve => other.listen(process.env.HERDR_SOCKET_PATH, resolve));
  t.after(() => other.close());
  assert.equal((await f.recheck(out.recheckToken)).state, 'hold');
  process.env.HERDR_SOCKET_PATH = f.socket;
  assert.deepEqual(await f.recheck(out.recheckToken), {state:'failed',reason:'isolated_tab_failed'});
  assert.doesNotMatch(await readFile(f.commandLog,'utf8'), /tab\nclose\n/);
  await assert.rejects(access(f.claim), {code:'ENOENT'});
  assert.equal(await readFile(f.request.resultPath,'utf8'), '');
});

test('signal exit is recoverable without replacing the exit marker or deleting the delayed result', async t => {
  const f = await fixture(t);
  const worker = path.join(f.root, 'signal.mjs');
  await writeFile(worker, "process.kill(process.pid, 'SIGTERM')");
  const out = await f.run({worker});
  if (!sandboxAvailable) return unavailable(f, out);
  assert.equal(out.reason, 'agent_exit_unconfirmed');
  await writeFile(f.request.resultPath, 'keep this file');
  assert.deepEqual(await f.recheck(out.recheckToken), {state:'failed',reason:'isolated_tab_failed'});
  assert.equal(await readFile(f.request.resultPath,'utf8'), 'keep this file');
  assert.match(await readFile(f.commandLog,'utf8'), /tab\nclose\nt\n$/);
});

test('lost creation reply reconciles by label before releasing the claim', async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.root,'lose-create'), '');
  const out = await f.run();
  if (!sandboxAvailable) return unavailable(f, out);
  assert.deepEqual(out, {state:'hold',reason:'isolated_tab_unavailable'});
  await assert.rejects(access(path.join(f.root,'tab-info')), {code:'ENOENT'});
  assert.doesNotMatch(await readFile(f.commandLog,'utf8'), /pane\nrun|close\nunrelated/);
  await assert.rejects(access(f.claim), {code:'ENOENT'});
});

test('unconfirmed creation cleanup stays reserved until the owned tab is closed', async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.root,'lose-create'), '');
  await writeFile(path.join(f.root,'close-error'), '');
  const out = await f.run();
  if (!sandboxAvailable) return unavailable(f, out);
  assert.equal(out.reason, 'isolated_tab_cleanup_pending');
  assert.deepEqual(await createReviewRunner()(f.request), {state:'hold',reason:'launch_conflict'});
  await rm(path.join(f.root,'close-error'));
  assert.deepEqual(await f.recheck(out.recheckToken), {state:'hold',reason:'isolated_tab_unavailable'});
  await assert.rejects(access(f.claim), {code:'ENOENT'});
  assert.equal(f.seen.length, 0);
});

for (const field of ['diffs', 'rules']) test(`missing or empty ${field} stops before tab creation`, async t => {
  const f = await fixture(t);
  for (const value of [undefined, null, '', '  ', [], {}]) {
    f.request.input[field] = value;
    await unavailable(f, await f.run());
  }
});

test('Herdr preflight needs a working CLI and valid workspace inventory before creating a tab', async t => {
  const f = await fixture(t);
  await unavailable(f, await f.run({herdr:path.join(f.root, 'missing-herdr')}));
  await writeFile(path.join(f.root, 'list-error'), '');
  const out = await f.run();
  if (!sandboxAvailable) return unavailable(f, out);
  assert.deepEqual(out, {state:'hold', reason:'isolated_tab_unavailable'});
  assert.equal(await readFile(f.commandLog, 'utf8'), 'tab\nlist\n--workspace\nw\n');
  assert.equal(f.seen.length, 0);
  for (const p of [f.claim, f.request.resultPath]) await assert.rejects(access(p), {code:'ENOENT'});
});

test('only the ready owner can replay the same completed result until discard', async t => {
  const f = await fixture(t);
  const out = await createReviewRunner({isolatedTab:async () => ({state:'exited', output:JSON.stringify(f.result)})})(f.request);
  assert.equal(out.state, 'completed');
  const {recheckToken} = JSON.parse(await readFile(path.join(f.claim, 'tab-pending.json')));
  assert.equal((await f.recheck('wrong-token')).reason, 'ownership_invalid');
  await writeFile(f.reqFile, JSON.stringify({...f.request, runId:'other'}));
  assert.equal((await f.recheck(recheckToken)).reason, 'ownership_invalid');
  await writeFile(f.reqFile, JSON.stringify(f.request));
  for (let i = 0; i < 2; i++) assert.deepEqual(await f.recheck(recheckToken), out);
  const {stdout} = await exec(process.execPath, [cli,'discard-completed', f.reqFile, out.token]);
  assert.deepEqual(JSON.parse(stdout), {state:'discarded'});
  await assert.rejects(access(f.claim), {code:'ENOENT'});
});

async function interruptLauncher(t, f, phase) {
  const child = spawn('/bin/sh', ['-c', 'exec "$1" "$2" --isolated-tab "$3" "$4" fixture-model 3<"$5"', 'sh', process.execPath, cli, f.reqFile, f.socket, f.keyFile],
    {env:{...process.env, TMPDIR:f.root, PATH:`${f.root}:/usr/bin:/bin`, HERDR_WORKSPACE_ID:'w'}, stdio:'ignore'});
  const stopped = once(child, 'exit');
  t.after(async () => { child.kill(); await stopped; });
  for (let i=0; i<150 && !(await readFile(f.commandLog,'utf8').catch(() => '')).includes(phase); i++) {
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  assert.ok((await readFile(f.commandLog,'utf8')).includes(phase));
  const {recheckToken} = JSON.parse(await readFile(path.join(f.claim,'tab-pending.json')));
  assert.deepEqual(await f.recheck(recheckToken), {state:'hold', reason:'launch_in_progress'});
  child.kill('SIGKILL'); await stopped;
  return recheckToken;
}

test('parent death during creation cannot release ahead of a delayed Herdr mutation', async t => {
  const f = await fixture(t);
  if (!sandboxAvailable) return unavailable(f, await f.run());
  const pause = path.join(f.root, 'pause-create');
  await writeFile(pause, '');
  let token;
  try {
    token = await interruptLauncher(t, f, 'tab\ncreate\n');
    assert.equal((await f.recheck(token)).reason, 'isolated_tab_cleanup_pending');
    assert.deepEqual(await createReviewRunner()(f.request), {state:'hold',reason:'launch_conflict'});
  } finally { await rm(pause, {force:true}); }
  for (let i=0; i<100 && !await access(path.join(f.root,'tab-info')).then(() => true, () => false); i++) await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(await f.recheck(token), {state:'hold',reason:'isolated_tab_unavailable'});
  assert.match(await readFile(f.commandLog,'utf8'), /tab\nclose\nt\n$/);
  await assert.rejects(access(f.claim), {code:'ENOENT'});
});

test('recheck releases the reservation after the final validator dies', async t => {
  const f = await fixture(t);
  if (!sandboxAvailable) return unavailable(f, await f.run());
  const pause = path.join(f.root, 'pause-git');
  await writeFile(pause, '');
  await writeFile(path.join(f.root, 'git'), `#!/bin/sh\nroot=\${0%/*}\nif test -s "$root/result" && test -f "$root/pause-git"; then\n  printf 'validating\\n' >> "$root/calls"\n  while test -f "$root/pause-git"; do /bin/sleep 0.02; done\nfi\nexec /usr/bin/git "$@"\n`, {mode:0o700});
  let token;
  try { token = await interruptLauncher(t, f, 'validating\n'); }
  finally { await rm(pause, {force:true}); }
  assert.deepEqual(await f.recheck(token), {state:'failed', reason:'isolated_tab_failed'});
  await assert.rejects(access(f.claim), {code:'ENOENT'});
  assert.equal(f.seen.length, 1);
});

test('owner recovers after the launching CLI dies without returning a token', async t => {
  const f = await fixture(t, 'true');
  if (!sandboxAvailable) return unavailable(f, await f.run());
  const preserved = path.join(f.root, 'irt-unrelated');
  await mkdir(preserved);
  const recheckToken = await interruptLauncher(t, f, 'pane\nrun\n');
  await rm(f.request.resultPath);
  await writeFile(f.request.resultPath, 'replacement after parent exit');
  assert.equal((await f.recheck(recheckToken)).reason, 'agent_exit_unconfirmed');
  await rm(path.join(f.root,'tab-info'));
  await writeFile(path.join(f.root,'closed'), '');
  assert.deepEqual(await f.recheck(recheckToken), {state:'failed',reason:'isolated_tab_failed'});
  assert.equal(await readFile(f.request.resultPath, 'utf8'), 'replacement after parent exit');
  await assert.rejects(access(f.claim), {code:'ENOENT'});
  assert.deepEqual((await readdir(f.root)).filter(name => name.startsWith('irt-')), ['irt-unrelated']);
});

for (const replace of [false, true]) test(`collection respects a ${replace ? 'reassigned' : 'missing'} reservation`, async t => {
  const f = await fixture(t);
  const outcome = await createReviewRunner({ isolatedTab: async () => {
    await rename(f.request.resultPath, path.join(f.root, 'original'));
    if (replace) await writeFile(f.request.resultPath, 'another reservation', {mode:0o600});
    return {state:'exited', output:JSON.stringify(f.result)};
  } })(f.request);
  assert.deepEqual(outcome, {state:'failed', reason:'result_reservation_lost'});
  if (replace) assert.equal(await readFile(f.request.resultPath, 'utf8'), 'another reservation');
  else await assert.rejects(access(f.request.resultPath), {code:'ENOENT'});
  await assert.rejects(access(f.claim), {code:'ENOENT'});
});

test('private gateway must also have a protected directory chain', async t => {
  const f = await fixture(t);
  await chmod(f.root, 0o770);
  await unavailable(f, await f.run());
});

test('unstructured context and a workspace path in the summary are not sent', async t => {
  const f = await fixture(t);
  for (const context of [f.workspace, {issueSummary:f.workspace, acceptanceCriteria:[]}]) {
    f.request.input.context = context;
    await unavailable(f, await f.run());
  }
});

test('non-bearer punctuation is refused before contacting the gateway', async t => {
  const f = await fixture(t);
  for (const suffix of ['"', '\\']) await unavailable(f, await f.run({key:f.key + suffix}));
});

test('unconfirmed tab ownership keeps cleanup pending without closing another tab', async t => {
  const f = await fixture(t, '/bin/sh -c "$4" && mv "$root/tab-info" "$root/saved-tab"');
  const out = await f.run();
  if (!sandboxAvailable) return unavailable(f, out);
  assert.equal(out.reason, 'isolated_tab_cleanup_pending');
  assert.deepEqual(await f.recheck(out.recheckToken), out);
  assert.doesNotMatch(await readFile(f.commandLog, 'utf8'), /tab\nclose\n/);
  await rename(path.join(f.root,'saved-tab'), path.join(f.root,'tab-info'));
  assert.deepEqual(await f.recheck(out.recheckToken), {state:'failed', reason:'isolated_tab_failed'});
  assert.match(await readFile(f.commandLog, 'utf8'), /tab\nclose\nt\n$/);
});

test('confirmed exit with unavailable output closes the owned tab and releases the claim', async t => {
  const f = await fixture(t, '/bin/sh -c "$4" && rm "$root/repo/.issue/review-runner/active"/review-*/out');
  const out = await f.run();
  if (!sandboxAvailable) return unavailable(f, out);
  assert.equal(f.seen.length, 1);
  assert.deepEqual(out, {state:'failed', reason:'isolated_tab_failed'});
  assert.match(await readFile(f.commandLog, 'utf8'), /tab\nclose\nt\n$/);
  await assert.rejects(access(f.claim), {code:'ENOENT'});
});

test('provider echo and malformed review results cannot become ready', async t => {
  for (const reply of ['key','invalid']) {
    const f = await fixture(t);
    f.setAnswer(reply === 'key' ? {...f.result, extra:f.key} : { findings:[] });
    const outcome = await f.run();
    if (!sandboxAvailable) { await unavailable(f, outcome); continue; }
    assert.equal(outcome.state, 'failed');
    assert.ok(!(await readFile(f.request.resultPath,'utf8').catch(() => '')).includes(f.key));
    await assert.rejects(access(path.join(f.workspace,'.issue/review-runner/active')), {code:'ENOENT'});
  }
});
