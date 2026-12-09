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

test('preserves inline and subsequent findings until the next field', () => {
  const sample = collect([comment(receipt('FINDINGS: - first\n- second\nNEXT: done'))]);
  assert.equal(sample.receipt.findings, '- first\n- second');
});

test('preserves uppercase labels inside findings', () => {
  const sample = collect([comment(receipt('FINDINGS: first\nSECURITY: second finding\nthird finding\nNEXT: done'))]);
  assert.equal(sample.receipt.findings, 'first\nSECURITY: second finding\nthird finding');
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
  assert.equal(sample.receipt.findings, '- first\n- second');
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

test('withholds all output when findings contain a suspected secret', () => {
  const secret = ['ghp', 'A9'.repeat(18)].join('_');
  const result = runPilot([comment(receipt(`FINDINGS: first\n- ${secret}\nNEXT: done`))]);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /output withheld/i);
  assert.equal(result.stderr.includes(secret), false);
});

test('checks output fields outside findings before writing JSON', () => {
  const secret = ['AK', 'IA', '1234567890ABCDEF'].join('');
  const result = runPilot([comment(receipt('FINDINGS: harmless'))], { title: `Title ${secret}` });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /output withheld/i);
  assert.equal(result.stderr.includes(secret), false);
});

test('checks unescaped findings for quoted credential assignments', () => {
  const secret = ['fixture', 'Q7'.repeat(8)].join('-');
  const result = runPilot([comment(receipt(`FINDINGS: password="${secret}"`))]);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /output withheld/i);
  assert.equal(result.stderr.includes(secret), false);
});

test('does not echo a failing GitHub command output', () => {
  const secret = ['ghp', 'B8'.repeat(18)].join('_');
  const result = runPilot([], { failure: secret });
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /GitHub REST GET failed/);
  assert.equal(result.stderr.includes(secret), false);
});
