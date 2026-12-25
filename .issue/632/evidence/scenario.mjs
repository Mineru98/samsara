/**
 * #632 전후 비교 시나리오. 임시 bare origin 과 clone 만 쓰고 실제 저장소는 건드리지 않는다.
 *   node .issue/632/evidence/scenario.mjs <issue-merge.mjs 경로>
 * 경우마다 상태를 만들고 `issue-merge.mjs sync-base` 를 실제로 실행한 뒤,
 * 실행 전 `git status` 에 나온 파일(중첩 저장소는 .git 까지)과 HEAD·index 를 실행 뒤와 비교한다.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const script = path.resolve(process.argv[2]);
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'scenario-632-')));
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
  HOME: tmp, LC_ALL: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', SAMSARA_DISABLE_HERDR: '1',
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
};
const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, env, encoding: 'latin1' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
};
const at = (dir, rel) => Buffer.concat([Buffer.from(`${dir}/`), Buffer.from(rel, 'latin1')]);

/** 파일 하나의 종류·권한·내용. 폴더면 안의 파일을 모두 담는다. */
function read(dir, rel, out = {}) {
  const full = at(dir, rel);
  let stat = null;
  try { stat = fs.lstatSync(full); } catch (e) { if (!['ENOENT', 'ENOTDIR'].includes(e.code)) throw e; }
  if (stat?.isDirectory()) for (const name of fs.readdirSync(full, 'latin1')) read(dir, `${rel}/${name}`, out);
  else if (!stat) out[rel] = null;
  else if (stat.isSymbolicLink()) out[rel] = `link ${fs.readlinkSync(full, 'latin1')}`;
  else {
    let body = `${stat.size}B`;
    if (stat.size < 2 ** 30 && stat.mode & 0o400) body = createHash('sha1').update(fs.readFileSync(full)).digest('hex');
    out[rel] = `${(stat.mode & 0o7777).toString(8)} ${body}`;
  }
  return out;
}
const listed = (repo) => git(repo, 'status', '--porcelain', '-z', '--no-renames', '-uall').split('\0').filter(Boolean).map((row) => row.slice(3).replace(/\/$/, ''));

function world() {
  const root = fs.mkdtempSync(path.join(tmp, 'w-'));
  const [origin, repo, other] = ['origin.git', 'repo', 'other'].map((name) => path.join(root, name));
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  git(root, 'clone', '-q', origin, repo);
  const w = { repo, other };
  w.put = (dir, rel, text, mode) => {
    const full = at(dir, Buffer.from(rel).toString('latin1'));
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(full, text);
    if (mode !== undefined) fs.chmodSync(full, mode);
  };
  w.rm = (dir, rel) => fs.rmSync(path.join(dir, rel), { recursive: true });
  w.commit = (dir, message) => { git(dir, 'add', '-Af'); git(dir, 'commit', '-q', '-m', message); };
  w.base = (files = {}) => {
    for (const [rel, text] of Object.entries({ 'keep.txt': 'base\n', ...files })) w.put(repo, rel, text);
    w.commit(repo, 'base');
    git(repo, 'push', '-q', 'origin', 'main');
    git(root, 'clone', '-q', origin, other);
  };
  w.remote = (fn, link) => {
    fn(other);
    git(other, 'add', '-Af');
    if (link) git(other, 'update-index', '--add', '--cacheinfo', `160000,${link[1]},${link[0]}`);
    git(other, 'commit', '-q', '-m', 'remote');
    git(other, 'push', '-q', 'origin', 'main');
  };
  /** 로컬 커밋이 rel 을 더했다 지운다. */
  w.addRemove = (rel) => {
    w.put(repo, rel, 'local\n');
    w.commit(repo, 'add');
    w.rm(repo, rel.split('/')[0]);
    w.commit(repo, 'remove');
  };
  /** push 하지 않은 커밋이 있는 중첩 저장소. */
  w.nested = (rel) => {
    const dir = path.join(repo, rel);
    fs.mkdirSync(dir, { recursive: true });
    git(dir, 'init', '-q', '-b', 'main');
    w.put(dir, 'own', 'mine\n');
    w.commit(dir, 'unpushed');
    return git(dir, 'rev-parse', 'HEAD').trim();
  };
  /** 규칙 조건: HEAD 는 name 을 무시하고, 원격은 규칙을 없앴고, 작업 트리의 .gitignore 는 받아올 내용과 같다. */
  w.rule = (name, files, remote, link) => {
    w.base({ '.gitignore': `${name}\n`, ...files });
    w.remote((dir) => { w.put(dir, '.gitignore', '# none\n'); remote?.(dir); }, link);
    w.put(repo, '.gitignore', '# none\n');
  };
  return w;
}

