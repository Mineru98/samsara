import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeDependencies, predecessorNumbers, successorNumbers, relationMarkdown, findRepoRoot, readIssueSettings, resolveSetting, STATUS_LABELS, ensureInitialStatusLabel } from './issue-common.mjs';
import { run } from './issue-exec.mjs';
import { planTypeError } from './issue-plan-type.mjs';
import { redact } from './issue-redact.mjs';
import { withLocks, writeFileAtomic } from './issue-lock.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const lintCli = path.join(here, 'issue-plan.mjs');
const createCli = path.resolve(here, '../../issue-create/scripts/issue-create.mjs');
const keyOf = token => token.slice(2, -2);
const digest = value => createHash('sha256').update(value).digest('hex');

function load(file) {
  const checked = spawnSync(process.execPath, [lintCli, 'lint', file], { encoding: 'utf8' });
  if (checked.status !== 0) throw new Error(`계획 검사 실패\n${checked.stdout || checked.stderr}`);
  const planText = readFileSync(file, 'utf8');
  const plan = JSON.parse(planText);
  const bodies = Object.fromEntries(plan.issues.map(i => [i.key, readFileSync(path.join(path.dirname(file), i.body), 'utf8')]));
  const hash = digest(JSON.stringify([planText, bodies]));
  const waves = checked.stdout.split('\n').filter(line => line.startsWith('WAVE=')).map(line => JSON.parse(line.slice(5)));
  return { file, dir: path.dirname(file), plan, bodies, hash, waves };
}

