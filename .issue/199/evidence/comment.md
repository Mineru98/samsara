## 작업 요약

`issue-start worktree` 를 쓰는 사람에게 보이는 동작은 바뀌지 않습니다. 같은 입력에 같은 출력과 같은 exit code 를 냅니다.
안쪽 구조만 나눴습니다. `cmdWorktree()` 는 정책 계획 `planWorktree()` 와 출력·exit 만 맡고, 생성 모드 판정과 git 실행은 `NativeGitProvider` 로 옮겼습니다.
이 경계 덕분에 Worktrunk Provider(#210)를 같은 계약 뒤에 붙일 수 있습니다.

## 변경 전후

화면 변경이 없는 리팩터라 캡처 대신 테스트와 빌드 검사 로그를 남깁니다.

| 항목 | 전 (bf044ea) | 후 (d2ad9fb) |
| --- | ---: | ---: |
| issue-start·scripts 테스트 | 50 / 50 통과 | **71 / 71 통과** |
| 워크트리 characterization test | 없음 | **11 / 11** (리팩터 전 커밋 2774d81 에서도 11 / 11) |
| Provider 계약 테스트 | 없음 | **10 / 10** |
| `issue-start-base.test.mjs` | 8 / 8 | 8 / 8 |
| 공통 모듈 원본 / 사본 | 8 / 30 | **9 / 31** |
| capability bundle closure | 53 / 53 | **54 / 54** |

원본 로그: [before/tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/199/evidence/before/tests.txt) · [after/tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/199/evidence/after/tests.txt) · [after/build-checks.txt](https://github.com/Mineru98/samsara/blob/main/.issue/199/evidence/after/build-checks.txt) · [after/structure.txt](https://github.com/Mineru98/samsara/blob/main/.issue/199/evidence/after/structure.txt)

## 완료 기준 대조

- [x] 리팩터 전에 characterization test 로 계약을 고정했습니다. 커밋 2774d81 은 코드 변경 없이 테스트만 넣었습니다. sibling·children 배치(T10), `--path`(T09), 기존 워크트리·로컬 브랜치·원격 브랜치 재사용(T04, T11), `.issue/<번호>/` 복사와 evidence·pure-tree 제외·기존 파일 비덮어쓰기(T12), 세 키(`WORKTREE_PATH`·`WORKTREE_DISPLAY`·`BRANCH`), exit 2(배치 미정)·exit 1(경로 충돌)을 다룹니다. exit 5 는 기존 `issue-start-base.test.mjs` 가 고정합니다.
- [x] 리팩터 후 같은 테스트가 수정 없이 통과합니다. `git diff 2774d81 HEAD -- issue-start-worktree.test.mjs` 는 0줄입니다.
- [x] Worktrunk 가 없는 환경에서 기존 흐름이 동작합니다(T01). PATH 에 git 링크 하나만 둔 상태에서 생성이 성공합니다.
- [x] 같은 이슈를 다시 요청하면 새로 만들지 않고 재사용합니다(T04). 다른 `--path` 를 줘도 워크트리 수가 그대로입니다.
- [x] Provider 모듈 `tools/shared/worktree-provider.mjs` 를 공통 모듈 빌드(`SHARED_MODULES`)와 capability bundle closure 에 넣었습니다. 두 `--check` 가 모두 통과합니다.
- [x] 새 런타임 의존성이 없습니다. Provider 의 import 는 `node:fs`, `node:path`, `./issue-common.mjs` 뿐입니다.
- [x] Phase 1A 조건(13장)도 확인했습니다. `planWorktree()` 계획과 실제 생성 결과의 경로·브랜치·생성 모드가 같은지 비교하는 테스트가 통과합니다.

## 변경 파일

- `tools/shared/worktree-provider.mjs` 는 새 Provider 모듈입니다. 연산은 `detect`, `capabilities`, `planCreate`, `create`, `list`, `inspect`, `planRemove`, `remove`, `healthCheck` 입니다. 생성 모드는 `existing-worktree`·`local-branch`·`remote-branch`·`new-branch` 로 구분합니다. 생성 후에는 `git worktree list --porcelain -z` 로 경로·브랜치·HEAD 를 다시 확인하고, 확인되지 않으면 `POSTCONDITION_FAILED` 로 실패 처리합니다.
- `skills/issue-start/scripts/issue-start.mjs` 에서는 `planWorktree()` 를 export 했습니다. `cmdWorktree()` 는 Provider 의 구조화 결과를 받아 기존 문구와 exit code 로 바꿉니다. 영향 경로 검사(exit 5)는 `beforeCreate` 콜백으로 넘겨 fetch 뒤·mkdir 앞이라는 기존 순서를 지킵니다.
- `scripts/build-shared-modules.mjs` 에 Provider 를 등록했습니다. 사본은 `skills/issue-start/scripts/worktree-provider.mjs` 입니다. 등록에 맞춰 빌드 테스트 2건의 개수 기대값을 9/31 로 고쳤습니다.
- 생성물인 `skills/issue-{start,end,merge}/contracts/issue-phase-capability-bundle-v1.json` 을 다시 만들었습니다.
- 테스트 파일 `issue-start-worktree.test.mjs` 와 `worktree-provider.test.mjs` 를 추가했습니다.

## 검증

- `node --test skills/*/scripts/*.test.mjs scripts/*.test.mjs` 전체 282건이 통과했습니다.
- `node scripts/build-shared-modules.mjs --check` 와 `node scripts/build-phase-capability-bundle.mjs --check` 가 통과했습니다.
- 코드 리뷰는 별도 서브에이전트가 2회 했습니다. 최종 결과는 critical 0 / high 0 / medium 0 / low 3 입니다. 1회차 medium 지적(`remove` 가 gitignore 된 `.issue/` 자료를 지우는 문제)은 `ISSUE_DATA` 차단 사유로 고쳤습니다. 생성 확인에서 `git status` 를 돌리던 low 지적도 함께 고쳤습니다.

## 남은 이슈

- `planRemove` 는 `.issue/` 만 지킵니다. `.env` 나 빌드 산출물 같은 다른 gitignore 대상은 `git worktree remove` 가 지울 수 있습니다. 또 issue-start 가 만든 워크트리에는 항상 `.issue/<번호>/` 가 있어서, 증거 보존 옵션이 생기기 전까지는 `remove` 가 늘 `ISSUE_DATA` 로 막힙니다. 이 두 가지는 제거 경로를 다루는 #208(증거 보존 cleanup, 10.4 `preserveEvidence`)의 범위입니다. 지금 `remove` 를 부르는 곳은 없습니다.
- T01 테스트의 사전 확인 `command -v wt` 는 PATH 에 `sh` 가 없어 항상 통과합니다. 실제 검증은 유효합니다. PATH 에 git 링크 하나만 두고 생성이 성공하는지를 보기 때문입니다. 다만 "테스트 수정 없이 통과" 기준을 지키려고 이번에는 고치지 않았습니다.
- 동작 변경과 결함 수정은 이번 범위에서 뺐습니다. 기준선 07 A 의 부수 발견(`--path` 가 children 안전장치를 건너뜀, 재사용 시 `.issue` 미복사, 로컬 브랜치 재사용에도 fetch 필수)은 이슈 지시에 따라 그대로 두고 후속 이슈 #286 으로 등록했습니다.
