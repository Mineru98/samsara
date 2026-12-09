const heading = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
const criteriaHeading = /^(완료\s*기준|인수\s*기준|수용\s*기준|acceptance\s+criteria|definition\s+of\s+done)\s*[:：]?$/i;

function criteria(body) {
  const lines = body.split(/\r?\n/);
  const sections = [];
  for (let i = 0; i < lines.length; i++) {
    const match = heading.exec(lines[i]);
    if (!match || !criteriaHeading.test(match[2].trim())) continue;
    const start = i++;
    while (i < lines.length) {
      const next = heading.exec(lines[i]);
      if (next && next[1].length <= match[1].length) break;
      i++;
    }
    const section = lines.slice(start, i).join('\n').trim();
    if (section.slice(lines[start].length).trim()) sections.push(section);
    i--;
  }
  return sections;
}

export function acceptanceItems(issue) {
  const items = [];
  for (const section of issue.acceptanceCriteria ?? []) {
    let current = '';
    for (const line of section.split(/\r?\n/).slice(1)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (/^(?:[-*+]\s+|\d+[.)]\s+)/.test(trimmed)) {
        if (current) items.push(current);
        current = trimmed;
      } else {
        current = current ? `${current}\n${trimmed}` : trimmed;
      }
    }
    if (current) items.push(current);
  }
  return items;
}

export function unverifiedReferences(body, target, linkedIssues) {
  if (typeof body !== 'string') return [];
  const known = new Set(linkedIssues.issues.map(issue => `${issue.repo.toLowerCase()}#${issue.number}`));
  const mentions = body.match(/https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/issues\/\d+|(?:[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)?#\d+/g) ?? [];
  return [...new Set(mentions.filter(mention => {
    const url = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)$/.exec(mention);
    const ref = url ? `${url[1]}#${url[2]}` : mention.startsWith('#') ? `${target.repo}${mention}` : mention;
    return !known.has(ref.toLowerCase());
  }))];
}

export async function collectLinkedIssues(target, request) {
  const [owner, name] = target.repo.split('/');
  const issues = [], errors = [], cursors = new Set(), seen = new Set();
  let cursor = null, total;
  try {
    for (let page = 0; page < 100; page++) {
      const query = `query { repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { pullRequest(number: ${target.number}) { closingIssuesReferences(first: 100, after: ${cursor === null ? 'null' : JSON.stringify(cursor)}) { totalCount nodes { number title body url updatedAt repository { nameWithOwner } } pageInfo { hasNextPage endCursor } } } } }`;
      const response = await request({ path: 'graphql', query });
      if (response?.errors?.length) throw new Error('GitHub returned GraphQL errors');
      const connection = response?.data?.repository?.pullRequest?.closingIssuesReferences;
      if (!connection || !Number.isSafeInteger(connection.totalCount) || connection.totalCount < 0 || !Array.isArray(connection.nodes) || connection.nodes.length > 100 || typeof connection.pageInfo?.hasNextPage !== 'boolean') throw new Error('Invalid linked issue page');
      if (total !== undefined && total !== connection.totalCount) throw new Error('Linked issue count changed during collection');
      total = connection.totalCount;
      for (const issue of connection.nodes) {
        const repo = issue?.repository?.nameWithOwner;
        if (!Number.isSafeInteger(issue?.number) || issue.number < 1 || typeof repo !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) || typeof issue.title !== 'string' || typeof issue.body !== 'string' || typeof issue.url !== 'string' || typeof issue.updatedAt !== 'string' || !issue.updatedAt) throw new Error('Invalid or inaccessible linked issue');
        const key = `${repo.toLowerCase()}#${issue.number}`;
        if (seen.has(key)) throw new Error('Duplicate linked issue');
        seen.add(key);
        const sections = criteria(issue.body);
        issues.push({ repo, number: issue.number, title: issue.title, url: issue.url, updatedAt: issue.updatedAt, body: issue.body, acceptanceCriteria: sections, criteriaStatus: sections.length ? 'available' : 'missing', connection: 'github_closing_reference' });
      }
      if (!connection.pageInfo.hasNextPage) {
        if (issues.length !== total) throw new Error('Linked issue count does not match collected pages');
        return { status: 'complete', scope: 'github_closing_references', issues, errors };
      }
      const next = connection.pageInfo.endCursor;
      if (typeof next !== 'string' || !next || cursors.has(next) || !connection.nodes.length) throw new Error('Missing or repeated linked issue cursor');
      cursors.add(next);
      cursor = next;
    }
    throw new Error('Linked issue page limit reached');
  } catch (error) {
    errors.push(String(error?.message ?? error));
    return { status: 'incomplete', scope: 'github_closing_references', issues, errors };
  }
}
