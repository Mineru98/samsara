import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const helper = fileURLToPath(new URL('./review-tab-helper.mjs', import.meta.url));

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
