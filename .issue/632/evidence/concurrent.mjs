/**
 * #632 실행 중 변경. sync-base 가 도는 동안 무작위 시점에 사용자가 stage·저장·커밋·브랜치 변경을 하고, 그 내용이 남는지 센다. 임시 폴더만 쓴다.
 *   git archive v0.4.12 tools/shared | tar -x -C <임시 폴더>      # 옛 구현 꺼내기
 *   node .issue/632/evidence/concurrent.mjs <tools/shared> <seed 하나의 횟수> <seed...>
 *
 * 로컬 커밋은 0개나 2개다. 받아올 커밋은 하나이고, 내 것과 같은 증거 파일 20개, 새 파일 30개, `other` 수정이 들어 있다.
 *   잃음    사용자가 저장한 내용이 실행 뒤에 남아 있지 않다
 *   어긋남  실행 뒤 `git status` 에 사용자가 만들지 않은 변경이 나온다
 *   lock    `.git/index.lock` 이 남았다
 * seed 마다 프로세스를 따로 띄워 합친다. 시점이 장비 속도에 달려 있어 횟수는 실행마다 조금 다르다.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const [dir, count, ...seeds] = process.argv.slice(2);
const output = (args, cwd) => new Promise((done, fail) => {
  let out = '';
  const child = spawn(process.execPath, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'] });
  child.stdout.on('data', (chunk) => { out += chunk; });
  child.on('error', fail);
  child.on('close', () => done(out));
});

if (seeds.length > 1) {
  const parts = await Promise.all(seeds.map((seed) => output([import.meta.filename, dir, count, seed])));
  const rows = parts.flatMap((part) => JSON.parse(part));
  const sum = (list) => ['겹침', '최신화', '멈춤', '잃음', '어긋남', 'lock'].map((key) => `${key} ${list.filter((row) => row[key]).length}`).join(' / ');
  for (const name of new Set(rows.map((row) => row.이름))) {
    const list = rows.filter((row) => row.이름 === name);
    console.log(`- ${name}: ${list.length}번 / ${sum(list)}`);
  }
  for (const row of rows.filter((item) => item.잃음 || item.어긋남 || item.lock)) console.log(`  · ${row.이름}: ${row.설명}`);
  console.log(`합계: ${rows.length}번 / ${sum(rows)}`);
  process.exit();
}

for (const key of Object.keys(process.env)) if (/^(GIT_|HERDR)/.test(key)) delete process.env[key];
const top = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'concurrent-632-')));
process.on('exit', () => fs.rmSync(top, { recursive: true, force: true }));
Object.assign(process.env, {
  HOME: top, LC_ALL: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', SAMSARA_DISABLE_HERDR: '1',
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
});
let state = Number(seeds[0]);
const random = () => {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = Math.imul(state ^ (state >>> 15), state | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};
const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
};
const put = (at, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(at, rel)), { recursive: true });
  fs.writeFileSync(path.join(at, rel), text);
};
const evidence = Array.from({ length: 20 }, (_, i) => `.issue/7/evidence/f${i}.txt`);

function template(locals) {
  const root = path.join(top, `template-${locals}`);
  fs.mkdirSync(root);
  const [origin, repo, other] = ['origin.git', 'repo', 'other'].map((name) => path.join(root, name));
  const commit = (at, message) => { git(at, 'add', '-A'); git(at, 'commit', '-qm', message); };
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  git(root, 'clone', '-q', origin, repo);
  put(repo, 'other', 'base\n');
  put(repo, 'keep', 'k\n');
  commit(repo, 'base');
  git(repo, 'push', '-q', 'origin', 'main');
  git(root, 'clone', '-q', origin, other);
  for (const rel of evidence) put(other, rel, `${rel}\n`);
  put(other, 'other', 'theirs\n');
  for (let i = 0; i < 30; i += 1) put(other, `new/a${i}`, 'theirs\n');
  commit(other, 'remote');
  git(other, 'push', '-q', 'origin', 'main');
  for (let i = 0; i < locals; i += 1) { put(repo, `local${i}`, 'local\n'); commit(repo, `local${i}`); }
  for (const rel of evidence) put(repo, rel, `${rel}\n`);
  put(repo, 'work.txt', 'mine\n');
  return repo;
}

const templates = [0, 2].map(template);
const actions = Object.entries({
  'git add -A': ['git add -A', 'work.txt'],
  'git add work.txt': ['git add work.txt', 'work.txt'],
  '원격도 고친 파일을 저장': ['echo mine > other', 'other'],
  '원격도 고친 파일을 저장하고 git add': ['echo mine > other; git add other', 'other'],
  '받아올 폴더에 새 파일을 만듦': ['mkdir -p new; echo mine > new/mine.md', 'new/mine.md'],
  'git switch -c': ['git switch -qc feature', 'work.txt'],
  'git add 뒤 git commit': ['git add work.txt && git commit -qm w', 'work.txt'],
});
const runner = path.join(top, 'run.mjs');
fs.writeFileSync(runner, `import { syncBaseCheckout } from ${JSON.stringify(path.resolve(dir, 'issue-common.mjs'))};
console.log(JSON.stringify(syncBaseCheckout({ root: process.argv[2], base: 'main' })));
`);
const mine = new Set(['work.txt', 'other', 'new/mine.md', ...evidence]);
const rows = [];
let span = 700;
for (let i = 0; i < Number(count); i += 1) {
  const [name, [command, rel]] = actions[Math.floor(random() * actions.length)];
  const repo = path.join(top, `run-${i}`);
  spawnSync('cp', ['-a', templates[random() < 0.5 ? 0 : 1], repo]);
  const began = Date.now();
  const sync = output([runner, repo], repo).then((out) => ({ result: JSON.parse(out), ended: Date.now() - began }));
  await new Promise((done) => { setTimeout(done, 60 + random() * span); });
  spawnSync('sh', ['-c', command], { cwd: repo });
  const acted = Date.now() - began;
  const { result, ended } = await sync;
  span = span * 0.9 + ended * 0.1;
  const file = path.join(repo, rel);
  const left = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  const status = spawnSync('git', ['status', '--porcelain', '-uall'], { cwd: repo, encoding: 'utf8' });
  const odd = status.stdout.split('\n').filter((line) => line && !mine.has(line.slice(3)));
  rows.push({
    이름: name, 겹침: acted < ended, 최신화: result.ok, 멈춤: !result.ok, 잃음: left !== 'mine\n', 어긋남: status.status !== 0 || odd.length > 0,
    lock: fs.existsSync(path.join(repo, '.git/index.lock')),
    설명: `결과 ${result.ok ? 'ok' : result.skipped}, ${rel} 에 남은 내용 ${JSON.stringify(left)}${odd.length ? `, 어긋난 변경 ${odd.slice(0, 3).join(' ; ')}` : ''}`,
  });
  fs.rmSync(repo, { recursive: true, force: true });
}
console.log(JSON.stringify(rows));
