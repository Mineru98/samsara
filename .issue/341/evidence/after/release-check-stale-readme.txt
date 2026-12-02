# commit d7234e3c80a245f2d96bed90039796324c8b77c5 2026-12-02T16:15:55Z Linux aarch64 node v24.22.1 git 2.43.0 wt=missing pwsh=missing
hooks/check-cli.test.mjs tests=39 pass=39 fail=0 skipped=0 exit=0
scripts/agent-copies.test.mjs tests=9 pass=9 fail=0 skipped=0 exit=0
scripts/attribution.test.mjs tests=11 pass=11 fail=0 skipped=0 exit=0
scripts/benchmark-worktree.test.mjs tests=3 pass=3 fail=0 skipped=0 exit=0
scripts/build-phase-capability-bundle.test.mjs tests=9 pass=9 fail=0 skipped=0 exit=0
scripts/build-shared-modules.test.mjs tests=2 pass=2 fail=0 skipped=0 exit=0
scripts/check-shared.test.mjs tests=6 pass=6 fail=0 skipped=0 exit=0
scripts/cli-usage.test.mjs tests=23 pass=23 fail=0 skipped=0 exit=0
scripts/evidence-push-guard.test.mjs tests=18 pass=18 fail=0 skipped=0 exit=0
scripts/external-calls.test.mjs tests=10 pass=10 fail=0 skipped=0 exit=0
scripts/issue-number-inference.test.mjs tests=1 pass=1 fail=0 skipped=0 exit=0
scripts/parallel-worktree-recovery.test.mjs tests=20 pass=19 fail=0 skipped=1 exit=0
    skip: ok 6 - T05 [worktrunk(real)] 서로 다른 10개 이슈를 병렬로 만들고 정리한다 # SKIP not-run: Worktrunk(wt) 없음. SAMSARA_TEST_WT=<wt 경로> 로 실행한다
scripts/platform-table.test.mjs tests=8 pass=8 fail=0 skipped=0 exit=0
scripts/security-secrets.test.mjs tests=1 pass=1 fail=0 skipped=0 exit=0
scripts/verify-distribution.test.mjs tests=3 pass=3 fail=0 skipped=0 exit=0
skills/gh-setup/scripts/gh-env.test.mjs tests=45 pass=43 fail=0 skipped=2 exit=0
    skip: ok 25 - gh-env.ps1 폴백은 설정 폴더 권한 때문에 파일을 만들지 못하면 "이미 있음" 이 아니라 실패 사유를 알린다 # SKIP pwsh 없음
    skip: ok 30 - \#356 gh-env.ps1 폴백은 node 경로와 같은 platform 을 기록하고, 새로 만들거나 구 경로에서 옮긴 설정을 0700/0600 으로 둔다 # SKIP pwsh 없음 (SAMSARA_TEST_PWSH 로 경로를 줄 수 있다)
