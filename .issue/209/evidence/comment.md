## 작업 요약

커밋과 PR 직전에 변경을 이슈 범위와 대조하고 secret 을 찾는 `commit-check` 를 넣었습니다. 보고 전용이라 결과와 관계없이 exit 0 이고, `requiresApproval: true` 면 issue-start 8단계와 issue-end 10단계가 커밋·PR 전에 AskUserQuestion 으로 승인을 받습니다. 범위 밖 변경을 지우거나 되돌리지 않고, 검출한 값은 출력에 담지 않습니다.

## 변경 전후

화면이 없는 CLI 변경이라 캡처 대신 텍스트 증거를 남겼습니다.

| 전 | 후 |
| --- | --- |
| 커밋 전 검사는 `guard` 뿐이고 `commit-check` 는 알 수 없는 모드 ([before/state.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/209/evidence/before/state.txt)) | 완료 기준별 시나리오 출력 ([after/commit-check-cases.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/209/evidence/after/commit-check-cases.txt)), 이 브랜치 자체 검사 ([after/self-check-range.json](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/209/evidence/after/self-check-range.json)) |

## 완료 기준 대조

| 완료 기준 | 결과 | 근거 |
| --- | --- | --- |
| 이슈 영향 범위 밖 파일이 out-of-scope 로 보고(T16) | 충족 | 시나리오 A. `lib/unrelated.js` 가 out-of-scope·승인 필요. 테스트 "이슈 영향 범위 밖 파일은…" |
| staged 토큰이 suspected-secret, 값 미출력(T17) | 충족 | 시나리오 B. 작업 트리에서 지운 뒤에도 staged 내용에서 검출, 출력에 값·일부 0줄. "++ " 줄 테스트로 헤더 오인 유출도 막음 |
| scanner 를 쓸 수 없으면 scanner-unavailable | 충족 | 시나리오 C. `.gitleaks.toml` 선언 + gitleaks 없음 → `scanner-unavailable`, `ran: false`, 승인 필요 |
| `.issue/<번호>/evidence/` 는 evidence | 충족 | 시나리오 A. 이 이슈 증거는 evidence, 다른 이슈(8) 증거는 out-of-scope |
| 검사가 작업 트리를 바꾸지 않음 | 충족 | 시나리오 D. issue-start·issue-end 검사 3회 전후 `git status --ignored`, index 해시, HEAD 가 같음 |

## 변경 파일

- `skills/issue-start/scripts/commit-check.mjs` 신규. 분류 규칙 표, 범위 근거 수집, secret 검사, CLI 진입점. `skills/issue-end/scripts/commit-check.mjs` 는 같은 사본입니다.
- `skills/issue-start/scripts/issue-start.mjs` 에 `commit-check [<n>]`(staged) 추가. `affectedPaths` 는 새 모듈로 옮기고 다시 내보냅니다.
- `skills/issue-end/scripts/issue-end.mjs` 에 `commit-check --issue <n> --base <b>`(`origin/<base>...HEAD`) 추가. 기준 브랜치는 읽기만 합니다.
- `skills/issue-start/SKILL.md`, `references/implementation.md`, `skills/issue-end/SKILL.md`, `references/report-and-pr.md` 에 연결 단계와 승인 질문을 적었습니다.
- `skills/issue-start/scripts/commit-check.test.mjs` 테스트 14건. contracts 의 capability bundle 3개는 재생성했습니다.

분류 근거는 이슈 본문의 영향 범위(in-scope), 본문·plan 이 언급한 경로(related), `.issue/<n>/approved-scope.json`(사용자 승인)뿐입니다. 영향 범위가 없는 이슈면 unknown 으로 둡니다. secret scanner 는 저장소가 `.gitleaks.toml` 로 선언했을 때만 gitleaks 를 쓰고, 선언이 없으면 내장 패턴 8종으로 추가된 줄을 검사하며 그 범위를 `scanner.scope` 에 적습니다.

## 검증

- `node --test skills/issue-start/scripts/commit-check.test.mjs` 14건 통과. 규칙 4곳을 일부러 망가뜨리면 각각 1건씩 실패하는 것을 확인했습니다 ([after/tests.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/209/evidence/after/tests.txt)).
- 추적 중인 `*.test.mjs` 24개 파일 단위 실행에서 23개 exit 0. `tools/issue-ontology/ontology.test.mjs` 3건 실패는 #194 기준선과 같은 `ajv` 미설치 원인입니다.
- `build-phase-capability-bundle --check` 45/45, `check-shared.sh` 4 copies match, 두 `commit-check.mjs` 사본 동일.
- 실제 8단계 흐름을 이 브랜치에 적용했습니다. 첫 검사에서 재생성한 bundle 3개가 configuration(승인 필요)으로 잡혔고([after/self-check-1-before-plan-update.json](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/209/evidence/after/self-check-1-before-plan-update.json)), 계획 6번에 경로를 적은 뒤 related 로 바뀌어 통과했습니다([after/self-check.json](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/209/evidence/after/self-check.json)).
- 코드 리뷰([review.json](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/209/evidence/review.json)) 1차 high 3건(gitleaks 오류가 통과로 보고, "++ " 추가 줄의 헤더 오인으로 값이 path 로 노출, 같은 결함의 issue-end 사본)과 medium 1건(diff 접두사 설정)을 `ba9bb4e` 에서 고치고 회귀 테스트 3건을 더했습니다. 2차 리뷰는 BLOCKING 0입니다.

## 남은 이슈

2차 리뷰의 medium 2건·low 4건은 완료 기준과 무관해 [#277](https://github.com/Mineru98/samsara/issues/277) 로 옮겼습니다. 루트 파일(`README.md` 등) 영향 범위 인식, 따옴표로 감싼 경로, rename 원래 경로 분류, gitleaks 실패 경로 테스트, 범위 밖 문서·테스트 무승인 통과와 plan 언급 경로 정책 재검토입니다. gitleaks 는 이 기계에 없어 stub 으로만 확인했습니다.
