import { spawn } from 'node:child_process';

// hook 을 자식 프로세스로 띄우고 stdin 을 delay 뒤에 쓴다. readFileSync(0) 은 늦은 입력에서 EAGAIN 으로 실패했다(#602).
// close: false 면 입력을 쓰고 통로를 닫지 않는다. limit 을 넘기면 자식을 죽이고 timedOut 으로 돌려줘 테스트가 멈추지 않게 한다(#605).
export function runHook(hook, input, { delay = 50, close = true, limit = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const child = spawn(process.execPath, [hook], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, limit);
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.stdin.on('error', () => {});
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', status => {
      clearTimeout(timer);
      clearTimeout(writer);
      child.stdin.destroy();
      resolve({ status, stdout, stderr, timedOut, elapsed: Date.now() - started });
    });
    const writer = setTimeout(() => (close ? child.stdin.end(input) : child.stdin.write(input)), delay);
  });
}
