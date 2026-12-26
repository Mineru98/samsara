/**
 * #632 변형 검사. 구현에서 안전장치를 하나씩 뺀 변형을 임시 폴더에 만들고, sync-base 테스트가 실패해 알아채는지 본다.
 *   node .issue/632/evidence/mutation.mjs <동시 실행 수>
 *
 * 변형마다 [원래 코드, 바꾼 코드] 의 목록이다. 원래 코드가 정확히 한 곳에 있지 않으면 `적용 못 함` 으로 적는다.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const jobs = Number(process.argv[2] ?? 4);
for (const key of Object.keys(process.env)) if (/^(GIT_|HERDR)/.test(key)) delete process.env[key];
const wt = path.resolve(import.meta.dirname, '../../..');
const top = fs.mkdtempSync(path.join(tmpdir(), 'mutation-632-'));
const rel = 'skills/issue-merge/scripts/issue-common.mjs';
const src = fs.readFileSync(path.join(wt, rel), 'utf8');
const mutations = {
  '원본(변형 없음)': [],
  '- 로 시작하는 이름을 옵션으로 읽음': [['f=./%P;', 'f=%P;']],
  '숨긴 서브모듈의 수정을 놓침': [["'--no-renames', '--ignore-submodules=none'])", "'--no-renames'])"]],
  '숨긴 서브모듈의 변경을 놓침': [["'--no-renames', '--ignore-submodules=none', ...args.slice(1)", "'--no-renames', ...args.slice(1)"]],
  '되돌리지 못한 숨긴 파일을 알리지 않음': [[', ...gone()],', '],']],
  '정식 서브모듈도 막음': [["if (!linked) blocked.add(repo);", 'blocked.add(repo);']],
  '.git 폴더를 품은 서브모듈을 놓침': [["&& lstatSync(inTree(target, `${repo}.git`)).isFile()", '']],
  '지워질 저장소를 보지 않음': [['of found.dir ? repositoriesIn(target, rel) : []', 'of []']],
  'bare 저장소를 놓침': [["|| ['HEAD', 'objects', 'refs'].every(has)", '']],
  '서브모듈 자리의 폴더를 막음': [["if (found.vacant || (found.dir && change.mode === '160000')) continue;", 'if (found.vacant) continue;']],
  '겹침 검사 없음': [['if (blocked.length) return dirty(blocked);', '']],
  '원격 파일과 비교하지 않음': [['?? (theirs.has(rel) ? sameAs(target, rel, theirs.get(rel)) : null)', '']],
  'sparse 를 고려하지 않음': [["if (unwritten.has(rel) && own.get(rel) !== rel) continue;", '']],
  'sparse 를 파일로만 물음': [["!inside.has(rel) && !inside.has(`${rel}/x`)", '!inside.has(rel)']],
  'sparse 밖 내 파일을 막음': [['if (kind || unwritten.has(rel))', 'if (kind)']],
  'keep 의 stat 을 먼저 채움': [["    if (r.code === 0) r = git(['write-tree'], locked);", "    git(['update-index', '-q', '--refresh'], locked);\n    if (r.code === 0) r = git(['write-tree'], locked);"]],
  'HEAD 트리에서 옮김': [['    const from = r.out;', '    const from = before;']],
  'ref 사전 확인 없음': [["prepare\\nabort\\n`", "abort\\n`"]],
  '되돌리기 없음': [["git(['checkout-index', '--ignore-skip-worktree-bits', '-z', '--stdin']", "0 && git(['checkout-index', '--ignore-skip-worktree-bits', '-z', '--stdin']"]],
  '숨긴 파일을 되돌리지 않음': [["'checkout-index', '--ignore-skip-worktree-bits', ", "'checkout-index', "]],
  'git status 가 숨긴 서브모듈의 stage 를 놓침': [["'--ignore-submodules=none', commit]", 'commit]']],
  '브랜치를 옮긴 뒤에 index 를 씀': [["    git(['update-index', '-q', '--refresh'], locked);\n    if (currentBranch(target) !== base) return switched;\n    // 이 둘", '    if (currentBranch(target) !== base) return switched;\n    // 이 둘'], ['if (r.code === 0) renameSync(lock, index);', "if (r.code === 0) { git(['update-index', '-q', '--refresh'], locked); renameSync(lock, index); }"]],
  '쓰기 전에 멈춰도 남은 것을 셈': [['lost: started && [', 'lost: [']],
  '실패한 명령을 잘못 알림': [['args.find((arg) => /^[a-z][a-z-]*$/.test(arg))', 'args[0]']],
  '메시지 끝에 줄을 더함': [['body.slice(0, -1)', 'body']],
  'rebase-cousins 를 꺼진 것으로 봄': [["merges.code !== 1 && merges.out !== 'false'", "merges.out === 'true'"]],
  '쓴 파일을 치우지 않음': [['attempt(rmSync, rel);', 'attempt(() => {}, rel);']],
  '옮긴 브랜치를 되돌리지 않음': [['if (head() === after) moveHead(before, after);', '']],
  '사용자가 고친 파일도 치움': [[' && writtenFrom(target, rel, after, change)', '']],
  '쓰다 만 파일을 놓침': [['.subarray(0, bytes.length).equals(bytes)', '.equals(bytes)']],
  '만든 폴더를 남김': [['attempt(rmdirSync, at);', ';']],
  '서브모듈로 바꾼 자리를 남김': [["if (mode === '160000') made.set(rel, rel);", '']],
  '필터가 실패한 뒤 멈춤': [['for (const rel of gone()) restore([rel]);', '']],
  'stage 확인 없음': [['if (r.code !== 0) return { code: 1, err: r.err ||', 'if (false) return { code: 1, err: r.err ||']],
  '옮기기 직전 브랜치 확인 없음': [['    if (currentBranch(target) !== base) return switched;\n    // 이 둘', '    // 이 둘']],
  '옮긴 index 확인 없음': [['r = compare(after);', '']],
  '-N 으로 올린 이름도 셈': [["'--ita-invisible-in-index', ", '']],
  '죽은 git 의 lock 을 남김': [['rmSync(`${lock}.lock`, { force: true });', '']],
  'stat 을 비교하지 않음': [['stamp(rel) !== stamps.get(rel) && ', '']],
  '되돌릴 때 받아온 속성을 보지 않음': [['[`--attr-source=${commit}`, \'cat-file\'', "['cat-file'"]],
  '만든 폴더의 맨 위를 모름': [['made.set(rel, found.path)', 'made.set(rel, rel)']],
  '되돌린 파일도 잃었다고 함': [['if (!changes.has(at) || at === rel) covered.set', 'covered.set']],
  '받지 않은 서브모듈의 파일을 놓침': [['leaving && stamp(`${rel}/.git`) ?', 'leaving ?']],
  '서명 커밋의 인코딩을 정하지 않음': [["['-c', 'i18n.commitEncoding=UTF-8', 'commit-tree'", "['commit-tree'"]],
  '서명 뒤 작성자를 보지 않음': [['if (readCommit(target, signed).author !== author) throw', 'if (false) throw']],
  '새 커밋을 검사함': [["'--literally', ", '']],
  '값 없는 rebaseMerges 를 놓침': [['merges.code !== 1 && merges.out', "git(['config', 'rebase.rebaseMerges'], { cwd: target }).out && merges.out"]],
  '규칙 파일이 없으면 던짐': [['return new Set(); // 규칙', "throw new Error('x'); // 규칙"]],
  '규칙 파일이 없으면 안 쓴다고 봄': [['return new Set(); // 규칙', 'return new Set(rels); // 규칙']],
  'driver 가 쓴 파일을 되돌리지 않음': [['cmp -s "$t" "$f" || cp -p "$t" "$f"', ':']],
  'driver 가 바꾼 권한을 남김': [['|| cp -p "$t" "$f"', '|| cat "$t" > "$f"']],
  'driver 가 만든 파일을 남김': [['none) rm -f "$f" ;;', 'none) ;;']],
  'driver 의 stdout 을 떼지 않음': [[') >&2\n', ')\n']],
  '서브모듈의 변경을 막음': [["!item.kind && item.head.mode !== '160000')", '!item.kind)']],
  '없어질 서브모듈의 수정을 놓침': [["items.filter((item) => item.untracked || item.head.mode === '160000')", 'items.filter((item) => item.untracked)']],
  '지우기만 하는 경로도 막음': [["if (change.mode === '000000' || (!mine && !['000000', '160000'].includes(change.was.mode))) continue;", "if (!mine && (change.mode === '000000' || !['000000', '160000'].includes(change.was.mode))) continue;"]],
  '서브모듈을 kept 에 셈': [['mine = [...tracked.filter((item) => item.kind), ...same];', 'mine = [...tracked, ...same];']],
  '다른 인코딩을 옮기지 않음': [["if (encoding && (sign || encoding !== config('i18n.commitEncoding')))", 'if (encoding && sign)']],
  '같은 인코딩도 옮김': [["if (encoding && (sign || encoding !== config('i18n.commitEncoding')))", 'if (encoding)']],
  'encoding 줄을 버림': [['...(encoding ? [`encoding ${encoding}`] : [])', '']],
  'notes 를 옮기지 않음': [["if (next.rewritten.length) git(['notes'", "if (false) git(['notes'"]],
  '덮은 서브모듈을 알리지 않음': [['leaving && stamp(`${rel}/.git`) ? [`${rel}/.git`]', 'leaving && stamp(`${rel}/.git`) ? []']],
  '빈 커밋을 같은 변경으로 봄': [["if (row[0] === '=' && !empty) continue;", "if (row[0] === '=') continue;"]],
  '덮은 무시 대상을 알리지 않음': [['lost: started && [...[...covered]', 'lost: started && [...[]']],
  '실패 뒤 lock 을 남김': [["  rmSync(lock, { force: true });\n  return {", '  return {']],
  'lock 을 무시': [['copyFileSync(index, lock, constants.COPYFILE_EXCL);', 'copyFileSync(index, lock);']],
  '서브모듈 재귀를 끄지 않음': [["'-u', '--no-recurse-submodules'", "'-u'"]],
  '원격에 있는 커밋을 또 얹음': [["if (row[0] === '=' && !empty) continue;", '']],
  '비게 된 커밋을 남김': [['if (tree === onto.tree && !empty) continue;', '']],
  '처음부터 빈 커밋을 버림': [['if (tree === onto.tree && !empty) continue;', 'if (tree === onto.tree) continue;']],
  'fork-point 를 보지 않음': [["...(fork ? [`^${fork}`] : [])", '']],
  '속성을 작업 트리에서 읽음': [['...(same ? [] :', '...(true ? [] :']],
  '죽는 git 을 알아채지 못함': [['/ 2\\.4[12]\\./', '/ 9\\.9\\./']],
  '합치는 방식이 달라도 작업 트리의 것을 봄': [["crashes && mergesAlike(target, onto.oid, [pick, onto].flatMap(({ oid: to }) => [...rawDiff(target, ['diff-tree', '-r', parent.oid, to]).keys()]))", 'crashes']],
  '합치는 방식을 견주지 않고 포기함': [['return rules() === rules(', 'return false && rules() === rules(']],
  '받아올 쪽이 바꾼 경로를 보지 않음': [['[pick, onto].flatMap(', '[pick].flatMap(']],
  '로컬 커밋이 바꾼 경로를 보지 않음': [['[pick, onto].flatMap(', '[onto].flatMap(']],
  '죽는 git 에서 할 일을 알리지 않음': [["${crashes ? '. git 을 2.43 이상으로 올리거나 직접 rebase 한다.' : ''}", '']],
  '서명하지 않음': [["const sign = config('--bool', 'commit.gpgSign') === 'true';", 'const sign = false;']],
  'rebaseMerges 를 보지 않음': [['if (merges.code !== 1 && merges.out', 'if (false && merges.out']],
  '첫 커밋을 다루지 않음': [['parentOid ?? object(', 'parentOid ?? String(']],
  'git am 을 보지 않음': [["'rebase-apply/applying'", "'rebase-apply/none'"]],
  'pre-rebase 를 부르지 않음': [["next.rewritten.length ? git(['hook', 'run'", "false ? git(['hook', 'run'"]],
  'post-checkout 을 부르지 않음': [["if (before !== next.commit) git(['hook'", "if (false) git(['hook'"]],
  '작업 폴더가 아니라 목록의 경로를 씀': [["git(['rev-parse', '--show-toplevel'], { cwd: main }).out || main", 'main']],
  'origin/<base> 를 이름으로 씀': [["rawDiff(target, ['diff-tree', '-r', before, tip])", "rawDiff(target, ['diff-tree', '-r', before, `origin/${base}`])"]],
  '서브모듈 상태까지 봄': [["['diff-files', '--ignore-submodules=all']", "['diff-files']"]],
  '이름을 UTF-8 로 읽음': [["cwd: target, encoding: 'latin1', maxBuffer: Infinity, ...opts", "cwd: target, encoding: 'utf8', maxBuffer: Infinity, ...opts"]],
  'core.symlinks=false 를 보지 않음': [["=== 'false' : mode.startsWith('100')", "=== 'never' : mode.startsWith('100')"]],
};
const run = (name, edits) => new Promise((done) => {
  let text = src;
  for (const [a, b] of edits) {
    if (text.split(a).length !== 2) { done([name, `적용 못 함(${text.split(a).length - 1}곳): ${a.slice(0, 50)}`]); return; }
    text = text.replace(a, () => b);
  }
  const dir = fs.mkdtempSync(path.join(top, 'm-'));
  for (const part of ['skills', 'tests', 'scripts', 'tools']) spawnSync('cp', ['-r', path.join(wt, part), dir]);
  fs.writeFileSync(path.join(dir, rel), text);
  const tmp = path.join(dir, 'tmp');
  fs.mkdirSync(tmp);
  const p = spawn(process.execPath, ['--test', '--test-reporter=tap', '--test-name-pattern=sync-base', 'skills/issue-merge/scripts/issue-merge-wrapup.test.mjs'],
    { cwd: dir, env: { ...process.env, TMPDIR: tmp, NODE_TEST_CONTEXT: undefined } });
  let out = '';
  p.stdout.on('data', (d) => { out += d; });
  p.on('close', () => {
    const failed = [...out.matchAll(/^not ok \d+ - (.*)$/gm)].map((m) => m[1].replace(/^sync-base( #632)?: /, ''));
    done([name, failed.length ? `잡음 ${failed.length}건: ${failed.slice(0, 2).map((x) => x.slice(0, 46)).join(' | ')}` : '통과(잡지 못함)']);
  });
});
const queue = Object.entries(mutations);
const results = new Map();
await Promise.all(Array.from({ length: jobs }, async () => { for (let next = queue.shift(); next; next = queue.shift()) { const [name, r] = await run(...next); results.set(name, r); } }));
for (const name of Object.keys(mutations)) console.log(`- ${name}: ${results.get(name)}`);
const tally = (word) => [...results].filter(([name, r]) => mutations[name].length && r.startsWith(word)).length;
console.log(`합계: 변형 ${results.size - 1} / 잡음 ${tally('잡음')} / 잡지 못함 ${tally('통과')} / 적용 못 함 ${tally('적용')}`);
spawnSync('chmod', ['-R', 'u+rwX', top]);
fs.rmSync(top, { recursive: true, force: true });
