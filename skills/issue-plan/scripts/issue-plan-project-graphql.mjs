import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { run } from './issue-exec.mjs';
import { writeFileAtomic } from './issue-lock.mjs';

const pageInfo = 'pageInfo { hasNextPage endCursor }';
const fieldSelection = `__typename ... on ProjectV2Field { id name dataType } ... on ProjectV2SingleSelectField { id name dataType options { id name color description } } ... on ProjectV2MultiSelectField { id name dataType } ... on ProjectV2IterationField { id name dataType }`;
const readme = '작업 이슈의 상태는 status:* 라벨과 선행 이슈의 완료 여부에서 계산합니다. 선행 관계를 바꾸거나 상태가 바뀌면 issue-plan sync를 실행하세요. Wave는 선행 관계에서 계산한 캐시입니다. Area는 수동으로 관리합니다.';
const views = [
  { name: '마일스톤 표', layout: 'TABLE_LAYOUT', filter: '', group: 'Milestone' },
  { name: '착수 보드', layout: 'BOARD_LAYOUT', filter: '', group: 'Status' },
  { name: '착수 가능', layout: 'TABLE_LAYOUT', filter: 'status:"Ready"', group: 'Wave' },
];

function graphql(query, variables) {
  const result = run('gh', ['api', 'graphql', '--input', '-'], { input: JSON.stringify({ query, variables }) });
  if (result.code !== 0) throw new Error(result.err || 'GraphQL 요청 실패');
  let response;
  try { response = JSON.parse(result.out); } catch { throw new Error('GraphQL 응답 JSON 오류'); }
  if (response.errors?.length) throw new Error(`GraphQL 오류: ${response.errors.map(error => error.message).join('; ')}`);
  if (!response.data) throw new Error('GraphQL 응답 data 누락');
  return response.data;
}

function pages(query, variables, select) {
  const result = []; let after = null; const seen = new Set();
  do {
    const connection = select(graphql(query, { ...variables, after }));
    if (!connection || !Array.isArray(connection.nodes) || !connection.pageInfo || typeof connection.pageInfo.hasNextPage !== 'boolean') throw new Error('GraphQL 페이지 응답 누락');
    if (connection.nodes.some(node => !node)) throw new Error('GraphQL 페이지 항목 누락');
    result.push(...connection.nodes);
    if (!connection.pageInfo.hasNextPage) break;
    after = connection.pageInfo.endCursor;
    if (typeof after !== 'string' || !after || seen.has(after)) throw new Error('GraphQL 페이지 커서 오류');
    seen.add(after);
  } while (true);
  return result;
}

function mutation(operation, type, input, selection) {
  const data = graphql(`mutation ${operation}($input: ${type}!) { ${operation}(input: $input) { ${selection} } }`, { input });
  if (!data[operation]) throw new Error(`${operation} 응답 누락`);
  return data[operation];
}

export function readIssues(repo, numbers) {
  const [, owner, name] = repo.split('/');
  return numbers.map(number => {
    let current;
    const labels = pages(`query Issue($owner: String!, $name: String!, $number: Int!, $after: String) { repository(owner: $owner, name: $name) { issue(number: $number) { id number state body labels(first: 100, after: $after) { nodes { name } ${pageInfo} } } } }`, { owner, name, number }, data => {
      const issue = data.repository?.issue;
      if (!issue || issue.number !== number || typeof issue.id !== 'string' || typeof issue.body !== 'string') throw new Error(`#${number}: 이슈 응답 누락`);
      const identity = JSON.stringify([issue.id, issue.number, issue.state, issue.body]);
      if (current && current.identity !== identity) throw new Error(`#${number}: 페이지 조회 중 이슈가 변경되었다`);
      current = { identity, id: issue.id, number: issue.number, state: issue.state, body: issue.body };
      return issue.labels;
    });
    return { id: current.id, number: current.number, state: current.state, body: current.body, labels };
  });
}

function repository(repo) {
  const [, owner, name] = repo.split('/');
  const data = graphql(`query Repository($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { id owner { id } } }`, { owner, name });
  const value = data.repository;
  if (!value?.id || !value.owner?.id) throw new Error('저장소 또는 소유자 ID 누락');
  return value;
}

