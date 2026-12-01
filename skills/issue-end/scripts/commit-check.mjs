/**
 * commit-check.mjs — 커밋·PR 전에 변경을 이슈 범위와 대조하고 secret 을 찾는다.
 *
 * 보고 전용이다. 읽기 전용 git 명령만 쓰고 작업 트리와 index 를 바꾸지 않는다.
 * 범위를 벗어난 변경을 지우거나 되돌리지 않고, 승인이 필요한 항목을 표시만 한다.
 * 검출한 secret 값은 결과에 담지 않는다. 경로·줄·규칙 이름만 남기고, 경로에 든 토큰 형태 값도 출력 전에 가린다.
 *
 * issue-start 와 issue-end 의 scripts/ 에 같은 사본이 있다. 한쪽을 고치면 다른 쪽도 같이 고친다.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { git, issueDir, run } from './issue-common.mjs';
import { redact } from './issue-redact.mjs';

export const SCANNERS = ['auto', 'builtin', 'gitleaks'];

/* ------------------------------------------------------------ 범위 근거 */

const AFFECTED_HEADING = /^#{1,6}\s*영향\s*범위/;

/**
 * 한 줄에서 백틱으로 감싼 저장소 경로를 뽑는다.
 * `/` 가 없는 토큰은 확장자와 관계없이 루트 파일로 받는다(`README.md`, `Makefile`, `LICENSE`).
 * 식별자도 함께 들어오지만 실제 파일과 이름이 같을 때만 분류·기준 브랜치 판정에 쓰인다.
 * glob(`*`, `**`, `?`, `{a,b}`)은 그대로 두고 분류할 때 `within` 이 해석한다.
 * 공백이 든 명령, URL, 홈·절대 경로, 옵션은 경로로 보지 않는다.
 * `path:line`, `path#L10`, `path::fn` 은 위치 표시를 뗀다.
 */
const ROOT_FILE = /^[\w.*?{},-]*\w[\w.*?{},-]*$/;
const GLOB = /[*?{}]/;

