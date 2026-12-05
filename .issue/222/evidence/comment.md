## 작업 요약

완료 기준 1의 필요성 검토를 했고, 결론은 **보류**입니다(2026-12-01 orch-0400 배치에서 사용자 승인). 코드와 설정 스키마는 바꾸지 않았습니다. `git.dependencyMode` 도 추가하지 않았습니다. strict 선행 차단이 유일한 동작으로 남습니다.

근거는 [docs/architecture/0.4.0/17-stacked-preview-necessity.md](https://github.com/Mineru98/samsara/blob/a3006143560b14597bdd2b58a2d2d98a51cb0059/docs/architecture/0.4.0/17-stacked-preview-necessity.md) 에 있습니다. 문서에는 측정 방법, 원자료 경로, 간선별 대기, 비용 추정, 재검토 조건을 남겼습니다.

## 필요성 측정 (main `b5ceba1`, 0.4.0 배치)

| 지표 | 값 |
| --- | ---: |
| 측정한 후행 이슈 (선행이 모두 merge 됨) | 21 |
| 그중 먼저 HOLD 되는 이슈 (#199, #222) | 2 |
| 간선 대기 중앙값 (분) | 29 |
| 간선 대기 최소 / 최대 (분) | 13 / 135 |
| 사슬 착수 당김 상한 (분, #194→…→#216) | 277 |
| 2026-11-07 이후 단일 부모 커밋으로 들어온 PR | 78 / 78 |
| 배치 이슈의 증거 재미러 회차 | 16 |

대기는 실제로 있었습니다. 하지만 squash 통합이라 stacked 후행은 선행이 merge 될 때마다 restack 과 review·증거·CI·승인 재검증을 거쳐야 합니다. 이 배치라면 21회입니다. 0.4.0 필수 조건도 아니어서 보류했습니다. 측정 원본은 [stacked-wait.txt](https://github.com/Mineru98/samsara/blob/main/.issue/222/evidence/after/stacked-wait.txt) 입니다. 같은 결과는 `python3 -I .issue/222/evidence/after/stacked-wait.py .issue/222/evidence/after/batch-issues.tsv b5ceba1` 로 다시 낼 수 있습니다.

## 완료 기준

| 기준 | 결과 |
| --- | --- |
| 필요성 검토 결과가 문서로 남고, 보류 결론이면 구현 없이 종료한다 | 충족. 문서 17과 ADR-015 행(11-adr.md)에 보류 결론과 재검토 조건을 남겼습니다. 구현은 없습니다 |
| 설정이 없거나 strict 일 때 기존 선행 차단 동작과 테스트가 그대로다 | 충족. 아래 테스트를 변경 전(`b5ceba1`)과 후(`f162b85`)에 돌렸고 결과가 같습니다. `skills tools scripts` 에 `dependencyMode` 는 없습니다 |
| stacked-preview 에서 후행 PR 이 선행 통합 전에 merge 되지 않는다 | 해당 없음(보류). stacked-preview 모드가 없어서 후행은 지금처럼 선행이 끝난 뒤에만 착수됩니다 |
| 선행 PR squash merge 뒤 후행 이슈의 review·증거·승인이 재검증된다(T30) | 해당 없음(보류). strict 에서는 후행 브랜치가 선행 merge 뒤의 main 에서 시작하므로 재검증할 stacked 후행이 없습니다 |
| 선행이 둘 이상인 이슈에서 HOLD 된다 | 해당 없음(보류). strict 는 모든 선행이 끝나야 착수합니다 |
| 승인 없는 restack·force push 가 실행되지 않는다(T31) | 해당 없음(보류). restack 경로를 만들지 않았습니다. force push 차단은 #212 가 맡습니다 |

## 검증

`node --test --test-reporter=tap tools/issue-ontology/ontology.test.mjs skills/issue-merge/scripts/issue-deps.test.mjs skills/issue-merge/scripts/issue-unblocked.test.mjs`

| 시점 | tests | pass | fail |
| --- | ---: | ---: | ---: |
| 전 `b5ceba1` | 31 | 30 | 1 |
| 후 `f162b85` | 31 | 30 | 1 |

선행 차단 테스트(ontology 19·29~31, issue-deps 1~10, issue-unblocked 11~18)는 전후 모두 통과합니다. 원본은 [before](https://github.com/Mineru98/samsara/blob/main/.issue/222/evidence/before/strict-gate-tests.txt), [after](https://github.com/Mineru98/samsara/blob/main/.issue/222/evidence/after/strict-gate-tests.txt) 입니다.

실패 1건은 `context, end guard and merge guard agree on evidence completeness` 입니다. 선행 main 회귀이고 `ad4563f` 에서 수정됐습니다. #213 merge(`b5ceba1`) 뒤에 생겼고, 이 작업 전후에 같게 실패했습니다. `ad4563f`(#323 merge)를 포함한 main 에서는 `tools/issue-ontology/ontology.test.mjs` 13건이 모두 통과합니다.

코드 리뷰는 건너뛰었습니다. 사유는 리뷰 대상 파일 0개입니다(ocr preview 에서 문서 2개가 `unsupported_ext` 로 제외됨). 대신 별도 서브에이전트가 문서 수치를 스크립트 출력과 git 기록에 대조했습니다. 그 지적(HOLD 간선을 0으로 센 것, 재미러 회차의 범위, 근거 없는 원인 문장)은 `f162b85` 에서 고쳤습니다.

## 남은 이슈

- 없음. 위 ontology 테스트 실패는 선행 main 회귀이고 `ad4563f` 에서 수정됐습니다.