function projects(owner) {
  return pages(`query Projects($owner: ID!, $after: String) { node(id: $owner) { ... on User { projectsV2(first: 100, after: $after) { nodes { id title closed } ${pageInfo} } } ... on Organization { projectsV2(first: 100, after: $after) { nodes { id title closed } ${pageInfo} } } } }`, { owner }, data => data.node?.projectsV2);
}

function project(id) {
  const data = graphql('query Project($id: ID!) { node(id: $id) { ... on ProjectV2 { id title closed readme } } }', { id });
  if (!data.node?.id) throw new Error('프로젝트를 읽을 수 없다');
  return data.node;
}

function projectFields(id) {
  return pages(`query Fields($id: ID!, $after: String) { node(id: $id) { ... on ProjectV2 { fields(first: 100, after: $after) { nodes { ${fieldSelection} } ${pageInfo} } } } }`, { id }, data => data.node?.fields);
}
function repositories(id) {
  return pages(`query Repositories($id: ID!, $after: String) { node(id: $id) { ... on ProjectV2 { repositories(first: 100, after: $after) { nodes { id } ${pageInfo} } } } }`, { id }, data => data.node?.repositories);
}
function visibleFields(id) {
  return pages(`query VisibleFields($id: ID!, $after: String) { node(id: $id) { ... on ProjectV2View { configuration { visibleFields(first: 100, after: $after) { nodes { ${fieldSelection} } ${pageInfo} } } } } }`, { id }, data => data.node?.configuration?.visibleFields).map(field => field.id);
}
function projectViews(id) {
  const result = pages(`query Views($id: ID!, $after: String) { node(id: $id) { ... on ProjectV2 { views(first: 100, after: $after) { nodes { id name layout filter } ${pageInfo} } } } }`, { id }, data => data.node?.views);
  for (const view of result) view.visible = visibleFields(view.id);
  return result;
}
function itemValues(id) {
  return pages(`query ItemValues($id: ID!, $after: String) { node(id: $id) { ... on ProjectV2Item { fieldValues(first: 100, after: $after) { nodes { __typename ... on ProjectV2ItemFieldSingleSelectValue { optionId field { ... on ProjectV2SingleSelectField { id } } } ... on ProjectV2ItemFieldNumberValue { number field { ... on ProjectV2Field { id } } } } ${pageInfo} } } } }`, { id }, data => data.node?.fieldValues);
}
function projectItems(id) {
  const result = pages(`query Items($id: ID!, $after: String) { node(id: $id) { ... on ProjectV2 { items(first: 100, after: $after, archivedStates: [ARCHIVED, NOT_ARCHIVED]) { nodes { id isArchived content { ... on Issue { id number } } } ${pageInfo} } } } }`, { id }, data => data.node?.items);
  for (const item of result) {
    if (typeof item.isArchived !== 'boolean') throw new Error('프로젝트 항목 보관 상태를 읽지 못했다');
    item.values = itemValues(item.id);
  }
  return result;
}

function uniqueByName(list, name) {
  const found = list.filter(item => item.name === name);
  if (found.length > 1) throw new Error(`${name}: 이름이 중복된다`);
  return found[0];
}

