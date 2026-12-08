import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { analyzeDependencies, findRepoRoot, predecessorNumbers, readIssueSettings, resolveSetting } from './issue-common.mjs';
import { run } from './issue-exec.mjs';
import { withLocks } from './issue-lock.mjs';

export async function execute(command, file, { dryRun = false, name } = {}) {
  try {
    if (resolveSetting('provider.type', { root: findRepoRoot() }).value === 'jira') throw new Error('issue-plan은 GitHub 전용이며 Jira는 지원하지 않는다');
    const auth = run('gh', ['auth', 'status', '--active', '-h', 'github.com']);
    if (auth.code !== 0) throw new Error('GitHub 인증 상태 확인 실패: gh auth status를 직접 확인한다');
    const scopes = `${auth.out}\n${auth.err}`.match(/Token scopes:[ \t]*([^\r\n]*)/i)?.[1];
    const envToken = process.env.GH_TOKEN ? 'GH_TOKEN' : process.env.GITHUB_TOKEN ? 'GITHUB_TOKEN' : null;
    if (scopes === undefined) {
      if (envToken) throw new Error(`${envToken} 환경 변수 토큰의 project 권한을 확인할 수 없다. 토큰 발급처에서 Projects 권한을 확인하고 필요한 경우 새 토큰으로 환경 변수를 설정한다`);
      throw new Error('활성 인증의 project 권한을 확인할 수 없다. gh auth status를 직접 확인하고 인증 방식에 맞는 Projects 권한을 설정한다');
    }
    if (!scopes.split(',').some(scope => scope.trim().replace(/^['"]|['"]$/g, '') === 'project')) {
      if (envToken) throw new Error(`${envToken} 환경 변수 토큰에 project scope가 없다. 토큰 발급처에서 권한을 추가하거나 새 토큰으로 환경 변수를 설정한다`);
      throw new Error('project scope가 필요하다. 직접 실행한다: gh auth refresh -h github.com -s project');
    }
    const { readIssues, synchronize } = await import('./issue-plan-project-graphql.mjs');
    const apply = () => {
      const { repo, numbers } = registeredIssues(file);
      const issues = [], seen = new Set(numbers), pending = [...numbers];
      for (let i = 0; i < pending.length; i++) {
        const issue = readIssues(repo, [pending[i]])[0];
        issues.push(issue);
        for (const number of predecessorNumbers(issue.body)) {
          if (!seen.has(number)) { seen.add(number); pending.push(number); }
        }
      }
      const registered = new Set(numbers);
      const desired = desiredIssues(issues, repo, registered).filter(issue => registered.has(issue.number)).map(issue => ({ ...issue, id: issues.find(current => current.number === issue.number).id }));
      synchronize({ command, file, repo, name, dryRun, desired, reconcileStatusOptions });
    };
    withLocks([{ scope: 'repository' }], apply, { operation: `issue-plan ${command}` });
  } catch (error) {
    console.error(`✗ ${error.message}`);
    process.exitCode = 1;
  }
}

function registeredIssues(file) {
  const planText = readFileSync(file, 'utf8');
  const plan = JSON.parse(planText);
  if (!Array.isArray(plan.issues) || !plan.issues.length) throw new Error('계획의 작업 이슈가 없다');
  const bodies = {};
  const keys = new Set();
  for (const issue of plan.issues) {
    if (!/^P(?:0[1-9]|[1-9][0-9])$/.test(issue.key) || issue.body !== `${issue.key}.md` || keys.has(issue.key)) throw new Error('계획 이슈 key 또는 본문 경로 오류');
    keys.add(issue.key);
    bodies[issue.key] = readFileSync(path.join(path.dirname(file), issue.body), 'utf8');
  }
  const hash = createHash('sha256').update(JSON.stringify([planText, bodies])).digest('hex');
  const ledger = JSON.parse(readFileSync(path.join(path.dirname(file), 'ledger.json'), 'utf8'));
  if (ledger.version !== 1 || ledger.planHash !== hash || !ledger.entries || typeof ledger.entries !== 'object' || Array.isArray(ledger.entries) || typeof ledger.repo !== 'string') throw new Error('ledger 또는 계획이 바뀌었다');
  const remote = run('git', ['remote', 'get-url', 'origin']);
  const match = /^(?:https?:\/\/|ssh:\/\/(?:[^@/]+@)?|(?:[^@/]+@)?)([^/:]+)[:/]([^/]+)\/([^/]+)$/.exec(remote.out.trim().replace(/\/$/, '').replace(/\.git$/, ''));
  const repo = match && `${match[1].toLowerCase() === 'ssh.github.com' ? 'github.com' : match[1].toLowerCase()}/${match[2]}/${match[3]}`;
  if (remote.code !== 0 || !repo || !repo.startsWith('github.com/') || repo.toLowerCase() !== ledger.repo.toLowerCase()) throw new Error('ledger와 origin GitHub 저장소가 다르다');
  const configured = readIssueSettings({ persist: false }).provider?.github?.repo ?? process.env.GH_REPO;
  if (configured != null && (typeof configured !== 'string' || (configured.split('/').length === 2 ? `github.com/${configured}` : configured).toLowerCase() !== repo.toLowerCase())) throw new Error('설정된 대상 저장소가 origin과 다르다');
  const numbers = new Set();
  for (const key of keys) {
    const entry = ledger.entries[key];
    if (entry?.state !== 'created' || !entry.bodyDone || !entry.milestoneDone || !Number.isSafeInteger(entry.number) || entry.number < 1 || entry.url?.toLowerCase() !== `https://${repo}/issues/${entry.number}`.toLowerCase() || numbers.has(entry.number)) throw new Error(`ledger 등록 미완료 또는 오류: ${key}`);
    numbers.add(entry.number);
  }
  if (Object.keys(ledger.entries).some(key => !keys.has(key))) throw new Error('ledger에 알 수 없는 작업 이슈가 있다');
  return { repo, numbers: [...numbers] };
}

const statusNames = ['Backlog', 'Ready', 'In Progress', 'In Review', 'Done'];
const defaultColors = ['GRAY', 'BLUE', 'YELLOW', 'PURPLE', 'GREEN'];

export function desiredIssues(issues, repo, registered) {
  if (typeof repo !== 'string' || !/^[^/]+\/[^/]+\/[^/]+$/.test(repo)) throw new Error('대상 저장소 누락');
  if (!Array.isArray(issues) || !issues.length) throw new Error('이슈 목록 누락');
  const graph = new Map(), labels = new Map();
  for (const issue of issues) {
    if (!Number.isSafeInteger(issue?.number) || issue.number < 1 || graph.has(issue.number)) throw new Error('이슈 번호 누락 또는 중복');
    if (!['OPEN', 'CLOSED'].includes(issue.state) || !Array.isArray(issue.labels) || typeof issue.body !== 'string') throw new Error(`#${issue.number}: 이슈 응답 누락`);
    const status = issue.labels.map(label => typeof label === 'string' ? label : label?.name).filter(name => typeof name === 'string' && /^status:/i.test(name));
    if (issue.state !== 'CLOSED' && !(status.length === 0 && registered && !registered.has(issue.number)) && (status.length !== 1 || !['status:open', 'status:plan', 'status:in-process', 'status:review', 'status:close'].includes(status[0]))) throw new Error(`#${issue.number}: 상태 라벨 누락, 중복 또는 알 수 없는 값`);
    const sections = [...issue.body.matchAll(/^##\s+선행 이슈\s*$/gm)];
    const done = issue.state === 'CLOSED' || status[0] === 'status:close';
    if (sections.length !== 1 && !(sections.length === 0 && registered && !registered.has(issue.number))) throw new Error(`#${issue.number}: 선행 이슈 구역 누락 또는 중복`);
    const section = sections.length ? issue.body.slice(sections[0].index + sections[0][0].length).split(/^#{1,2}\s/m, 1)[0].trim() : '없음';
    const lines = section.split(/\r?\n/).filter(line => line.trim());
    const predecessors = predecessorNumbers(issue.body);
    if (!(lines.length === 1 && lines[0].trim() === '없음') && (lines.length !== predecessors.length || lines.some(line => !/^\s*[-*]\s+(?:\[[ xX]\]\s+)?\[?#\d+\b/.test(line)))) throw new Error(`#${issue.number}: 선행 이슈 구역 오류`);
    for (const line of lines) {
      if (line.trim() === '없음') continue;
      const match = /^\s*[-*]\s+(?:\[[ xX]\]\s+)?(?:\[#(\d+)\]\(([^)]+)\)|#(\d+))(?:\s|$)/.exec(line);
      if (!match) throw new Error(`#${issue.number}: 선행 링크 형식 오류`);
      if (match[2] && match[2].toLowerCase() !== `https://${repo}/issues/${match[1]}`.toLowerCase()) throw new Error(`#${issue.number}: 다른 저장소 또는 잘못된 선행 링크`);
    }
    labels.set(issue.number, status[0]);
    graph.set(issue.number, { status: done ? 'done' : 'open', predecessors });
  }
  for (const [number, node] of graph) for (const predecessor of node.predecessors) if (!graph.has(predecessor)) throw new Error(`#${number}: 선행 이슈 #${predecessor} 누락`);
  const analysis = analyzeDependencies(graph);
  if (!analysis.order) throw new Error('선행 이슈 순환');
  const waves = new Map();
  for (const number of analysis.order) waves.set(number, 1 + Math.max(0, ...graph.get(number).predecessors.map(p => waves.get(p))));
  return issues.map(({ number }) => {
    const node = graph.get(number), label = labels.get(number);
    const status = node.status === 'done' ? 'Done' : label === 'status:review' ? 'In Review' : ['status:plan', 'status:in-process'].includes(label) ? 'In Progress' : node.predecessors.every(p => graph.get(p).status === 'done') ? 'Ready' : 'Backlog';
    return { number, status, wave: waves.get(number) };
  });
}

export function reconcileStatusOptions(options) {
  if (!Array.isArray(options)) throw new Error('Status 옵션을 읽지 못했다');
  const names = new Set(), ids = new Set();
  for (const option of options) {
    if (!option || !['Todo', ...statusNames].includes(option.name) || names.has(option.name)) throw new Error('예상 밖이거나 중복된 Status 옵션');
    if (option.id !== undefined && (typeof option.id !== 'string' || !option.id || ids.has(option.id))) throw new Error('Status 옵션 ID 오류');
    if (typeof option.color !== 'string' || typeof option.description !== 'string') throw new Error('Status 옵션 정보 누락');
    names.add(option.name);
    if (option.id !== undefined) ids.add(option.id);
  }
  if (names.has('Todo') && names.has('Backlog')) throw new Error('Todo와 Backlog가 함께 있어 ID를 결정할 수 없다');
  if (statusNames.every(name => names.has(name))) return options.map(option => ({ ...option }));
  return statusNames.map((name, index) => {
    const existing = options.find(option => option.name === name || (name === 'Backlog' && option.name === 'Todo'));
    return existing ? { ...existing, name } : { name, color: defaultColors[index], description: '' };
  });
}
