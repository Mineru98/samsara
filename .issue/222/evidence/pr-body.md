관련 이슈: [#222 의존 관계 기반 stacked branch 미리보기 모드](https://github.com/Mineru98/samsara/issues/222) (통합 테스트 뒤 close)

## Why

#222 는 strict 선행 정책 때문에 생기는 대기를 stacked branch 로 줄일 수 있는지 묻습니다. 완료 기준 1은 필요성을 먼저 검토하고, 보류 결론이면 구현 없이 종료하라고 정합니다. 0.4.0 배치 기록을 측정했고, 사용자가 **보류**를 승인했습니다. 이 PR 은 그 결론과 근거만 남깁니다. 코드와 설정 스키마는 바꾸지 않습니다.

## 변경 내용

- `docs/architecture/0.4.0/17-stacked-preview-necessity.md` 는 새 문서입니다. 측정 방법, 원자료 경로, 간선별 대기, 비용 추정, 보류 결론, 재검토 조건 4가지, 완료 기준별 처리를 담았습니다.
- `docs/architecture/0.4.0/11-adr.md` 의 ADR-015 행에 보류 근거와 17 문서 링크를 넣었습니다. Status 는 `deferred (#222)` 입니다.

## 측정 요약

| 지표 | 값 |
| --- | ---: |
| 측정한 후행 이슈 | 21 |
| 간선 대기 중앙값 (분) | 29 |
| 간선 대기 최소 / 최대 (분) | 13 / 135 |
| 사슬 착수 당김 상한 (분) | 277 |
| 2026-11-07 이후 단일 부모 커밋 PR | 78 / 78 |

squash 통합에서는 stacked 후행마다 restack 과 review·증거·CI·승인 재검증이 따라옵니다. 이 비용을 빼기 전에도 줄어드는 시간은 위 정도라서 보류했습니다. 측정 스크립트는 `.issue/222/evidence/after/stacked-wait.py` 이고, 입력 `batch-issues.tsv` 와 함께 다시 실행할 수 있습니다.

## 검증

- `node --test --test-reporter=tap tools/issue-ontology/ontology.test.mjs skills/issue-merge/scripts/issue-deps.test.mjs skills/issue-merge/scripts/issue-unblocked.test.mjs` 를 변경 전 `b5ceba1` 과 변경 후 `f162b85` 에서 돌렸습니다. 결과는 31건 중 30건 통과로 같고, 선행 차단 테스트는 전부 통과합니다. 실패 1건은 선행 main 회귀이고 `ad4563f` 에서 수정됐습니다. 현재 main 에서는 ontology 13/13 이 통과합니다.
- `git grep dependencyMode -- skills tools scripts` 결과는 전후 모두 없음입니다.
- 코드 리뷰는 건너뛰었습니다. ocr 기준 리뷰 대상 파일이 0개이기 때문입니다. 대신 별도 서브에이전트가 문서 수치를 원자료와 대조했고, 지적 사항은 `f162b85` 에서 반영했습니다.
- `ontology-guard` 는 ONTOLOGY_VALID=1, `commit-check` 는 requiresApproval=false 입니다.

## 증거

[전후 리포트 보기](https://github.com/Mineru98/samsara/issues/222#issuecomment-7295901160)
