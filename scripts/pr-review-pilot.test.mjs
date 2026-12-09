import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), 'pr-review-pilot.mjs');
const sha = 'a'.repeat(40);
const marker = '<!-- dots:review -->';
const receipt = fields => `${marker}\nHEAD: ${sha}\nRISK: LOW\nVERDICT: PASS\n${fields}`;

function runPilot(comments, { headRepo = { full_name: 'example/project' }, title = 'test', filename = 'docs/test.md', failure = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pilot-test-'));
  try {
    const fixture = join(dir, 'fixture.json');
    writeFileSync(fixture, JSON.stringify({ comments, headRepo, sha, title, filename, failure }));
    const gh = join(dir, 'gh');
    writeFileSync(gh, `#!/usr/bin/env node
const { readFileSync } = require('node:fs');
const f = JSON.parse(readFileSync(process.env.PILOT_FIXTURE, 'utf8'));
if (process.argv[2] !== 'api' || process.argv[3] !== '--method' || process.argv[4] !== 'GET') process.exit(2);
if (f.failure) { process.stderr.write(f.failure); process.exit(1); }
const path = process.argv.at(-1);
const pr = { head: { sha: f.sha, repo: f.headRepo }, base: { sha: 'b'.repeat(40), repo: { full_name: 'example/project' } }, changed_files: 1, title: f.title, state: 'closed' };
const result = path.includes('/comments?') ? f.comments : path.includes('/files?') ? [{ filename: f.filename }] : pr;
process.stdout.write(JSON.stringify([result]));
`);
    chmodSync(gh, 0o700);
    return spawnSync(process.execPath, [script], { encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, PILOT_FIXTURE: fixture } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function collect(comments, headRepo = { full_name: 'example/project' }) {
  const result = runPilot(comments, { headRepo });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout).samples[0];
}

const comment = (body, url = 'https://example.test/receipt') => ({ body, html_url: url });

test('classifies findings without saving free-form text', () => {
  const body = receipt('FINDINGS: - MAJOR / docs/test.md:12–14 / private detail\n- MINOR / docs/test.md:20 / another detail\nNEXT: done');
  const sample = collect([comment(body)]);
  assert.deepEqual(sample.receipt.findings, { status: 'classified', items: [
    { severity: 'MAJOR', locations: [{ path: 'docs/test.md', lines: '12-14' }] },
    { severity: 'MINOR', locations: [{ path: 'docs/test.md', lines: '20' }] },
  ] });
  assert.equal(JSON.stringify(sample).includes('private detail'), false);
  assert.equal(JSON.stringify(sample).includes('another detail'), false);
});

test('marks unrecognized findings without saving their contents', () => {
  const sample = collect([comment(receipt('FINDINGS: first\nSECURITY: second finding\nthird finding\nNEXT: done'))]);
  assert.deepEqual(sample.receipt.findings, { status: 'unclassified', items: [] });
  assert.equal(JSON.stringify(sample).includes('second finding'), false);
});

test('marks mixed classified and unrecognized findings as partial', () => {
  const sample = collect([comment(receipt('FINDINGS: - MAJOR / docs/test.md:12 / private detail\n- another finding with private detail'))]);
  assert.deepEqual(sample.receipt.findings, { status: 'partial', items: [{ severity: 'MAJOR', locations: [{ path: 'docs/test.md', lines: '12' }] }] });
  assert.equal(JSON.stringify(sample).includes('private detail'), false);
});

test('marks unbulleted text mixed with classified findings as partial', () => {
  const sample = collect([comment(receipt('FINDINGS: - MAJOR / docs/test.md:12 / private detail\nanother finding with private detail'))]);
  assert.deepEqual(sample.receipt.findings, { status: 'partial', items: [{ severity: 'MAJOR', locations: [{ path: 'docs/test.md', lines: '12' }] }] });
  assert.equal(JSON.stringify(sample).includes('private detail'), false);
});

test('does not classify fenced, indented, or quoted examples as findings', () => {
  const body = receipt('FINDINGS: - MINOR / docs/test.md:10 / actual detail\n```\n- MAJOR / docs/test.md:20 / fenced example\n```\n~~~\n- CRITICAL / docs/test.md:21 / tilde example\n~~~\n    - MAJOR / docs/test.md:22 / indented example\n> - INFO / docs/test.md:23 / quoted example\nNEXT: done');
  const sample = collect([comment(body)]);
  assert.deepEqual(sample.receipt.findings, { status: 'partial', items: [{ severity: 'MINOR', locations: [{ path: 'docs/test.md', lines: '10' }] }] });
  for (const phrase of ['actual detail', 'fenced example', 'tilde example', 'indented example', 'quoted example']) {
    assert.equal(JSON.stringify(sample).includes(phrase), false);
  }
});

test('does not classify a fenced example inside a list', () => {
  const sample = collect([comment(receipt('FINDINGS: - MINOR / docs/test.md:10 / actual detail\n- ```\n  - MAJOR / docs/test.md:20 / fenced example\n  ```\nNEXT: done'))]);
  assert.deepEqual(sample.receipt.findings, { status: 'partial', items: [{ severity: 'MINOR', locations: [{ path: 'docs/test.md', lines: '10' }] }] });
  assert.equal(JSON.stringify(sample).includes('fenced example'), false);
});

test('resumes findings and receipt fields after an indented list fence closes', () => {
  const body = `${marker}\nHEAD: ${sha}\nRISK: LOW\nFINDINGS: - MINOR / docs/test.md:10 / actual detail\n10. \`\`\`\n    - MAJOR / docs/test.md:20 / fenced example\n    \`\`\`\n- INFO / docs/test.md:30 / another actual detail\nVERDICT: PASS`;
  const sample = collect([comment(body)]);
  assert.equal(sample.receipt.verdict, 'PASS');
  assert.deepEqual(sample.receipt.findings, { status: 'partial', items: [
    { severity: 'MINOR', locations: [{ path: 'docs/test.md', lines: '10' }] },
    { severity: 'INFO', locations: [{ path: 'docs/test.md', lines: '30' }] },
  ] });
  assert.equal(JSON.stringify(sample).includes('fenced example'), false);
});

test('does not classify code indented with spaces and a tab', () => {
  const sample = collect([comment(receipt('FINDINGS: - MINOR / docs/test.md:10 / actual detail\n \t- MAJOR / docs/test.md:20 / indented example\nNEXT: done'))]);
  assert.deepEqual(sample.receipt.findings, { status: 'partial', items: [{ severity: 'MINOR', locations: [{ path: 'docs/test.md', lines: '10' }] }] });
  assert.equal(JSON.stringify(sample).includes('indented example'), false);
});

test('does not treat arbitrary location text as a file path', () => {
  const sample = collect([comment(receipt('FINDINGS: - INFO / docs/test.md private location / private detail'))]);
  assert.deepEqual(sample.receipt.findings, { status: 'classified', items: [{ severity: 'INFO', locations: [] }] });
  assert.equal(JSON.stringify(sample).includes('private location'), false);
});

test('distinguishes no findings from an unclassified finding', () => {
  const sample = collect([comment(receipt('FINDINGS: 없음.'))]);
  assert.deepEqual(sample.receipt.findings, { status: 'none', items: [] });
});

test('ignores quoted and fenced markers, retaining a real receipt', () => {
  const sample = collect([
    comment(receipt('FINDINGS: none'), 'https://example.test/real'),
    comment(`> ${marker}\nHEAD: ${sha}`),
    comment(`\`\`\`markdown\n${marker}\nHEAD: ${sha}\n\`\`\``),
    comment(`~~~\n${marker}\nHEAD: ${sha}\n~~~`),
    comment(`    ${marker}\nHEAD: ${sha}`),
  ]);
  assert.equal(sample.receipt_count, 1);
  assert.equal(sample.receipt.url, 'https://example.test/real');
});

test('rejects duplicate and invalid receipt fields rather than trusting them', () => {
  const sample = collect([comment(`${marker}\nHEAD: ${sha}\nHEAD: ${sha}\nRISK: EXTREME\nVERDICT: PASS\nVERDICT: PASS\nFINDINGS: first\nFINDINGS: second`)]);
  assert.equal(sample.receipt.head, null);
  assert.equal(sample.receipt.risk, null);
  assert.equal(sample.receipt.verdict, null);
  assert.equal(sample.receipt.findings, null);
  assert.match(sample.difference, /differs|unknown/i);
});

test('rejects malformed head and verdict without discarding valid fields', () => {
  const sample = collect([comment(`${marker}\nHEAD: not-a-sha\nRISK: MID\nVERDICT: UNKNOWN\nFINDINGS:\n- first\n- second\nNEXT: done`)]);
  assert.equal(sample.receipt.head, null);
  assert.equal(sample.receipt.risk, 'MID');
  assert.equal(sample.receipt.verdict, null);
  assert.deepEqual(sample.receipt.findings, { status: 'unclassified', items: [] });
  assert.match(sample.difference, /unknown/i);
});

test('preserves a BLOCK verdict', () => {
  const sample = collect([comment(`${marker}\nHEAD: ${sha}\nRISK: HIGH\nVERDICT: BLOCK\nFINDINGS: none`)]);
  assert.equal(sample.receipt.verdict, 'BLOCK');
});

test('reports unavailable head repository as unknown fork status', () => {
  const sample = collect([], null);
  assert.equal(sample.fork, null);
});

test('discards suspected secrets in free-form findings', () => {
  const secret = ['ghp', 'A9'.repeat(18)].join('_');
  const result = runPilot([comment(receipt(`FINDINGS: first\n- ${secret}\nNEXT: done`))]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.includes(secret), false);
  assert.equal(JSON.parse(result.stdout).samples[0].receipt.findings.status, 'unclassified');
});

test('checks output fields outside findings before writing JSON', () => {
  const secret = ['AK', 'IA', '1234567890ABCDEF'].join('');
  const result = runPilot([comment(receipt('FINDINGS: harmless'))], { title: `Title ${secret}` });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /output withheld/i);
  assert.equal(result.stderr.includes(secret), false);
});

test('discards quoted credential assignments in findings', () => {
  const secret = ['fixture', 'Q7'.repeat(8)].join('-');
  const result = runPilot([comment(receipt(`FINDINGS: password="${secret}"`))]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.includes(secret), false);
});

test('does not echo a failing GitHub command output', () => {
  const secret = ['ghp', 'B8'.repeat(18)].join('_');
  const result = runPilot([], { failure: secret });
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /GitHub REST GET failed/);
  assert.equal(result.stderr.includes(secret), false);
});