function pathTokens(line) {
  const paths = [];
  for (const [, raw] of line.matchAll(/`([^`\s]+)`/g)) {
    if (/^[a-z]+:\/\//i.test(raw) || /^[~/-]/.test(raw)) continue;
    const token = raw.replace(/(::|#).*$/, '').replace(/(:\d+)+(-\d+)?$/, '').replace(/^\.\//, '').replace(/\/+$/, '');
    if (token.includes('/') || ROOT_FILE.test(token)) paths.push(token);
  }
  return paths;
}

/**
 * 본문의 `## 영향 범위` 섹션에서 백틱으로 감싼 저장소 경로를 뽑는다.
 * 섹션은 같은 단계 이상의 다음 제목에서 끝난다.
 */
export function affectedPaths(body) {
  const lines = String(body ?? '').split(/\r?\n/);
  const start = lines.findIndex((line) => AFFECTED_HEADING.test(line));
  if (start === -1) return [];
  const level = lines[start].match(/^#+/)[0].length;
  const paths = new Set();
  let fenced = false;
  for (const line of lines.slice(start + 1)) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const heading = !fenced && line.match(/^(#{1,6})\s/);
    if (heading && heading[1].length <= level) break;
    for (const token of pathTokens(line)) paths.add(token);
  }
  return [...paths];
}

function mentionedPaths(text) {
  const paths = String(text ?? '').split(/\r?\n/).flatMap(pathTokens)
    .filter((p) => p.includes('/') && !GLOB.test(p) && !/[<>]/.test(p));
  return [...new Set(paths)];
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

/**
 * 분류 근거를 모은다. 이슈 본문의 영향 범위, 본문·plan 의 경로 언급, 사용자가 승인한 범위다.
 * 파일이 없으면 그 근거가 없는 것으로 본다. 근거를 추측으로 채우지 않는다.
 */
export function scopeBasis(root, issue) {
  if (!issue) return { issue: null, affected: [], estimated: false, related: [], approved: [] };
  const dir = issueDir(root, issue);
  const issueFile = path.join(dir, 'issue.json');
  const planFile = path.join(dir, 'plan.md');
  const approvedFile = path.join(dir, 'approved-scope.json');

  const body = existsSync(issueFile) ? String(readJson(issueFile).body ?? '') : '';
  const affected = affectedPaths(body);
  const heading = body.split(/\r?\n/).find((line) => AFFECTED_HEADING.test(line)) ?? '';

  const related = new Map();
  const mention = (p, source) => { if (!affected.includes(p) && !related.has(p)) related.set(p, source); };
  for (const p of mentionedPaths(body)) mention(p, 'issue body');
  if (existsSync(planFile)) for (const p of mentionedPaths(readFileSync(planFile, 'utf8'))) mention(p, 'plan.md');

  let approved = [];
  if (existsSync(approvedFile)) {
    const paths = readJson(approvedFile).paths;
    if (!Array.isArray(paths) || !paths.every((p) => typeof p === 'string' && p)) {
      throw new Error(`${path.relative(root, approvedFile)} 의 paths 는 비어 있지 않은 문자열 배열이어야 한다.`);
    }
    approved = paths.map((p) => p.replace(/^\.\//, '').replace(/\/+$/, ''));
  }

  return {
    issue: String(issue),
    affected,
    estimated: /추정/.test(heading),
    related: [...related].map(([p, source]) => ({ path: p, source })),
    approved,
  };
}

/* -------------------------------------------------------------- 분류 */

const NEEDS_APPROVAL = new Set(['out-of-scope', 'unknown', 'sensitive', 'generated', 'configuration']);

/** 펼친 패턴이 이보다 많으면 펼치지 않고 글자 그대로 맞춘다. 선택지 수가 그룹마다 곱해지기 때문이다. */
const MAX_EXPANDED = 256;

/** `{a,b}` 를 `out` 에 펼친다. 닫히지 않은 `{` 는 글자 그대로 두고, MAX_EXPANDED 를 넘으면 멈춘다. */
function expandBraces(glob, out) {
  let depth = 0;
  let open = -1;
  const commas = [];
  for (let i = 0; i < glob.length; i += 1) {
    if (glob[i] === '{') { if (depth === 0) open = i; depth += 1; }
    else if (glob[i] === ',' && depth === 1) commas.push(i);
    else if (glob[i] === '}' && depth > 0) {
      depth -= 1;
      if (depth === 0) {
        const cuts = [open, ...commas, i];
        for (let k = 1; k < cuts.length && out.length <= MAX_EXPANDED; k += 1) {
          expandBraces(glob.slice(0, open) + glob.slice(cuts[k - 1] + 1, cuts[k]) + glob.slice(i + 1), out);
        }
        return out;
      }
    }
  }
  out.push(glob);
  return out;
}

const expandedGlobs = new Map();

function globsOf(p) {
  if (!expandedGlobs.has(p)) {
    const globs = expandBraces(p, []);
    expandedGlobs.set(p, (globs.length > MAX_EXPANDED ? [p] : globs).map((glob) => glob.split('/')));
  }
  return expandedGlobs.get(p);
}

/** 경로 조각 하나를 `*`·`?` 로 맞춘다. 마지막 `*` 로만 되돌아가므로 길이에 비례해 끝난다. */
function matchSegment(pattern, text) {
  let p = 0;
  let t = 0;
  let star = -1;
  let mark = 0;
  while (t < text.length) {
    if (p < pattern.length && (pattern[p] === '?' || pattern[p] === text[t])) { p += 1; t += 1; }
    else if (p < pattern.length && pattern[p] === '*') { star = p; mark = t; p += 1; }
    else if (star !== -1) { p = star + 1; mark += 1; t = mark; }
    else return false;
  }
  while (pattern[p] === '*') p += 1;
  return p === pattern.length;
}

/** glob 조각 목록이 경로 조각의 앞부분과 맞는지 본다. `**` 는 0개 이상의 조각이다. 뒤에 남은 조각은 그 디렉터리 안이다. */
function matchGlob(parts, segments) {
  let states = new Set([0]);
  for (const part of parts) {
    const next = new Set();
    for (const j of states) {
      if (part === '**') for (let k = j; k <= segments.length; k += 1) next.add(k);
      else if (j < segments.length && matchSegment(part, segments[j])) next.add(j + 1);
    }
    if (!next.size) return false;
    states = next;
  }
  return true;
}

/** 경로가 범위 항목 안에 있는지 본다. 항목은 파일·디렉터리 경로 또는 glob 이다. */
function within(file, p) {
  if (!GLOB.test(p)) return file === p || file.startsWith(`${p}/`);
  const segments = file.split('/');
  return globsOf(p).some((parts) => matchGlob(parts, segments));
}

const SENSITIVE_DIRS = new Set(['.ssh', '.aws', '.gnupg', '.kube']);
const SENSITIVE_NAMES = new Set([
  ...SENSITIVE_DIRS, '.docker', '.env', '.npmrc', '.netrc', '.pgpass', '.pypirc', '.git-credentials',
  'kubeconfig', 'credentials', 'credentials.json', 'auth.json', '.auth.json', 'storage-state.json',
]);

/** 비밀을 담는 파일·디렉터리 이름. 환경 cache 복사(worktree-environment.mjs)도 이 규칙으로 거부한다. */
export function isSensitiveName(name) {
  if (/^\.env\./.test(name)) return !/\.(example|sample|template|dist)$/.test(name);
  return SENSITIVE_NAMES.has(name)
    || /\.(pem|key|p12|pfx|jks|keystore)$/i.test(name)
    || /^id_(rsa|dsa|ecdsa|ed25519)([._-](bak|old|orig|backup))?$/.test(name)
    || /\.tfvars(\.json)?$/.test(name);
}

/** 파일 이름은 전체 규칙으로, 그 위 디렉터리는 인증 정보 디렉터리(`.aws/` 등)인지만 본다. */
function isSensitivePath(file) {
  const parts = file.split('/');
  return isSensitiveName(parts.pop()) || parts.some((dir) => SENSITIVE_DIRS.has(dir)) || /(^|\/)\.docker\/config\.json$/.test(file);
}

const TYPE_RULES = [
  {
    classification: 'generated',
    reason: '생성물 또는 lock 파일',
    test: (f) => /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|Gemfile\.lock|composer\.lock|go\.sum)$/.test(f)
      || /(^|\/)(dist|build|out|coverage|node_modules)\//.test(f)
      || /\.min\.(js|css)$/.test(f) || /\.map$/.test(f),
  },
  {
    classification: 'test',
    reason: '테스트 파일',
    test: (f) => /(^|\/)(__tests__|tests?|spec)\//.test(f)
      || /\.(test|spec)\.[cm]?[jt]sx?$/.test(f)
      || /(^|\/)test_[^/]+\.py$/.test(f) || /_test\.(go|py)$/.test(f),
  },
  {
    classification: 'documentation',
    reason: '문서 파일',
    test: (f) => /\.(md|mdx|rst|adoc)$/i.test(f) || /(^|\/)docs?\//.test(f)
      || /(^|\/)(LICENSE|NOTICE|CHANGELOG)(\.[^/]+)?$/.test(f),
  },
  {
    classification: 'configuration',
    reason: '설정 파일',
    test: (f) => /\.(json|ya?ml|toml|ini|cfg|conf)$/i.test(f) || /(^|\/)\.[^/]+$/.test(f)
      || /(^|\/)\.github\//.test(f) || /(^|\/)(Dockerfile|Makefile)$/.test(f),
  },
];

/**
 * 경로 하나를 분류한다. 규칙은 위에서부터 처음 맞는 것 하나만 쓴다.
 * 승인 필요 여부는 분류에서만 나온다(NEEDS_APPROVAL).
 */
export function classifyPath(file, basis) {
  const result = (classification, reason, evidence, confidence) => ({
    classification, reason, evidence, confidence, requiresApproval: NEEDS_APPROVAL.has(classification),
  });

  const issueWork = file.match(/^\.issue\/([^/]+)\/(.*)$/);
  if (issueWork) {
    const [, key, rest] = issueWork;
    if (rest.startsWith('evidence/')) {
      if (key === basis.issue) return result('evidence', '이 이슈의 증거 경로', `.issue/${key}/evidence/`, 'high');
      return result('out-of-scope', `다른 이슈(${key})의 증거 경로`, `.issue/${key}/evidence/`, 'high');
    }
    return result('out-of-scope', '.issue 작업 파일은 증거 외에는 커밋 대상이 아님', '.issue/** 무시 규칙', 'high');
  }

  if (isSensitivePath(file)) return result('sensitive', '민감정보를 담는 파일 형식', 'sensitive path rule', 'high');

  const approved = basis.approved.find((p) => within(file, p));
  if (approved) return result('in-scope', '사용자가 승인한 범위', `approved-scope.json: ${approved}`, 'high');

  const affected = basis.affected.find((p) => within(file, p));
  const scopeConfidence = basis.estimated ? 'medium' : 'high';
  if (affected) return result('in-scope', '이슈 영향 범위 안', `issue body 영향 범위: ${affected}`, scopeConfidence);

  const related = basis.related.find((r) => within(file, r.path));
  if (related) return result('related', '이슈 영향 범위 밖이지만 근거 문서가 언급한 경로', `${related.source}: ${related.path}`, 'medium');

  const type = TYPE_RULES.find((rule) => rule.test(file));
  if (type) return result(type.classification, `이슈 범위 근거에 없는 ${type.reason}`, 'path type rule', 'medium');

  if (basis.affected.length) {
    return result('out-of-scope', '이슈 영향 범위와 근거 문서 어디에도 없는 경로', `issue body 영향 범위: ${basis.affected.join(', ')}`, scopeConfidence);
  }
  return result('unknown', '이슈에 영향 범위가 없어 범위를 확정할 수 없음', 'none', 'low');
}

/* ------------------------------------------------------------ 변경 목록 */

const READ_ONLY_ENV = { ...process.env, GIT_OPTIONAL_LOCKS: '0' };

function readGit(root, args) {
  const r = git(['-c', 'core.quotePath=false', ...args], { cwd: root, env: READ_ONLY_ENV });
  if (r.code !== 0) throw new Error(`git ${args.join(' ')} 실패: ${r.err || `exit ${r.code}`}`);
  return r.out;
}

const diffTarget = (source, base) => (source === 'staged' ? ['--cached'] : [`${base}...HEAD`]);

/** `git diff --name-status -z` 출력을 `{ path, change, from? }` 목록으로 바꾼다. */
export function listChanges(root, source, base) {
  const fields = readGit(root, ['diff', '--name-status', '-z', '--no-ext-diff', ...diffTarget(source, base)])
    .split('\0').filter(Boolean);
  const changes = [];
  for (let i = 0; i < fields.length;) {
    const status = fields[i];
    const change = status[0];
    if (change === 'R' || change === 'C') {
      changes.push({ path: fields[i + 2], change, from: fields[i + 1] });
      i += 3;
    } else {
      changes.push({ path: fields[i + 1], change });
      i += 2;
    }
  }
  return changes;
}

/* ------------------------------------------------------------ secret */

const SECRET_RULES = [
  { rule: 'private-key', result: 'confirmed-policy-violation', re: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/ },
  { rule: 'github-token', result: 'suspected-secret', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/ },
  { rule: 'aws-access-key-id', result: 'suspected-secret', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { rule: 'slack-token', result: 'suspected-secret', re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/ },
  { rule: 'sk-api-key', result: 'suspected-secret', re: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/ },
  { rule: 'google-api-key', result: 'suspected-secret', re: /\bAIza[0-9A-Za-z_-]{35}/ },
  { rule: 'jwt', result: 'suspected-secret', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
  {
    rule: 'credential-assignment',
    result: 'suspected-secret',
    re: /\b(?:api[_-]?key|secret|token|passw(?:or)?d|access[_-]?key)\b["']?\s*[:=]\s*["'][^"'\s]{12,}["']/i,
  },
];

const BUILTIN_SCOPE = `추가된 줄에 대한 내장 패턴 ${SECRET_RULES.length}종(${SECRET_RULES.map((r) => r.rule).join(', ')}). 바이너리와 패턴 밖 형식은 보지 않는다`;

/** 결과가 겹치면 더 나쁜 쪽을 쓴다. */
const SECRET_SEVERITY = ['clean-within-scanner-scope', 'no-changes', 'scanner-unavailable', 'unknown', 'suspected-secret', 'confirmed-policy-violation'];
const worse = (a, b) => (SECRET_SEVERITY.indexOf(a) >= SECRET_SEVERITY.indexOf(b) ? a : b);

const C_ESCAPES = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13 };

/** git 이 `"b/a\"b.js"` 처럼 C 방식으로 감싼 경로를 푼다. 감싸지 않은 경로는 그대로 둔다. */
function unquoteGitPath(text) {
  if (!text.startsWith('"') || !text.endsWith('"')) return text;
  const parts = text.slice(1, -1).split(/(\\(?:[0-7]{3}|.))/).map((part) => {
    if (!part.startsWith('\\') || part.length === 1) return Buffer.from(part);
    const code = part.slice(1);
    return Buffer.from([/^[0-7]{3}$/.test(code) ? parseInt(code, 8) : C_ESCAPES[code] ?? code.charCodeAt(0)]);
  });
  return Buffer.concat(parts).toString('utf8');
}

const diffPath = (text) => unquoteGitPath(text).replace(/^b\//, '');

/** `git diff -U0` 의 추가된 줄에서 패턴을 찾는다. 찾은 값은 돌려주지 않는다. nul 은 추가된 줄에 NUL 이 있는 파일이다. */
export function scanDiff(diff) {
  const findings = [];
  const binary = [];
  const nul = new Set();
  let file = null;
  let line = 0;
  let header = false;
  for (const text of diff.split('\n')) {
    if (text.startsWith('diff --git ')) { header = true; file = null; continue; }
    if (header) {
      if (text.startsWith('+++ ')) file = text === '+++ /dev/null' ? null : diffPath(text.slice(4).replace(/\t$/, ''));
      const bin = text.match(/^Binary files .* and ("b\/(?:[^"\\]|\\.)*"|b\/.+) differ$/);
      if (bin) binary.push(diffPath(bin[1]));
    }
    const hunk = text.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) { header = false; line = Number(hunk[1]); continue; }
    if (header || !file || !text.startsWith('+')) continue;
    if (text.includes('\0')) nul.add(file);
    for (const { rule, result, re } of SECRET_RULES) {
      if (re.test(text)) findings.push({ path: file, line, rule, result });
    }
    line += 1;
  }
  return { findings, binary, nul };
}

function gitleaksAvailable(root) {
  return run('gitleaks', ['version'], { cwd: root, env: READ_ONLY_ENV }).code === 0;
}

/** gitleaks 를 값 가림(--redact)으로 돌리고 리포트에서 경로·줄·규칙만 꺼낸다. */
function runGitleaks(root, source, base) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'commit-check-'));
  const report = path.join(dir, 'report.json');
  const target = source === 'staged' ? ['--staged'] : [`--log-opts=${base}..HEAD`];
  try {
    const r = run('gitleaks', [
      'git', '--redact', '--no-banner', '--exit-code', '1',
      '--report-format', 'json', '--report-path', report, ...target, root,
    ], { cwd: root, env: READ_ONLY_ENV });
    if ((r.code !== 0 && r.code !== 1) || !existsSync(report)) {
      return { ok: false, detail: `gitleaks exit ${r.code}, 리포트 ${existsSync(report) ? '있음' : '없음'}` };
    }
    const items = readJson(report);
    if (!Array.isArray(items) || (r.code === 1 && !items.length)) {
      return { ok: false, detail: `gitleaks exit ${r.code} 인데 리포트에 검출이 없음` };
    }
    return {
      ok: true,
      findings: items.map((item) => ({
        path: item.File, line: item.StartLine ?? null, rule: `gitleaks:${item.RuleID}`, result: 'suspected-secret',
      })),
    };
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * 저장소가 scanner 를 선언했으면(`.gitleaks.toml` 또는 `--scanner gitleaks`) 그것만 쓴다.
 * 선언한 scanner 를 쓸 수 없으면 내장 패턴으로 대신하지 않고 scanner-unavailable 로 보고한다.
 */
function selectScanner(root, requested) {
  if (requested === 'builtin') return 'builtin';
  if (requested === 'gitleaks' || existsSync(path.join(root, '.gitleaks.toml'))) return 'gitleaks';
  return 'builtin';
}

export function scanSecrets(root, { source, base, scanner = 'auto', changes }) {
  const sensitive = changes
    .filter((c) => c.change !== 'D' && isSensitivePath(c.path))
    .map((c) => ({ path: c.path, line: null, rule: 'sensitive-file', result: 'confirmed-policy-violation' }));

  const name = selectScanner(root, scanner);
  let ran;
  if (name === 'gitleaks') {
    ran = gitleaksAvailable(root)
      ? { ...runGitleaks(root, source, base), scope: 'gitleaks (--redact)' }
      : { ok: false, unavailable: true, detail: 'gitleaks 를 실행할 수 없음', scope: 'gitleaks' };
  } else {
    try {
      const diff = [
        '--literal-pathspecs', 'diff', '-U0', '--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/',
        ...diffTarget(source, base),
      ];
      const { findings, binary } = scanDiff(readGit(root, diff));
      // `.gitattributes` 의 -diff·binary 는 텍스트 파일도 binary 로 보고하게 만든다. 파일마다 내용으로 다시 읽어 검사하고,
      // NUL 이 있는 실제 binary 와 출력 한도를 넘어 읽지 못한 파일만 검사하지 못한 파일로 남긴다.
      const notScanned = [];
      for (const file of binary) {
        let forced;
        try {
          forced = scanDiff(readGit(root, [...diff, '--text', '--', file]));
        } catch {
          notScanned.push(file);
          continue;
        }
        findings.push(...forced.findings);
        if (forced.nul.has(file)) notScanned.push(file);
      }
      ran = { ok: true, findings, notScanned, scope: BUILTIN_SCOPE };
    } catch (error) {
      ran = { ok: false, detail: error.message, scope: BUILTIN_SCOPE };
    }
  }

  const findings = [...sensitive, ...(ran.findings ?? [])];
  let status = ran.ok ? 'clean-within-scanner-scope' : ran.unavailable ? 'scanner-unavailable' : 'unknown';
  if (ran.notScanned?.length) status = worse(status, 'unknown');
  if (!changes.length) status = worse(status, 'no-changes');
  for (const f of findings) status = worse(status, f.result);

  return {
    status,
    targets: changes.filter((c) => c.change !== 'D').length,
    scanner: {
      name, ran: Boolean(ran.ok), scope: ran.scope,
      ...(ran.detail ? { detail: ran.detail } : {}),
      ...(ran.notScanned?.length ? { notScanned: ran.notScanned } : {}),
    },
    findings,
  };
}

/**
 * 증거 미러 커밋(`<base>...HEAD`)을 commit-check 와 같은 규칙으로 검사한다.
 * gitleaks 는 바이너리 diff 를 보지 않으므로 내장 scanner 처럼 바이너리 파일을 notScanned 로 남긴다.
 */
export function scanMirror(cwd, base) {
  const result = scanSecrets(cwd, { source: 'range', base, changes: listChanges(cwd, 'range', base) });
  if (result.scanner.name === 'builtin') return result;
  const binary = readGit(cwd, ['diff', '--numstat', '-z', '--no-renames', '--no-ext-diff', ...diffTarget('range', base)])
    .split('\0').filter((line) => line.startsWith('-\t-\t')).map((line) => line.slice(4));
  if (!binary.length) return result;
  const notScanned = [...new Set([...(result.scanner.notScanned ?? []), ...binary])];
  return { ...result, status: worse(result.status, 'unknown'), scanner: { ...result.scanner, notScanned } };
}

/* -------------------------------------------------------------- 보고 */

/**
 * @param {{ root: string, issue: string|null, source: 'staged'|'range', base?: string, scanner?: string }} opts
 */
export function commitCheck({ root, issue, source, base, scanner = 'auto' }) {
  const changes = listChanges(root, source, base);
  const basis = scopeBasis(root, issue);
  const entries = changes.map((c) => {
    const entry = { path: c.path, change: c.change, ...(c.from ? { from: c.from } : {}), ...classifyPath(c.path, basis) };
    if (c.change !== 'R') return entry;
    const from = classifyPath(c.from, basis);
    return { ...entry, fromClassification: from, requiresApproval: entry.requiresApproval || from.requiresApproval };
  });
  const secrets = scanSecrets(root, { source, base, scanner, changes });
  return {
    issue: basis.issue,
    mode: 'report-only',
    source,
    ...(base ? { base } : {}),
    scope: {
      basis: {
        affected: basis.affected, estimated: basis.estimated,
        related: basis.related.map((r) => `${r.source}: ${r.path}`), approved: basis.approved,
      },
      entries,
    },
    secrets,
    requiresApproval: entries.some((e) => e.requiresApproval) || secrets.status !== 'clean-within-scanner-scope',
  };
}

/** 두 스크립트의 `commit-check` 진입점. 보고 전용이라 결과와 무관하게 exit 0, 검사 자체가 못 돌면 exit 2. */
export function runCommitCheckCli(opts) {
  if (opts.scanner !== undefined && !SCANNERS.includes(opts.scanner)) {
    console.error(`✗ 알 수 없는 scanner: ${redact(opts.scanner)} (가능: ${SCANNERS.join(', ')})`);
    process.exit(2);
  }
  try {
    console.log(JSON.stringify(redact(commitCheck(opts)), null, 2));
  } catch (error) {
    console.error(`✗ commit-check 실패: ${redact(error instanceof Error ? error.message : String(error))}`);
    process.exit(2);
  }
}
