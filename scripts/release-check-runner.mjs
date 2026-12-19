import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { join } from 'node:path';

const file = process.argv[2];
const signalFd = Number(process.argv[3] ?? 2);
// 파일 하나가 이 시간을 넘기면 멈춘 것으로 보고 끊는다(#596). 가장 느린 파일이 약 16분 걸린다.
const timeoutMs = process.env.SAMSARA_RELEASE_CHECK_FILE_TIMEOUT_MS ? Number(process.env.SAMSARA_RELEASE_CHECK_FILE_TIMEOUT_MS) : 30 * 60 * 1000;
if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
  writeSync(signalFd, '# release-check-runner: SAMSARA_RELEASE_CHECK_FILE_TIMEOUT_MS 는 양의 정수(ms)여야 한다\n');
  process.exit(2);
}
const progressDir = mkdtempSync(join(tmpdir(), 'release-check-progress-'));
const progressFile = join(progressDir, 'current-test');

const child = spawn(process.execPath, ['--test', `--import=${new URL('./release-check-progress.mjs', import.meta.url).href}`, '--test-reporter=tap', file], {
  detached: process.platform !== 'win32',
  env: { ...process.env, SAMSARA_RELEASE_CHECK_PROGRESS: progressFile },
  stdio: 'inherit',
});

function killChild() {
  try { process.kill(process.platform === 'win32' ? child.pid : -child.pid, 'SIGKILL'); } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
}

let timedOut = false;
const timer = setTimeout(() => {
  timedOut = true;
  let current = '';
  try { current = readFileSync(progressFile, 'utf8').replace(/\s+/g, ' ').trim(); } catch {}
  writeSync(signalFd, `# release-check-runner: timeout=${timeoutMs}ms file=${file} test=${current || '(시작한 테스트 없음)'}\n`);
  killChild();
}, timeoutMs);

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, killChild);
child.on('error', error => { console.error(error); process.exitCode = 1; });
child.on('exit', (code, signal) => {
  clearTimeout(timer);
  rmSync(progressDir, { recursive: true, force: true });
  if (timedOut) {
    process.exitCode = 124;
    return;
  }
  if (signal) writeSync(signalFd, `# release-check-runner: signal=${signal}\n`);
  process.exitCode = code ?? (128 + constants.signals[signal]);
});
