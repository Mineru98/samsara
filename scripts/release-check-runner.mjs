import { spawn } from 'node:child_process';
import { writeSync } from 'node:fs';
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
  if (signal) {
    const signalFd = Number(process.argv[3] ?? 2);
    writeSync(signalFd, `# release-check-runner: signal=${signal}\n`);
  }
  process.exitCode = code ?? (128 + constants.signals[signal]);
});