const evidence = (name) => (w) => {
  const rel = `.issue/7/evidence/${name}`;
  w.base();
  w.remote((dir) => w.put(dir, rel, 'same\n'));
  w.put(w.repo, rel, 'same\n');
};
const theirs = (rel) => (w) => (dir) => w.put(dir, rel, 'theirs\n');
const groups = {
  '재현 조건 1 — 치운 .gitignore 때문에 다시 무시되는 파일': {
    '원격도 더한 `a b.txt`, 내용이 다름': (w) => { w.rule('a b.txt', {}, theirs('a b.txt')(w)); w.put(w.repo, 'a b.txt', 'mine\n'); },
    '내 `p/x`, 원격은 파일 `p`': (w) => { w.rule('p', {}, theirs('p')(w)); w.put(w.repo, 'p/x', 'mine\n'); },
    '내 `p`, 원격은 `p/x`': (w) => { w.rule('p', {}, theirs('p/x')(w)); w.put(w.repo, 'p', 'mine\n'); },
    '로컬 커밋이 지운 뒤 다시 만든 `p`': (w) => {
      w.base({ '.gitignore': 'p\n', p: 'base\n' });
      w.remote((dir) => w.put(dir, '.gitignore', '# none\n'));
      w.rm(w.repo, 'p');
      w.commit(w.repo, 'remove p');
      w.put(w.repo, '.gitignore', '# none\n');
      w.put(w.repo, 'p', 'mine\n');
    },
  },
  '재현 조건 2 — 받아온 .gitignore 가 무시하는 파일': {
    '로컬 커밋이 `p` 를 더했다 지움': (w) => { w.base(); w.remote((dir) => w.put(dir, '.gitignore', 'p\n')); w.addRemove('p'); w.put(w.repo, 'p', 'mine\n'); },
    '같은 상태에서 다른 파일이 충돌': (w) => {
      w.base({ c: 'base\n' });
      w.remote((dir) => { w.put(dir, '.gitignore', 'p\n'); w.put(dir, 'c', 'theirs\n'); });
      w.addRemove('p');
      w.put(w.repo, 'c', 'local\n');
      w.commit(w.repo, 'c');
      w.put(w.repo, 'p', 'mine\n');
    },
  },
  '재현 조건 3 — 추적하지 않는 중첩 저장소': {
    '저장소 `n/`, 원격은 파일 `n`': (w) => { w.rule('n', {}, theirs('n')(w)); w.nested('n'); },
    '저장소 `a/n/`, 원격은 파일 `a`': (w) => { w.rule('a', {}, theirs('a')(w)); w.nested('a/n'); },
    '원격이 내용이 다른 `n/own` 을 더함': (w) => { w.rule('n', {}, theirs('n/own')(w)); w.nested('n'); },
    '받아온 규칙이 `n` 을 무시, 로컬 커밋이 파일 `n` 을 더했다 지움': (w) => { w.base(); w.remote((dir) => w.put(dir, '.gitignore', 'n\n')); w.addRemove('n'); w.nested('n'); },
    '받아온 규칙이 `n` 을 무시, 로컬 커밋이 `n/own` 을 더했다 지움': (w) => { w.base(); w.remote((dir) => w.put(dir, '.gitignore', 'n\n')); w.addRemove('n/own'); w.nested('n'); },
  },
  '회귀로 적힌 경우': {
    '저장소가 같은 커밋의 서브모듈로 더해짐': (w) => { w.base(); const oid = w.nested('n'); w.remote(() => {}, ['n', oid]); },
    '저장소가 다른 커밋의 서브모듈로 더해짐': (w) => { w.base(); w.nested('n'); w.remote(() => {}, ['n', '1'.repeat(40)]); },
    '저장소 안에 새 파일이 더해짐': (w) => { w.base(); w.nested('n'); w.remote(theirs('n/new.txt')(w)); },
    '읽기 권한이 없는 파일, 받아올 것 없음': (w) => { w.base(); w.put(w.repo, 'secret', 'mine\n', 0o000); },
    '이름이 UTF-8 이 아닌 파일, 받아올 것 없음': (w) => { w.base(); fs.writeFileSync(at(w.repo, 'a\xffb'), 'mine\n'); },
    '2 GiB 가 넘는 파일, 받아올 것 없음': (w) => { w.base(); w.put(w.repo, 'huge', ''); fs.truncateSync(path.join(w.repo, 'huge'), 2 ** 31 + 1); },
    '저장소 안의 파일과 내용까지 같은 `n/own` 이 옴': (w) => { w.rule('n', {}, (dir) => w.put(dir, 'n/own', 'mine\n')); w.nested('n'); },
    '원격이 지운 것을 merge 로 받은 뒤 다시 만든, 읽을 수 없는 `f`': (w) => {
      w.base({ f: 'base\n' });
      w.put(w.repo, 'l', 'local\n');
      w.commit(w.repo, 'local');
      w.remote((dir) => w.rm(dir, 'f'));
      git(w.repo, 'pull', '-q', '--no-rebase', '--no-edit', 'origin', 'main');
      w.remote(theirs('x')(w));
      w.put(w.repo, 'f', 'mine\n', 0o000);
    },
    '저장소 안의 파일 `n/own` 자리에 폴더가 옴': (w) => { w.rule('n', {}, theirs('n/own/x')(w)); w.nested('n'); },
    '저장소 안의 파일 `n/own` 자리에 서브모듈이 옴': (w) => { w.rule('n', {}, null, ['n/own', '1'.repeat(40)]); w.nested('n'); },
  },
  '받아올 내용과 같은 증거 파일의 이름': {
    공백: evidence('a b.txt'), 한글: evidence('전후 비교.txt'), 따옴표: evidence('q"uote\'s.txt'),
  },
};

