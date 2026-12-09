import { execFile } from 'node:child_process';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const modulePath = fileURLToPath(import.meta.url);
const held = () => ({ stdout: '', ok: false, agentExited: false });
const nonce = () => randomBytes(32).toString('hex');
const mac = (key, text) => createHmac('sha256', key).update(text).digest('hex');
const matches = (a, b) => typeof a === 'string' && /^[a-f0-9]{64}$/.test(a) && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
const quote = value => `'${value.replaceAll("'", "'\\''")}'`;

export function routingEnvironment() {
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  delete env.NODE_PATH;
  return env;
}

// A new pane's shell rewrites variables such as _, PWD, OLDPWD and SHLVL, so only compare what decides where the CLI sends data, how it authenticates and which TLS peers it trusts.
const routed = name => /^(?:ANTHROPIC_|CLAUDE_CODE_USE_|CLAUDE_CODE_SKIP_|CLAUDE_CODE_CLIENT_|AWS_|GOOGLE_|VERTEX_REGION_|OTEL_|SSL_CERT_)|^(?:HOME|CLAUDE_CODE_OAUTH_TOKEN|CLAUDE_CODE_ENABLE_TELEMETRY|CLAUDE_CONFIG_DIR|CLOUD_ML_REGION|NODE_EXTRA_CA_CERTS|NODE_TLS_REJECT_UNAUTHORIZED|(?:HTTPS?|ALL|NO)_PROXY)$/i.test(name);

function executablePath(env, cwd, name) {
  for (const part of (env.PATH ?? '/bin:/usr/bin').split(':')) {
    const candidate = path.resolve(cwd, part || '.', name);
    try {
      accessSync(candidate, constants.X_OK);
      if (statSync(candidate).isFile()) return realpathSync(candidate);
    } catch {}
  }
  return null;
}

export const cliPath = (env, cwd) => executablePath(env, cwd, 'claude');
const wrapperPath = (env, cwd) => executablePath(env, cwd, 'bwrap');

export function routingFingerprint(key, env, cwd, binary = cliPath(env, cwd), wrapper = wrapperPath(env, cwd)) {
  return mac(key, JSON.stringify({ cli: binary, wrapper, env: Object.entries(env).filter(([name]) => routed(name)).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0) }));
}

