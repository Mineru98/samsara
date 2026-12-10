import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoSettingsLocation } from '../../issue-merge/scripts/issue-settings.mjs';

try {
  const [repo, login] = process.argv.slice(2);
  if (process.argv.length !== 4 || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo ?? '') || repo.split('/').some(part => part === '.' || part === '..') || !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(login ?? '')) throw new Error('사용법: review-trust.mjs <owner/repo> <사용자가 선택한 GitHub 로그인>');
  if (process.env.GH_REPO && process.env.GH_REPO.replace(/^github\.com\//, '') !== repo) throw new Error('GH_REPO 불일치');
  const { checkout } = repoSettingsLocation(process.cwd());
  if (!checkout) throw new Error('메인 체크아웃 없음');
  const remote = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: checkout, encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const match = /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/i.exec(remote);
  if (!match || match[1].toLowerCase() !== repo.toLowerCase()) throw new Error('메인 체크아웃 origin 저장소 불일치');
  const gh = endpoint => JSON.parse(execFileSync('gh', ['api', endpoint, '--hostname', 'github.com'], { cwd: checkout, encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] }));
  if (gh('repos/{owner}/{repo}').full_name !== repo) throw new Error('저장소 불일치');
  const account = gh(`users/${login}`);
  if (typeof account.login !== 'string' || account.login.toLowerCase() !== login.toLowerCase() || !Number.isSafeInteger(account.id) || account.id <= 0) throw new Error('계정 ID 확인 실패');
  const file = join(checkout, '.issue', 'review-trust.json');
  execFileSync('git', ['check-ignore', '-q', '--', '.issue/review-trust.json'], { cwd: checkout, stdio: 'ignore' });
  mkdirSync(join(checkout, '.issue'), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ repo, trustedAuthorId: account.id }, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  process.stdout.write(`신뢰 설정 생성: ${file} (${repo}, ${account.login}, ID ${account.id})\n`);
} catch (error) {
  process.stderr.write(`신뢰 설정을 만들지 않았습니다: ${error.message}\n`);
  process.exitCode = 1;
}