skills/herdr-orch/scripts/args.test.mjs tests=71 pass=71 fail=0 skipped=0 exit=0
skills/herdr-orch/scripts/handle.test.mjs tests=47 pass=47 fail=0 skipped=0 exit=0
skills/herdr-orch/scripts/herdr-lookup.test.mjs tests=10 pass=10 fail=0 skipped=0 exit=0
skills/herdr-orch/scripts/start-tab.test.mjs tests=8 pass=8 fail=0 skipped=0 exit=0
skills/herdr-orch/scripts/watch-tab.test.mjs tests=6 pass=6 fail=0 skipped=0 exit=0
skills/issue-create/scripts/attribution-cleanup.test.mjs tests=7 pass=7 fail=0 skipped=0 exit=0
skills/issue-create/scripts/issue-create.test.mjs tests=15 pass=15 fail=0 skipped=0 exit=0
skills/issue-create/scripts/issue-tracker-jira.test.mjs tests=4 pass=4 fail=0 skipped=0 exit=0
skills/issue-end/scripts/issue-end-args.test.mjs tests=2 pass=2 fail=0 skipped=0 exit=0
skills/issue-end/scripts/issue-end-phase.test.mjs tests=5 pass=5 fail=0 skipped=0 exit=0
skills/issue-merge/scripts/issue-deps.test.mjs tests=11 pass=11 fail=0 skipped=0 exit=0
skills/issue-merge/scripts/issue-merge-args.test.mjs tests=8 pass=8 fail=0 skipped=0 exit=0
skills/issue-merge/scripts/issue-merge-ci.test.mjs tests=7 pass=7 fail=0 skipped=0 exit=0
skills/issue-merge/scripts/issue-merge-cleanup.test.mjs tests=34 pass=34 fail=0 skipped=0 exit=0
skills/issue-merge/scripts/issue-merge-guard.test.mjs tests=72 pass=72 fail=0 skipped=0 exit=0
skills/issue-merge/scripts/issue-merge-head.test.mjs tests=8 pass=8 fail=0 skipped=0 exit=0
skills/issue-merge/scripts/issue-merge-integration.test.mjs tests=4 pass=4 fail=0 skipped=0 exit=0
skills/issue-merge/scripts/issue-merge-phase-auto.test.mjs tests=11 pass=11 fail=0 skipped=0 exit=0
skills/issue-merge/scripts/issue-merge-phase-ci.test.mjs tests=8 pass=8 fail=0 skipped=0 exit=0
skills/issue-merge/scripts/issue-merge-preflight.test.mjs tests=5 pass=5 fail=0 skipped=0 exit=0
skills/issue-merge/scripts/issue-merge-remote.test.mjs tests=16 pass=16 fail=0 skipped=0 exit=0
skills/issue-merge/scripts/issue-merge-resolver.test.mjs tests=22 pass=22 fail=0 skipped=0 exit=0
skills/issue-merge/scripts/issue-merge-resolve.test.mjs tests=17 pass=17 fail=0 skipped=0 exit=0
skills/issue-merge/scripts/issue-merge-scheduler.test.mjs tests=38 pass=38 fail=0 skipped=0 exit=0
skills/issue-merge/scripts/issue-unblocked.test.mjs tests=8 pass=8 fail=0 skipped=0 exit=0
skills/issue-review/scripts/issue-review.test.mjs tests=20 pass=20 fail=0 skipped=0 exit=0
skills/issue-start/scripts/commit-check.test.mjs tests=30 pass=30 fail=0 skipped=0 exit=0
skills/issue-start/scripts/issue-agent-launch.test.mjs tests=5 pass=5 fail=0 skipped=0 exit=0
skills/issue-start/scripts/issue-observe.test.mjs tests=33 pass=33 fail=0 skipped=0 exit=0
skills/issue-start/scripts/issue-start-base.test.mjs tests=16 pass=16 fail=0 skipped=0 exit=0
skills/issue-start/scripts/issue-start-dryrun.test.mjs tests=14 pass=14 fail=0 skipped=0 exit=0
skills/issue-start/scripts/issue-start-evidence-urls.test.mjs tests=2 pass=2 fail=0 skipped=0 exit=0
skills/issue-start/scripts/issue-start-recovery.test.mjs tests=31 pass=31 fail=0 skipped=0 exit=0
skills/issue-start/scripts/issue-start.test.mjs tests=9 pass=9 fail=0 skipped=0 exit=0
skills/issue-start/scripts/issue-start-worktree.test.mjs tests=57 pass=55 fail=0 skipped=2 exit=0
    skip: ok 46 - T02 [real] git.provider=worktrunk 면 같은 계획을 Worktrunk 로 만들고 같은 키를 출력한다 # SKIP not-run: Worktrunk(wt) 없음. SAMSARA_TEST_WT=<wt 경로> 로 실행한다
    skip: ok 57 - \#211 [real] git.provider=worktrunk 는 hooksEnabled 와 무관하게 Worktrunk 프로젝트 hook 을 돌리지 않는다(ADR-011) # SKIP not-run: Worktrunk(wt) 없음. SAMSARA_TEST_WT=<wt 경로> 로 실행한다
skills/issue-start/scripts/worktree-provider.test.mjs tests=48 pass=41 fail=0 skipped=7 exit=0
    skip: ok 36 - T02·T03·T47 [worktrunk(real)] 생성·재사용·조회·브랜치 보존 제거가 같은 계약을 만족한다 # SKIP not-run: Worktrunk(wt) 없음. SAMSARA_TEST_WT=<wt 경로> 로 실행한다
    skip: ok 37 - [worktrunk(real)] 생성·조회·제거가 저장소의 worktrunk.* 설정을 바꾸지 않는다(설계 14.5) # SKIP not-run: Worktrunk(wt) 없음. SAMSARA_TEST_WT=<wt 경로> 로 실행한다
    skip: ok 38 - [worktrunk(real)] discardIssueData 면 issue-start 의 .issue/ 사본이 있는 워크트리도 브랜치를 남기고 지운다 # SKIP not-run: Worktrunk(wt) 없음. SAMSARA_TEST_WT=<wt 경로> 로 실행한다
    skip: ok 39 - T65 [worktrunk(real)] 받아온 뒤 원격이 움직여도 다른 base 에서 성공으로 만들지 않는다 # SKIP not-run: Worktrunk(wt) 없음. SAMSARA_TEST_WT=<wt 경로> 로 실행한다
    skip: ok 40 - T64 신규 브랜치의 upstream 은 Provider 마다 다르다: native 는 기준 원격 브랜치, Worktrunk 는 없음 # SKIP not-run: Worktrunk(wt) 없음. SAMSARA_TEST_WT=<wt 경로> 로 실행한다
    skip: ok 47 - T15·T62 [real] 사용자·저장소 Worktrunk 설정과 hook 이 경로·hook·브랜치 정책을 바꾸지 못한다 # SKIP not-run: Worktrunk(wt) 없음. SAMSARA_TEST_WT=<wt 경로> 로 실행한다
    skip: ok 48 - T38·T46 [real] wt list 를 native 와 같은 항목으로 읽는다 # SKIP not-run: Worktrunk(wt) 없음. SAMSARA_TEST_WT=<wt 경로> 로 실행한다