function ledgerPath(ctx) { return path.join(ctx.dir, 'ledger.json'); }
function ledger(ctx, repo) {
  const file = ledgerPath(ctx);
  if (!existsSync(file)) return { version: 1, planHash: ctx.hash, repo, entries: {}, tracking: null };
  const value = JSON.parse(readFileSync(file, 'utf8'));
  if (value.version !== 1 || value.planHash !== ctx.hash || !value.entries || typeof value.entries !== 'object' || Array.isArray(value.entries) || typeof value.repo !== 'string') throw new Error('ledger 또는 계획이 바뀌어 재개할 수 없다');
  if (repo && value.repo.toLowerCase() !== repo.toLowerCase()) throw new Error('ledger의 대상 저장소가 현재 저장소와 다르다');
  const allowed = new Set(ctx.plan.issues.map(issue => issue.key));
  const numbers = new Set();
  for (const [key, entry] of [...Object.entries(value.entries), ...(value.tracking ? [['tracking', value.tracking]] : [])]) {
    if ((key !== 'tracking' && !allowed.has(key)) || !entry || !['creating', 'failed', 'uncertain', 'created'].includes(entry.state)) throw new Error(`ledger 항목 오류: ${key}`);
    if (entry.state === 'created') {
      const expected = `https://${value.repo}/issues/${entry.number}`;
      if (!Number.isSafeInteger(entry.number) || entry.number < 1 || entry.url?.toLowerCase() !== expected.toLowerCase() || numbers.has(entry.number)) throw new Error(`ledger 이슈 번호 또는 URL 오류: ${key}`);
      if (key !== 'tracking' && (typeof entry.initialBody !== 'string' || typeof entry.bodyDone !== 'boolean' || typeof entry.milestoneDone !== 'boolean' || (entry.relationsPending !== undefined && typeof entry.relationsPending !== 'boolean'))) throw new Error(`ledger 후처리 상태 오류: ${key}`);
      if (entry.versionLabelDone !== undefined && typeof entry.versionLabelDone !== 'boolean') throw new Error(`ledger 라벨 확인 상태 오류: ${key}`);
      numbers.add(entry.number);
    } else if (entry.number != null) throw new Error(`ledger 이슈 상태 오류: ${key}`);
  }
  return value;
}
function save(ctx, value) { writeFileAtomic(ledgerPath(ctx), `${JSON.stringify(value, null, 2)}\n`); }
function matchingInitialBody(ctx, initialBody, remoteBody) {
  if (remoteBody === initialBody || !ctx.stripAttribution) return initialBody;
  const cleaned = ctx.stripAttribution(initialBody).text;
  return remoteBody === cleaned ? cleaned : initialBody;
}
function status(ctx, data, repo) {
  const missing = ctx.plan.issues.filter(i => !data.entries[i.key]?.number).map(i => i.key);
  const unresolved = ctx.plan.issues.filter(i => data.entries[i.key]?.number && (!data.entries[i.key].bodyDone || data.entries[i.key].relationsPending)).map(i => i.key);
  const pendingMilestone = ctx.plan.issues.filter(i => !data.entries[i.key]?.milestoneDone).map(i => i.key);
  const tracking = Boolean(ctx.plan.trackingIssue && !data.tracking?.number);
  const entries = [...ctx.plan.issues.map(i => [i.key, data.entries[i.key]]), ...(ctx.plan.trackingIssue ? [['tracking', data.tracking]] : [])];
  const pendingLabels = entries.filter(([, entry]) => entry?.versionLabelDone !== true).map(([key]) => key);
  const labelErrors = [];
  if (!(missing.length || unresolved.length || pendingMilestone.length || tracking || pendingLabels.length)) {
    try {
      repo ??= repository();
      if (data.repo.toLowerCase() !== repo.toLowerCase()) throw new Error('ledger의 대상 저장소가 현재 저장소와 다르다');
      for (const [key, entry] of entries) {
        try {
          const remote = view(repo, entry.number);
          if (!validStatus(remote)) labelErrors.push(`${key}: #${entry.number}: 상태 라벨 누락, 중복 또는 알 수 없는 값`);
          if (!hasVersionLabel(remote, ctx.plan.version)) throw new Error(`라벨 누락: ${ctx.plan.version}`);
        } catch (error) {
          pendingLabels.push(key);
          labelErrors.push(`${key}: ${error.message}`);
        }
      }
    } catch (error) {
      pendingLabels.push(...entries.map(([key]) => key));
      labelErrors.push(`원격 조회 실패: ${error.message}`);
    }
  }
  console.log(`UNREGISTERED=${JSON.stringify(missing)}`);
  console.log(`UNRESOLVED=${JSON.stringify(unresolved)}`);
  console.log(`MILESTONE_PENDING=${JSON.stringify(pendingMilestone)}`);
  console.log(`TRACKING_PENDING=${tracking ? 1 : 0}`);
  console.log(`VERSION_LABEL_PENDING=${JSON.stringify(pendingLabels)}`);
  for (const error of labelErrors) console.log(`ERROR=${JSON.stringify(error)}`);
  const complete = !(missing.length || unresolved.length || pendingMilestone.length || tracking || pendingLabels.length || labelErrors.length);
  console.log(`PLAN_COMPLETE=${complete ? 1 : 0}`);
  return complete;
}
function repository() {
  const result = run('git', ['remote', 'get-url', 'origin']);
  const url = result.out.replace(/\.git$/, '').replace(/\/$/, '');
  const match = /^(?:https?:\/\/|ssh:\/\/(?:[^@/]+@)?|(?:[^@/]+@)?)([^/:]+)[:/]([^/]+)\/([^/]+)$/.exec(url);
  if (result.code !== 0 || !match) throw new Error('origin의 GitHub 저장소를 확인할 수 없다');
  const host = match[1].toLowerCase() === 'ssh.github.com' ? 'github.com' : match[1].toLowerCase();
  const repo = `${host}/${match[2]}/${match[3]}`;
  const configured = readIssueSettings({ persist: false }).provider?.github?.repo ?? process.env.GH_REPO;
  if (configured != null) {
    if (typeof configured !== 'string') throw new Error('대상 저장소 설정이 문자열이 아니다');
    const target = configured.split('/').length === 2 ? `${host}/${configured}` : configured;
    if (target.toLowerCase() !== repo.toLowerCase()) throw new Error('설정된 대상 저장소가 origin과 달라 등록하지 않는다');
  }
  return repo;
}
function gh(args) {
  const result = run('gh', args);
  if (result.code !== 0) throw new Error(result.err || `gh 종료 코드 ${result.code}`);
  return result.out;
}
function json(args) {
  try { return JSON.parse(gh(args)); } catch (e) { throw new Error(`GitHub 조회 실패: ${e.message}`); }
}
function view(repo, n) {
  const value = json(['issue', 'view', String(n), '--repo', repo, '--json', 'number,title,state,body,labels,milestone,url']);
  if (!value || value.number !== n || typeof value.body !== 'string' || !Array.isArray(value.labels)) throw new Error(`#${n}: 이슈 응답이 불완전하다`);
  return value;
}
function statusLabels(issue) {
  return issue.labels.map(label => typeof label === 'string' ? label : label?.name).filter(name => typeof name === 'string' && /^status:/i.test(name));
}
function validStatus(issue) {
  if (issue.state === 'CLOSED') return true;
  const labels = statusLabels(issue);
  return issue.state === 'OPEN' && labels.length === 1 && Object.hasOwn(STATUS_LABELS, labels[0]);
}
function create(args) {
  return spawnSync(process.execPath, [createCli, ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}
function creationState(result, output) {
  return !/CREATE_UNCERTAIN=1|이슈 번호 파싱 실패/.test(output) && (result.status === 2 || (/이슈 생성 실패:/.test(output) && /\bHTTP 422\b/.test(output))) ? 'failed' : 'uncertain';
}
function search(repo, title) {
  const r = create(['search', title, '--repo', repo, '--limit', '100']);
  if (r.status !== 0 || /^SEARCH_FAILED=1$/m.test(r.stdout)) throw new Error(`중복 검색 실패: ${title}`);
  const line = /^MATCH_NUMBERS=(.*)$/m.exec(r.stdout);
  if (!line) throw new Error(`중복 검색 결과를 읽지 못했다: ${title}`);
  const numbers = line[1].trim().split(/\s+/).filter(Boolean).map(Number);
  if (numbers.length >= 100 || numbers.some(number => !Number.isSafeInteger(number) || number < 1) || new Set(numbers).size !== numbers.length) throw new Error(`중복 검색 결과가 불완전하거나 잘못됐다: ${title}`);
  return numbers;
}
function reviewFile(ctx, issue, targets) {
  const file = path.join(ctx.temp, `${issue.key}-duplicate-review.json`);
  let data = { candidate: { title: issue.title }, targets: [] };
  if (targets.length) {
    const approved = path.join(ctx.dir, `${issue.key}-duplicate-review.json`);
    if (!existsSync(approved)) throw new Error(`중복 후보 ${targets.map(n => `#${n}`).join(', ')}의 검토가 필요하다: ${approved}`);
    data = JSON.parse(readFileSync(approved, 'utf8'));
    const fields = ['subject', 'outcome', 'scope', 'acceptance'];
    const reviewed = Array.isArray(data.targets) ? data.targets : [];
    const actual = reviewed.map(item => item.number).sort((a, b) => a - b);
    const expected = [...targets].sort((a, b) => a - b);
    const complete = item => fields.every(field => typeof item?.[field] === 'string' && item[field].trim() && item[field] !== 'unknown');
    if (data.candidate?.title !== issue.title || JSON.stringify(actual) !== JSON.stringify(expected) || !complete(data.candidate) || reviewed.some(item => item.status !== 'open' || !complete(item))) throw new Error(`${issue.key}: 검색 결과와 중복 검토 파일이 맞지 않거나 검토가 불완전하다`);
  }
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  return file;
}
function bodyFile(ctx, key, text) {
  const file = path.join(ctx.temp, `${key}-registration.md`);
  writeFileSync(file, text, { mode: 0o600 });
  return file;
}
function argsFor(repo, issue, plan, body, review) {
  const typeError = planTypeError(issue.type);
  if (typeError) throw new Error(`${issue.key}.type: ${typeError}`);
  return ['create', '--repo', repo, '--title', issue.title, '--body-file', body, '--duplicate-review-file', review, '--label', issue.type, '--label', plan.version, '--label', 'status:open', '--no-status', '--no-parent'];
}
function render(ctx, issue, data, body = ctx.bodies[issue.key]) {
  return body.replace(/\{\{(P\d\d)\}\}/g, (token, key) => {
    const entry = data.entries[key];
    const target = ctx.plan.issues.find(i => i.key === key);
    return entry?.number && target ? `[#${entry.number}](${entry.url}) ${target.title}` : token;
  });
}
function preflight(ctx, repo, data) {
  if (!existsSync(createCli)) throw new Error('형제 스킬 issue-create가 없어 등록할 수 없다');
  for (const issue of ctx.plan.issues) {
    if (data.entries[issue.key]?.number) continue;
    const file = bodyFile(ctx, issue.key, ctx.bodies[issue.key]);
    const review = reviewFile(ctx, issue, []);
    const result = create([...argsFor(repo, issue, ctx.plan, file, review), '--dry-run']);
    if (result.status !== 0) throw new Error(`${issue.key}: 등록용 본문 검사 실패\n${result.stdout || ''}${result.stderr || ''}`);
  }
  if (ctx.plan.trackingIssue && !data.tracking?.number) {
    const issue = { key: 'tracking', title: `[Docs] ${path.basename(ctx.dir)} 계획 추적`, type: 'documentation' };
    const body = trackingBody(ctx, data);
    const result = create([...argsFor(repo, issue, ctx.plan, bodyFile(ctx, issue.key, body), reviewFile(ctx, issue, [])), '--dry-run']);
    if (result.status !== 0) throw new Error(`추적 이슈 본문 검사 실패\n${result.stdout || ''}${result.stderr || ''}`);
    console.log(`TRACKING_DRAFT_BEGIN\n${body}TRACKING_DRAFT_END`);
  }
}
function milestones(ctx, repo) {
  const [, owner, name] = repo.split('/');
  const api = `repos/${owner}/${name}/milestones`;
  const pages = json(['api', `${api}?state=all&per_page=100`, '--paginate', '--slurp', '--hostname', repo.split('/')[0]]);
  if (!Array.isArray(pages)) throw new Error('마일스톤 목록을 읽지 못했다');
  const found = pages.flat();
  for (const m of ctx.plan.milestones) {
    const matches = found.filter(item => item.title === m.name);
    if (matches.length > 1) throw new Error(`마일스톤 이름이 중복됐다: ${m.name}`);
    if (!matches.length) {
      checkLabelPlan(ctx, repo);
      const created = json(['api', api, '--hostname', repo.split('/')[0], '-X', 'POST', '-f', `title=${m.name}`, '-f', `description=${m.description}`]);
      found.push(created);
    }
  }
}
function applyMilestone(ctx, repo, data, issue) {
  const entry = data.entries[issue.key];
  if (entry.milestoneDone) return;
  const remote = view(repo, entry.number);
  if (remote.milestone && remote.milestone.title !== issue.milestone) throw new Error(`${issue.key}: 원격 마일스톤이 변경되어 덮어쓰지 않는다`);
  if (remote.milestone?.title !== issue.milestone) {
    checkLabelPlan(ctx, repo);
    gh(['issue', 'edit', String(entry.number), '--repo', repo, '--milestone', issue.milestone]);
  }
  entry.milestoneDone = true;
  save(ctx, data);
}
function expectedRelations(ctx, issue) {
  return {
    '선행 이슈': issue.predecessors.map(keyOf),
    '후행 이슈': ctx.plan.issues.filter(candidate => candidate.predecessors.includes(`{{${issue.key}}}`)).map(candidate => candidate.key),
  };
}
function relationBodyErrors(ctx, data, issue, body) {
  const errors = [];
  const lines = body.split(/\r?\n/);
  for (const [heading, keys] of Object.entries(expectedRelations(ctx, issue))) {
    const starts = lines.flatMap((line, index) => new RegExp(`^\\s*##\\s+${heading}(?:\\s+#+)?\\s*$`).test(line) ? [index] : []);
    if (starts.length !== 1 || lines[starts[0]].trimEnd() !== `## ${heading}`) { errors.push(`${heading} 구역 누락 또는 중복`); continue; }
    const section = [];
    for (const line of lines.slice(starts[0] + 1)) {
      if (/^ {0,3}#{1,2}\s/.test(line)) break;
      if (/\{\{/.test(line)) errors.push('자리표시자 잔존');
      const text = line.trim();
      if (/^[-*]\s/.test(text) || text === '없음' || /#\d|https?:\/\//.test(text)) section.push(text);
    }
    const targets = keys.map(key => data.entries[key]);
    if (targets.some(target => !target?.number)) { errors.push(`${heading} 대상 미등록`); continue; }
    if (!keys.length) {
      if (section.length !== 1 || section[0] !== '없음') errors.push(`${heading} 관계 불일치`);
      continue;
    }
    const unmatched = new Set(keys);
    for (const line of section) {
      const item = line.match(/^[-*]\s+(?:\[[ xX]\]\s+)?(.*)$/)?.[1];
      const key = keys.find(k => {
        const entry = data.entries[k];
        const link = `[#${entry.number}](${entry.url})`;
        if (item === link || item === `${link} ${ctx.plan.issues.find(issue => issue.key === k).title}`) return true;
        if (!item?.startsWith(`${link} `)) return false;
        return !/#\d|https?:\/\//.test(item.slice(link.length));
      });
      if (!key || !unmatched.delete(key)) errors.push(`${heading} 링크 또는 관계 불일치`);
    }
    if (unmatched.size) errors.push(`${heading} 관계 누락`);
  }
  return errors;
}
function applyBody(ctx, repo, data, issue) {
  const entry = data.entries[issue.key];
  entry.bodyDone = false;
  save(ctx, data);
  const remote = view(repo, entry.number);
  const errors = relationBodyErrors(ctx, data, issue, relationMarkdown(remote.body));
  if (errors.length) {
    const keys = [...new Set(Object.values(expectedRelations(ctx, issue)).flat())];
    const replacements = keys.map(key => {
      const target = data.entries[key];
      const title = ctx.plan.issues.find(item => item.key === key).title;
      return target?.number ? `{{${key}}} → [#${target.number}](${target.url}) ${title}` : `{{${key}}} → 미등록`;
    });
    throw new Error(`${entry.url}: 본문을 자동 갱신하지 않는다. 다른 편집을 보존하며 관계를 수동 수정한 뒤 register를 재실행하라 (${errors.join(', ')}). 치환: ${replacements.join('; ') || '없음'}`);
  }
  entry.bodyDone = true;
  save(ctx, data);
}
function trackingBody(ctx, data) {
  const links = ctx.waves.map(({ key, wave }) => {
    const i = ctx.plan.issues.find(item => item.key === key), e = data.entries[key];
    const link = e?.number ? `[#${e.number}](${e.url})` : `{{${key}}}`;
    return `| ${wave} | ${key} | ${link} ${i.title} |`;
  }).join('\n');
  return `## 배경\n\n계획의 진행 상황을 추적한다.\n\n## 요구사항\n\n| Wave | 계획 키 | 이슈 |\n| --- | --- | --- |\n${links}\n\n## 현재 동작 / 기대 동작\n\n등록된 작업의 착수 순서를 관리한다.\n\n## 완료 기준\n\n- [ ] 계획의 모든 작업을 확인한다.\n\n## 남은 결정 항목\n\n없음\n\n## 선행 이슈\n\n없음\n\n## 후행 이슈\n\n없음\n`;
}
function hasVersionLabel(remote, label) {
  return remote.labels.some(item => (typeof item === 'string' ? item : item?.name) === label);
}
function listRepositoryLabels(repo, label) {
  const labels = json(['label', 'list', '--repo', repo, '--search', label, '--limit', '1000', '--json', 'name,description']);
  if (!Array.isArray(labels) || labels.some(item => typeof item?.name !== 'string')) throw new Error('저장소 라벨 목록이 불완전하다');
  return labels;
}
class InvalidRegistrationStatus extends Error {}
function missingStatusMessage(repo, number) {
  return `#${number}: 상태 라벨이 없다. 저장소에 status:open 라벨이 없으면 \`gh label create status:open --repo ${repo} --color ${STATUS_LABELS['status:open'].color}\`으로 복원한다. 다른 작업자가 상태를 정했는지 확인하고, 없으면 \`gh issue edit ${number} --repo ${repo} --add-label status:open\`으로 수동 복구한 뒤 다시 시도한다`;
}
function needsInitialStatusLabel(ctx, data) {
  const pending = entry => !entry || entry.state === 'failed';
  return ctx.plan.issues.some(issue => pending(data.entries[issue.key])) || (ctx.plan.trackingIssue && pending(data.tracking));
}
function registrationLabelPlan(ctx, repo, data) {
  const label = ctx.plan.version;
  const entries = [...ctx.plan.issues.map(issue => [issue.key, data.entries[issue.key]]), ...(ctx.plan.trackingIssue ? [['tracking', data.tracking]] : [])];
  const repairs = [];
  for (const [key, entry] of entries) {
    if (entry?.state !== 'created') continue;
    const remote = view(repo, entry.number);
    if (!validStatus(remote)) throw new InvalidRegistrationStatus(statusLabels(remote).length ? `#${entry.number}: 상태 라벨 중복 또는 알 수 없는 값` : missingStatusMessage(repo, entry.number));
    if (!hasVersionLabel(remote, label)) repairs.push({ key, number: entry.number });
  }
  const needed = repairs.length > 0 || entries.some(([, entry]) => !entry?.number);
  const create = needed && !listRepositoryLabels(repo, label).some(item => item.name === label);
  let createInitialStatusLabel = null;
  if (needsInitialStatusLabel(ctx, data)) {
    const initial = 'status:open';
    try { if (!listRepositoryLabels(repo, initial).some(item => item.name === initial)) createInitialStatusLabel = initial; }
    catch (error) { throw new InvalidRegistrationStatus(`${initial} 라벨 조회 실패: ${redact(error.message)}`); }
  }
  return { label, create, repairs, createInitialStatusLabel };
}
function labelApproval(ctx, repo, plan) {
  return digest(JSON.stringify([ctx.hash, repo.toLowerCase(), plan]));
}
class LabelPlanChanged extends Error {}
function checkLabelPlan(ctx, repo) {
  let current;
  try { current = registrationLabelPlan(ctx, repo, ctx.labelSnapshot); }
  catch (error) { throw new LabelPlanChanged(error.message); }
  if (JSON.stringify(current) !== JSON.stringify(ctx.expectedLabelPlan)) throw new LabelPlanChanged('라벨 계획이 승인된 미리보기와 다르다. 새 미리보기가 필요하다');
}
function propagateLabelPlanChange(error) {
  if (error instanceof LabelPlanChanged) throw error;
}
function reconcileVersionLabel(ctx, repo, data, entry) {
  checkLabelPlan(ctx, repo);
  const label = ctx.plan.version;
  const hasLabel = remote => hasVersionLabel(remote, label);
  if (!hasLabel(view(repo, entry.number))) {
    if (ctx.originalNumbers.has(entry.number) && !ctx.approvedRepairs.has(entry.number)) throw new Error(`복구 대상이 바뀌었다: #${entry.number}. 새 미리보기가 필요하다`);
    const listLabels = () => listRepositoryLabels(repo, label);
    if (!listLabels().some(item => item.name === label)) {
      if (!ctx.approvedCreate) throw new Error(`버전 라벨 생성 승인 필요: ${label}. 새 미리보기가 필요하다`);
      checkLabelPlan(ctx, repo);
      try {
        gh(['label', 'create', label, '--repo', repo, '--color', 'fbca04', '--description', `v${label.slice('version:'.length)} 릴리즈 대상 작업`]);
      } catch (error) {
        if (!/already exists/i.test(error.message) && !listLabels().some(item => item.name === label)) throw error;
      }
      ctx.expectedLabelPlan.create = false;
    }
    checkLabelPlan(ctx, repo);
    gh(['issue', 'edit', String(entry.number), '--repo', repo, '--add-label', label]);
    if (!hasLabel(view(repo, entry.number))) throw new Error(`#${entry.number}: 버전 라벨 추가를 확인하지 못했다: ${label}`);
    ctx.expectedLabelPlan.repairs = ctx.expectedLabelPlan.repairs.filter(item => item.number !== entry.number);
  }
  entry.versionLabelDone = true;
  try { save(ctx, data); }
  catch (error) { entry.versionLabelDone = false; throw error; }
}
function register(ctx, repo, data) {
  preflight(ctx, repo, data);
  let labelPlan;
  try { labelPlan = registrationLabelPlan(ctx, repo, data); }
  catch (error) {
    if (error instanceof InvalidRegistrationStatus) throw error;
    for (const entry of [...Object.values(data.entries), data.tracking]) {
      if (entry?.state === 'created') entry.versionLabelDone = false;
    }
    save(ctx, data);
    throw error;
  }
  if (ctx.approvedLabelPlan !== labelApproval(ctx, repo, labelPlan)) {
    for (const { key } of labelPlan.repairs) (key === 'tracking' ? data.tracking : data.entries[key]).versionLabelDone = false;
    if (labelPlan.repairs.length) save(ctx, data);
    throw new Error('라벨 계획이 승인된 미리보기와 다르다. 새 --dry-run 미리보기를 승인한다');
  }
  if (needsInitialStatusLabel(ctx, data)) {
    ensureInitialStatusLabel(
      label => listRepositoryLabels(repo, label),
      (label, { color, description }) => {
        if (labelPlan.createInitialStatusLabel !== label) throw new Error(`${label} 생성은 승인되지 않았다. 새 --dry-run 미리보기를 승인한다`);
        gh(['label', 'create', label, '--repo', repo, '--color', color, '--description', description]);
      },
    );
    labelPlan.createInitialStatusLabel = null;
  }
  ctx.approvedCreate = labelPlan.create;
  ctx.labelSnapshot = structuredClone(data);
  ctx.expectedLabelPlan = structuredClone(labelPlan);
  ctx.approvedRepairs = new Set(labelPlan.repairs.map(item => item.number));
  ctx.originalNumbers = new Set([...Object.values(data.entries), data.tracking].filter(entry => entry?.state === 'created').map(entry => entry.number));
  for (const entry of [...Object.values(data.entries), data.tracking]) {
    if (entry?.state === 'created') entry.versionLabelDone = false;
  }
  save(ctx, data);
  milestones(ctx, repo);
  const failures = [];
  for (const { key } of ctx.waves) {
    const issue = ctx.plan.issues.find(item => item.key === key);
    let entry = data.entries[key];
    if (entry?.number) {
      try {
        if (entry.relationsPending) {
          const remote = view(repo, entry.number);
          const initialBody = matchingInitialBody(ctx, entry.initialBody, remote.body);
          if (remote.body !== initialBody) throw new Error(`#${entry.number}: 원격 본문이 변경되어 관계를 자동 연결하지 않는다`);
          if (entry.initialBody !== initialBody) {
            entry.initialBody = initialBody;
            save(ctx, data);
          }
          checkLabelPlan(ctx, repo);
          const result = create(['link', String(entry.number), '--repo', repo]);
          if (result.status !== 0 || !/^RELATIONS=(?:ok|none)$/m.test(result.stdout)) {
            throw new Error(`#${entry.number} 관계 연결 실패: ${(result.stderr || result.stdout || '').trim()}`);
          }
          delete entry.relationsPending;
          save(ctx, data);
        }
        applyMilestone(ctx, repo, data, issue);
      } catch (e) { propagateLabelPlanChange(e); failures.push(`${key}: ${e.message}`); }
      continue;
    }
    if (entry?.state === 'uncertain' || entry?.state === 'creating') {
      let found;
      try { found = search(repo, issue.title); } catch (e) { failures.push(`${key}: ${e.message}`); continue; }
      failures.push(`${key}: CREATE_UNCERTAIN — 검색 결과 ${JSON.stringify(found)}를 확인하고 resolve로 해소한다`);
      continue;
    }
    if (issue.predecessors.some(token => !data.entries[keyOf(token)]?.number)) { failures.push(`${key}: 선행 이슈 미등록`); continue; }
    if (issue.predecessors.some(token => data.entries[keyOf(token)].relationsPending)) { failures.push(`${key}: 선행 이슈 관계 연결 미완료`); continue; }
    try {
      const targets = search(repo, issue.title);
      const review = reviewFile(ctx, issue, targets);
      const body = render(ctx, issue, data);
      const file = bodyFile(ctx, key, body);
      checkLabelPlan(ctx, repo);
      data.entries[key] = { state: 'creating', initialBody: ctx.stripAttribution(body).text };
      save(ctx, data);
      const result = create([...argsFor(repo, issue, ctx.plan, file, review), ...(!ctx.approvedCreate ? ['--require-existing-version-label'] : [])]);
      const output = `${result.stdout || ''}\n${result.stderr || ''}`;
      const number = Number(/^ISSUE_NUMBER=(\d+)$/m.exec(output)?.[1]);
      const url = /^ISSUE_URL=(\S+)$/m.exec(output)?.[1];
      const relationsPending = result.status === 3 && /^RELATIONS=incomplete$/m.test(output);
      if ((!relationsPending && result.status !== 0) || !Number.isSafeInteger(number) || number < 1 || url?.toLowerCase() !== `https://${repo}/issues/${number}`.toLowerCase()) {
        const state = creationState(result, output);
        data.entries[key].state = state;
        save(ctx, data);
        throw new Error(`${state === 'failed' ? '생성 실패' : 'CREATE_UNCERTAIN'}: ${output.trim()}`);
      }
      entry = data.entries[key] = { state: 'created', number, url, initialBody: readFileSync(file, 'utf8'), milestoneDone: false, bodyDone: false };
      if (relationsPending) entry.relationsPending = true;
      save(ctx, data);
      ctx.labelSnapshot.entries[key] = entry;
      ctx.originalNumbers.add(entry.number);
      if (ctx.expectedLabelPlan.create && listRepositoryLabels(repo, ctx.plan.version).some(item => item.name === ctx.plan.version)) ctx.expectedLabelPlan.create = false;
      if (relationsPending) throw new Error(`#${number} 관계 연결 미완료. register를 다시 실행해 기존 이슈에 연결한다.`);
      applyMilestone(ctx, repo, data, issue);
    } catch (e) { propagateLabelPlanChange(e); failures.push(`${key}: ${e.message}`); }
  }
  for (const issue of ctx.plan.issues) if (data.entries[issue.key]?.number && !data.entries[issue.key].relationsPending) {
    try { applyBody(ctx, repo, data, issue); } catch (e) { propagateLabelPlanChange(e); failures.push(`${issue.key}: ${e.message}`); }
  }
  if (ctx.plan.trackingIssue && ctx.plan.issues.every(i => data.entries[i.key]?.number && !data.entries[i.key].relationsPending) && !data.tracking?.number) {
    const issue = { key: 'tracking', title: `[Docs] ${path.basename(ctx.dir)} 계획 추적`, type: 'documentation' };
    if (data.tracking?.state === 'creating' || data.tracking?.state === 'uncertain') {
      try { const found = search(repo, issue.title); failures.push(`추적 이슈 생성 결과 불확실; 검색 결과 ${JSON.stringify(found)}`); }
      catch (error) { failures.push(`추적 이슈 검색 실패: ${error.message}`); }
    } else {
      try {
        const targets = search(repo, issue.title);
        const file = bodyFile(ctx, issue.key, trackingBody(ctx, data));
        const review = reviewFile(ctx, issue, targets);
        checkLabelPlan(ctx, repo);
        data.tracking = { state: 'creating' }; save(ctx, data);
        const r = create([...argsFor(repo, issue, ctx.plan, file, review), ...(!ctx.approvedCreate ? ['--require-existing-version-label'] : [])]);
        const out = `${r.stdout || ''}\n${r.stderr || ''}`;
        const number = Number(/^ISSUE_NUMBER=(\d+)$/m.exec(out)?.[1]);
        const url = /^ISSUE_URL=(\S+)$/m.exec(out)?.[1];
        if (r.status !== 0 || !number || !url) {
          const state = creationState(r, out);
          data.tracking = { state }; save(ctx, data);
          throw new Error(state === 'failed' ? '추적 이슈 생성 실패' : '추적 이슈 생성 결과 불확실');
        }
        data.tracking = { state: 'created', number, url }; save(ctx, data);
        ctx.labelSnapshot.tracking = data.tracking;
        ctx.originalNumbers.add(number);
        if (ctx.expectedLabelPlan.create && listRepositoryLabels(repo, ctx.plan.version).some(item => item.name === ctx.plan.version)) ctx.expectedLabelPlan.create = false;
      } catch (e) { propagateLabelPlanChange(e); failures.push(`tracking: ${e.message}`); }
    }
  }
  for (const [key, entry] of [...Object.entries(data.entries), ...(ctx.plan.trackingIssue && data.tracking ? [['tracking', data.tracking]] : [])]) {
    if (entry.state !== 'created') continue;
    try { reconcileVersionLabel(ctx, repo, data, entry); }
    catch (error) { propagateLabelPlanChange(error); failures.push(`${key}: 버전 라벨 확인 실패: ${error.message}`); }
  }
  const finalLabels = [...Object.entries(data.entries), ...(ctx.plan.trackingIssue && data.tracking ? [['tracking', data.tracking]] : [])]
    .filter(([, entry]) => entry.state === 'created')
    .map(([key, entry]) => [key, entry, entry.versionLabelDone === true]);
  for (const [, entry] of finalLabels) entry.versionLabelDone = false;
  save(ctx, data);
  for (const [key, entry, confirmed] of finalLabels) {
    try {
      if (!hasVersionLabel(view(repo, entry.number), ctx.plan.version)) throw new Error(`라벨 누락: ${ctx.plan.version}`);
      entry.versionLabelDone = confirmed;
    } catch (error) {
      failures.push(`${key}: 버전 라벨 최종 확인 실패: ${error.message}`);
    }
  }
  save(ctx, data);
  for (const failure of failures) console.error(`ERROR=${failure}`);
  if (!status(ctx, data, repo) || failures.length) process.exitCode = 1;
}
function hasSource(body, source) {
  for (let index = body.indexOf(source); index !== -1; index = body.indexOf(source, index + 1)) {
    const before = body[index - 1] ?? '', after = body[index + source.length] ?? '';
    const next = body[index + source.length + 1] ?? '';
    if (!/[\p{L}\p{N}_.\/-]/u.test(before) && !/[\p{L}\p{N}_\/-]/u.test(after) && !(after === '.' && /[\p{L}\p{N}_]/u.test(next))) return true;
  }
  return false;
}
function relationLinksMatch(body, heading, number, url) {
  const lines = body.split(/\r?\n/);
  const start = lines.findIndex(line => line.trim() === `## ${heading}`);
  if (start < 0) return false;
  const matches = [];
  for (const line of lines.slice(start + 1)) {
    if (/^ {0,3}#{1,2}\s/.test(line)) break;
    const item = line.match(/^\s*[-*]\s+(?:\[[ xX]\]\s+)?(.*)$/)?.[1];
    if (!item || !new RegExp(`^\\[?#${number}\\b`).test(item)) continue;
    matches.push(item);
  }
  const expected = `[#${number}](${url})`;
  return matches.length > 0 && matches.every(item => item === expected || item.startsWith(`${expected} `));
}
function verify(ctx, repo, data) {
  const errors = [];
  const remotes = new Map();
  for (const issue of ctx.plan.issues) {
    const e = data.entries[issue.key];
    if (!e?.number) { errors.push(`${issue.key}: 미등록`); continue; }
    if (!e.bodyDone || !e.milestoneDone || e.relationsPending) errors.push(`${issue.key}: 본문, 마일스톤 또는 관계 후처리 미완료`);
    try { const remote = view(repo, e.number); remote.relationBody = relationMarkdown(remote.body); remotes.set(issue.key, remote); } catch (err) { errors.push(`${issue.key}: ${err.message}`); }
  }
  const graph = new Map(), byNumber = new Map();
  for (const [key, remote] of remotes) { byNumber.set(remote.number, key); graph.set(remote.number, { status: 'open', predecessors: predecessorNumbers(remote.relationBody) }); }
  const order = new Map(ctx.plan.milestones.map(m => [m.name, m.order]));
  const titles = new Set();
  for (const issue of ctx.plan.issues) {
    const r = remotes.get(issue.key); if (!r) continue;
    if (titles.has(r.title)) errors.push(`${issue.key}: 제목 중복`); titles.add(r.title);
    if (r.title !== issue.title) errors.push(`${issue.key}: 제목 불일치`);
    try {
      const matches = json(['issue', 'list', '--repo', repo, '--state', 'all', '--limit', '1000', '--search', issue.title, '--json', 'number,title']);
      if (!Array.isArray(matches)) throw new Error('목록 응답이 배열이 아니다');
      if (matches.length >= 1000) throw new Error('검색 결과가 상한에 닿아 중복을 확정할 수 없다');
      if (matches.filter(match => match.title === issue.title).length > 1) errors.push(`${issue.key}: 제목 중복`);
    } catch (error) { errors.push(`${issue.key}: 제목 중복 검사 실패: ${error.message}`); }
    const labels = r.labels.map(l => typeof l === 'string' ? l : l.name);
    if (!validStatus(r)) errors.push(`${issue.key}: 상태 라벨 누락, 중복 또는 알 수 없는 값`);
    for (const label of [issue.type, ctx.plan.version]) if (!labels.includes(label)) errors.push(`${issue.key}: 라벨 누락 ${label}`);
    if (r.milestone?.title !== issue.milestone) errors.push(`${issue.key}: 마일스톤 불일치`);
    for (const problem of relationBodyErrors(ctx, data, issue, r.relationBody)) errors.push(`${issue.key}: ${problem}`);
    const expected = issue.predecessors.map(token => data.entries[keyOf(token)]?.number).filter(Boolean).sort((a, b) => a - b);
    const actual = predecessorNumbers(r.relationBody).sort((a, b) => a - b);
    if (JSON.stringify(expected) !== JSON.stringify(actual)) errors.push(`${issue.key}: 계획 선행 관계 불일치`);
    for (const p of actual) {
      const parent = remotes.get(byNumber.get(p));
      if (!parent || !successorNumbers(parent.relationBody).includes(r.number)) errors.push(`${issue.key}: 선후 관계 대칭 누락 #${p}`);
      if (parent && !relationLinksMatch(r.relationBody, '선행 이슈', p, parent.url)) errors.push(`${issue.key}: 선행 링크 불일치 #${p}`);
      if (parent && order.get(parent.milestone?.title) > order.get(r.milestone?.title)) errors.push(`${issue.key}: 마일스톤 순서 위반`);
    }
    for (const n of successorNumbers(r.relationBody)) {
      const child = remotes.get(byNumber.get(n));
      if (!child || !predecessorNumbers(child.relationBody).includes(r.number)) errors.push(`${issue.key}: 선후 관계 대칭 누락 #${n}`);
      if (child && !relationLinksMatch(r.relationBody, '후행 이슈', n, child.url)) errors.push(`${issue.key}: 후행 링크 불일치 #${n}`);
    }
  }
  if (analyzeDependencies(graph).cycles.length) errors.push('등록된 이슈의 선행 관계에 순환이 있다');
  for (const source of ctx.plan.sources ?? []) if (![...remotes.values()].some(r => hasSource(r.body, source))) errors.push(`문서 대응 누락: ${source}`);
  if (ctx.plan.trackingIssue) {
    if (!data.tracking?.number) errors.push('추적 이슈 미등록');
    else try {
      const tracking = view(repo, data.tracking.number);
      if (!validStatus(tracking)) errors.push('추적 이슈 상태 라벨 누락, 중복 또는 알 수 없는 값');
      for (const label of ['documentation', ctx.plan.version]) {
        if (!tracking.labels.some(item => (typeof item === 'string' ? item : item.name) === label)) errors.push(`추적 이슈 라벨 누락 ${label}`);
      }
      if (tracking.title !== `[Docs] ${path.basename(ctx.dir)} 계획 추적`) errors.push('추적 이슈 제목 불일치');
      const rows = new Set(tracking.body.split(/\r?\n/));
      const expectedRows = trackingBody(ctx, data).split('\n').filter(line => /^\| \d+ \| P\d\d \|/.test(line));
      if (expectedRows.some(row => !rows.has(row))) errors.push('추적 이슈 계획 대응 불일치');
      if (!tracking.body.includes('남은 결정 항목') || /\{\{[^}]+\}\}/.test(tracking.body)) errors.push('추적 이슈 본문 미완료');
    } catch (error) { errors.push(`추적 이슈 조회 실패: ${error.message}`); }
  }
  for (const error of errors) console.log(`ERROR=${JSON.stringify(error)}`);
  console.log(`VERIFY=${errors.length ? 'failed' : 'ok'}`);
  if (errors.length) process.exitCode = 1;
}

function resolve(ctx, repo, data, { key, adopt, discard }) {
  const issue = ctx.plan.issues.find(item => item.key === key);
  if (!issue && !(key === 'tracking' && ctx.plan.trackingIssue)) throw new Error(`계획에 없는 key: ${key}`);
  const entry = key === 'tracking' ? data.tracking : data.entries[key];
  if (!entry || !['creating', 'uncertain'].includes(entry.state)) throw new Error(`${key}: 생성 결과가 불확실한 항목이 아니다`);
  if (discard) {
    if (key === 'tracking') data.tracking = null;
    else delete data.entries[key];
  } else {
    if (key !== 'tracking' && typeof entry.initialBody !== 'string') throw new Error(`${key}: 최초 본문이 없다`);
    if ([...Object.values(data.entries), data.tracking].some(other => other?.number === adopt)) throw new Error(`#${adopt}: 이미 다른 항목에서 사용 중이다`);
    const remote = view(repo, adopt);
    const title = issue?.title ?? `[Docs] ${path.basename(ctx.dir)} 계획 추적`;
    if (remote.title !== title || typeof remote.url !== 'string' || remote.url.toLowerCase() !== `https://${repo}/issues/${adopt}`.toLowerCase()) throw new Error(`${key}: 원격 이슈의 제목 또는 저장소 URL이 다르다`);
    const missingStatus = remote.state === 'OPEN' && statusLabels(remote).length === 0;
    if (!missingStatus && !validStatus(remote)) throw new Error(`${key}: 상태 라벨 중복 또는 알 수 없는 값. 원격 상태를 확인하고 수정한 뒤 다시 채택한다`);
    let adopted;
    if (key === 'tracking') {
      if (remote.body !== matchingInitialBody(ctx, trackingBody(ctx, data), remote.body)) throw new Error(`${key}: 원격 본문이 최초 본문과 다르다. 확인 후 다시 채택한다`);
      adopted = { state: 'created', number: adopt, url: remote.url };
    } else {
      const initialBody = matchingInitialBody(ctx, entry.initialBody, remote.body);
      if (remote.body !== initialBody) throw new Error(`${key}: 원격 본문이 최초 본문과 다르다. 확인 후 다시 채택한다`);
      adopted = { state: 'created', number: adopt, url: remote.url, initialBody, milestoneDone: false, bodyDone: false, relationsPending: true };
    }
    if (missingStatus) throw new Error(missingStatusMessage(repo, adopt));
    if (key === 'tracking') data.tracking = adopted;
    else data.entries[key] = adopted;
  }
  save(ctx, data);
  console.log(`RESOLVED=${key}`);
}

export async function execute(command, file, { dryRun = false, approvedLabelPlan, key, adopt, discard = false } = {}) {
  let temp;
  try {
    if (resolveSetting('provider.type', { root: findRepoRoot() }).value === 'jira') throw new Error('issue-plan은 GitHub 전용이며 Jira는 지원하지 않는다');
    const ctx = load(file);
    ctx.approvedLabelPlan = approvedLabelPlan;
    if (command === 'status') { status(ctx, ledger(ctx)); return; }
    const repo = repository();
    if (command === 'verify') { verify(ctx, repo, ledger(ctx, repo)); return; }
    temp = mkdtempSync(path.join(os.tmpdir(), 'issue-plan-register-'));
    ctx.temp = temp;
    if (dryRun) {
      const data = ledger(ctx, repo);
      const labelPlan = registrationLabelPlan(ctx, repo, data);
      console.log(`VERSION_LABEL_PLAN=${JSON.stringify(labelPlan)}`);
      preflight(ctx, repo, data);
      for (const issue of ctx.plan.issues) if (!data.entries[issue.key]?.number) console.log(`DUPLICATES=${JSON.stringify({ key: issue.key, candidates: search(repo, issue.title) })}`);
      if (ctx.plan.trackingIssue && !data.tracking?.number) console.log(`DUPLICATES=${JSON.stringify({ key: 'tracking', candidates: search(repo, `[Docs] ${path.basename(ctx.dir)} 계획 추적`) })}`);
      console.log(`VERSION_LABEL_APPROVAL=${labelApproval(ctx, repo, labelPlan)}`);
      console.log('REGISTER_PREFLIGHT=ok'); return;
    }
    if ((command === 'register' && existsSync(createCli)) || (command === 'resolve' && !discard && existsSync(path.join(here, 'issue-media.mjs')))) {
      ({ stripAttribution: ctx.stripAttribution } = await import('./issue-media.mjs'));
    }
    withLocks([{ scope: 'repository' }], () => {
      if (load(file).hash !== ctx.hash) throw new Error('잠금을 기다리는 동안 계획이 바뀌었다');
      const data = ledger(ctx, repo);
      if (command === 'resolve') resolve(ctx, repo, data, { key, adopt, discard });
      else register(ctx, repo, data);
    }, { cwd: process.cwd(), operation: `issue-plan ${command}` });
  } catch (error) {
    console.error(`✗ ${error.message}`);
    if (command === 'status') console.log('PLAN_COMPLETE=0');
    process.exitCode = 2;
  } finally {
    if (temp) rmSync(temp, { recursive: true, force: true });
  }
}
