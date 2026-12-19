// #599 재현: 위치·도구·명령별 착수 게이트 판정표를 출력한다.
// 사용: node .issue/599/evidence/repro.mjs  (저장소 루트에서)
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const hook = path.resolve(process.argv[2] ?? 'hooks/start-gate.mjs');
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
const outside = mkdtempSync(path.join(tmpdir(), 'repro-599-'));
env.HOME = mkdtempSync(path.join(tmpdir(), 'repro-599-home-'));
const git = (...args) => {
  const result = spawnSync('git', args, { env, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr);
};
const init = (name, branch) => {
  const cwd = path.join(outside, name);
  git('init', '-q', '-b', branch, cwd);
  git('-C', cwd, 'remote', 'add', 'origin', 'https://github.com/o/r.git');
  return cwd;
};
const locations = [
  ['비관리 main', init('unmanaged-main', 'main')],
  ['비관리 이슈 브랜치', init('unmanaged-issue', 'feat/42-test')],
  ['Git 밖', mkdtempSync(path.join(tmpdir(), 'repro-599-plain-'))],
];
const managed = init('managed-issue', 'feat/42-test');
mkdirSync(path.join(managed, '.issue'));
locations.push(['관리 이슈 브랜치(gate 없음)', managed]);
writeFileSync(path.join(outside, 'x.sh'), 'echo hi\n');

const commands = [
  'bash scripts/x.sh', 'sh scripts/x.sh', 'zsh x.sh', 'dash x.sh', 'source x.sh', '. x.sh', 'bash -c "echo hi"', 'sh -c "echo hi"',
  './scripts/x.sh', 'node scripts/x.mjs', 'make build',
  'bash -c "git commit -m x"', `bash -c "cd ${managed} && touch a"`, 'eval "echo hi"', '$cmd x.sh', `bash ${managed}/x.sh`,
  `bash -c -e "cd ${managed} && git commit -m x"`, 'bash //dev/stdin', `zsh -c '=git -C ${managed} commit -m x'`,
];
const decide = (command, cwd, tool_name) => {
  const result = spawnSync(process.execPath, [hook], { env, encoding: 'utf8', input: JSON.stringify({ cwd, tool_name, tool_input: { command } }) });
  if (result.status !== 0) return `error(${result.status})`;
  return result.stdout === '' ? 'delegate' : JSON.parse(result.stdout).hookSpecificOutput.permissionDecision;
};
try {
  for (const tool of ['Bash', 'run_terminal_command']) {
    console.log(`## ${tool}`);
    console.log(`| 명령 | ${locations.map(([label]) => label).join(' | ')} |`);
    console.log(`| --- |${locations.map(() => ' --- |').join('')}`);
    for (const command of commands) {
      const shown = command.replaceAll(managed, '<관리 저장소>').replaceAll('|', '\\|');
      console.log(`| \`${shown}\` | ${locations.map(([, cwd]) => decide(command, cwd, tool)).join(' | ')} |`);
    }
    console.log('');
  }
} finally {
  rmSync(outside, { recursive: true, force: true });
  rmSync(env.HOME, { recursive: true, force: true });
  rmSync(locations[2][1], { recursive: true, force: true });
}
