import { spawn } from 'node:child_process';
import net from 'node:net';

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
  const { bwrap, host, args, cwd, input } = JSON.parse(buffer.slice(0, end));
  const child = spawn(bwrap, ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--unshare-pid', '--die-with-parent', '--chdir', cwd, '--', host, ...args], { detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'inherit'] });
  socket.once('close', () => {
    try {
      if (process.platform === 'win32') child.kill('SIGKILL');
      else if (child.pid) process.kill(-child.pid, 'SIGKILL');
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  });
  child.stdout.on('data', (data) => {
    process.stdout.write(data);
    socket.write(`${JSON.stringify({ stdout: data.toString('base64') })}\n`);
  });
  child.on('error', () => socket.end(`${JSON.stringify({ exit: null })}\n`));
  child.on('close', (code, signal) => socket.end(`${JSON.stringify({ exit: code, signal })}\n`));
  child.stdin.on('error', () => {});
  child.stdin.end(input);
});
