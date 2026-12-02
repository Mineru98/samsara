import assert from 'node:assert/strict';
import test from 'node:test';
import { redact } from './issue-redact.mjs';

const env = {
  GH_TOKEN: 'tok-1234567890',
  HTTP_AUTHORIZATION: 'header-secret-value',
  GIT_AUTHOR_NAME: 'Alice Example',
  GIT_AUTHOR_EMAIL: 'alice@example.com',
  SAMSARA_ENV_API_KEY: 'tok-1234567890-extended',
};

test('이름이 민감한 환경변수 값은 가리고 작성자 정보는 남긴다', () => {
  const text = 'push by Alice Example <alice@example.com> failed: header-secret-value tok-1234567890';
  assert.equal(redact(text, env), 'push by Alice Example <alice@example.com> failed: [REDACTED] [REDACTED]');
});

test('넘긴 env 의 값도 가리고, 한 값을 품은 더 긴 값은 통째로 가린다', () => {
  assert.equal(redact('key=tok-1234567890-extended', env), 'key=[REDACTED]');
});

test('알려진 토큰 형식과 URL 자격 증명은 환경변수와 무관하게 가린다', () => {
  const awsKeyShape = ['AKIA', 'ABCDEFGHIJKLMNOP'].join('');
  const text = `${awsKeyShape} https://user:pass@example.com Bearer abcdefghijklmnopqrstuvwx`;
  assert.equal(redact(text, {}), '[REDACTED] https://[REDACTED]@example.com [REDACTED]');
});

test('객체와 배열 안의 문자열도 같은 규칙으로 가린다', () => {
  assert.deepEqual(redact({ a: ['tok-1234567890'], b: 1, c: null }, env), { a: ['[REDACTED]'], b: 1, c: null });
});

test('이름이 민감한 NAME=값 은 환경에 없어도 값만 가리고, 민감하지 않은 이름과 짧은 값은 남긴다', () => {
  const text = 'GITHUB_TOKEN=supersecretvalue123 token=abcd1234efgh5678 access_token=zzzzzzzzzz GIT_AUTHOR_NAME=AliceExample mode=abcdefghij auth=short';
  assert.equal(redact(text, {}), 'GITHUB_TOKEN=[REDACTED] token=[REDACTED] access_token=[REDACTED] GIT_AUTHOR_NAME=AliceExample mode=abcdefghij auth=short');
});
