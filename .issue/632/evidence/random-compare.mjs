/**
 * #632 무작위 비교. 저장소 상태를 무작위로 만들어 옛 구현과 새 구현의 sync-base 를 같은 상태에서 돌린다. 임시 폴더만 쓴다.
 *   git archive v0.4.12 tools/shared | tar -x -C <임시 폴더>      # 옛 구현 꺼내기
 *   node .issue/632/evidence/random-compare.mjs <옛 tools/shared> <새 tools/shared> <첫 seed> <개수>
 *
 * 상태: 로컬 커밋 0~3개(더했다 지우는 짝 포함), 원격 커밋 0~2개, .gitignore·.gitattributes 변경, 이름 변경, 실행 권한, 심볼릭 링크,
 * 서브모듈, 추적하지 않는 파일과 중첩 저장소, 추적 파일 수정, stage, git 설정, sparse checkout.
 *
 * 새 구현에서 아래가 하나라도 어긋나면 문제로 센다.
 *   1. 실행 전 git status 에 나온 파일과, 폴더 안에 있던 모든 저장소의 .git 이 그대로다
 *   2. 멈췄으면 HEAD·index·git status 가 실행 전과 같다
 *   3. 옛 구현이 아무것도 잃지 않고 최신화한 상태는 새 구현도 최신화하고, 트리와 추적 파일의 상태가 같다
 *   4. 최신화한 결과의 트리·작성자·날짜·메시지·순서가 깨끗한 사본에서 돌린 `git rebase --fork-point` 와 같고, 충돌 여부도 같다
 *   5. index lock, 임시 워크트리, 임시 파일이 남지 않는다
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const [oldDir, newDir, first, count] = process.argv.slice(2);
for (const key of Object.keys(process.env)) if (/^(GIT_|HERDR)/.test(key)) delete process.env[key];
const top = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'random-632-')));
const scratch = path.join(top, 'tmp');
fs.mkdirSync(scratch);
const date = '2026-01-01T00:00:00Z';
Object.assign(process.env, {
  HOME: top, TMPDIR: scratch, LC_ALL: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', SAMSARA_DISABLE_HERDR: '1',
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_AUTHOR_DATE: date, GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_COMMITTER_DATE: date,
});
const load = async (dir) => (await import(path.resolve(dir, 'issue-common.mjs'))).syncBaseCheckout;
const [before, after] = [await load(oldDir), await load(newDir)];

const run = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 28 });
const git = (cwd, ...args) => {
  const r = run(cwd, ...args);
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}${r.stdout}`);
  return r.stdout;
};
const lstat = (at) => {
  try { return fs.lstatSync(at); } catch (e) { if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(e.code)) return null; throw e; }
};
/** 파일의 권한과 내용. 폴더면 안의 파일을 모두 담는다. */
function read(root, rel) {
  const at = path.join(root, rel);
  const stat = lstat(at);
  if (stat?.isDirectory()) return fs.readdirSync(at).sort().flatMap((name) => read(root, `${rel}/${name}`));
  if (!stat) return [[rel, null]];
  if (stat.isSymbolicLink()) return [[rel, `-> ${fs.readlinkSync(at)}`]];
  return [[rel, (stat.mode & 0o777).toString(8), createHash('sha1').update(fs.readFileSync(at)).digest('hex')]];
}
const status = (repo) => git(repo, 'status', '--porcelain=v1', '-z', '--no-renames', '-uall').split('\0').filter(Boolean).map((row) => [row.slice(0, 2), row.slice(3)]);
/** 폴더 안의 저장소들. 무시 대상도 찾는다. */
function repositories(root, rel = '') {
  return fs.readdirSync(path.join(root, rel), { withFileTypes: true }).filter((e) => e.isDirectory()).flatMap((e) => {
    if (e.name === '.git') return rel ? [rel] : [];
    return repositories(root, path.join(rel, e.name));
  });
}

const FILES = ['p', 'p/x', 'n', 'n/own', 'n/d/f', 'a', 'a/n', 'a/x', 'a b', 'c', 'd/x', 'd/y', 'd', 'e/x', 'e/z', '한글'];
const RULES = ['p', 'n', 'a', 'a b', 'd', 'c', 'x', 'own', '*', '!c', 'd/*', 'n/own'];
const ATTRIBUTES = ['* text=auto', 'c merge=union', 'p text eol=crlf', 'a ident', 'd/* -text', 'e/* text', 'c text eol=lf'];
const CONFIGS = [['core.autocrlf', 'input'], ['core.autocrlf', 'true'], ['merge.directoryRenames', 'true'], ['merge.directoryRenames', 'false'],
  ['submodule.recurse', 'true'], ['core.splitIndex', 'true'], ['index.version', '4'], ['merge.renames', 'false'], ['diff.renames', 'copies'],
  ['status.showUntrackedFiles', 'no'], ['core.quotePath', 'false'], ['rebase.updateRefs', 'true'], ['rebase.autoStash', 'true'], ['core.untrackedCache', 'true']];
