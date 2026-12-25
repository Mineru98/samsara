/**
 * #632 실행 시간 비교. 이 저장소의 사본에서 옛 구현과 새 구현의 sync-base 를 번갈아 재고 중앙값을 낸다. 임시 폴더만 쓰고 네트워크는 쓰지 않는다.
 *   git archive v0.4.13 tools/shared | tar -x -C <임시 폴더>      # 옛 구현 꺼내기
 *   node .issue/632/evidence/timing.mjs <옛 tools/shared> <새 tools/shared> <횟수>
 *
 * 상태마다 main 을 5 커밋 앞에서 clone 하고, 추적하지 않는 파일 하나를 둔 채 5 커밋을 받아온다.
 * 빠른 코어와 느린 코어가 섞인 장비에서는 `taskset -c <같은 종류의 코어>` 로 고정하고 잰다.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const [oldDir, newDir, count] = process.argv.slice(2);
for (const key of Object.keys(process.env)) if (/^(GIT_|HERDR)/.test(key)) delete process.env[key];
const top = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'timing-632-')));
process.on('exit', () => fs.rmSync(top, { recursive: true, force: true }));
Object.assign(process.env, {
  HOME: top, LC_ALL: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', SAMSARA_DISABLE_HERDR: '1',
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
});
const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const load = async (dir) => (await import(path.resolve(dir, 'issue-common.mjs'))).syncBaseCheckout;
const versions = [['전', await load(oldDir)], ['후', await load(newDir)]];

const origin = path.join(top, 'origin.git');
git(top, 'clone', '-q', '--bare', path.resolve(import.meta.dirname, '../../..'), origin);
const tip = git(origin, 'rev-parse', '87b81487^{commit}');
const start = git(origin, 'rev-parse', `${tip}~5`);
git(origin, 'update-ref', 'refs/heads/main', tip);
git(origin, 'symbolic-ref', 'HEAD', 'refs/heads/main');

const repo = path.join(top, 'repo');
const write = (rel, body) => {
  fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
  fs.writeFileSync(path.join(repo, rel), body);
};
const states = {
  '로컬 커밋 없음': () => {},
  '로컬 커밋 1개': () => { write('local.txt', 'x\n'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'local'); },
  '받아올 내용과 같은 증거 파일 20개': () => {
    const added = git(origin, 'diff-tree', '-r', '--name-only', '--diff-filter=A', start, tip).split('\n').slice(0, 20);
    for (const rel of added) write(rel, spawnSync('git', ['cat-file', 'blob', `${tip}:${rel}`], { cwd: origin, maxBuffer: 1 << 28 }).stdout);
  },
};

for (const [name, prepare] of Object.entries(states)) {
  const times = new Map(versions.map(([label]) => [label, []]));
  for (let i = 0; i < Number(count); i += 1) for (const [label, sync] of versions) {
    git(origin, 'update-ref', 'refs/heads/main', start);
    git(top, 'clone', '-q', origin, repo);
    git(origin, 'update-ref', 'refs/heads/main', tip);
    prepare();
    write('mine.txt', 'mine\n');
    // 파일과 index 의 시각이 같은 초면 git 이 모든 파일을 다시 읽는다. 쓰던 폴더와 같게 index 를 나중 시각으로 다시 쓰게 한다.
    await new Promise((done) => setTimeout(done, 1100));
    git(repo, 'status', '--porcelain');
    const began = performance.now();
    const result = sync({ root: repo, base: 'main' });
    times.get(label).push(performance.now() - began);
    if (!result.ok) throw new Error(`${name} ${label}: ${JSON.stringify(result)}`);
    fs.rmSync(repo, { recursive: true, force: true });
  }
  for (const [label, list] of times) {
    list.sort((a, b) => a - b);
    const at = (part) => Math.round(list[Math.floor((list.length - 1) * part)]);
    console.log(`${name} / ${label}: 중앙값 ${at(0.5)} ms, 사분위 ${at(0.25)}~${at(0.75)}, 범위 ${at(0)}~${at(1)} (${list.length}번)`);
  }
}