export function synchronize({ command, file, repo, name, dryRun, desired, reconcileStatusOptions }) {
  const association = path.join(path.dirname(file), 'project.json');
  let saved;
  if (existsSync(association)) {
    saved = JSON.parse(readFileSync(association, 'utf8'));
    if (saved.version !== 1 || saved.repo?.toLowerCase() !== repo.toLowerCase() || typeof saved.id !== 'string' || !saved.id || typeof saved.title !== 'string' || !saved.title) throw new Error('프로젝트 연결 기록 오류');
  }
  if (command === 'project' && (typeof name !== 'string' || !name.trim())) throw new Error('project에는 승인된 프로젝트 이름 --name이 필요하다');
  if (command === 'sync' && !saved) throw new Error('project를 먼저 실행하여 프로젝트를 연결해야 한다');
  if (saved && name !== undefined && name !== saved.title) throw new Error('저장된 프로젝트 이름과 다르다');
  const target = name ?? saved.title;
  const repositoryInfo = repository(repo);
  const matches = projects(repositoryInfo.owner.id).filter(value => value.title === target && !value.closed);
  if (matches.length > 1) throw new Error('같은 이름의 프로젝트가 여러 개다');
  if (saved && (!matches[0] || matches[0].id !== saved.id)) throw new Error('저장된 프로젝트를 소유자 목록에서 찾지 못했다');
  let remote = matches[0];
  const write = (label, operation, type, input, selection) => {
    console.log(`${dryRun ? 'PLAN' : 'WRITE'}=${JSON.stringify({ action: label, input })}`);
    return dryRun ? null : mutation(operation, type, input, selection);
  };
  if (!remote) {
    if (command === 'sync') throw new Error('연결된 프로젝트가 없다');
    const created = write('createProject', 'createProjectV2', 'CreateProjectV2Input', { ownerId: repositoryInfo.owner.id, title: target }, 'projectV2 { id title }');
    remote = created?.projectV2 ?? { id: 'DRY_PROJECT', title: target };
    if (!dryRun && !created?.projectV2?.id) throw new Error('프로젝트 생성 응답 ID 누락');
  }
  if (!dryRun && !saved) writeFileAtomic(association, `${JSON.stringify({ version: 1, repo, id: remote.id, title: target }, null, 2)}\n`);
  const isVirtual = remote.id === 'DRY_PROJECT';
  let info = isVirtual ? { ...remote, readme: '' } : project(remote.id);
  let fields = isVirtual ? [] : projectFields(remote.id);
  let linked = isVirtual ? [] : repositories(remote.id);
  let currentViews = isVirtual ? [] : projectViews(remote.id);
  let items = isVirtual ? [] : projectItems(remote.id);
  for (const issue of desired) {
    if (items.some(item => item.content?.id === issue.id && item.isArchived)) throw new Error(`#${issue.number}: 프로젝트 항목이 보관되어 있다. 웹에서 복원한 뒤 다시 실행한다`);
  }

  let status = uniqueByName(fields, 'Status');
  if (status && (status.__typename !== 'ProjectV2SingleSelectField' || !Array.isArray(status.options) || status.options.some(option => typeof option.id !== 'string' || !option.id))) throw new Error('Status 필드 또는 옵션 ID 형식 오류');
  if (!status && !isVirtual) throw new Error('내장 Status 필드가 없다');
  if (!isVirtual && (!uniqueByName(fields, 'Title')?.id || !uniqueByName(fields, 'Milestone')?.id)) throw new Error('보기의 필수 필드를 찾지 못했다');
  const statusOptions = status ? reconcileStatusOptions(status.options) : reconcileStatusOptions([]);
  for (const [fieldName, type] of [['Area', 'SINGLE_SELECT'], ['Wave', 'NUMBER']]) {
    const field = uniqueByName(fields, fieldName);
    if (field && field.dataType !== type) throw new Error(`${fieldName} 필드 형식 오류`);
  }
  for (const view of views) uniqueByName(currentViews, view.name);
  if (!isVirtual && !linked.some(value => value.id === repositoryInfo.id)) {
    write('linkRepository', 'linkProjectV2ToRepository', 'LinkProjectV2ToRepositoryInput', { projectId: remote.id, repositoryId: repositoryInfo.id }, 'repository { id }');
  }
  if (isVirtual) console.log(`PLAN=${JSON.stringify({ action: 'linkRepository', projectId: remote.id, repositoryId: repositoryInfo.id })}`);
  if (command === 'project') {
    if (info.readme != null && typeof info.readme !== 'string') throw new Error('프로젝트 README 형식 오류');
    const existing = info.readme ?? '';
    if (!existing.includes(readme)) write('updateReadme', 'updateProjectV2', 'UpdateProjectV2Input', { projectId: remote.id, readme: existing ? `${existing}\n\n${readme}` : readme }, 'projectV2 { id }');
  }
  if (isVirtual) console.log(`PLAN=${JSON.stringify({ action: 'updateStatus', note: '생성 후 기본 Status 옵션을 조회하여 필요하면 변경하며 기존 ID를 보존한다', desiredOptions: statusOptions.map(option => option.name) })}`);
  if (status && JSON.stringify(status.options) !== JSON.stringify(statusOptions)) {
    write('updateStatus', 'updateProjectV2Field', 'UpdateProjectV2FieldInput', { fieldId: status.id, singleSelectOptions: statusOptions }, 'projectV2Field { ... on ProjectV2SingleSelectField { id } }');
    if (!dryRun) { fields = projectFields(remote.id); status = uniqueByName(fields, 'Status'); }
    else status = { ...status, options: statusOptions };
  }
  if (!status) status = { id: 'DRY_STATUS', name: 'Status', options: statusOptions };
  for (const [fieldName, type] of [['Area', 'SINGLE_SELECT'], ['Wave', 'NUMBER']]) {
    if (!uniqueByName(fields, fieldName)) {
      const input = { projectId: remote.id, name: fieldName, dataType: type };
      if (fieldName === 'Area') input.singleSelectOptions = [{ name: 'Unspecified', color: 'GRAY', description: '' }];
      const created = write(`create${fieldName}`, 'createProjectV2Field', 'CreateProjectV2FieldInput', input, `projectV2Field { ${fieldSelection} }`);
      const field = created?.projectV2Field ?? { id: `DRY_${fieldName}`, name: fieldName, dataType: type };
      if (!dryRun && !created?.projectV2Field?.id) throw new Error(`${fieldName} 필드 생성 응답 ID 누락`);
      fields.push(field);
    }
  }
  const wave = uniqueByName(fields, 'Wave');
  const fieldNames = ['Title', 'Status', 'Milestone', 'Area', 'Wave'];
  const visible = fieldNames.map(fieldName => fieldName === 'Status' ? status.id : uniqueByName(fields, fieldName)?.id ?? (isVirtual ? `DRY_${fieldName}` : undefined));
  if (visible.some(id => !id)) throw new Error('보기의 필수 필드를 찾지 못했다');
  for (const spec of command === 'project' ? views : []) {
    let view = uniqueByName(currentViews, spec.name);
    if (!view) {
      const result = write(`createView:${spec.name}`, 'createProjectV2View', 'CreateProjectV2ViewInput', { projectId: remote.id, name: spec.name, layout: spec.layout, configuration: { visibleFieldIds: visible } }, 'projectV2View { id }');
      view = { id: result?.projectV2View?.id ?? `DRY_VIEW_${spec.name}`, name: spec.name, layout: spec.layout, filter: '', visible };
      if (!dryRun && !result?.projectV2View?.id) throw new Error('보기 생성 응답 ID 누락');
      if (!dryRun) {
        view = projectViews(remote.id).find(current => current.id === view.id);
        if (!view) throw new Error('생성된 보기를 다시 읽을 수 없다');
      }
    }
    if (view.layout !== spec.layout || (view.filter ?? '') !== spec.filter || JSON.stringify(view.visible) !== JSON.stringify(visible)) {
      write(`updateView:${spec.name}`, 'updateProjectV2View', 'UpdateProjectV2ViewInput', { viewId: view.id, layout: spec.layout, filter: spec.filter, configuration: { visibleFieldIds: visible } }, 'projectV2View { id }');
    }
    console.log(`MANUAL_GROUP_BY=${JSON.stringify({ view: spec.name, field: spec.group })}`);
  }
  for (const issue of desired) {
    const matches = items.filter(item => item.content?.id === issue.id);
    if (matches.length > 1) throw new Error(`#${issue.number}: 프로젝트 항목이 중복된다`);
    let item = matches[0];
    if (!item) {
      const result = write(`addItem:#${issue.number}`, 'addProjectV2ItemById', 'AddProjectV2ItemByIdInput', { projectId: remote.id, contentId: issue.id }, 'item { id }');
      item = { id: result?.item?.id ?? `DRY_ITEM_${issue.number}`, values: [] };
      if (!dryRun && !result?.item?.id) throw new Error(`#${issue.number}: 항목 생성 응답 ID 누락`);
      if (!dryRun) item.values = itemValues(item.id);
    }
    const option = status.options.find(value => value.name === issue.status);
    if (!option || (!option.id && !dryRun)) throw new Error(`#${issue.number}: Status 옵션 ID 누락`);
    for (const [fieldId, value, current] of [
      [status.id, { singleSelectOptionId: option.id ?? `DRY_OPTION_${issue.status}` }, item.values.find(value => value.field?.id === status.id)?.optionId],
      [wave.id, { number: issue.wave }, item.values.find(value => value.field?.id === wave.id)?.number],
    ]) {
      if (current !== Object.values(value)[0]) write(`updateItem:#${issue.number}`, 'updateProjectV2ItemFieldValue', 'UpdateProjectV2ItemFieldValueInput', { projectId: remote.id, itemId: item.id, fieldId, value }, 'projectV2Item { id }');
    }
  }
}
