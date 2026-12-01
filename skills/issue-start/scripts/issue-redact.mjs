// !!! SHARED MODULE — edit tools/shared/issue-redact.mjs only !!!
/**
 * issue-redact.mjs — 기록과 출력에 섞인 토큰을 가린다 (#264, #321).
 *
 * Journal 과 실행 명령의 실패 출력이 같은 규칙을 쓴다. 외부 CLI(gh, git) 오류는 토큰이나 자격 증명이 든
 * URL 을 섞어 낼 수 있어서, 그 문자열을 기록하거나 출력하기 전에 이 함수를 거친다.
 *
 *   가리는 것   이름이 민감한 환경변수(TOKEN·SECRET·PASSWORD·API_KEY·CREDENTIAL·PRIVATE_KEY·AUTH 등)의 값,
 *              gh·GitHub·Slack·AWS·OpenAI·Anthropic·Google API 키, JWT, PEM 개인 키, `Bearer <값>`·`token <값>`,
 *              URL 의 `user:password@`
 * 환경변수 값은 process.env 와 넘긴 env(hook 에 준 환경처럼 더 넓을 수 있다)에서 모두 모아 긴 값부터 가린다.
 */
import process from 'node:process';

const SENSITIVE_ENV = /token|secret|passw(?:or)?d|api[-_]?key|credential|private[-_]?key|auth/i;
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
  if (typeof value === 'string') {
    let out = value;
    for (const secret of secretValues(env)) out = out.split(secret).join('[REDACTED]');
    for (const pattern of TOKEN_PATTERNS) out = out.replace(pattern, '[REDACTED]');
    return out;
  }
  if (Array.isArray(value)) return value.map((inner) => redact(inner, env));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, redact(inner, env)]));
  }
  return value;
}
