const [, , root] = process.argv;
const { createTracker } = await import(`${root}/tools/shared/issue-tracker.mjs`);
const notFound = { errorMessages: ['Issue does not exist or you do not have permission to see it.'], errors: {} };
const scenarios = {
  'hidden (issue security, ACME-7)': [
    ['/issue/ACME-7', 404, notFound],
    ['/project/ACME/securitylevel', 200, { levels: [{ id: '10000', name: 'Staff only' }] }],
  ],
  'nonexistent (ACME-999)': [
    ['/issue/ACME-999', 404, notFound],
    ['/project/ACME/securitylevel', 200, { levels: [] }],
  ],
  'no browse permission (ACME-7)': [
    ['/issue/ACME-7', 404, notFound],
    ['/project/ACME/securitylevel', 404, { errorMessages: ["No project could be found with key 'ACME'."] }],
  ],
};
const settings = { provider: { type: 'jira', jira: { baseUrl: 'https://acme.example', projectKey: 'ACME', email: 'a@b.c' } } };
process.env.JIRA_API_TOKEN = 'stub';
for (const [name, routes] of Object.entries(scenarios)) {
  process.env.FAKE_JIRA_ROUTES = JSON.stringify(routes);
  const n = Number(routes[0][0].split('-').pop());
  const r = createTracker(root, { settings }).issueLookup(n);
  const verdict = r.issue ? 'issue' : r.missing ? 'missing' : 'unknown(error)';
  console.log(`${name.padEnd(34)} -> ${verdict}${r.error ? `  [${r.error.slice(0, 90)}]` : ''}`);
}
