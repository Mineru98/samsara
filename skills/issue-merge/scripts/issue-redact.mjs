// !!! SHARED MODULE — edit tools/shared/issue-redact.mjs only !!!
/**
 * issue-redact.mjs — 기록과 출력에 섞인 토큰을 가린다 (#264, #321).
 *
 * Journal 과 실행 명령의 실패 출력이 같은 규칙을 쓴다. 외부 CLI(gh, git) 오류는 토큰이나 자격 증명이 든
 * URL 을 섞어 낼 수 있어서, 그 문자열을 기록하거나 출력하기 전에 이 함수를 거친다.
 *
 *   가리는 것   이름이 민감한 환경변수(TOKEN·SECRET·PASSWORD·API_KEY 등)의 값, gh·GitHub·Slack 토큰 형식,
 *              `Bearer <값>`·`token <값>`, URL 의 `user:password@`
 */
import process from 'node:process';

const SENSITIVE_ENV = /TOKEN|SECRET|PASSW(OR)?D|API_?KEY|PRIVATE_?KEY|CREDENTIAL|AUTH(?!OR)/i;
const TOKEN_PATTERNS = [
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\b(Bearer|token)\s+[A-Za-z0-9._~+/-]{16,}=*/gi,
  /(?<=\/\/)[^/\s:@]+:[^/\s@]+(?=@)/g,
];

export function redact(value) {
  if (typeof value === 'string') {
    let out = value;
    for (const [name, secret] of Object.entries(process.env)) {
      if (secret && secret.length >= 8 && SENSITIVE_ENV.test(name)) out = out.split(secret).join('[REDACTED]');
    }
    for (const pattern of TOKEN_PATTERNS) out = out.replace(pattern, '[REDACTED]');
    return out;
  }
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, redact(inner)]));
  }
  return value;
}
