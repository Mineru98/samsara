## 작업 요약
SHA-256 저장소의 64자리 커밋 ID가 `MERGE-BATCH 줄 형식이 아니다`라는 오류로 거부되던 문제를 수정했습니다. 전체 ID는 40자리 또는 64자리만 허용하고, 기존에 축약 ID를 받던 곳은 7~64자리를 받습니다. `git ls-remote` 결과는 첫 필드를 자르지 않고 검증합니다.

## 변경 전후
| SHA-256 임시 저장소 | 변경 전 | 변경 후 |
| --- | ---: | ---: |
| 검사한 head로 모의 병합 | 0/3 | **3/3** |
| 커밋 100개 응답 시 전체 범위 검사 | 0/3 | **3/3** |
| 회당 통과 수 중앙값 | 0/2 | **2/2** |

Git 2.43.0에서 임시 작업 저장소와 로컬 원격 저장소를 만들 때 `git init`에 `--object-format=sha256`을 추가했습니다. 열린 PR은 모의 `gh`로 재현했으며 실제 PR은 병합하지 않았습니다. 전후 각 3회 실행 로그는 `.issue/583/evidence/{before,after}/run{1,2,3}.txt`에 있습니다. 로컬 경로 접두사는 제거했습니다.

## 변경 파일
- `issue-merge.mjs`, `issue-merge-guard.mjs`: PR 커밋 범위, 원격 기준 커밋, 병합 결과, URL 및 승인 입력 처리
- `issue-end.mjs`: PR 단계의 head 검증
- `issue-merge-head.test.mjs`, `issue-end-phase.test.mjs`: SHA-256 병합 결과와 열린 PR 채택 회귀 테스트 추가
- 실행 파일 변경에 맞춰 무결성 목록 3개 재생성

## 검증
- `node --test skills/{issue-merge,issue-end}/scripts/*.test.mjs`: 500개 통과, 실패·건너뜀 0개
- `node --test --test-name-pattern='merge 는 검사한 head|gh 응답이 커밋 100개' skills/issue-merge/scripts/issue-merge-head.test.mjs`: 위 표의 SHA-256 조건으로 실행
- `node scripts/build-phase-capability-bundle.mjs --check` 통과
- `83eeae4b` 독립 리뷰: 8개 파일 검토, 지적 0건

## 남은 이슈
이번 수정 범위에서 확인된 미해결 항목은 없습니다.