export function routingDescription(env, cwd) {
  const endpoint = env.ANTHROPIC_BASE_URL;
  let endpointDescription = 'not set in environment';
  if (endpoint) {
    try {
      if (!/^https?:\/\//i.test(endpoint) || /[\s\\]/.test(endpoint)) throw new Error('invalid endpoint');
      const url = new URL(endpoint);
      if (!['http:', 'https:'].includes(url.protocol) || !url.hostname) throw new Error('invalid endpoint');
      endpointDescription = `${url.protocol}//${url.host}`;
    } catch { endpointDescription = 'invalid or custom endpoint configured (redacted)'; }
  }
  return { path: 'Claude CLI via herdr worker, or direct fallback if herdr is unavailable', cli: cliPath(env, cwd), wrapper: wrapperPath(env, cwd), home: env.HOME ?? null, configDirectory: env.CLAUDE_CONFIG_DIR || (env.HOME ? path.join(env.HOME, '.claude') : null), endpoint: endpointDescription,
    providerFlags: { bedrock: Object.hasOwn(env, 'CLAUDE_CODE_USE_BEDROCK'), vertex: Object.hasOwn(env, 'CLAUDE_CODE_USE_VERTEX'), foundry: Object.hasOwn(env, 'CLAUDE_CODE_USE_FOUNDRY') } };
}

function channel(socket) {
  let buffer = '', queue = [], pending, ended = false;
  const fail = () => { ended = true; if (pending) { pending.reject(new Error('ipc_closed')); pending = undefined; } };
  socket.setEncoding('utf8');
  socket.on('data', chunk => {
    buffer += chunk;
    if (buffer.length > 40 * 1024 * 1024) { socket.destroy(); return; }
    let index;
    while ((index = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
      try {
        const value = JSON.parse(line);
        if (pending) { const p = pending; pending = undefined; p.resolve(value); }
        else queue.push(value);
      } catch { socket.destroy(); return; }
    }
  });
  socket.on('error', fail); socket.on('close', fail);
  return {
    send: value => socket.write(`${JSON.stringify(value)}\n`),
    receive: () => queue.length ? Promise.resolve(queue.shift()) : ended ? Promise.reject(new Error('ipc_closed')) : new Promise((resolve, reject) => { pending = { resolve, reject }; }),
  };
}

function exec(binary, args, timeout = 10000) {
  return new Promise((resolve, reject) => execFile(binary, args, {timeout, maxBuffer:1024*1024}, (error, stdout, stderr) => error ? reject(Object.assign(error, {stderr})) : resolve(stdout)));
}

function defaultTransport() {
  let workspace;
  return {
    async available() {
      let status;
      try { status = JSON.parse(await exec('herdr', ['status', '--json'])); }
      catch (error) {
        if (error.code === 'ENOENT' || (error.code === 2 && /^error: unknown option ['"]--json['"]\s*$/i.test(error.stderr))) return false;
        throw error;
      }
      if (status?.server?.running === false || status?.server?.compatible === false || status?.server?.endpoint_compatible === false) return false;
      if (status?.server?.running !== true || status?.server?.compatible !== true || status?.server?.endpoint_compatible !== true) throw new Error('status_unknown');
      workspace = process.env.HERDR_WORKSPACE_ID;
      if (!workspace) throw new Error('workspace_unknown');
      return true;
    },
    async launch(command) {
      const response = JSON.parse(await exec('herdr', ['tab', 'create', '--workspace', workspace, '--cwd', os.tmpdir(), '--label', 'review', '--no-focus']));
      const pane = response?.result?.root_pane?.pane_id;
      if (typeof pane !== 'string' || !pane) throw new Error('pane_unknown');
      await exec('herdr', ['pane', 'run', pane, command]);
    },
  };
}

export function createHerdrReview({ transport = defaultTransport(), fallback, timeoutMs = 610000 } = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new TypeError('invalid timeout');
  const active = new Set();
  return async function run(input, cwd, routing = { env: routingEnvironment(), key: randomBytes(32) }) {
    if (typeof input !== 'string' || typeof cwd !== 'string' || !path.isAbsolute(cwd)) throw new TypeError('invalid input');
    const binary = routing.binary ?? cliPath(routing.env, cwd);
    const wrapper = routing.wrapper ?? wrapperPath(routing.env, cwd);
    if (!binary || !wrapper || !routing.env.HOME) return { ...held(), reason: 'routing_environment_changed' };
    const fingerprint = routingFingerprint(routing.key, routing.env, cwd, binary, wrapper);
    if (!matches(routingFingerprint(routing.key, routingEnvironment(), cwd), fingerprint)) return { ...held(), reason: 'routing_environment_changed' };
    if (active.has(cwd)) return held();
    active.add(cwd);
    let confirmed = false, dir, server, socket, timer;
    try {
      if (!await transport.available()) {
        const direct = fallback ?? (await import('./pr-review.mjs')).runClaude;
        const env = routingEnvironment();
        if (!matches(routingFingerprint(routing.key, env, cwd), fingerprint)) {
          confirmed = true;
          return { ...held(), reason: 'routing_environment_changed' };
        }
        const result = await direct(input, cwd, undefined, binary, env, wrapper);
        confirmed = result?.agentExited === true;
        return result;
      }
      dir = await mkdtemp(path.join(os.tmpdir(), 'hrev-'));
      const key = routing.key;
      await writeFile(path.join(dir, 'key'), key, {mode:0o600, flag:'wx'});
      const socketPath = path.join(dir, 's');
      let accept;
      const connected = new Promise(resolve => { accept = resolve; });
      server = net.createServer(connection => { if (socket) connection.destroy(); else { socket = connection; accept(connection); } });
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(socketPath, resolve); });
      const command = `/usr/bin/env -u NODE_OPTIONS -u NODE_PATH ${quote(process.execPath)} ${quote(modulePath)} --worker ${quote(dir)}`;
      const work = (async () => {
        await transport.launch(command);
        const peer = channel(await connected);
        const challenge = nonce();
        peer.send({challenge, cwd});
        const hello = await peer.receive();
        if (!/^[a-f0-9]{64}$/.test(hello?.nonce ?? '') || !matches(hello.proof, mac(key, `worker:${challenge}:${hello.nonce}:${hello.routing}`))) throw new Error('authentication');
        if (!matches(hello.routing, fingerprint)) return { ...held(), reason: 'routing_environment_changed' };
        peer.send({proof:mac(key, `parent:${hello.nonce}:${challenge}`), input, cwd, binary, wrapper});
        const result = await peer.receive();
        if (typeof result?.stdout !== 'string' || typeof result.ok !== 'boolean' || typeof result.agentExited !== 'boolean' || (result.ok && !result.agentExited)) throw new Error('invalid_result');
        return result;
      })();
      const deadline = new Promise(resolve => { timer = setTimeout(() => resolve(held()), timeoutMs); });
      const result = await Promise.race([work.catch(held), deadline]);
      confirmed = result.agentExited === true || result.reason === 'routing_environment_changed';
      return result;
    } catch { return held(); }
    finally {
      clearTimeout(timer); socket?.destroy(); server?.close();
      if (dir) await rm(dir, {recursive:true, force:true}).catch(() => {});
      if (confirmed) active.delete(cwd);
    }
  };
}

async function worker(dir) {
  const key = await readFile(path.join(dir, 'key'));
  if (key.length !== 32) return;
  const socket = net.createConnection(path.join(dir, 's'));
  const peer = channel(socket);
  try {
    const hello = await peer.receive();
    if (!/^[a-f0-9]{64}$/.test(hello?.challenge ?? '') || !path.isAbsolute(hello?.cwd ?? '')) return;
    const workerNonce = nonce();
    const env = routingEnvironment();
    const binary = cliPath(env, hello.cwd);
    const wrapper = wrapperPath(env, hello.cwd);
    const routing = routingFingerprint(key, env, hello.cwd, binary, wrapper);
    peer.send({nonce:workerNonce, routing, proof:mac(key, `worker:${hello.challenge}:${workerNonce}:${routing}`)});
    const request = await peer.receive();
    if (!binary || !wrapper || request?.binary !== binary || request?.wrapper !== wrapper || !matches(request?.proof, mac(key, `parent:${workerNonce}:${hello.challenge}`)) || typeof request.input !== 'string' || request.cwd !== hello.cwd) return;
    const { runClaude } = await import('./pr-review.mjs');
    const result = await runClaude(request.input, request.cwd, undefined, request.binary, env, request.wrapper);
    await new Promise(resolve => socket.write(`${JSON.stringify(result)}\n`, resolve));
  } finally { socket.end(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === modulePath && process.argv[2] === '--worker' && path.isAbsolute(process.argv[3] ?? '')) {
  worker(process.argv[3]).catch(() => { process.exitCode = 1; });
}
