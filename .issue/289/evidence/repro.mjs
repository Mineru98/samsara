// usage: node repro.mjs <path-to-issue-lock.mjs>
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const modulePath = path.resolve(process.argv[2]);
const { withLocks, lockPath } = await import(pathToFileURL(modulePath).href);
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lock-repro-')));
execFileSync('git', ['init', '-q', root]);
const cwd = root;
const out = (name, value) => console.log(`${name}: ${JSON.stringify(value)}`);
const run = (fn) => { try { fn(); return 'acquired'; } catch (e) { return { code: e.code, ownerState: e.ownerState, claim: e.claim ?? null }; } };

async function deadPid() {
  const p = spawn(process.execPath, ['-e', '0']);
  await new Promise((r) => p.on('exit', r));
  return p.pid;
}

{
  const key = [{ scope: 'issue', id: 1 }];
  const started = Date.now();
  const first = withLocks(key, () => new Promise((r) => setTimeout(r, 100)), { cwd });
  const second = await new Promise((resolve) => setTimeout(() => resolve(run(() => withLocks(key, () => {}, { cwd, timeoutMs: 3000 }))), 10));
  await first;
  out('async-same-key', { result: second, elapsedMs: Date.now() - started, timeoutMs: 3000 });
}

{
  const a = [{ scope: 'issue', id: 2 }];
  const b = [{ scope: 'issue', id: 3 }];
  let child;
  withLocks(a, () => {
    child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
    child.unref();
  }, { cwd });
  const fileB = lockPath(b[0], { cwd });
  let record;
  withLocks(b, () => { record = JSON.parse(fs.readFileSync(fileB, 'utf8')); }, { cwd });
  fs.mkdirSync(path.dirname(fileB), { recursive: true });
  fs.writeFileSync(fileB, JSON.stringify({ ...record, pid: await deadPid() }));
  out('child-of-lock-A-blocks-lock-B', run(() => withLocks(b, () => {}, { cwd, timeoutMs: 300 })));
  process.kill(child.pid, 'SIGKILL');
}

{
  const key = [{ scope: 'issue', id: 4 }];
  const file = lockPath(key[0], { cwd });
  let record;
  withLocks(key, () => { record = JSON.parse(fs.readFileSync(file, 'utf8')); }, { cwd });
  const dead = await deadPid();
  fs.writeFileSync(file, JSON.stringify({ ...record, pid: dead, token: 'dead-owner' }));
  const claim = `${file}.reclaim-dead-owner`;
  fs.writeFileSync(claim, JSON.stringify({ ...record, pid: await deadPid(), token: 'dead-claimant' }));
  const tmp = `${file}.crashed-waiter.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ ...record, pid: await deadPid(), token: 'crashed-waiter' }));
  out('stale-claim-left-by-crashed-reclaimer', run(() => withLocks(key, () => {}, { cwd, timeoutMs: 300 })));
  out('leftover-files', fs.readdirSync(path.dirname(file)).filter((f) => f.startsWith('issue-4.lock.')));
}

fs.rmSync(root, { recursive: true, force: true });
