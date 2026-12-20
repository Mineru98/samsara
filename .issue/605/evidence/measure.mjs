// #605 측정: 닫히지 않는 stdin 에서 hook 이 끝나는 시간을 반복 측정한다.
// 사용: node measure.mjs <hook 경로> [--runs 20] [--load <바쁜 프로세스 수>] [--limit 5000]
// --normal <cwd> 를 주면 닫히는 정상 입력(git status)을 보내 부하 중 잘못된 거부가 없는지 잰다(리뷰 지적 #2).
// --limit 은 호스트 hook 제한 시간(hooks.json timeout 5초)을 흉내 낸다. 넘기면 강제 종료하고 timeout 으로 센다.
import { spawn } from 'node:child_process';
import { availableParallelism, loadavg } from 'node:os';

const [hook, ...rest] = process.argv.slice(2);
const option = (name, fallback) => {
  const index = rest.indexOf(name);
  return index < 0 ? fallback : Number(rest[index + 1]);
};
const runs = option('--runs', 20);
const load = option('--load', 0);
const limit = option('--limit', 5000);
const normal = rest.includes('--normal') ? rest[rest.indexOf('--normal') + 1] : null;
const input = normal
  ? JSON.stringify({ tool_name: 'Bash', cwd: normal, tool_input: { command: 'git status' } })
  : '{"tool_name":"Bash","cwd":"/tmp","tool_input":{"command":"gh issue create --title t"}';

const busy = Array.from({ length: load }, () => spawn(process.execPath, ['-e', 'for(;;){}'], { stdio: 'ignore' }));
process.on('exit', () => busy.forEach(child => child.kill('SIGKILL')));
if (load) await new Promise(resolve => setTimeout(resolve, 1000));

function once() {
  return new Promise(resolve => {
    const started = performance.now();
    const child = spawn(process.execPath, [hook], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, limit);
    child.on('close', status => {
      clearTimeout(timer);
      child.stdin.destroy();
      let decision = 'none';
      try { decision = JSON.parse(stdout).hookSpecificOutput.permissionDecision; } catch { if (!stdout && !timedOut) decision = 'delegate'; }
      resolve({ ms: Math.round(performance.now() - started), status, timedOut, decision, stderr: stderr.trim() });
    });
    child.stdin.on('error', () => {});
    if (normal) child.stdin.end(input); else child.stdin.write(input);
  });
}

const results = [];
for (let i = 0; i < runs; i++) results.push(await once());
const sorted = results.map(r => r.ms).sort((a, b) => a - b);
const pick = q => sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
console.log(JSON.stringify({
  hook, mode: normal ? `normal(${normal})` : 'open-stdin', runs, load, cpus: availableParallelism(), loadavg: loadavg().map(v => v.toFixed(2)), limitMs: limit, node: process.version,
  ms: { min: sorted[0], median: pick(0.5), p95: pick(0.95), max: sorted.at(-1) },
  timedOut: results.filter(r => r.timedOut).length,
  decisions: Object.fromEntries([...new Set(results.map(r => r.decision))].map(d => [d, results.filter(r => r.decision === d).length])),
  stderr: [...new Set(results.map(r => r.stderr))],
  samples: results.map(r => r.ms),
}, null, 2));
process.exit(0);
