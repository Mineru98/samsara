/**
 * #632 이름이 대소문자나 유니코드 정규화만 다른 파일이 겹칠 때 옛 구현과 새 구현의 sync-base 를 견준다. 임시 폴더만 쓴다.
 *   bash .issue/632/evidence/casefold.sh node .issue/632/evidence/case-clash.mjs <이름=tools/shared 폴더>...
 *
 * 규칙 조건은 이슈에 적힌 대로 HEAD 의 .gitignore 가 그 이름을 무시하고, 원격이 그 규칙을 없앴고, 작업 트리의 .gitignore 는 받아올 내용과 같은 상태다.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
const mods = process.argv.slice(2);
for (const k of Object.keys(process.env)) if (/^(GIT_|HERDR)/.test(k)) delete process.env[k];
const top = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'cfc-')));
Object.assign(process.env, { HOME: top, LC_ALL: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', SAMSARA_DISABLE_HERDR: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' });
const git = (cwd, ...a) => { const r = spawnSync('git', a, { cwd, encoding: 'latin1' }); if (r.status !== 0) throw new Error(`${a.join(' ')}: ${r.stderr}`); return r.stdout; };
const put = (dir, files) => { for (const [f, t] of Object.entries(files)) { const at = path.join(dir, f); if (t === null) { fs.rmSync(at, { recursive: true }); continue; } fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, t); } };
const commit = (dir, files, m) => { put(dir, files); git(dir, 'add', '-Af'); git(dir, 'commit', '-q', '--allow-empty', '-m', m); };
const nest = (r, rel) => { const at = path.join(r, rel); fs.mkdirSync(at, { recursive: true }); git(at, 'init', '-q', '-b', 'main'); commit(at, { own: 'mine\n' }, 'unpushed'); };
const nfc = '전후'.normalize('NFC'); const nfd = '전후'.normalize('NFD');
const rule = (name) => ({ base: { '.gitignore': `${name}\n` }, remoteIgnore: '# none\n' });
const cases = {
  '내 Foo, 원격은 foo (다른 내용)': { remote: { foo: 'theirs\n' }, work: { Foo: 'mine\n' } },
  '내 Foo, 원격은 foo (같은 내용)': { remote: { foo: 'same\n' }, work: { Foo: 'same\n' } },
  '규칙 조건: 내 Foo, 원격은 foo': { ...rule('foo'), remote: { foo: 'theirs\n' }, work: { Foo: 'mine\n' } },
  '규칙 조건: 내 P/x, 원격은 파일 p': { ...rule('p'), remote: { p: 'theirs\n' }, work: { 'P/x': 'mine\n' } },
  '규칙 조건: 저장소 N/, 원격은 파일 n': { ...rule('n'), remote: { n: 'theirs\n' }, nested: 'N' },
  '저장소 N/, 원격은 n/own': { remote: { 'n/own': 'theirs\n' }, nested: 'N' },
  '내 NFD, 원격은 NFC (다른 내용)': { remote: { [nfc]: 'theirs\n' }, work: { [nfd]: 'mine\n' } },
  '내 NFD, 원격은 NFC (같은 내용)': { remote: { [nfc]: 'same\n' }, work: { [nfd]: 'same\n' } },
  '받아온 규칙이 foo 무시, 로컬이 foo 더했다 지움, 내 Foo': { remoteIgnore: 'foo\n', local: [{ foo: 'l\n' }, { foo: null }], work: { Foo: 'mine\n' } },
  '원격이 readme 를 README 로 바꿈, 다른 내 파일': { base: { readme: 'r\n' }, caseRename: ['readme', 'README'], work: { u: 'mine\n' } },
  '원격이 readme 를 README 로 바꿈, 내가 readme 를 고침': { base: { readme: 'r\n' }, caseRename: ['readme', 'README'], work: { readme: 'mine\n' } },
};
const digest = (at) => { let s; try { s = fs.lstatSync(at); } catch (e) { if (!['ENOENT', 'ENOTDIR'].includes(e.code)) throw e; return null; } if (s.isDirectory()) return fs.readdirSync(at).sort().map((n) => [n, digest(path.join(at, n))]); return `${(s.mode & 0o777).toString(8)} ${createHash('sha1').update(fs.readFileSync(at)).digest('hex')}`; };
let n = 0;
for (const [name, c] of Object.entries(cases)) {
  const out = [];
  for (const mod of mods) {
    const [label, dir] = mod.split('=');
    const root = path.join(top, String(n += 1)); fs.mkdirSync(root);
    const [o, r, w] = ['o.git', 'r', 'w'].map((x) => path.join(root, x));
    git(root, 'init', '-q', '--bare', '-b', 'main', o); git(root, 'clone', '-q', o, r);
    commit(r, { keep: 'k\n', ...c.base }, 'base'); git(r, 'push', '-q', 'origin', 'main'); git(root, 'clone', '-q', o, w);
    if (c.caseRename) git(w, 'mv', ...c.caseRename);
    commit(w, { other: 'o\n', ...(c.remoteIgnore && { '.gitignore': c.remoteIgnore }), ...c.remote }, 'remote'); git(w, 'push', '-q', 'origin', 'main');
    for (const f of c.local ?? []) commit(r, f, 'local');
    if (c.nested) nest(r, c.nested);
    if (c.base?.['.gitignore']) put(r, { '.gitignore': c.remoteIgnore });
    put(r, c.work ?? {});
    const listed = git(r, 'status', '--porcelain', '-z', '-uall', '--no-renames').split('\0').filter(Boolean).map((x) => Buffer.from(x.slice(3), 'latin1').toString('utf8').replace(/\/$/, '')).filter((x) => x !== '.gitignore');
    const before = listed.map((x) => [x, digest(path.join(r, x))]);
    const state = () => [git(r, 'rev-parse', 'HEAD'), git(r, 'ls-files', '-s')].join('');
    const was = state();
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', `const { syncBaseCheckout } = await import(${JSON.stringify(path.resolve(dir, 'issue-common.mjs'))}); console.log(JSON.stringify(syncBaseCheckout({ root: process.cwd(), base: 'main' })));`], { cwd: r, encoding: 'utf8' });
    let j; try { j = JSON.parse(res.stdout); } catch { j = { skipped: `예외 ${res.stderr.slice(0, 80)}` }; }
    const lost = before.filter(([x, d]) => JSON.stringify(digest(path.join(r, x))) !== JSON.stringify(d)).map(([x]) => x);
    out.push(`${label}: ${j.ok ? 'ok' : `${j.skipped}${j.dirtyPaths ? ` ${j.dirtyPaths}` : ''}`}${lost.length ? ` **잃음 ${lost}**` : ' 그대로'}${!j.ok && state() !== was ? ' **상태 바뀜**' : ''}${j.ok ? ` 남은 status ${JSON.stringify(Buffer.from(git(r, 'status', '--porcelain'), 'latin1').toString('utf8').trim())}` : ''}`);
  }
  console.log(`${name}\n    ${out.join('\n    ')}`);
}
fs.rmSync(top, { recursive: true, force: true });