const total = { cases: 0, lost: 0, moved: 0, ok: 0 };
for (const [title, cases] of Object.entries(groups)) {
  console.log(`\n== ${title}`);
  for (const [name, make] of Object.entries(cases)) {
    const w = world();
    make(w);
    const state = () => [git(w.repo, 'rev-parse', 'HEAD'), git(w.repo, 'ls-files', '-s')].join();
    const names = listed(w.repo);
    const files = Object.assign({}, ...names.map((rel) => read(w.repo, rel)));
    const was = state();
    const r = spawnSync(process.execPath, [script, 'sync-base'], { cwd: w.repo, env, encoding: 'utf8' });
    let result;
    try { result = JSON.parse(r.stdout); } catch { result = { skipped: `결과 없음(exit ${r.status})` }; }
    const lost = Object.keys(files).filter((rel) => read(w.repo, rel)[rel] !== files[rel]);
    const moved = !result.ok && state() !== was;
    total.cases += 1;
    total.lost += lost.length ? 1 : 0;
    total.moved += moved ? 1 : 0;
    total.ok += result.ok ? 1 : 0;
    const git0 = lost.some((rel) => rel.includes('/.git/')) ? ', .git 포함' : '';
    console.log([
      `- ${name}`,
      `결과 ${result.ok ? 'ok' : result.skipped}${result.dirtyPaths ? ` (막은 경로 ${result.dirtyPaths.join(' ')})` : ''}`,
      lost.length ? `**사라지거나 바뀐 파일 ${lost.length}개**: ${Buffer.from(lost.at(-1), 'latin1')}${git0}` : `파일 ${Object.keys(files).length}개 그대로`,
      ...(result.ok ? [] : [moved ? '**HEAD·index 바뀜**' : 'HEAD·index 그대로']),
    ].join(' / '));
  }
}
console.log(`\n합계: 경우 ${total.cases} / 파일을 잃은 경우 ${total.lost} / 멈췄는데 HEAD·index 가 바뀐 경우 ${total.moved} / 최신화 ${total.ok}`);
fs.rmSync(tmp, { recursive: true, force: true });
