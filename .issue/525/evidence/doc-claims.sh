#!/bin/sh
# Usage: sh doc-claims.sh   (run from the repository root)
# Runs reviewPr end to end (herdr unavailable -> direct path) in a temp copy of the scripts and
# prints the outcome and leftover reservations for the three bwrap cases SKILL.md describes.
set -eu
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cp -r skills/pr-review/scripts "$tmp/scripts"
cat >> "$tmp/scripts/pr-review.test.mjs" <<'JS'

test('DOCCLAIM', async t => {
  const realBwrap = execFileSync('/bin/sh', ['-c', 'command -v bwrap'], { encoding: 'utf8' }).trim();
  const realGit = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const saved = process.env.PATH;
  const cases = {
    'bwrap not found': null,
    'real bwrap fails to set up': `#!/bin/sh\nexec ${realBwrap} --no-such-option "$@"\n`,
    'exit not confirmed after start': '#!/bin/sh\nkill -9 $$\n',
  };
  for (const [name, wrapper] of Object.entries(cases)) {
    const f = await fixture(t);
    const bin = path.join(f.root, 'bin');
    await mkdir(bin);
    await symlink(realGit, path.join(bin, 'git'));
    await writeFile(path.join(bin, 'claude'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    if (wrapper) await writeFile(path.join(bin, 'bwrap'), wrapper, { mode: 0o755 });
    const lockRoot = path.join(f.root, 'locks');
    process.env.PATH = bin;
    let outcome;
    try {
      outcome = await reviewPr({ target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, 'run'), host: 'claude' },
        { request: f.request, lockRoot, run: createHerdrReview({ transport: { available: async () => false } }) });
    } finally { process.env.PATH = saved; }
    const prLocks = await readdir(lockRoot).then(list => list.length, () => 0);
    const reservation = await lstat(path.join(f.bare, '.issue', 'review-runner', 'active')).then(() => 'kept', () => 'none');
    console.log(`RESULT ${name}: state=${outcome.state} reason=${outcome.reason} prLocks=${prLocks} runnerReservation=${reservation}`);
  }
});
JS
node --test --test-name-pattern=DOCCLAIM "$tmp/scripts/pr-review.test.mjs" 2>&1 | grep -E 'RESULT|^. (tests|pass|fail)' | sed 's/^. //; s/^# //'