const lines = (head, tail) => `${[head, 2, 3, 4, 5, 6, 7, 8, tail].join('\n')}\n`;

function build(seed, dir) {
  let a = seed >>> 0;
  const random = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const pick = (list) => list[Math.floor(random() * list.length)];
  const chance = (p) => random() < p;
  const [origin, repo, other] = ['origin.git', 'repo', 'other'].map((name) => path.join(dir, name));
  const log = [];
  const attributes = chance(0.3);
  const sparse = chance(0.3);

  const put = (root, rel, value) => {
    const names = rel.split('/');
    for (let i = 1; i < names.length; i += 1) {
      const parent = path.join(root, ...names.slice(0, i));
      if (lstat(parent) && !lstat(parent).isDirectory()) fs.rmSync(parent);
    }
    const at = path.join(root, rel);
    fs.rmSync(at, { recursive: true, force: true });
    if (value === null) return;
    fs.mkdirSync(path.dirname(at), { recursive: true });
    if (value.link) fs.symlinkSync(value.link, at);
    else { fs.writeFileSync(at, value.text); fs.chmodSync(at, value.mode ?? 0o664); }
  };
  const value = (tag) => {
    if (chance(0.08)) return { link: pick(['c', 'none', 'd']) };
    const text = chance(0.5) ? lines(tag, 9) : lines(1, tag);
    return { text: attributes && chance(0.15) ? text.replace(/\n/g, '\r\n') : text, mode: chance(0.1) ? 0o775 : 0o664 };
  };
  const rules = () => ({ text: Array.from({ length: Math.floor(random() * 3) }, () => `${pick(RULES)}\n`).join('') || '# 없음\n' });
  const move = (root, who) => {
    const [from, to] = [pick(['a', 'd', 'e', 'p', 'c', 'n', 'd/x', 'a/x']), pick(['e', 'dd', 'd', 'moved', 'e/moved', 'p', 'a b'])];
    const parent = lstat(path.join(root, path.dirname(to)));
    if (!lstat(path.join(root, from)) || from === to || to.startsWith(`${from}/`) || lstat(path.join(root, to)) || (parent && !parent.isDirectory())) return false;
    fs.mkdirSync(path.dirname(path.join(root, to)), { recursive: true });
    fs.renameSync(path.join(root, from), path.join(root, to));
    log.push(`${who} mv ${from} ${to}`);
    return true;
  };
  const change = (root, who) => {
    for (let i = 0; i < pick([1, 2]); i += 1) {
      if (chance(0.3)) { const v = rules(); put(root, '.gitignore', v); log.push(`${who} .gitignore ${JSON.stringify(v.text)}`); continue; }
      if (attributes && chance(0.25)) { const text = `${pick(ATTRIBUTES)}\n`; put(root, '.gitattributes', { text }); log.push(`${who} .gitattributes ${JSON.stringify(text)}`); continue; }
      if (chance(0.2) && move(root, who)) continue;
      const rel = pick(FILES);
      const v = chance(0.3) ? null : value(`${who}${i}`);
      put(root, rel, v);
      log.push(`${who} ${v ? 'put' : 'rm'} ${rel}`);
    }
  };
  const commit = (root, message) => { git(root, 'add', '-Af'); git(root, 'commit', '-q', '--allow-empty', '-m', message); };

  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, 'clone', '-q', origin, repo);
  for (let i = 0; i < 4; i += 1) { const rel = pick(FILES); put(repo, rel, { text: lines(1, 9) }); log.push(`base put ${rel}`); }
  put(repo, 'keep', { text: 'keep\n' });
  put(repo, '.gitignore', rules());
  log.push(`base .gitignore ${JSON.stringify(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8'))}`);
  commit(repo, 'base');
  git(repo, 'push', '-q', 'origin', 'main');
  git(dir, 'clone', '-q', origin, other);

  for (let i = 0, n = pick([0, 0, 1, 2, 3]); i < n; i += 1) {
    const rel = pick(FILES);
    if (chance(0.35) && !lstat(path.join(repo, rel))) {
      put(repo, rel, value('짝')); commit(repo, `더함 ${i}`);
      put(repo, rel, null); commit(repo, `지움 ${i}`);
      log.push(`local 더했다 지움 ${rel}`);
    } else { change(repo, `local${i}`); commit(repo, `local ${i}`); }
  }
  git(repo, 'clean', '-fdq');
  for (let i = 0, n = pick([0, 1, 1, 2]); i < n; i += 1) { change(other, `remote${i}`); commit(other, `remote ${i}`); }
  const link = pick(['n', 'a/n', 's']);
  if (chance(0.12) && !git(other, 'ls-files', '--', link, link.split('/')[0]).trim()) {
    git(other, 'update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},${link}`);
    git(other, 'commit', '-q', '-m', 'submodule');
    log.push(`remote submodule ${link}`);
  }
  git(other, 'push', '-q', 'origin', 'main');
  if (chance(0.25)) { const pair = pick(CONFIGS); git(repo, 'config', ...pair); log.push(`config ${pair.join('=')}`); }
  if (sparse) {
    const cone = chance(0.5);
    const patterns = cone ? [pick(['d', 'e', 'a'])]
      : ['/keep', `/${pick(['c', 'p', 'd/', 'e/', 'a/', 'p/'])}`, `/${pick(['a', 'n/', 'a b', '*', 'n'])}`, ...(chance(0.3) ? [`!/${pick(['a', 'n', 'd', 'p/'])}`] : [])];
    git(repo, 'sparse-checkout', 'set', cone ? '--cone' : '--no-cone', ...patterns);
    log.push(`sparse ${cone ? '--cone' : '--no-cone'} ${patterns.join(' ')}`);
  }

  const theirs = new Map(git(other, 'ls-tree', '-r', '-z', 'HEAD').split('\0').filter(Boolean).map((row) => [row.split('\t')[1], row.split(' ')[0]]));
  const incoming = (rel) => {
    const mode = theirs.get(rel);
    if (!mode || mode === '160000') return null;
    const text = spawnSync('git', ['cat-file', 'blob', `HEAD:${rel}`], { cwd: other }).stdout;
    return mode === '120000' ? { link: text.toString() } : { text, mode: mode === '100755' ? 0o775 : 0o664 };
  };
  if (chance(0.6) && incoming('.gitignore')) { put(repo, '.gitignore', incoming('.gitignore')); log.push('work .gitignore = 원격'); }
  const nested = pick(['n', 'n', 'a/n', 'd']);
  const home = path.join(repo, nested);
  if (chance(0.45) && !lstat(home) && (lstat(path.dirname(home))?.isDirectory() ?? true)) {
    fs.mkdirSync(home, { recursive: true });
    git(home, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(home, 'own'), (chance(0.3) && incoming(`${nested}/own`)?.text) || 'mine\n');
    git(home, 'add', '-A');
    git(home, 'commit', '-qm', 'push 하지 않은 커밋');
    if (chance(0.3)) fs.writeFileSync(path.join(home, '.gitignore'), 'own\nd\n');
    log.push(`work 중첩 저장소 ${nested}/`);
  }
  for (let i = 0, n = pick([1, 2, 3]); i < n; i += 1) {
    const rel = pick(FILES);
    const names = rel.split('/');
    const underFile = names.slice(0, -1).some((_, k) => { const s = lstat(path.join(repo, ...names.slice(0, k + 1))); return s && !s.isDirectory(); });
    if (lstat(path.join(repo, rel))?.isDirectory() || (underFile && chance(0.8))) continue;
    const same = chance(0.55) ? incoming(rel) : null;
    const tracked = git(repo, 'ls-files', '--', rel).trim() !== '';
    if (tracked && !same && chance(0.7)) continue;
    const v = tracked && chance(0.05) ? null : { ...(same ?? { text: 'mine\n' }) };
    if (v && !v.link && chance(0.1)) v.mode = 0o775;
    put(repo, rel, v);
    log.push(`work ${v ? 'put' : 'rm'} ${rel}${same ? ' = 원격' : ''}`);
  }
  const stage = pick(FILES);
  if (chance(0.05) && lstat(path.join(repo, stage))?.isFile()) { run(repo, 'add', '-f', '--', stage); log.push(`stage ${stage}`); }
  return { repo, log };
}

