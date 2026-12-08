import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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

test('real Codex initializes in a network-isolated synthetic repository', { timeout: 15000 }, async (t) => {
  const f = await sandboxFixture(t);
  if (!f) return;
  const codex = spawnSync('which', ['codex'], { encoding: 'utf8' });
  if (codex.status !== 0) return t.skip('Codex CLI is unavailable');
  const git = spawnSync('git', ['-C', f.cwd, 'init', '-q']);
  assert.equal(git.status, 0);
  const result = await runHelper(t, f, {
    host: codex.stdout.trim(),
    args: ['exec', '--ignore-user-config', '--ignore-rules', '--ephemeral', '-s', 'read-only', '-c', 'approval_policy="never"', '-'],
    input: 'Review synthetic input only.\n',
  }, ({ stderr, messages }) => /OpenAI Codex v/.test(stderr) || /"exit"/.test(messages));
  assert.match(result.stderr, /OpenAI Codex v/);
  assert.doesNotMatch(result.stderr, /failed to initialize in-process app-server client/);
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
