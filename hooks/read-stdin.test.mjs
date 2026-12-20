import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const module = new URL('./read-stdin.mjs', import.meta.url).href;

test('기동이 stdin 기한보다 늦어도 이미 들어온 입력은 읽는다', () => {
  // 부하로 기동이 2.5초를 넘긴 상황을 바쁜 대기로 흉내 낸다. 기한 타이머가 곧바로 발화하면 정상 입력까지 거부된다(#605 리뷰).
  const script = `const until = performance.now() + 2700; while (performance.now() < until) {}
const { readStdin } = await import(${JSON.stringify(module)});
try { process.stdout.write(await readStdin()); } catch (error) { process.stdout.write('ERR ' + error.code); }
process.stdin.destroy();`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', input: '{"a":1}', timeout: 10000 });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '{"a":1}');
});