const total = { states: 0, oldOk: 0, newOk: 0, oldLost: 0, newLost: 0, gained: 0, conflict: 0, dirty: 0, error: 0, skipped: 0 };
const problems = [];
for (let seed = Number(first); seed < Number(first) + Number(count); seed += 1) {
  const dir = path.join(top, String(seed));
  fs.mkdirSync(dir);
  let w;
  try { w = build(seed, dir); } catch { total.skipped += 1; fs.rmSync(dir, { recursive: true, force: true }); continue; }
  const [oldRepo, newRepo, reference] = ['old', 'new', 'reference'].map((name) => {
    const at = path.join(dir, name);
    spawnSync('cp', ['-a', w.repo, at]);
    return at;
  });
  const listed = status(w.repo);
  if (!listed.length) { fs.rmSync(dir, { recursive: true, force: true }); continue; }
  const names = listed.map(([, rel]) => rel.replace(/\/$/, ''));
  const kept = [...names.flatMap((rel) => read(w.repo, rel)), ...repositories(w.repo).flatMap((rel) => read(w.repo, `${rel}/.git`)).filter(([rel]) => !rel.endsWith('/index'))];
  const lost = (repo) => kept.filter((entry) => JSON.stringify(read(repo, entry[0])) !== JSON.stringify([entry])).map(([rel]) => rel);
  const state = (repo) => [git(repo, 'rev-parse', 'HEAD'), git(repo, 'ls-files', '-s'), JSON.stringify(status(repo))];
  const was = state(w.repo);
  const call = (sync, root) => { try { return sync({ root, base: 'main' }); } catch (e) { return { threw: e.message }; } };
  const [ro, rn] = [call(before, oldRepo), call(after, newRepo)];
  const [oldLost, newLost] = [lost(oldRepo), lost(newRepo)];
  git(reference, 'reset', '-q', '--hard', '--no-recurse-submodules');
  git(reference, 'clean', '-ffdxq');
  git(reference, 'fetch', '-q', 'origin');
  const rebase = run(reference, 'rebase', '--no-autostash', '--fork-point', 'origin/main');
  const conflicted = /CONFLICT|could not apply/.test(rebase.stdout + rebase.stderr);
  const tree = (repo) => git(repo, 'rev-parse', 'HEAD^{tree}');
  const history = (repo) => git(repo, 'log', '--format=%T %an %ae %at %B');
  const tracked = (repo) => JSON.stringify(status(repo).filter(([code]) => code !== '??'));

  const bad = [];
  if (rn.threw) bad.push(`예외: ${rn.threw}`);
  if (newLost.length) bad.push(`잃음: ${newLost.slice(0, 3)}`);
  if (!rn.ok && JSON.stringify(state(newRepo)) !== JSON.stringify(was)) bad.push('멈췄는데 상태가 바뀜');
  if (ro.ok && !oldLost.length && !rn.ok) bad.push(`옛 구현은 최신화, 새 구현은 ${rn.skipped}: ${rn.dirtyPaths ?? rn.reason}`);
  // 새로 checkout 한 사본에서는 속성과 어긋난 파일이 수정으로 보여 rebase 가 시작하지 못할 수 있다. 그때는 견줄 기준이 없다.
  if (rn.ok && conflicted) bad.push('새 구현은 최신화, git rebase 는 충돌');
  if (rn.ok && rebase.status === 0 && history(newRepo) !== history(reference)) bad.push('git rebase 와 커밋이 다름');
  if (rn.skipped === 'conflict' && rebase.status === 0) bad.push('새 구현은 충돌, git rebase 는 성공');
  if (rn.ok && ro.ok && !oldLost.length && (tree(oldRepo) !== tree(newRepo) || tracked(oldRepo) !== tracked(newRepo))) bad.push('옛 구현과 결과가 다름');
  if (git(newRepo, 'worktree', 'list', '--porcelain').match(/^worktree /gm).length !== 1) bad.push('임시 워크트리가 남음');
  if (fs.existsSync(path.join(newRepo, '.git/index.lock'))) bad.push('index lock 이 남음');
  if (fs.readdirSync(scratch).length) bad.push('임시 파일이 남음');

  total.states += 1;
  total.oldOk += ro.ok ? 1 : 0;
  total.newOk += rn.ok ? 1 : 0;
  total.oldLost += oldLost.length ? 1 : 0;
  total.newLost += newLost.length ? 1 : 0;
  total.gained += rn.ok && !(ro.ok && !oldLost.length) ? 1 : 0;
  if (!rn.ok && rn.skipped) total[rn.skipped] += 1;
  if (bad.length) problems.push({ seed, bad, status: listed.map((row) => row.join(' ')), log: w.log });
  fs.rmSync(dir, { recursive: true, force: true });
}
fs.rmSync(top, { recursive: true, force: true });
console.log(JSON.stringify({ total, problemCount: problems.length, problems: problems.slice(0, 10) }, null, 1));
