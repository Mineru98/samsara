import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { collectLinkedIssues, unverifiedReferences } from './linked-issues.mjs';

const execFileAsync = promisify(execFile);
const shaPattern = /^[a-f\d]{40}$/i;
const repoPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export function parsePrTarget(input, repo) {
  let number;
  if (typeof input === 'number' || (typeof input === 'string' && /^#?\d+$/.test(input))) {
    number = Number(String(input).replace(/^#/, ''));
  } else {
    let url;
    try { url = new URL(input); } catch { throw new Error('Invalid PR target'); }
    const match = url.hostname === 'github.com' && url.protocol === 'https:' && !url.username && !url.password && !url.port && /^\/([^/]+)\/([^/]+)\/pull\/(\d+)\/?$/.exec(url.pathname);
    if (!match || url.search || url.hash) throw new Error('Invalid PR URL');
    repo = `${match[1]}/${match[2]}`;
    number = Number(match[3]);
  }
  if (!repoPattern.test(repo ?? '') || repo.split('/').some(part => part === '.' || part === '..') || !Number.isSafeInteger(number) || number < 1) throw new Error('Invalid repository or PR number');
  return { repo, number };
}

export async function githubRequest({ path, accept = 'application/vnd.github+json', query, timeoutMs = 30000, binary = 'gh', host }) {
  const args = query ? ['api', 'graphql', '--method', 'POST', '-f', `query=${query}`] : ['api', '--method', 'GET', '-H', `Accept: ${accept}`, path];
  if (host) args.push('--hostname', host);
  const { stdout } = await execFileAsync(binary, args, { maxBuffer: 100 * 1024 * 1024, timeout: timeoutMs, killSignal: 'SIGKILL' });
  return accept === 'application/vnd.github.diff' ? stdout : JSON.parse(stdout);
}

function prPath({ repo, number }) { return `repos/${repo}/pulls/${number}`; }

function validatePr(pr, target) {
  if (!pr || pr.number !== target.number || pr.state !== 'open' || !shaPattern.test(pr.base?.sha ?? '') || typeof pr.base?.ref !== 'string' || !pr.base.ref.trim() || !shaPattern.test(pr.head?.sha ?? '') || pr.base?.repo?.full_name?.toLowerCase() !== target.repo.toLowerCase() || !Number.isSafeInteger(pr.changed_files) || pr.changed_files < 0 || (pr.body !== null && typeof pr.body !== 'string')) {
    throw new Error('Invalid or non-open PR metadata');
  }
}

function statusOf(error) {
  if (error?.status === 404 || /\bHTTP 404\b/.test(String(error?.stderr ?? ''))) return 'missing';
  return 'error';
}

export function gitPath(path) {
  const bytes = Buffer.from(path);
  if (![...bytes].some(b => b < 32 || b >= 127 || b === 34 || b === 92)) return path;
  const escapes = { 7: '\\a', 8: '\\b', 9: '\\t', 10: '\\n', 11: '\\v', 12: '\\f', 13: '\\r', 34: '\\"', 92: '\\\\' };
  return `"${[...bytes].map(b => escapes[b] ?? (b < 32 || b >= 127 ? `\\${b.toString(8).padStart(3, '0')}` : String.fromCharCode(b))).join('')}"`;
}

function diffProblem(diff, files, binaryPaths) {
  if (typeof diff !== 'string') return 'Diff response is not text';
  const expected = new Map(files.map(file => [
    `diff --git ${gitPath(`a/${file.previous_filename ?? file.filename}`)} ${gitPath(`b/${file.filename}`)}`,
    { file, rename: file.previous_filename ? new Set([`rename from ${gitPath(file.previous_filename)}`, `rename to ${gitPath(file.filename)}`]) : new Set(), additions: 0, deletions: 0, sections: [] },
  ]));
  let oldLeft = 0, newLeft = 0, inHunk = false, renameMetadata = new Set(), currentEntry;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      if (oldLeft || newLeft) return 'Truncated diff hunk';
      if (renameMetadata.size) return 'Missing rename metadata';
      if (!expected.has(line)) return 'Diff contains an unexpected file';
      currentEntry = expected.get(line);
      currentEntry.sections.push('');
      renameMetadata = currentEntry.rename;
      inHunk = false;
    } else if (!inHunk && currentEntry && /^(deleted|new) file mode \d+$/.test(line)) {
      currentEntry.sections[currentEntry.sections.length - 1] = line.startsWith('deleted') ? 'deleted' : 'new';
    } else if (!inHunk && renameMetadata.has(line)) {
      renameMetadata.delete(line);
    } else if (line.startsWith('@@ ')) {
      if (oldLeft || newLeft) return 'Truncated diff hunk';
      const match = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
      if (!match) return 'Invalid diff hunk';
      oldLeft = match[1] === undefined ? 1 : Number(match[1]);
      newLeft = match[2] === undefined ? 1 : Number(match[2]);
      inHunk = true;
    } else if (line.startsWith('Binary files ') && !inHunk && currentEntry && currentEntry.file.additions === 0 && currentEntry.file.deletions === 0) {
      binaryPaths.add(currentEntry.file.filename);
      if (currentEntry.file.previous_filename) binaryPaths.add(currentEntry.file.previous_filename);
    } else if (line === 'GIT binary patch') {
      return 'Unexpected binary patch';
    } else if (inHunk && (oldLeft || newLeft)) {
      if (line.startsWith(' ')) { oldLeft--; newLeft--; }
      else if (line.startsWith('+')) { if (!currentEntry) return 'Diff hunk has no file'; currentEntry.additions++; newLeft--; }
      else if (line.startsWith('-')) { if (!currentEntry) return 'Diff hunk has no file'; currentEntry.deletions++; oldLeft--; }
      else if (!line.startsWith('\\ No newline at end of file')) return 'Invalid or truncated diff hunk';
      if (oldLeft < 0 || newLeft < 0) return 'Invalid diff hunk length';
    }
  }
  if (oldLeft || newLeft) return 'Truncated diff hunk';
  if (renameMetadata.size) return 'Missing rename metadata';
  for (const { file, additions, deletions, sections } of expected.values()) {
    const replacement = sections.length === 2 && sections[0] === 'deleted' && sections[1] === 'new' && !file.previous_filename;
    if ((sections.length !== 1 && !replacement) || additions !== file.additions || deletions !== file.deletions) return 'Diff does not match changed files';
  }
  return null;
}

export async function checkPrSnapshot(snapshot, { request = githubRequest, checkLinked = true } = {}) {
  try {
    const pr = await request({ path: prPath(snapshot.target) });
    validatePr(pr, snapshot.target);
    if (typeof snapshot.base?.ref !== 'string' || !snapshot.base.ref.trim()) throw new Error('Snapshot base ref unavailable');
    const baseChanged = pr.base.sha !== snapshot.base.sha || pr.base.ref !== snapshot.base.ref;
    const headChanged = pr.head.sha !== snapshot.head.sha;
    const metadataChanged = pr.body !== snapshot.body || pr.title !== snapshot.title || pr.changed_files !== snapshot.changedFiles;
    let linkedIssuesFreshness;
    if (checkLinked) {
      if (!snapshot.linkedIssues) linkedIssuesFreshness = 'unavailable';
      else {
        const current = await collectLinkedIssues(snapshot.target, request);
        linkedIssuesFreshness = current.status !== 'complete' ? 'unavailable' : JSON.stringify(current) === JSON.stringify(snapshot.linkedIssues) ? 'current' : 'stale';
      }
    }
    return { status: baseChanged || headChanged || metadataChanged || linkedIssuesFreshness === 'stale' ? 'stale' : linkedIssuesFreshness === 'unavailable' ? 'unavailable' : 'current', baseChanged, headChanged, metadataChanged, ...(linkedIssuesFreshness ? { linkedIssuesFreshness } : {}) };
  } catch (error) {
    return { status: 'unavailable', error: String(error?.message ?? error) };
  }
}

export async function capturePrSnapshot(input, { repo, request = githubRequest, verifyDiff } = {}) {
  const target = parsePrTarget(input, repo);
  const pr = await request({ path: prPath(target) });
  validatePr(pr, target);
  const snapshot = {
    target,
    base: { sha: pr.base.sha, repo: pr.base.repo.full_name, ref: pr.base.ref },
    head: { sha: pr.head.sha, repo: pr.head.repo?.full_name ?? null, ref: pr.head.ref },
    title: pr.title, body: pr.body, bodyStatus: pr.body?.trim() ? 'available' : 'missing', changedFiles: pr.changed_files,
    review: { status: 'error', content: null },
    files: [], diff: null, errors: [], completeness: 'incomplete', freshness: null,
  };
  const fail = (part, message) => snapshot.errors.push({ part, message });
  try {
    const result = await request({ path: `repos/${target.repo}/contents/REVIEW.md?ref=${pr.base.sha}` });
    if (result?.type !== 'file' || result.encoding !== 'base64' || typeof result.content !== 'string' || !Number.isSafeInteger(result.size) || result.size < 0 || !/^(?:[A-Za-z0-9+/]|=|\s)*$/.test(result.content)) throw new Error('Invalid REVIEW.md response');
    const bytes = Buffer.from(result.content, 'base64');
    if (bytes.length !== result.size || bytes.toString('base64') !== result.content.replace(/\s/g, '')) throw new Error('Truncated REVIEW.md');
    snapshot.review = { status: 'available', content: bytes.toString('utf8') };
  } catch (error) {
    snapshot.review.status = statusOf(error);
    fail('review', snapshot.review.status === 'missing' ? 'REVIEW.md is absent at base SHA' : String(error?.message ?? error));
  }
  try {
    const seen = new Set();
    for (let page = 1; snapshot.files.length < pr.changed_files; page++) {
      if (page > 30) throw new Error('GitHub PR file limit reached');
      const items = await request({ path: `${prPath(target)}/files?per_page=100&page=${page}` });
      if (!Array.isArray(items) || items.length === 0 || items.length > 100) throw new Error('Missing or invalid files page');
      for (const file of items) {
        if (typeof file?.filename !== 'string' || !file.filename || seen.has(file.filename) || !Number.isSafeInteger(file.additions) || file.additions < 0 || !Number.isSafeInteger(file.deletions) || file.deletions < 0) throw new Error('Invalid or duplicate changed file');
        seen.add(file.filename); snapshot.files.push(file);
      }
      if (snapshot.files.length > pr.changed_files) throw new Error('Changed file count mismatch');
    }
    if (pr.changed_files >= 3000) throw new Error('GitHub PR file limit may hide files');
  } catch (error) { fail('files', String(error?.message ?? error)); }
  try {
    snapshot.diff = await request({ path: `repos/${target.repo}/compare/${pr.base.sha}...${pr.head.sha}`, accept: 'application/vnd.github.diff' });
    const binaryPaths = new Set();
    const problem = diffProblem(snapshot.diff, snapshot.files, binaryPaths);
    if (problem) throw new Error(problem);
    if (typeof verifyDiff !== 'function' || !await verifyDiff(snapshot)) throw new Error('Diff could not be verified against fixed Git objects');
    snapshot.binaryPaths = [...binaryPaths];
  } catch (error) { fail('diff', String(error?.message ?? error)); }
  snapshot.linkedIssues = await collectLinkedIssues(target, request);
  snapshot.unverifiedIssueReferences = unverifiedReferences(snapshot.body, target, snapshot.linkedIssues);
  snapshot.freshness = await checkPrSnapshot(snapshot, { request, checkLinked: false });
  if (snapshot.freshness.status !== 'current') fail('freshness', snapshot.freshness.status);
  if (snapshot.errors.length === 0) snapshot.completeness = 'complete';
  return snapshot;
}
