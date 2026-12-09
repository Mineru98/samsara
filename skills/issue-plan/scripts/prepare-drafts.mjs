import { spawnSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { withLocks, writeFileAtomic } from './issue-lock.mjs';

function git(args, cwd, input) {
  const result = spawnSync('git', args, { cwd, input, encoding: 'utf8' });
  if (result.error || result.signal) throw result.error ?? new Error(`git: ${result.signal}`);
  return result;
}

try {
  const rootResult = git(['rev-parse', '--show-toplevel'], process.cwd());
  if (rootResult.status !== 0) throw new Error(rootResult.stderr);
  const root = rootResult.stdout.replace(/\n$/, '');
  const drafts = process.argv.slice(2);
  const matches = drafts.map((draft) => /^\.issue\/plan\/([^/\r\n]+)\/(?:plan\.json|P\d\d\.md)$/.exec(draft));
  if (!drafts.length || matches.some((match) => !match || match[1] === '.' || match[1] === '..' || match[1] !== matches[0][1])) {
    throw new Error('한 계획의 초안 경로를 모두 지정해야 한다');
  }
  const dir = `.issue/plan/${matches[0][1]}`;
  const reviews = drafts.flatMap((draft) => {
    const key = /\/(P\d\d)\.md$/.exec(draft)?.[1];
    return key ? [`${dir}/${key}-duplicate-review.json`] : [];
  });
  const files = [...new Set([...drafts, ...reviews, `${dir}/tracking-duplicate-review.json`])];
  function inspect() {
    const tracked = git(['ls-files', '-z', '--', ...files.map((file) => `:(literal)${file}`)], root);
    if (tracked.status !== 0) throw new Error(tracked.stderr);
    if (tracked.stdout) throw new Error(`추적 중인 초안: ${tracked.stdout.split('\0')[0]}`);
    const rules = git(['check-ignore', '-v', '-n', '-z', '--stdin'], root, `${files.join('\0')}\0`);
    if (rules.status !== 0 && rules.status !== 1) throw new Error(rules.stderr);
    const fields = rules.stdout.split('\0');
    if (fields.length !== files.length * 4 + 1 || fields.at(-1) !== '') throw new Error('ignore 검사 결과를 확인할 수 없다');
    let needsExclude = false;
    for (let i = 0; i < files.length; i++) {
      const pattern = fields[i * 4 + 2];
      if (fields[i * 4 + 3] !== files[i]) throw new Error('ignore 검사 결과를 확인할 수 없다');
      if (pattern.startsWith('!')) throw new Error(`무시 예외가 적용된 초안: ${files[i]}`);
      if (!pattern) needsExclude = true;
    }
    return needsExclude;
  }
  if (inspect()) withLocks([{ scope: 'git-admin' }], () => {
    if (!inspect()) return;
    const result = git(['rev-parse', '--git-path', 'info/exclude'], root);
    const excludePath = result.stdout.replace(/\n$/, '');
    if (result.status !== 0 || !excludePath) throw new Error(result.stderr || 'exclude 경로를 확인할 수 없다');
    let exclude = path.resolve(root, excludePath);
    let previous;
    let mode;
    let exists = true;
    try {
      lstatSync(exclude);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      exists = false;
    }
    if (exists) {
      exclude = realpathSync(exclude);
      previous = readFileSync(exclude);
      mode = statSync(exclude).mode & 0o777;
    } else {
      previous = Buffer.alloc(0);
      mode = 0o644;
    }
    const escapedId = matches[0][1].replace(/[\\*?\[\]]/g, '\\$&');
    writeFileAtomic(exclude, Buffer.concat([previous, Buffer.from(`\n/.issue/plan/${escapedId}/*\n`)]), { mode });
  }, { cwd: root, operation: 'issue-plan draft exclude' });
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
