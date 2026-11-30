## 작업 요약

issue-merge 로 여러 브랜치를 합치기 전에, 충돌 보고만 보고 "확실한 충돌"과 "충돌일 수도 있는 것"을 구분할 수 있게 했습니다. 새 엔진은 만들지 않았습니다. 기존 `preflight` 출력에 `report` 를 더해 설계 18.3 의 네 단계(파일 겹침, Git 충돌, 의미적 위험, 검증)를 `confirmed`·`potential`·`unknown`·`none-detected` 로 분류합니다. 기존 merge 에이전트 4종(shikamaru, yamato, itachi, neji)은 같은 항목 모양으로 출력을 넓혔습니다. 새 에이전트는 추가하지 않았습니다.

확정은 Git 이 낸 충돌과 실제로 돌려 실패한 검사에만 붙습니다. 파일이 겹치기만 하면 `potential` 입니다. preflight 는 의미 분석을 하지 않으므로 merge 가 깨끗해도 의미 단계는 `unknown` 으로 남습니다. 에이전트가 추정한 위험은 `source: "inference"` 로 따로 표시하고 `potential` 을 넘지 않습니다.

## 변경 전후

화면이 없는 변경이라 캡처 대신 같은 임시 저장소 시나리오를 수정 전후 preflight 로 돌린 출력을 남겼습니다.

| 시나리오 | 전 | 후 |
| --- | --- | --- |
| T22 같은 줄을 서로 다르게 고친 두 브랜치 | `clean: false`, `conflicts: [text.js]`. 분류 없음 | `text.js` git-conflict **confirmed**, 보고 전체 confirmed |
| T23 같은 파일 다른 줄, merge 깨끗 | `clean: true`, `conflicts: []`. 겹침 정보 없음 | `shared.js` file-overlap **potential**. confirmed 항목 없음 |
| T24 단독으로는 깨끗하지만 앞 브랜치 위에 누적하면 충돌 | 단독·누적 결과가 따로 나오고 누적 여부 표시 없음 | 단독은 confirmed 없음(`cumulative: false`). 누적은 `text.js` **confirmed**, `cumulative: true`, 근거에 "누적 시뮬레이션" |
| 충돌·겹침 없음 | `clean: true` 만 | git-conflict·file-overlap none-detected, semantic·verification **unknown**. 보고 전체 unknown |

원본은 [before/preflight-scenarios.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/214/evidence/before/preflight-scenarios.txt), [after/preflight-scenarios.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/214/evidence/after/preflight-scenarios.txt), [after/summary.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/214/evidence/after/summary.txt) 입니다. 커밋 해시는 실행 시각에 따라 바뀌므로 두 파일에서 다릅니다.

## 변경 파일

- `skills/issue-merge/scripts/issue-merge.mjs`. `conflictReport` 가 merge-base, 양쪽 변경 파일, 겹침, 누적 여부를 계산해 `report` 를 만듭니다. merge-tree 경로와 시험 워크트리 폴백 경로 모두에 붙습니다. 기존 `clean`·`conflicts`·`commit` 과 phase 의 `preflightClean` 판정은 그대로입니다.
- `skills/issue-merge/scripts/issue-merge-preflight.test.mjs`. 임시 저장소로 T22·T23·T24, 미분석 unknown, 공통 조상 없음(폴백 경로) 5건을 검사합니다.
- `agents/{shikamaru-merge-analyst,yamato-merge-resolver,itachi-merge-critic,neji-verifier}.{md,toml}`. shikamaru 는 설계 18.5 필드의 `conflictReport` 를 냅니다. yamato·itachi 는 같은 항목 모양의 `semanticRisks` 를 냅니다. itachi 는 분류 오용을 blocking 으로 잡습니다. neji 는 "충돌 검증" 과제로 `requiredTests` 를 돌려 Level 4 를 채웁니다. toml 은 md 본문(주술 절 제외)과 같은 문구입니다.
- `scripts/agent-copies.test.mjs`. 네 에이전트의 Claude·Codex 사본이 같은 지시와 출력 구조를 쓰는지, 18.5 필드가 실리는지 검사합니다.
- `skills/issue-merge/references/{merge-plan,inventory,verify-and-close}.md`. 분류 규칙, 계획 표의 분류·출처 열, resolver·critic 결과 반영, 통합 테스트의 충돌 검증 단계를 적었습니다.
- `skills/issue-{start,end,merge}/contracts/issue-phase-capability-bundle-v1.json`. `issue-merge.mjs` 가 바뀌어 `node scripts/build-phase-capability-bundle.mjs` 로 해시를 다시 만들었습니다.

