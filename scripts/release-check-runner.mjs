import { spawn } from 'node:child_process';
import { constants } from 'node:os';

const child = spawn(process.execPath, ['--test', '--test-reporter=tap', process.argv[2]], {
  detached: process.platform !== 'win32',
  stdio: 'inherit',
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    try { process.kill(process.platform === 'win32' ? child.pid : -child.pid, 'SIGKILL'); } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  });
}
child.on('error', error => { console.error(error); process.exitCode = 1; });
child.on('exit', (code, signal) => {
  if (signal) console.error(`# release-check-runner: signal=${signal}`);
  process.exitCode = code ?? (128 + constants.signals[signal]);
});
