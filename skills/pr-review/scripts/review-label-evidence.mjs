export const managed = new Set(['risk:low', 'risk:medium', 'risk:high', 'review:human', 'review:blocked', 'review:stale']);
const sha = /^[a-f0-9]{40}$/i;
const canonical = value => JSON.stringify(value);
const sorted = values => [...values].sort();

export function validComment(c) {
  return Number.isSafeInteger(c?.id) && c.id > 0 && Number.isSafeInteger(c?.user?.id) && c.user.id > 0 && typeof c?.body === 'string';
}

export function judgeLabelEvidence({ head, base, baseRef, labels, comments, commentsComplete, trustedAuthorId } = {}) {
  const unknown = { status: 'undetermined' };
  if (!sha.test(head ?? '') || !sha.test(base ?? '') || typeof baseRef !== 'string' || !baseRef.trim() || !Array.isArray(labels) || labels.some(x => typeof x !== 'string') || !Array.isArray(comments) || commentsComplete !== true || !Number.isSafeInteger(trustedAuthorId) || trustedAuthorId <= 0) return unknown;
  if (comments.some(c => !validComment(c))) return unknown;
  const candidates = comments.filter(c => c.user.id === trustedAuthorId && c.body.includes('<!-- samsara-pr-labels:'));
  if (!candidates.length || new Set(candidates.map(c => c.id)).size !== candidates.length) return unknown;
  candidates.sort((a, b) => b.id - a.id);
  const match = /^<!-- samsara-pr-labels:v1 (\{[^\n]*\}) -->$/.exec(candidates[0].body);
  if (!match) return unknown;
  try {
    const evidence = JSON.parse(match[1]);
    if (Object.keys(evidence).sort().join(',') !== 'base,baseRef,head,labels' || evidence.head !== head || evidence.base !== base || evidence.baseRef !== baseRef || !Array.isArray(evidence.labels) || evidence.labels.some(x => !managed.has(x)) || canonical(evidence.labels) !== canonical(sorted(new Set(evidence.labels)))) return unknown;
    if (canonical(evidence.labels) !== canonical(sorted(new Set(labels.filter(x => managed.has(x))))) || evidence.labels.filter(x => x.startsWith('review:')).length !== 1 || evidence.labels.filter(x => x.startsWith('risk:')).length > 1) return unknown;
    return { status: 'determined', labels: evidence.labels };
  } catch { return unknown; }
}
