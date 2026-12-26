/**
 * #632 여러 git 버전. 버전마다 sync-base 테스트를 모두 돌리고, 이슈 시나리오의 출력이 after/scenario.txt 와 같은지 본다. 임시 폴더만 쓴다.
 *   node .issue/632/evidence/git-versions.mjs <git 이 든 폴더...>
 *
 * 다른 버전은 공식 원본(https://mirrors.edge.kernel.org/pub/software/scm/git/)을 임시 폴더에 빌드하고 `<설치 폴더>/bin` 을 넘긴다.
 * 이 스크립트를 돌린 Node 로 테스트도 돌린다. Node 18 로도 돌릴 수 있다.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const root = path.resolve(here, '../../..');
const top = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'git-versions-632-')));
process.on('exit', () => fs.rmSync(top, { recursive: true, force: true }));
const expected = fs.readFileSync(path.join(here, 'after/scenario.txt'), 'utf8');

async function check(dir, i) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(GIT_|HERDR|NODE_TEST_CONTEXT)/.test(key)));
  const tmp = path.join(top, String(i));
  fs.mkdirSync(tmp);
  Object.assign(env, { PATH: `${path.resolve(dir)}${path.delimiter}${process.env.PATH}`, TMPDIR: tmp });
  const run = (cmd, args) => new Promise((done, fail) => {
    let out = '';
    const child = spawn(cmd, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'inherit'] });
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.on('error', fail);
    child.on('close', () => done(out));
  });
  const version = (await run('git', ['--version'])).trim();
  const tap = await run(process.execPath, ['--test', '--test-reporter=tap', '--test-name-pattern=sync-base', 'skills/issue-merge/scripts/issue-merge-wrapup.test.mjs']);
  const count = (key) => tap.match(new RegExp(`^# ${key} (\\d+)$`, 'm'))[1];
  const failed = [...tap.matchAll(/^not ok \d+ - (.*)$/gm)].map((m) => `\n  실패: ${m[1]}`).join('');
  const scenario = await run(process.execPath, ['.issue/632/evidence/scenario.mjs', 'skills/issue-merge/scripts/issue-merge.mjs']);
  return `- ${version}: sync-base 테스트 통과 ${count('pass')} / 실패 ${count('fail')}, 시나리오 24가지의 출력이 after/scenario.txt 와 ${scenario === expected ? '같음' : '다름'}${failed}`;
}
const rows = await Promise.all(process.argv.slice(2).map(check));
console.log(`node ${process.version}`);
for (const row of rows) console.log(row);
