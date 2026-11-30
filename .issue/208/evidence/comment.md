## 추가 작업: #316 함께 처리

오케스트레이터 지시로 [#316](https://github.com/Mineru98/samsara/issues/316)을 이 이슈에서 함께 했습니다(커밋 `53ac863`). `tools/shared/issue-common.mjs` 의 `evidenceUrls` 는 호출하는 곳이 없었고, 이 이슈에서 `issue-tracker.mjs` 쪽에만 넣은 mirrorRef 원격 확인(R-06)이 빠져 있었습니다. 잘못 import 하면 그 확인을 우회하는 경로라 지웠습니다. `07-gap-analysis.md` H 절의 구현 위치도 `issue-tracker.mjs` 로 고쳤습니다.

| #316 완료 기준 | 전 | 후 |
| --- | --- | --- |
| `grep -rn "export function evidenceUrls" tools/shared` 가 한 곳 | 두 곳 (`issue-common.mjs:1242`, `issue-tracker.mjs:672`) | 한 곳 (`issue-tracker.mjs:672`) |
| `build-shared-modules.mjs --check` | - | 14 sources, 51 copies match. phase bundle `--check` 도 75/75 일치 |
| 전체 테스트 | 590/590 | 590/590 |

원본은 [before/316-definitions.txt](https://github.com/Mineru98/samsara/blob/main/.issue/208/evidence/before/316-definitions.txt), [after/316-check.txt](https://github.com/Mineru98/samsara/blob/main/.issue/208/evidence/after/316-check.txt) 입니다. issue-start·issue-end 는 원래 `issue-tracker.mjs` 쪽만 import 하므로 동작은 바뀌지 않습니다.

## 리뷰

`53ac863` 을 포함한 범위를 다시 리뷰받았습니다. 24개 파일을 모두 검토했고 새 지적은 없습니다. critical 0 / high 0 / medium 0 / low 4 이고, low 4건은 앞 리포트의 남은 이슈와 같습니다. 모두 지우지 않는 쪽으로 실패하므로 오케스트레이터 확인대로 그대로 둡니다.

## 인계

PR 본문에 #316 을 함께 해결한다고 적습니다. 자동 종료 문구는 issue-end 규칙을 따릅니다.
