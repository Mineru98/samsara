// !!! SHARED MODULE — edit tools/shared/issue-redact.mjs only !!!
/**
 * issue-redact.mjs — 기록과 출력에 섞인 토큰을 가린다 (#264, #321).
 *
 * Journal 과 실행 명령의 실패 출력이 같은 규칙을 쓴다. 외부 CLI(gh, git) 오류는 토큰이나 자격 증명이 든
 * URL 을 섞어 낼 수 있어서, 그 문자열을 기록하거나 출력하기 전에 이 함수를 거친다.
 *
 *   가리는 것   이름이 민감한 환경변수(TOKEN·SECRET·PASSWORD·API_KEY·CREDENTIAL·PRIVATE_KEY·AUTH 등)의 값,
 *              이름이 민감한 `NAME=값` 의 값(환경에 없는 이름도), gh·GitHub·Slack·AWS·OpenAI·Anthropic·Google API 키,
 *              JWT, PEM 개인 키, `Bearer <값>`·`token <값>`, URL 의 `user:password@`
 * herdr-orch·issue-watch 셸은 같은 범위를 issue-redact.sh 의 shown() 으로 가린다.
 * 환경변수 값은 process.env 와 넘긴 env(hook 에 준 환경처럼 더 넓을 수 있다)에서 모두 모아 긴 값부터 가린다.
 */
import process from 'node:process';

// 작성자 정보(GIT_AUTHOR_NAME·GIT_AUTHOR_EMAIL)는 비밀이 아니라 AUTHOR 로 끝나는 이름 조각만 뺀다. AUTHORIZATION 은 가린다.
const SENSITIVE_ENV = /token|secret|passw(?:or)?d|api[-_]?key|credential|private[-_]?key|auth(?!or(?:_|$))/i;
const TOKEN_PATTERNS = [
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/g,
  /\bAIza[0-9A-Za-z_-]{35}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(Bearer|token)\s+[A-Za-z0-9._~+/-]{16,}=*/gi,
  /(?<=\/\/)[^/\s:@]+:[^/\s@]+(?=@)/g,
];

const ASSIGNMENT = /\b([A-Za-z_][A-Za-z0-9_]*)=[^\s'"]{8,}/g;

function secretValues(env) {
  const values = new Set();
  for (const source of env === process.env ? [env] : [process.env, env]) {
    for (const [name, secret] of Object.entries(source)) {
      if (typeof secret === 'string' && secret.length >= 8 && SENSITIVE_ENV.test(name)) values.add(secret);
    }
  }
  return [...values].sort((a, b) => b.length - a.length);
}

export function redact(value, env = process.env) {
  const secrets = secretValues(env);
  const walk = (inner) => {
    if (typeof inner === 'string') {
      let out = inner;
      for (const secret of secrets) out = out.split(secret).join('[REDACTED]');
      for (const pattern of TOKEN_PATTERNS) out = out.replace(pattern, '[REDACTED]');
      out = out.replace(ASSIGNMENT, (whole, name) => (SENSITIVE_ENV.test(name) ? `${name}=[REDACTED]` : whole));
      return out;
    }
    if (Array.isArray(inner)) return inner.map(walk);
    if (inner && typeof inner === 'object') return Object.fromEntries(Object.entries(inner).map(([key, item]) => [key, walk(item)]));
    return inner;
  };
  return walk(value);
}
