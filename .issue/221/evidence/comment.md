## 작업 요약

이슈 본문 `## 선행 이슈` 를 정본으로 두고 의존 그래프를 매번 계산합니다(ADR-012). 그래프는 별도 파일이나 DB 에 저장하지 않습니다.
`issue-create` 는 등록 전에 순환과 없는 번호를 막습니다. `issue-merge deps` 는 순환·missing·조회 실패·막힘·전이 의존·위상 정렬을 JSON 으로 냅니다.
merge 순서를 제안할 때 issue-merge 계획과 herdr-orch merge 사다리가 이 `order` 를 씁니다. 최종 순서는 기존대로 계획과 일괄 승인이 정합니다.

## 변경 전후

| 전 | 후 |
| --- | --- |
| ![deps 명령 - 전](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/221/evidence/before/deps-cli.webp) | ![deps 명령과 issue-create 등록 전 검사 - 후](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/221/evidence/after/deps-cli.webp) |
| ![테스트 기준선 - 전](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/221/evidence/before/tests.webp) | ![신규·전체 테스트 - 후](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/221/evidence/after/tests.webp) |

빨간 박스가 변경 구간입니다. main 에는 `deps` 명령이 없었습니다. 지금은 실제 트래커에서 `missing=[99999]` 로 exit 2 를 냅니다. `issue-create --dry-run` 은 순환(새 이슈, #194, #221)과 없는 번호(#99999)를 등록 전에 막습니다.

### 12 Backlog 검사 도구와 대조 (Phase 3 기준)

![backlog-dag-check 대조 - 후](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/221/evidence/after/dag-parity.webp)

- 실데이터(38개 이슈)에서 cycles·missing·unknown 이 없고 `12-backlog.md` 결과(`cycle: none`, `unknown predecessors: none`)와 같습니다.
- 간선은 표 94개, 실제 본문 95개입니다. 차이는 문서 작성 뒤 #210 에 추가된 #262 하나입니다. 두 순서 모두 양쪽 간선을 만족합니다.
- 순환 입력(#194 가 #221 을 선행으로 적은 표)에서 두 도구 모두 실패합니다. 검사 도구는 정렬되지 못한 노드 전체를 나열하고, `deps` 는 순환 구성원 `[194, 221]` 만 짚습니다.
- 재현: `node .issue/221/evidence/after/dag-parity.mjs <worktree> docs/architecture/0.4.0/12-backlog.md .issue/194/evidence/after/backlog-dag-check.mjs`. 원본 출력은 [dag-parity.txt](https://github.com/Mineru98/samsara/blob/main/.issue/221/evidence/after/dag-parity.txt)에 있습니다.

## 완료 기준

- [x] 서로를 선행으로 적은 이슈 묶음에서 순환이 감지되어 보고된다(T29). 테스트 `서로를 선행으로 적은 이슈 묶음은 순환으로 보고되고 순서를 내지 않는다(T29)`, `deps` CLI exit 2
- [x] 존재하지 않는 번호를 선행으로 적은 경우 missing 으로 보고된다. gh 의 "Could not resolve to an issue" 와 Jira 404 를 missing 으로 가르는 `issueLookup` 을 추가했습니다. 실제 트래커에서 #99999 로 확인했습니다
- [x] 조회에 실패한 이슈를 완료로 처리하지 않는다. unknown 노드는 후행을 막고 ready 에 들지 않습니다. `issue-create` 는 `DEPENDENCY_CHECK=incomplete` 로 경고합니다
- [x] 위상 정렬 결과가 선행 관계를 만족한다. 모든 간선을 단언하는 테스트와 실데이터 38개 이슈로 확인했습니다
- [x] 기존 `issue-start` 선행 차단 동작과 테스트가 그대로다. `readyFact` 는 손대지 않았고 issue-start 테스트 16건이 그대로 통과합니다

## 설계 결정

- 끝난 이슈(CLOSED 또는 `status:close`)는 선행이 없는 노드로 둡니다. 닫힌 이슈의 지난 기록에 남은 순환이나 빠진 번호가 지금의 순서와 merge tab 을 막지 않습니다. 리뷰 1·2차 지적을 반영했습니다.
- `issue-create` 는 새 이슈가 낀 순환과 본문에 적은 없는 번호만 막습니다. 기존 이슈끼리의 문제는 경고만 합니다.
- `predecessorNumbers` 와 새 `successorNumbers` 는 같은 줄 규칙을 공유합니다. `unblockedSuccessors` 는 그대로 둡니다.

## 변경 파일

- `skills/*/scripts/issue-common.mjs`(4 사본 동일): `successorNumbers`, `dependencyGraph`, `analyzeDependencies`, `transitivePredecessors`
- `skills/*/scripts/issue-tracker.mjs`(4 사본 동일): `issueLookup`. 없는 이슈와 조회 실패를 구분합니다
- `skills/issue-merge/scripts/issue-merge.mjs`: `deps <n> [<n>...]` 명령
- `skills/issue-create/scripts/issue-create.mjs`: 등록 전 `dependencyCheck`
- `skills/issue-merge/references/merge-plan.md`, `skills/herdr-orch/SKILL.md`, `skills/herdr-orch/references/codex.md`, `skills/issue-create/references/create-and-handoff.md`: 사용법
- `skills/*/contracts/issue-phase-capability-bundle-v1.json`: 공유 파일 해시를 재생성했습니다
- 테스트: `skills/issue-merge/scripts/issue-deps.test.mjs`(신규 9건), `skills/issue-create/scripts/issue-create.test.mjs`(2건 추가)

## 검증

- `node --test skills/*/scripts/*.test.mjs scripts/*.test.mjs`: 261/261 통과. before 기준선은 관련 묶음 32건 통과였고 지금은 43건입니다
- `sh scripts/check-shared.sh`: 4 사본 일치. `node scripts/build-phase-capability-bundle.mjs --check`: 43/43 일치
- 코드 리뷰(issue-review, 별도 서브에이전트) 3회. 최종 `a7280d6` 기준 critical 0 / high 0 / medium 0 / low 2. 앞선 리뷰의 medium 3건은 모두 고쳤습니다. low 중에서는 `deps` 인자 검증, `deps` CLI 테스트, 닫힌 이슈 너머의 전이 의존 세 가지를 고쳤습니다
- 이미지는 터미널 출력을 HTML 로 옮겨 캡처했습니다. 원본 텍스트는 같은 폴더의 `.txt` 에 있습니다

## 남은 이슈

- low: PR 번호를 선행으로 적으면 `state: MERGED` 라서 끝난 것으로 보지 않고 영원히 막힙니다(기존 `isIssueDone` 정책) → [#281](https://github.com/Mineru98/samsara/issues/281)
- low: Jira 는 권한 없는 이슈에도 404 를 돌려줄 수 있어 missing 으로 잘못 분류될 수 있습니다. 문서 기준 추정이고 재현하지 않았습니다 → [#282](https://github.com/Mineru98/samsara/issues/282)
- `issue-tracker.mjs` 헤더가 존재하지 않는 정본 `tools/issue-tracker.mjs` 와 `scripts/sync-shared.sh` 를 가리킵니다. 트래커 사본은 `check-shared.sh` 검사 대상도 아닙니다. 공통 모듈 단일 원본화를 다루는 [#196](https://github.com/Mineru98/samsara/issues/196) 범위라 새 이슈를 만들지 않았습니다
- watchdog.sh 의 별도 선행 파서 통일(ADR-012 호환 영향)은 [#257](https://github.com/Mineru98/samsara/issues/257) 완료 기준이 다룹니다
