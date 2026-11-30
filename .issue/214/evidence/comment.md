## 작업 요약

오케스트레이터 요청에 따라 [첫 리포트](https://github.com/Mineru98/samsara/issues/214#issuecomment-7285677123)의 남은 이슈 중 하나를 이번 이슈 안에서 고쳤습니다. 충돌 검증이 merge 전에 이미 실패하던 검사도 `confirmed` 로 셀 수 있던 문제입니다. 이제 merge 가 만든 실패만 `confirmed` 입니다. 이미 실패하던 검사는 `unknown` 에 `pre-existing` 으로 따로 표시합니다. 판정 규칙은 `neji-verifier` 의 표 하나에만 두었습니다. shikamaru·yamato·references 는 이 표를 다시 풀어 쓰지 않고 참조합니다. Claude·Codex 사본은 같은 구조이고, 테스트로 확인했습니다.

## 변경 전후

화면이 없는 변경이라 판정 규칙과 테스트 결과를 글로 남깁니다.

| 상황 | 전 | 후 |
| --- | --- | --- |
| merge 결과에서 실패, merge 전에도 실패 | `confirmed` (검사가 실패하면 확정) | `unknown`, `pre-existing — merge 전에서 이미 실패`. 충돌로 세지 않고 기존 실패로 따로 적음 |
| merge 결과에서 실패, merge 전 통과, 브랜치 단독 실패 | `confirmed` | `unknown`, `branch-regression`. 충돌은 아니지만 이 PR 이 깬 검사라 실패 처리로 감 |
| merge 결과에서 실패, merge 전·브랜치 단독 모두 통과 | `confirmed` | `confirmed` (merge 가 만든 실패) |
| 비교할 결과가 없음 | 구분 없음 | `unknown`, `비교 불가`. 사용자에게 물음 |
| 해소(yamato) 뒤 검사 실패 | `confirmed` 로 보고 | 호출자가 준 기준선(`origin/<base>`, `resolve` 전 브랜치)으로 같은 표에 대조 |

판정 표 원문은 [after/neji-verdict-table.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/214/evidence/after/neji-verdict-table.txt) 입니다. preflight 시나리오는 [after/preflight-scenarios.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/214/evidence/after/preflight-scenarios.txt) 와 [after/summary.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/214/evidence/after/summary.txt) 를 최종 코드로 다시 돌린 결과입니다. 분류는 첫 리포트와 같습니다.

## 변경 파일

- `agents/neji-verifier.{md,toml}`. 충돌 검증 판정 표를 둡니다. merge 결과, merge 전(이 PR 을 넣기 직전의 통합 트리), 브랜치 단독 세 곳을 대조합니다. merge 전에 실패하던 검사는 브랜치 단독 결과와 상관없이 `confirmed` 가 아닙니다. 브랜치는 예전 base 에서 갈라졌으므로 단독으로 통과해도 이미 깨진 base 를 물려받았을 수 있습니다.
- `agents/yamato-merge-resolver.{md,toml}`. 해소 뒤 실패한 검사를 호출자가 준 기준선과 같은 표로 대조합니다. 기준선이 없으면 `비교 불가` 입니다.
- `agents/shikamaru-merge-analyst.{md,toml}`. `confirmed`·`unknown` 의 `check` 정의를 neji 표 참조로 바꿨습니다.
- `skills/issue-merge/references/verify-and-close.md`. PR 하나를 merge 할 때마다 세 트리를 어떻게 정하고 어디서 돌리는지 적었습니다. merge 전과 브랜치 단독은 임시 detached 워크트리에서 돌립니다. base 를 합친 커밋이 있는 PR 은 브랜치 단독을 `못 돌림` 으로 넘깁니다. REASON 머리별 처리도 적었습니다. `pre-existing` 은 7절로, 나머지 unknown 은 4절로 갑니다.
- `skills/issue-merge/references/merge-plan.md`. 분류 정의를 neji 표 참조로 바꿨습니다. resolver 프롬프트에 검사 기준선을 넣고, `resolve` 전에 수집하도록 했습니다.
- `skills/issue-merge/scripts/issue-merge.mjs`. 리뷰 지적 반영입니다. `git diff` 가 실패하면 file-overlap 을 `none-detected` 대신 `unknown` 으로 냅니다. capability bundle 해시를 다시 만들었습니다.
- `scripts/agent-copies.test.mjs`. neji 표의 27가지 조합을 Claude·Codex 사본 양쪽에서 검사합니다. 조합마다 맞는 행이 정확히 하나인지, `confirmed` 가 "merge 결과 실패 · merge 전 통과 · 브랜치 단독 통과" 일 때만 나오는지 봅니다. merge 전 실패 · 브랜치 단독 통과(base 가 이미 깨진 경우)가 `pre-existing` 인지도 확인합니다.
- `skills/issue-merge/scripts/issue-merge-preflight.test.mjs`. T23 이 정확히 `potential`·`source: git` 을 요구하도록 좁혔습니다.

## 완료 기준 대조

| 완료 기준 | 결과 | 근거 |
| --- | --- | --- |
| 실제 텍스트 충돌이 있는 두 브랜치에서 confirmed (T22) | 충족 | preflight 테스트 T22 |
| 같은 파일, merge 깨끗하면 confirmed 가 아님 (T23) | 충족 | preflight 테스트 T23 (`potential`, `source: git`) |
| 누적 merge 시뮬레이션 결과가 보고에 반영 (T24) | 충족 | preflight 테스트 T24 |
| 의미 분석을 못 한 항목은 unknown | 충족 | preflight 테스트 전부, 비교 실패 테스트 |
| 에이전트 정의의 Claude·Codex 양쪽 사본이 같은 출력 구조 | 충족 | `scripts/agent-copies.test.mjs` 9건 |
| 기존 `issue-merge` 테스트 통과 | 충족 | issue-merge 기존 테스트 9개 파일 77건 통과 |
| (오케스트레이터 추가) 기존 실패를 confirmed 로 세지 않음 | 충족 | agent-copies 의 neji 표 테스트 2건(md·toml) |

## 검증

- 추적 중인 테스트 파일 25개를 파일 단위 `node --test` 로 돌렸습니다. 24개가 exit 0 입니다. `tools/issue-ontology/ontology.test.mjs` 의 3건 실패는 `ajv` 미설치 때문이고 기준선과 같습니다. `check-shared.sh`·bundle `--check` 는 exit 0 입니다. 원본은 [after/tests.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/214/evidence/after/tests.txt) 입니다.
- 테스트가 규칙 회귀를 잡는지 일부러 표를 깨서 확인했습니다. `pre-existing` 행을 `confirmed` 로 바꾸면 실패합니다. 수정 전 규칙(merge 전 실패 · 브랜치 단독 통과를 `confirmed`)을 되살리면 실패합니다. Codex 사본만 바꿔도 사본 일치 테스트와 표 테스트가 함께 실패합니다.
- 코드 리뷰는 구현 맥락 없는 별도 에이전트로 이번 갱신에서 다섯 번 더 돌렸습니다. 반영한 지적은 이렇습니다.
  - "merge 전 실패 · 브랜치 단독 통과를 confirmed 로 셈"(high).
  - 에이전트 사이의 정의 불일치(medium).
  - 세 트리를 정하는 방법 누락(medium).
  - 해소 후 head 에 base 가 섞이는 문제(medium).
  - `git diff` 실패를 none-detected 로 보고(low).

  커밋은 `49479d3`, `7b38fb3`, `529be20`, `b02ce29`, `125064b`, `aa532cf` 입니다. 기록된 리뷰([review.json](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/214/evidence/review.json))는 `125064b` 를 검토한 결과입니다. 그 뒤 `aa532cf` 는 리뷰 대상에서 빠지는 `.md` 문서 2개만 바꿨으므로 그 결과를 `aa532cf` 에 기록했습니다. 그 리뷰의 medium 2건은 `aa532cf` 에서 고쳤습니다. 브랜치 단독 기준을 추측하지 않고 `비교 불가` 로 넘기게 했고, 기준선 수집 시점을 `resolve` 전으로 정했습니다.

## 남은 이슈

완료 기준과 무관하여 이번에 고치지 않은 것입니다.

- `issue-merge.mjs` 의 "merge-base 는 찾았지만 `git diff` 가 실패" 분기에는 테스트가 없습니다(리뷰 low). 이 상황을 만들려면 git 래퍼를 PATH 에 끼워야 합니다.
- yamato·itachi `semanticRisks` 의 `conflictType` 에 `null` 이 없습니다. 오케스트레이터 지시대로 그대로 두었습니다.
- 겹친 파일이 전부 확정 충돌이면 `file-overlap` 항목이 따로 나오지 않습니다. 파일은 `overlappingFiles` 에 남습니다. 오케스트레이터 지시대로 그대로 두었습니다.
- base 를 합친 커밋이 있는 PR 은 통합 검증에서 브랜치 단독을 `비교 불가` 로 넘깁니다. 그래서 사용자 확인이 늘 수 있습니다. 줄이려면 `resolve --continue` 가 merge 커밋 sha 를 출력해 해소 전 커밋을 정확히 고를 수 있어야 합니다.
