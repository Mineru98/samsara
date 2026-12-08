## 작업 요약

README 와 `docs/operations.md` 에 `issue-plan` 사용법, `project` scope 안내, 중단된 등록 재개와 Projects 운영 절차를 더했습니다. 코드는 바꾸지 않았습니다.

## 변경 전후

문서 변경이라 화면 캡처 대신 같은 검사 스크립트([check-docs.mjs](https://github.com/Mineru98/samsara/blob/main/.issue/444/evidence/check-docs.mjs))를 전후에 돌렸습니다. 원본은 [before](https://github.com/Mineru98/samsara/blob/main/.issue/444/evidence/before-check.txt), [after](https://github.com/Mineru98/samsara/blob/main/.issue/444/evidence/after-check.txt) 입니다.

| 완료 기준 | 전 | 후 |
| --- | --- | --- |
| 스킬 표·개수 문구·흐름 다이어그램에 `issue-plan` | 표 7행, 다이어그램에 없음 | 표 8행, "여덟 개", 다이어그램에 있음 |
| 문서의 명령·옵션이 실제 CLI 에 있음 | 호출 0건 | 호출 12건 모두 인자 파서 통과, 옵션 `--dry-run`·`--name` |
| `gh auth refresh -h github.com -s project` | 없음 | README 3단계에 있음 |
| 비공개 사례 식별 정보 | 해당 문장 없음 | 다른 저장소 URL 0개, 비공개 저장소 이름 380개 대조 결과 새 일치 0개 |
| 링크와 참조 경로 | 링크 43개 정상 | 링크 51개와 저장소 경로 4개 정상 |

## 변경 파일

- `README.md`: 흐름도, 단계 표, 설치 3·5단계, 스킬 표, `issue-plan` 사용법, 남는 기록, 문서 표
- `docs/operations.md`: `issue-plan` 운영 절(등록 재개, 쓰기 전에 읽기, 프로젝트 설정과 group by)

## 검증

- 전체 `*.test.mjs`: 1,562건 중 1,560 통과, 실패 0, skip 2
- `scripts/skill-size.test.mjs` 3건 통과, `build-shared-modules --check` 통과
- 문서의 복구 절차(`ledger.json` 수동 조정, 라벨 보강, 계획 수정 뒤 `sync` 중단)를 fake `gh` 로 확인: [5개 시나리오 통과](https://github.com/Mineru98/samsara/blob/main/.issue/444/evidence/reconcile-scenarios.txt)
- 코드 리뷰: `ocr` 은 Markdown 을 지원하지 않아 `skipped` 로 기록했습니다. 별도 맥락의 리뷰어가 문장을 코드와 대조해 medium 1건, low 4건을 냈고 모두 반영했습니다

## 이슈 본문과 다르게 쓴 것

- "접근 가능한 저장소 대부분이 `version:*` 라벨만 쓴다" 는 확인하지 못한 주장이라 문서에 넣지 않았습니다. 마일스톤이 선택 기능이라는 내용만 적었습니다.
- Wave 의 근거로 이슈가 든 ADR-012 는 ADR-020 으로 대체돼 있어 둘을 함께 적었습니다.
- "마일스톤은 선택" 은 `issue-plan` 을 쓸지의 선택입니다. 계획 안에서는 모든 항목에 마일스톤이 필수라고 적었습니다.

## 남은 이슈

- `register`·`project`·`sync` 의 실제 GitHub 쓰기와 GitHub 웹의 group by 메뉴는 미확인이며 문서에도 그렇게 적었습니다.
- `sync` 의 Ready·Wave 는 본문 선행만 보고 착수 게이트(ADR-020)의 Blocked by·Parent 는 보지 않습니다. 문서에 적었고 코드는 고치지 않았습니다.
- `docs/operations.md` 가 바뀌어 `docs/platforms.md` 의 저장소 검사 행은 릴리즈 전에 다시 측정해야 합니다.
- 착수 때 GitHub GraphQL rate limit 으로 선행 확인이 실패해, REST 로 #440~#443 이 closed 인 것을 확인하고 승인받아 `--allow-pending-predecessors` 로 워크트리를 만들었습니다.