## 완료 기준 대조

| 완료 기준 | 결과 | 근거 |
| --- | --- | --- |
| 실제 텍스트 충돌이 있는 두 브랜치에서 confirmed (T22) | 충족 | preflight 테스트 T22, after 시나리오 T22 |
| 같은 파일, merge 깨끗하면 confirmed 가 아니라 potential·none-detected (T23) | 충족 | preflight 테스트 T23 (`shared.js` potential, confirmed 0건) |
| 누적 merge 시뮬레이션 결과가 보고에 반영 (T24) | 충족 | preflight 테스트 T24 (`cumulative: true`, `ontoSha` = 앞 회차 commit, 누적에서만 confirmed) |
| 의미 분석을 못 한 항목은 unknown | 충족 | 모든 preflight 테스트가 semantic unknown 을 검사. 비교 자체가 실패하면 Git 단계도 unknown |
| 에이전트 정의의 Claude·Codex 양쪽 사본이 같은 출력 구조 | 충족 | `scripts/agent-copies.test.mjs` 6건 |
| 기존 `issue-merge` 테스트 통과 | 충족 | issue-merge 기존 테스트 9개 파일 77건 통과 |

## 검증

- 추적 중인 테스트 파일 25개를 파일 단위 `node --test` 로 돌렸습니다. 24개가 exit 0 입니다. `tools/issue-ontology/ontology.test.mjs` 의 3건 실패는 `ajv` 미설치 때문이고 #194 기준선과 같습니다. `sh scripts/check-shared.sh` 와 `node scripts/build-phase-capability-bundle.mjs --check` 는 exit 0 입니다. 원본은 [after/tests.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/214/evidence/after/tests.txt) 입니다.
- 새 테스트가 동작을 잡는지 코드를 일부러 깨서 확인했습니다. 겹침을 confirmed 로 바꾸면 T23 이 실패하고, 의미 단계를 none-detected 로 바꾸면 4건이 모두 실패합니다. 공통 조상 없음 테스트는 리뷰 수정 전 코드에서 실패합니다.
- 코드 리뷰(`ocr delegate`, 구현 맥락 없는 별도 에이전트)는 두 번 돌렸습니다. 1차 지적(medium 1, low 3) 중 "비교하지 못한 preflight 를 none-detected 로 보고"와 폴백 경로 표기, 해당 테스트 부재를 `2a3f8b3` 에서 고쳤습니다. 2차 결과는 critical 0, high 0, medium 0, low 3 입니다.

## 남은 이슈

이슈 코멘트는 0건이었습니다. 기준선·Risk 근거는 #194 코멘트와 `docs/architecture/0.4.0` 의 07(`:213`), 12(`:29`), 13(`:81`), ADR-013 에서 가져왔습니다. #214 에 직접 매핑된 Risk 행은 없습니다.

아래는 2차 리뷰의 low 지적입니다. 완료 기준과 무관한 개선이라 이번에 고치지 않았습니다.

- 겹친 파일이 전부 확정 충돌이면(T22) `file-overlap` 항목이 따로 나오지 않습니다. 파일은 `overlappingFiles` 에 남고, 문서는 "확정되지 않은 겹침만 항목으로 낸다"고 읽힙니다.
- yamato 의 `semanticRisks` 분류 예시에 `none-detected` 가 있고 `conflictType` 에 `null` 이 없습니다. itachi 도 `null` 이 없습니다. 문구 정리 대상입니다.
- neji 의 충돌 검증은 실패한 검사를 곧바로 `confirmed` 로 봅니다. base 에서 이미 실패하던 테스트나 환경 문제를 merge 충돌로 셀 수 있습니다. base·단독 브랜치 비교를 요구하는 규칙을 더하는 것이 좋습니다.
- `cumulative` 는 `--onto` 가 `origin/<base>` 가 아니면 true 입니다. 앞 회차 commit 이 아닌 브랜치 이름을 넘겨도 누적으로 표시됩니다. 문서에 그렇게 정의했습니다.