skills/issue-version/scripts/issue-version.test.mjs tests=66 pass=66 fail=0 skipped=0 exit=0
skills/issue-watch/scripts/watchdog-integration.test.mjs tests=13 pass=13 fail=0 skipped=0 exit=0
skills/issue-watch/scripts/watchdog.test.mjs tests=14 pass=14 fail=0 skipped=0 exit=0
tools/issue-ontology/ontology.test.mjs tests=14 pass=14 fail=0 skipped=0 exit=0
tools/shared/issue-history.test.mjs tests=18 pass=18 fail=0 skipped=0 exit=0
tools/shared/issue-journal.test.mjs tests=21 pass=21 fail=0 skipped=0 exit=0
tools/shared/issue-lock.test.mjs tests=53 pass=53 fail=0 skipped=0 exit=0
tools/shared/issue-recovery.test.mjs tests=7 pass=7 fail=0 skipped=0 exit=0
tools/shared/issue-redact.test.mjs tests=5 pass=5 fail=0 skipped=0 exit=0
tools/shared/issue-settings.test.mjs tests=52 pass=52 fail=0 skipped=0 exit=0
tools/shared/issue-tracker-redact.test.mjs tests=3 pass=3 fail=0 skipped=0 exit=0
tools/shared/worktree-environment.test.mjs tests=32 pass=32 fail=0 skipped=0 exit=0
TOTAL tests=1215 pass=1203 fail=0 skipped=12
shared modules: 20 sources, 76 copies match
check-shared exit=0
closure: 104/104 match
capability bundle: 3 copies match
capability-bundle exit=0
✗ Linux aarch64 · 저장소 검사: 코드 트리가 다르다: README cf43236c7d8a, HEAD b9e602083eb6. 다시 측정한다
platform-table exit=1
대상: HEAD 사본 (/home/mineru/Documents/Github/samsara-issue-341)
환경: linux · node v24.22.1

pass    manifest-version    매니페스트·버전 소스의 버전이 모두 같다
        7개 버전 소스 모두 0.4.0
pass    manifest-paths      매니페스트가 가리키는 skills·agents·hook 파일이 설치본에 있다
        매니페스트 4개, 스킬 10개, hook 명령 1개
pass    shared-drift        [T34] 공통 모듈 사본이 tools/shared 단일 원본과 같다
        사본 76개가 tools/shared 와 같다
pass    capability-bundle   [T35] phase capability bundle 폐쇄가 설치본 파일과 맞다
        capability bundle: 3 copies match
pass    standalone-imports  [T36] 스킬 단독 설치에서 import 가 스킬 폴더 안에서 끝난다
        모듈 88개, 선택 의존성: sharp (issue-end/scripts/capture.mjs), sharp (issue-start/scripts/capture.mjs)
pass    standalone-load     [T36] 스킬 단독 설치에서 모든 스크립트가 로드된다
        스크립트 103개 로드·구문 확인
pass    guard-plugin        [T36] 플러그인 캐시에서 ontology guard 가 실제로 판정한다 (R-01)
        무관한 cwd 에서 5개 사례 판정 (위반 3개 차단)
pass    guard-standalone    [T36] 스킬 단독 설치에서 guard 는 막히고 ISSUE_ONTOLOGY_ROOT 로 동작한다 (ADR-018)
        island 없으면 정상 사실도 막고(fail-closed), ISSUE_ONTOLOGY_ROOT 를 주면 사례대로 판정
pass    hook                [T63] SessionStart hook 이 설치본에서 돌고 버전·읽기 조회만 실행한다
        hook 1개, 격리 HOME 에 cli 7종 기록, 점검 대상 CLI 6종 호출 6회 모두 --version 또는 git rev-parse
pass    security-tests      [T15 T16 T17 T19 T20 T21 T27 T28 T31 T36 T37 T42 T43 T50 T51 T52 T53 T54 T58 T62 T63 T69 T70] 보안 테스트 묶음이 설치본에서 통과한다
        pass 302 / fail 0 / skipped 7 (9개 파일)
not-run marketplace-install [T40] Claude Code·Codex·Grok 마켓플레이스 실제 설치
        실제 plugin install 은 사용자의 설치 상태를 바꾸므로 돌리지 않는다. 커밋된 HEAD 트리(git archive) 사본으로 대신 검사했다
not-run other-platforms     [T40] macOS·Windows 에서 같은 검사
        linux 에서만 돌았다. 다른 플랫폼 CI 가 없다(R-17)
pass    cache-copy-policy   [T49] cache 복사 과정에서 .issue 와 secret 제외
        설치본 issue-start environment 로 승인 cache 복사(node_modules copied files=1 bytes=20). cache 안에 심은 .issue·secret 32개(금지 이름·패턴 29종)는 워크트리에 없고, 금지 경로 승인 6건은 금지 사유로 거부

pass 11 · fail 0 · not-run 2
verify-distribution exit=0
skip: macOS·Windows 실행(T40) 이 기계는 Linux 다. 해당 OS 에서 이 스크립트를 따로 돌린다
skip: pwsh 없음. PowerShell 경로 테스트는 위 skip 으로 집계됐다
RELEASE_CHECK=fail platform-table
exit=1
