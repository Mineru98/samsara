import { execFileSync } from 'node:child_process';
import { scanDiff } from '../tools/shared/commit-check.mjs';

const repo = 'Mineru98/samsara';
const numbers = [524, 523, 522, 521, 520, 513, 511, 507, 505, 503, 502, 501, 500, 499, 498, 497, 496, 495, 491, 486];
const api = endpoint => {
  try {
    return JSON.parse(execFileSync('gh', ['api', '--method', 'GET', '--paginate', '--slurp', `repos/${repo}/${endpoint}`], { encoding: 'utf8', maxBuffer: 30 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }));
  } catch {
    throw new Error('GitHub REST GET failed or returned invalid JSON.');
  }
};

function classifyFindings(text, paths) {
  if (text === null) return null;
  if (/^(?:-\s*)?(?:none|없음)[.!]?$/i.test(text)) return { status: 'none', items: [] };
  const items = [];
  let unclassified = false;
  for (const line of text.split('\n')) {
    const match = line.match(/^\s*[-*]\s*(CRITICAL|MAJOR|MINOR|INFO)\s*\/\s*(.*?)\s+\//i);
    if (!match) {
      if (line.trim()) unclassified = true;
      continue;
    }
    const locations = [];
    for (const part of match[2].split(/\s*[;·]\s*|,\s+(?=\D)/)) {
      for (const path of paths) {
        if (!part.startsWith(path)) continue;
        const suffix = part.slice(path.length).trim();
        if (suffix && !/^:\d+(?:[-–]\d+)?(?:,\s*\d+(?:[-–]\d+)?)*$/.test(suffix)) continue;
        locations.push({ path, lines: suffix ? suffix.slice(1).replaceAll('–', '-').replaceAll(' ', '') : null });
        break;
      }
    }
    items.push({ severity: match[1].toUpperCase(), locations });
  }
  return { status: items.length ? (unclassified ? 'partial' : 'classified') : 'unclassified', items };
}

function parseReceipt(comment, paths) {
  const lines = (comment.body ?? '').replaceAll('\r\n', '\n').split('\n');
  const visible = [];
  let fence = null;
  for (const line of lines) {
    const delimiter = line.match(/^( {0,3}(?:[-+*] +|\d{1,9}[.)] +)?)(`{3,}|~{3,})/);
    if (fence) {
      if (new RegExp(`^ {0,${fence.indent}}${fence.char}{${fence.length},}[ \\t]*$`).test(line)) fence = null;
      visible.push(false);
    } else if (delimiter) {
      fence = { char: delimiter[2][0], length: delimiter[2].length, indent: delimiter[1].trim() ? delimiter[1].length + 3 : 3 };
      visible.push(false);
    } else {
      visible.push(!/^(?: {4}| {0,3}\t| {0,3}>)/.test(line));
    }
  }
  if (!lines.some((line, i) => visible[i] && /^ {0,3}<!-- dots:review -->[ \t]*$/.test(line))) return null;
  const fields = new Map();
  let current = null;
  for (let i = 0; i < lines.length; i++) {
    const match = visible[i] && lines[i].match(/^(REVIEWER|HEAD|RISK|VERDICT|USER_APPROVAL|EVIDENCE|SUMMARY|FINDINGS|NEXT):[ \t]*(.*)$/);
    if (match) {
      current = match[1];
      const values = fields.get(current) ?? [];
      values.push([match[2]]);
      fields.set(current, values);
    } else if (current === 'FINDINGS') {
      fields.get(current).at(-1).push(visible[i] ? lines[i] : lines[i].trim() ? '[non-visible]' : '');
    }
  }
  const field = (name, pattern) => {
    const entries = fields.get(name);
    if (entries?.length !== 1) return null;
    const value = (name === 'FINDINGS' ? entries[0].join('\n') : entries[0][0]).trim();
    return value && (!pattern || pattern.test(value)) ? value : null;
  };
  return { url: comment.html_url, head: field('HEAD', /^[a-f0-9]{40}$/i), risk: field('RISK', /^(LOW|MID|HIGH)$/), verdict: field('VERDICT', /^(PASS|CHANGES_REQUIRED|BLOCK)$/), findings: classifyFindings(field('FINDINGS'), paths) };
}

const output = [];
for (const number of numbers) {
  const pr = api(`pulls/${number}`)[0];
  const files = api(`pulls/${number}/files?per_page=100`).flat();
  const comments = api(`issues/${number}/comments?per_page=100`).flat();
  const paths = files.map(f => f.filename);
  const receipts = comments.map(comment => parseReceipt(comment, paths)).filter(Boolean);
  const matched = receipts.filter(c => c.head?.toLowerCase() === pr.head.sha.toLowerCase());
  const selected = matched.at(-1) ?? receipts.at(-1);
  const changed = api(`pulls/${number}`)[0];
  if (changed.head.sha !== pr.head.sha || changed.base.sha !== pr.base.sha || paths.length !== pr.changed_files || paths.length >= 3000) throw new Error(`Unstable or incomplete PR #${number}`);
  const docsOnly = paths.length > 0 && paths.every(p => /(^docs\/|\.md$)/i.test(p));
  const categories = [...new Set(paths.map(p => /^docs\//.test(p) || /\.md$/i.test(p) ? 'documentation' : /release|install|distribution/i.test(p) ? 'release-or-install' : /git|worktree/i.test(p) ? 'git-or-worktree' : 'other'))];
  const sameHead = selected?.head?.toLowerCase() === pr.head.sha.toLowerCase();
  const headRepo = pr.head.repo?.full_name;
  const baseRepo = pr.base.repo?.full_name;
  output.push({ number, head: pr.head.sha, base: pr.base.sha, title: pr.title, state: pr.state, fork: headRepo && baseRepo ? headRepo !== baseRepo : null, changed_files: paths, receipt: selected ?? null, receipt_count: receipts.length, local_observation: { basis: 'REST changed-file paths only; not a code review', categories, docs_only: docsOnly, file_count: paths.length }, difference: !selected ? 'No receipt to compare.' : sameHead ? 'Receipt HEAD matches; path inventory does not independently assess risk, verdict or findings.' : selected.head ? 'Receipt HEAD differs from sampled head; verdict is not for the sampled head.' : 'Receipt HEAD unknown or invalid; verdict is not verified for the sampled head.' });
}
const result = { selected_by: 'Frozen PR numbers reported as REST pulls state=all, sort=created, direction=desc, per_page=20; original response not preserved', collected_at: new Date().toISOString(), limitations: ['Files are a path inventory, not a semantic review or verified diff.', 'PR files and comments are mutable API views; the endpoint does not pin the base or receipt contents.', 'Receipt markers and fields do not authenticate the author or provenance; receipts are proxies, not human ground truth.', 'The original top-20 selection response was not preserved and cannot be independently verified after the fact.', 'Secret detection uses the repository built-in line patterns only; unknown, encoded, split or otherwise unmatched secrets may remain.'], samples: output };
const json = JSON.stringify(result, null, 2);
const strings = [];
function collectStrings(value) {
  if (typeof value === 'string') strings.push(value);
  else if (Array.isArray(value)) value.forEach(collectStrings);
  else if (value && typeof value === 'object') Object.values(value).forEach(collectStrings);
}
collectStrings(result);
const lines = [json, ...strings].flatMap(value => value.split('\n').map(line => `+${line}`));
const diff = `diff --git a/output b/output\n+++ b/output\n@@ -0,0 +1 @@\n${lines.join('\n')}`;
if (scanDiff(diff).findings.length) {
  process.stderr.write('Output withheld: suspected secret detected by built-in patterns.\n');
  process.exitCode = 1;
} else {
  process.stdout.write(json + '\n');
}
