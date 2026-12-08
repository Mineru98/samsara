import { spawn } from 'node:child_process';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { codexConfig } from './codex-config.mjs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const [socketPath, token] = process.argv.slice(2);
const socket = net.createConnection(socketPath);
socket.on('error', () => { process.exitCode = 1; socket.destroy(); });
socket.on('connect', () => socket.write(`${JSON.stringify({ token })}\n`));
let buffer = '';
socket.on('data', (chunk) => {
  buffer += chunk;
  const end = buffer.indexOf('\n');
  if (end < 0) return;
  socket.removeAllListeners('data');
  const { bwrap, host, hostKind, args, cwd, input, preparedConfig, protectedValues = [], bindAuth, authVersion, secretNames = [], codexHome: selectedHome, environment } = JSON.parse(buffer.slice(0, end));
  const codexHome = selectedHome || process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  let configToml, authFd, authData, nullFd, authExists = false;
  const authPath = path.join(codexHome, 'auth.json');
  try {
    if (hostKind === 'codex') {
      if (preparedConfig === undefined) {
        const config = codexConfig(codexHome);
        configToml = config.toml;
        protectedValues.push(...config.protectedValues);
      } else if (typeof preparedConfig === 'string') configToml = preparedConfig;
      else throw new Error('Invalid prepared configuration');
      let auth;
      try { auth = lstatSync(authPath); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      authExists = Boolean(auth);
      if (auth && !auth.isFile()) throw new Error('Unsupported authentication file');
      if (bindAuth !== false && auth) {
        authFd = openSync(authPath, constants.O_RDONLY | constants.O_NOFOLLOW);
        auth = fstatSync(authFd);
        if (!auth.isFile()) throw new Error('Unsupported authentication file');
      }
      if (authVersion !== undefined) {
        const current = auth ? [auth.dev, auth.ino, auth.size, auth.mtimeMs, auth.ctimeMs] : null;
        if (JSON.stringify(current) !== JSON.stringify(authVersion)) throw new Error('Authentication changed');
      }
      if (authFd !== undefined) {
        if (auth.size > 1024 * 1024) throw new Error('Unsupported authentication file');
        authData = readFileSync(authFd);
        const after = fstatSync(authFd);
        if (authData.length !== auth.size || JSON.stringify([after.dev, after.ino, after.size, after.mtimeMs, after.ctimeMs]) !== JSON.stringify([auth.dev, auth.ino, auth.size, auth.mtimeMs, auth.ctimeMs])) throw new Error('Authentication changed');
      }
      nullFd = openSync('/dev/null', 'r');
    }
  }
  catch {
    if (authFd !== undefined) closeSync(authFd);
    if (nullFd !== undefined) closeSync(nullFd);
    process.stderr.write('Unsupported or unreadable Codex model/provider configuration; review not started.\n');
    socket.end(`${JSON.stringify({ exit: 1 })}\n`);
    return;
  }
  const runtime = hostKind === 'codex'
    ? ['--perms', '0700', '--tmpfs', '/dev/shm', ...(authData === undefined ? [] : ['--perms', '0600', '--ro-bind-data', '3', '/dev/shm/auth.json']), ...(authExists ? ['--perms', '000', '--ro-bind-data', '4', authPath] : ['--perms', '0700', '--tmpfs', codexHome]), '--perms', '0600', '--ro-bind-data', '5', '/dev/shm/config.toml', '--setenv', 'CODEX_HOME', '/dev/shm']
    : [];
  const child = spawn(bwrap, ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--unshare-pid', '--die-with-parent', ...runtime, '--chdir', cwd, '--', host, ...args], { detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', hostKind === 'codex' || secretNames.length ? 'ignore' : 'inherit', authData === undefined ? 'ignore' : 'pipe', nullFd ?? 'ignore', hostKind === 'codex' ? 'pipe' : 'ignore'], env: environment });
  if (authFd !== undefined) closeSync(authFd);
  if (nullFd !== undefined) closeSync(nullFd);
  if (authData !== undefined) { child.stdio[3].on('error', () => {}); child.stdio[3].end(authData); }
  if (hostKind === 'codex') { child.stdio[5].on('error', () => {}); child.stdio[5].end(configToml); }
  socket.once('close', () => {
    try {
      if (process.platform === 'win32') child.kill('SIGKILL');
      else if (child.pid) process.kill(-child.pid, 'SIGKILL');
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  });
  const output = [];
  let outputSize = 0;
  child.stdout.on('data', (data) => {
    if (hostKind === 'codex' || secretNames.length) {
      outputSize += data.length;
      if (outputSize > 1024 * 1024) { child.kill('SIGKILL'); return; }
      output.push(data);
    } else {
      process.stdout.write(data);
      socket.write(`${JSON.stringify({ stdout: data.toString('base64') })}\n`);
    }
  });
  child.on('error', () => socket.end(`${JSON.stringify({ exit: null })}\n`));
  child.on('close', (code, signal) => {
    if (hostKind === 'codex' || secretNames.length) {
      const data = Buffer.concat(output);
      const secrets = [...protectedValues, ...secretNames.map((name) => environment?.[name])].filter((value) => typeof value === 'string' && value.length > 0);
      let parsed;
      try { parsed = JSON.parse(data.toString('utf8')); } catch { return socket.end(`${JSON.stringify({ exit: 1 })}\n`); }
      const pending = [parsed];
      let leaked = secrets.some((secret) => data.includes(Buffer.from(secret)));
      while (!leaked && pending.length) {
        const value = pending.pop();
        if (typeof value === 'string') leaked = secrets.some((secret) => value.includes(secret));
        else if (value && typeof value === 'object') {
          for (const [key, item] of Object.entries(value)) { pending.push(key, item); }
        }
      }
      if (leaked || code !== 0 || signal) return socket.end(`${JSON.stringify({ exit: 1 })}\n`);
      process.stdout.write(data);
      socket.write(`${JSON.stringify({ stdout: data.toString('base64') })}\n`);
    }
    socket.end(`${JSON.stringify({ exit: code, signal })}\n`);
  });
  child.stdin.on('error', () => {});
  child.stdin.end(input);
});
