| 위치 | 사본 수 | 코드 | 판정 |
| --- | ---: | --- | --- |
| skills/issue-create/scripts/issue-create.mjs:723 | 0 | `console.error('✗ ${tracker.provider} 인증 실패: ${auth.detail}');` | auth()·issueLookup() detail. 출처가 run() err(가림) 또는 redact(r.err || r.out) |
| skills/issue-end/scripts/issue-end.mjs:171 | 0 | `trackerAuthDetail: trackerAuth.ok ? null : trackerAuth.detail,` | auth()·issueLookup() detail. 출처가 run() err(가림) 또는 redact(r.err || r.out) |
| skills/issue-merge/scripts/issue-merge-candidates.mjs:29 | 0 | `this.detail = detail;` | 외부 CLI 문장이 아니다(스크립트가 만든 사유·경로·코드) |
| skills/issue-merge/scripts/issue-merge-candidates.mjs:39 | 0 | `if (r.code !== 0) throw new CandidatesError('GH_QUERY_FAILED', '${what}: ${r.err \|\| 'exit ${r.code}'}');` | run()·git() 결과 err. issue-exec.mjs run() 이 stderr 를 redact 해서 돌려준다 |
| skills/issue-merge/scripts/issue-merge-resolver.mjs:140 | 0 | `if (r.code !== 0) throw new Error('codex debug models 실패: ${redact(r.err \|\| r.out)}');` | 호출부에서 redact 를 거친다 |
| skills/issue-merge/scripts/issue-merge-resolver.mjs:298 | 0 | `stderr: r.code === 0 ? undefined : r.err.slice(-2000),` | run()·git() 결과 err. issue-exec.mjs run() 이 stderr 를 redact 해서 돌려준다 |
| skills/issue-merge/scripts/issue-merge-scheduler.mjs:73 | 0 | `this.detail = detail;` | 외부 CLI 문장이 아니다(스크립트가 만든 사유·경로·코드) |
| skills/issue-merge/scripts/issue-merge-scheduler.mjs:94 | 0 | `if (problem) throw new SchedulerError(problem.code, '${problem.detail}: ${file}');` | 외부 CLI 문장이 아니다(스크립트가 만든 사유·경로·코드) |
| skills/issue-merge/scripts/issue-merge.mjs:272 | 0 | `if (r.code !== 0) fail('base 워크트리 갱신 실패: ${r.err}');` | run()·git() 결과 err. issue-exec.mjs run() 이 stderr 를 redact 해서 돌려준다 |
| skills/issue-merge/scripts/issue-merge.mjs:276 | 0 | `if (r.code !== 0) fail('base 워크트리 생성 실패: ${r.err}');` | run()·git() 결과 err. issue-exec.mjs run() 이 stderr 를 redact 해서 돌려준다 |
| skills/issue-merge/scripts/issue-merge.mjs:357 | 0 | `mergeTreeError: redact(r.err \|\| r.out \|\| null),` | 호출부에서 redact 를 거친다 |
| skills/issue-merge/scripts/issue-merge.mjs:682 | 0 | `console.log(JSON.stringify({ aborted: r.code === 0, worktree: wt, branch, reason: r.code === 0 ? null : red...` | 호출부에서 redact 를 거친다 |
| skills/issue-merge/scripts/issue-merge.mjs:1099 | 0 | `const queued = inQueue === true \|\| (inQueue === null && /merge queue\|queued to merge/i.test('${r.out}\n${r....` | run()·git() 결과 err. issue-exec.mjs run() 이 stderr 를 redact 해서 돌려준다 |
| skills/issue-merge/scripts/issue-merge.mjs:1107 | 0 | `if (queued) return { status: 'recovery-required', update: { errorCode: 'MERGE_QUEUED', errorSummary: r.out ...` | run()·git() 결과 err. issue-exec.mjs run() 이 stderr 를 redact 해서 돌려준다 |
| skills/issue-merge/scripts/issue-merge.mjs:1109 | 0 | `if (!r.ok && ['open', 'closed'].includes(seen.kind)) return { status: 'failed', update: { errorCode: r.unce...` | run()·git() 결과 err. issue-exec.mjs run() 이 stderr 를 redact 해서 돌려준다 |
| skills/issue-merge/scripts/issue-merge.mjs:1110 | 0 | `return { status: 'recovery-required', update: { errorCode: 'MERGE_NOT_OBSERVED', errorSummary: r.err \|\| r.o...` | run()·git() 결과 err. issue-exec.mjs run() 이 stderr 를 redact 해서 돌려준다 |
| skills/issue-merge/scripts/issue-merge.mjs:1130 | 0 | `if (!r.ok && ['open', 'closed'].includes(seen.kind)) reportMergeFailure(prNumber, method, r.err \|\| r.out, h...` | run()·git() 결과 err. issue-exec.mjs run() 이 stderr 를 redact 해서 돌려준다 |
| skills/issue-merge/scripts/issue-merge.mjs:1133 | 0 | `prState: seen.pr?.state ?? null, mergeCommit: seen.pr?.mergeCommit?.oid ?? null, reason: redact(r.err \|\| r....` | 호출부에서 redact 를 거친다 |
| skills/issue-merge/scripts/issue-merge.mjs:1239 | 0 | `if (!r.ok) return { status: 'recovery-required', update: { errorCode: 'CLOSE_FAILED', errorSummary: r.err }...` | run()·git() 결과 err. issue-exec.mjs run() 이 stderr 를 redact 해서 돌려준다 |
| skills/issue-merge/scripts/issue-merge.mjs:1584 | 0 | `reason: removed ? null : removal.detail ?? removal.errorCode,` | worktree-provider 결과. git stderr 는 run() 과 worktree-provider 가 가린다 |
| skills/issue-merge/scripts/issue-merge.mjs:1726 | 0 | `console.error(error.code === 'USAGE' ? '✗ ${redact(error.detail)}\n\n${USAGE}' : '✗ ${redact(error.message)...` | 호출부에서 redact 를 거친다 |
| skills/issue-start/scripts/issue-agent-launch.mjs:96 | 0 | `if (r.error) console.error('AGENT_LAUNCH=error code=SPAWN_FAILED ${redact(r.error.message)}');` | 호출부에서 redact 를 거친다 |
| skills/issue-start/scripts/issue-observe.mjs:96 | 0 | `error: r.code === 0 ? 'herdr agent list 출력이 JSON 이 아니다' : redact(r.err \|\| r.out \|\| 'herdr 를 실행하지 못했다'),` | 호출부에서 redact 를 거친다 |
| skills/issue-start/scripts/issue-observe.mjs:334 | 0 | `findings.push(finding('error', error.code, redact('${error.file} — ${error.detail}'), {` | 호출부에서 redact 를 거친다 |
| skills/issue-start/scripts/issue-observe.mjs:385 | 0 | `findings.push(finding('error', error.code, 'Journal 폴더를 쓰거나 읽을 수 없다: ${redact(error.detail)}', {` | 호출부에서 redact 를 거친다 |
| skills/issue-start/scripts/issue-observe.mjs:878 | 0 | `for (const c of result.checks) say('[${c.status}] ${c.name}: ${c.detail}');` | doctor check 사유. git 출력은 356행에서 redact, 나머지는 스크립트 문장 |
| skills/issue-start/scripts/issue-start.mjs:191 | 0 | `console.error('✗ ' + tracker.provider + ' 인증 실패: ' + auth.detail);` | auth()·issueLookup() detail. 출처가 run() err(가림) 또는 redact(r.err || r.out) |
| skills/issue-start/scripts/issue-start.mjs:668 | 0 | `fail(result.detail);` | worktree-provider 결과(가림). 668 은 fail() 이, 720 은 Journal 기록이 다시 redact 한다 |
| skills/issue-start/scripts/issue-start.mjs:720 | 0 | `const failure = { errorCode: result.errorCode, errorSummary: result.detail };` | worktree-provider 결과(가림). 668 은 fail() 이, 720 은 Journal 기록이 다시 redact 한다 |
| skills/issue-start/scripts/issue-start.mjs:961 | 0 | `console.error('✗ before 증거를 아직 수집할 수 없다: ${redact(gate.detail)}');` | 호출부에서 redact 를 거친다 |
| skills/issue-start/scripts/issue-start.mjs:1027 | 0 | `? '환경 준비 상태를 확인할 수 없다(SETUP_UNKNOWN: ${redact(gate.detail)}) — environment.json 을 확인한다.'` | 호출부에서 redact 를 거친다 |
| skills/issue-start/scripts/issue-start.mjs:1369 | 0 | `console.error('✗ ${tracker.provider} 인증 실패: ${auth.detail}');` | auth()·issueLookup() detail. 출처가 run() err(가림) 또는 redact(r.err || r.out) |
| tools/shared/capture.mjs:105 | 2 | `console.error('✗ before 증거를 아직 찍을 수 없다(${gate.code}): ${redact(gate.detail)}');` | 호출부에서 redact 를 거친다 |
| tools/shared/commit-check.mjs:286 | 2 | `if (r.code !== 0) throw new Error('git ${args.join(' ')} 실패: ${r.err \|\| 'exit ${r.code}'}');` | run()·git() 결과 err. issue-exec.mjs run() 이 stderr 를 redact 해서 돌려준다 |
| tools/shared/commit-check.mjs:469 | 2 | `...(ran.detail ? { detail: ran.detail } : {}),` | scanner 사유. 스크립트 문장 또는 builtin 오류 message |
| tools/shared/issue-common.mjs:128 | 4 | `if (r.code !== 0) fail('${cmd} ${args.join(' ')} 실패: ${r.err \|\| r.out}');` | run()·git() 결과 err. issue-exec.mjs run() 이 stderr 를 redact 해서 돌려준다 |
| tools/shared/issue-exec.mjs:37 | 5 | `if (r.error?.code === 'ETIMEDOUT') {` | 실행기 안의 시간 초과 판정. 출력 아님 |
| tools/shared/issue-exec.mjs:48 | 5 | `return { code: r.status ?? 1, out: (r.stdout \|\| '').trim(), err: redact((r.stderr \|\| '').trim()), missing: ...` | 호출부에서 redact 를 거친다 |
| tools/shared/issue-history.mjs:163 | 5 | `if (r.code !== 0) throw new Error('원격 ${remote} 의 ${ref} 를 조회하지 못했다: ${redact(r.err \|\| r.out)}');` | 호출부에서 redact 를 거친다 |
| tools/shared/issue-history.mjs:215 | 5 | `err: redact(results.map((r) => r.err).filter(Boolean).join('\n')),` | 호출부에서 redact 를 거친다 |
| tools/shared/issue-history.mjs:265 | 5 | `if (r.code === 0 && (r.out \|\| r.err)) process.stderr.write('${redact([r.out, r.err].filter(Boolean).join('\...` | 호출부에서 redact 를 거친다 |
| tools/shared/issue-history.mjs:266 | 5 | `return r.code === 0 ? r : { ...r, err: 'pre-push 훅이 push 를 막았다: ${redact(r.err \|\| r.out)}' };` | 호출부에서 redact 를 거친다 |
| tools/shared/issue-journal.mjs:67 | 2 | `this.detail = detail;` | 외부 CLI 문장이 아니다(스크립트가 만든 사유·경로·코드) |
| tools/shared/issue-lock.mjs:100 | 7 | `const why = r.error?.code ?? (r.signal ? 'signal ${r.signal}' : 'exit ${r.status}');` | gitFailure() 의 exit 사유. stderr 첫 줄은 같은 함수에서 redact |
| tools/shared/issue-settings.mjs:32 | 7 | `this.detail = detail;` | 외부 CLI 문장이 아니다(스크립트가 만든 사유·경로·코드) |
| tools/shared/issue-settings.mjs:257 | 7 | `const added = after.errors.filter((e) => !seen.has(id(e)));` | 외부 CLI 문장이 아니다(스크립트가 만든 사유·경로·코드) |
| tools/shared/issue-tracker.mjs:85 | 4 | `if (r.timedOut \|\| /Timeout trying to log in/i.test(r.err)) return 'TIMEOUT';` | run()·git() 결과 err. issue-exec.mjs run() 이 stderr 를 redact 해서 돌려준다 |
| tools/shared/issue-tracker.mjs:107 | 4 | `return { ok: r.code === 0, error: ghAuthError(r), detail: r.code === 0 ? redact(r.err \|\| r.out) : r.err \|\| ...` | 호출부에서 redact 를 거친다 |
| tools/shared/issue-tracker.mjs:145 | 4 | `if (r.code !== 0) return /no checks reported/.test(r.err) ? { summary: 'none', runs: [] } : { summary: null...` | run()·git() 결과 err. issue-exec.mjs run() 이 stderr 를 redact 해서 돌려준다 |
| tools/shared/issue-tracker.mjs:166 | 4 | `return { ok: r.code === 0, uncertain: Boolean(r.uncertain), out: r.out, err: r.err };` | run()·git() 결과 err. issue-exec.mjs run() 이 stderr 를 redact 해서 돌려준다 |
| tools/shared/issue-tracker.mjs:176 | 4 | `if (r.code !== 0) return { ok: false, err: redact(r.err \|\| r.out) };` | 호출부에서 redact 를 거친다 |
| tools/shared/issue-tracker.mjs:247 | 4 | `if (r.code !== 0) return { ok: false, reason: redact(r.err \|\| r.out \|\| 'gh attach 실패').split('\n')[0] };` | 호출부에서 redact 를 거친다 |
| tools/shared/issue-tracker.mjs:278 | 4 | `detail: r.code === 0 ? '로그인 상태' : redact(r.err \|\| r.out \|\| 'gh 인증 실패'),` | 호출부에서 redact 를 거친다 |
| tools/shared/issue-tracker.mjs:302 | 4 | `return { created: r.code === 0, noop: false, err: r.err };` | run()·git() 결과 err. issue-exec.mjs run() 이 stderr 를 redact 해서 돌려준다 |
| tools/shared/issue-tracker.mjs:310 | 4 | `if (r.code !== 0) return { ok: false, uncertain: Boolean(r.uncertain), err: redact(r.err \|\| r.out) };` | 호출부에서 redact 를 거친다 |
| tools/shared/issue-tracker.mjs:329 | 4 | `return /Could not resolve to an issue/i.test(r.err) ? { missing: true, detail: r.err } : { error: r.err \|\| ...` | run()·git() 결과 err. issue-exec.mjs run() 이 stderr 를 redact 해서 돌려준다 |
| tools/shared/issue-tracker.mjs:356 | 4 | `return { ok: r.code === 0, err: r.err };` | run()·git() 결과 err. issue-exec.mjs run() 이 stderr 를 redact 해서 돌려준다 |
| tools/shared/issue-tracker.mjs:363 | 4 | `return { ok: r.code === 0, err: r.err };` | run()·git() 결과 err. issue-exec.mjs run() 이 stderr 를 redact 해서 돌려준다 |
| tools/shared/issue-tracker.mjs:371 | 4 | `return { ok: r.code === 0, err: r.err };` | run()·git() 결과 err. issue-exec.mjs run() 이 stderr 를 redact 해서 돌려준다 |
| tools/shared/issue-tracker.mjs:376 | 4 | `return { ok: r.code === 0, err: r.err };` | run()·git() 결과 err. issue-exec.mjs run() 이 stderr 를 redact 해서 돌려준다 |
| tools/shared/issue-tracker.mjs:381 | 4 | `return { ok: r.code === 0, err: r.err };` | run()·git() 결과 err. issue-exec.mjs run() 이 stderr 를 redact 해서 돌려준다 |
| tools/shared/issue-tracker.mjs:597 | 4 | `detail: r.status === 0 ? 'Jira 응답 없음: ${r.err}' : 'Jira 조회 실패 (HTTP ${r.status})',` | curlJson() 결과. curlJson 이 curl stderr 를 redact 한다. raw 는 Jira HTTP 응답 본문 |
| tools/shared/issue-tracker.mjs:641 | 4 | `return { ok: false, uncertain: true, err: 'TIMEOUT_UNCERTAIN: Jira 이슈 생성 요청이 응답 없이 끝났다. 서버에서 이미 만들어졌을 수 있다:...` | curlJson() 결과. curlJson 이 curl stderr 를 redact 한다. raw 는 Jira HTTP 응답 본문 |
| tools/shared/issue-tracker.mjs:643 | 4 | `if (!r.ok) return { ok: false, err: 'Jira 이슈 생성 실패 (HTTP ${r.status}): ${r.raw ?? r.err ?? ''}' };` | curlJson() 결과. curlJson 이 curl stderr 를 redact 한다. raw 는 Jira HTTP 응답 본문 |
| tools/shared/issue-tracker.mjs:661 | 4 | `if (r.status !== 404) return { error: 'Jira 이슈 조회 실패 (HTTP ${r.status}): ${r.err ?? r.raw ?? ''}' };` | curlJson() 결과. curlJson 이 curl stderr 를 redact 한다. raw 는 Jira HTTP 응답 본문 |
| tools/shared/issue-tracker.mjs:756 | 4 | `console.error('✗ ${tracker.provider} 인증 실패: ${r.detail}');` | auth()·issueLookup() detail. 출처가 run() err(가림) 또는 redact(r.err || r.out) |
| tools/shared/issue-tracker.mjs:768 | 4 | `if (lookup.missing) return '${key} 이슈를 찾지 못했다${lookup.detail ? ': ${lookup.detail}' : ''}';` | auth()·issueLookup() detail. 출처가 run() err(가림) 또는 redact(r.err || r.out) |
| tools/shared/worktree-provider.mjs:280 | 2 | `return r.code === 0 ? null : { errorCode: 'ADD_FAILED', detail: 'git ${args.join(' ')} 실패: ${redact(r.err \|...` | 호출부에서 redact 를 거친다 |
| tools/shared/worktree-provider.mjs:734 | 2 | `if (r.error?.code === 'ETIMEDOUT') return { errorCode: 'PROVIDER_TIMEOUT', detail: '${label} 이 ${timeout}ms...` | worktree-provider 결과 코드·사유. stderr 는 같은 함수의 PROVIDER_COMMAND_FAILED 줄에서 redact |
| tools/shared/worktree-provider.mjs:735 | 2 | `if (r.error) return { errorCode: 'PROVIDER_EXEC_FAILED', detail: '${label} 실행 실패: ${r.error.message}' };` | worktree-provider 결과 코드·사유. stderr 는 같은 함수의 PROVIDER_COMMAND_FAILED 줄에서 redact |
| tools/shared/worktree-provider.mjs:755 | 2 | `if (r.errorCode) return r;` | worktree-provider 결과 코드·사유. stderr 는 같은 함수의 PROVIDER_COMMAND_FAILED 줄에서 redact |
| tools/shared/worktree-provider.mjs:767 | 2 | `if (r.errorCode) return r;` | worktree-provider 결과 코드·사유. stderr 는 같은 함수의 PROVIDER_COMMAND_FAILED 줄에서 redact |
| tools/shared/worktree-provider.mjs:781 | 2 | `if (r.errorCode) return null;` | worktree-provider 결과 코드·사유. stderr 는 같은 함수의 PROVIDER_COMMAND_FAILED 줄에서 redact |
| tools/shared/worktree-provider.mjs:842 | 2 | `let reason = found.detail ?? (missing.length` | worktree-provider 결과 코드·사유. stderr 는 같은 함수의 PROVIDER_COMMAND_FAILED 줄에서 redact |

GREP_LINES=214 UNIQUE=74 UNCLASSIFIED=0
