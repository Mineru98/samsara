import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createReviewRunner } from './review-runner.mjs';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('./run-review.mjs', import.meta.url));
const inherited = process.env;
let home;
test.before(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'it-'));
  process.env = { HOME:home, TMPDIR:home, PATH:'/usr/bin:/bin', GIT_CONFIG_GLOBAL:'/dev/null', GIT_CONFIG_NOSYSTEM:'1', HOST_CANARY:'synthetic' };
});
test.after(async () => { process.env = inherited; await rm(home, {recursive:true,force:true}); });
async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ir-'));
  t.after(() => rm(root, { recursive: true, force: true }));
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
    resultPath: path.join(root, 'result'), input: { preview, targetSha, rules: [], sources: 'text', diffs: 'diff', instructions: 'review', context:workspace } };
  const reqFile = path.join(root, 'req');
  await writeFile(reqFile, JSON.stringify(request));
  const result = { runId: 'fixture', targetSha, coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['source'], skipped_files: [] }, findings: [] };
  const key = randomBytes(32).toString('hex');
  const keyFile = path.join(root, 'synthetic-key');
  await writeFile(keyFile, key, { mode: 0o600 });
  const socket = path.join(root, 'up');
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
  await writeFile(herdr, `#!/bin/sh\nprintf '%s\\n' "$@" >> '${commandLog}'\ncase "$1 $2" in 'tab create') printf '{"result":{"root_pane":{"pane_id":"p"}}}';; 'pane run') /bin/sh -c "$4";; *) exit 1;; esac\n`, {mode:0o700});
  const opts = { socket, model: 'fixture-model', key, herdr, workspace:'w', timeoutMs: 4000 };
  const run = async (extra={}) => {
    const { isolatedReview } = await import('./isolated-review.mjs');
    return createReviewRunner({ isolatedTab: req => isolatedReview(req, { ...opts, ...extra }) })(request);
  };
  return { root, workspace, request, reqFile, result, keyFile, key, socket, seen, run, commandLog, setAnswer: value => { answer = value; } };
}

test('explicit CLI tab uses one authenticated local review and feeds record', async t => {
  const f = await fixture(t);
  const {stdout, stderr} = await exec('/bin/sh', ['-c', 'exec "$1" "$2" --isolated-tab "$3" "$4" "$5" 3<"$6"', 'sh', process.execPath, cli, f.reqFile, f.socket, 'fixture-model', f.keyFile], {
    env: { ...process.env, PATH: `${f.root}:/usr/bin:/bin`, HOME:f.root, HERDR_WORKSPACE_ID:'w', HOST_CANARY:f.key },
  });
  const out = JSON.parse(stdout);
  assert.equal(out.state, 'completed');
  assert.equal(f.seen.length, 1);
  assert.deepEqual(f.seen[0].slice(0,3), ['POST', '/v1/chat/completions', true]);
  assert.equal(f.seen[0][3].model, 'fixture-model');
  assert.ok(f.seen[0][3].messages[1].content.includes('text'));
  assert.ok(!JSON.stringify(f.seen).includes(f.workspace));
  assert.ok(!(stdout + stderr + await readFile(f.commandLog, 'utf8') + await readFile(f.request.resultPath, 'utf8')).includes(f.key));
  assert.deepEqual(JSON.parse(await readFile(f.request.resultPath)), f.result);
  const preview = path.join(f.root, 'preview');
  await writeFile(preview, JSON.stringify(f.request.input.preview));
  const record = fileURLToPath(new URL('./issue-review.mjs', import.meta.url));
  await exec(process.execPath, [record, 'record', '--issue','514','--base','baseline','--target',f.request.targetSha,'--input',f.request.resultPath,'--run-id','fixture','--preview',preview,'--token',out.token], {cwd:f.workspace});
  await access(path.join(f.workspace,'.issue/514/evidence/review.json'));
});

test('sandbox missing: no tab, no upstream, reservation released', async t => {
  const f = await fixture(t);
  assert.deepEqual(await f.run({ wrapper: path.join(f.root,'absent') }), {state:'hold', reason:'isolated_tab_unavailable'});
  assert.equal(f.seen.length, 0);
  await assert.rejects(access(f.commandLog), {code:'ENOENT'});
  await assert.rejects(access(f.request.resultPath), {code:'ENOENT'});
});

test('ambiguous pane dispatch holds the reservation and never starts fallback', async t => {
  const f = await fixture(t);
  const ambiguous = path.join(f.root,'ambiguous');
  await writeFile(ambiguous, `#!/bin/sh\nif [ "$1" = tab ]; then printf '{"result":{"root_pane":{"pane_id":"p"}}}'; else exit 1; fi\n`, {mode:0o700});
  assert.deepEqual(await f.run({herdr:ambiguous}), {state:'hold',reason:'agent_exit_unconfirmed'});
  assert.deepEqual(await createReviewRunner()(f.request), {state:'hold',reason:'launch_conflict'});
  assert.equal(f.seen.length, 0);
});

test('sandbox client sees only runtime files and a one-use review capability', async t => {
  const f = await fixture(t);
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

test('acknowledged dispatch without an exit marker keeps the claim after timeout', async t => {
  const f = await fixture(t);
  const silent = path.join(f.root,'silent');
  await writeFile(silent, `#!/bin/sh\nif [ "$1" = tab ]; then printf '{"result":{"root_pane":{"pane_id":"p"}}}'; fi\n`, {mode:0o700});
  assert.deepEqual(await f.run({herdr:silent,timeoutMs:100}), {state:'hold',reason:'agent_exit_unconfirmed'});
  assert.deepEqual(await createReviewRunner()(f.request), {state:'hold',reason:'launch_conflict'});
  assert.equal(f.seen.length,0);
});

test('provider echo and malformed review results cannot become ready', async t => {
  for (const reply of ['key','invalid']) {
    const f = await fixture(t);
    f.setAnswer(reply === 'key' ? {...f.result, extra:f.key} : { findings:[] });
    assert.equal((await f.run()).state, 'failed');
    assert.ok(!(await readFile(f.request.resultPath,'utf8').catch(() => '')).includes(f.key));
    await assert.rejects(access(path.join(f.workspace,'.issue/review-runner/active')), {code:'ENOENT'});
  }
});
