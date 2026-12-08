## 작업 요약

관계 연결 후 되읽기에서 확인된 이번 시도 관계만 성공 목록에 표시합니다. 확인되지 않은 관계는 미완료 목록에만 남습니다.

## 변경 전후

가짜 트래커에 `Blocked by #1`과 `Blocked by #2`를 요청하고 `#1`만 되읽히게 했습니다. 동일한 조건을 각각 세 번 실행했습니다.

| 결과 | 변경 전 | 변경 후 |
| --- | --- | --- |
| 성공 목록 | `Blocked by #1`, `Blocked by #2` | `Blocked by #1` |
| 미완료 목록 | `Blocked by #2` | `Blocked by #2` |
| 완료 여부 | `false` | `false` |

원본 출력은 `.issue/490/evidence/before/`와 `.issue/490/evidence/after/`에 있습니다. 별도 CLI 재현은 `Parent #5`만 연결하고 `Blocked by #10`과 `Blocking #11`이 실패하는 가짜 트래커를 사용했습니다. `create`와 `link`를 변경 전후 각각 세 번 실행했으며, 모든 실행에서 `RELATIONS=incomplete`와 종료 코드 3을 확인했습니다. 실행 방법은 `.issue/490/evidence/reproduce-cli.cjs`에 있습니다. CLI 데이터 정합성 수정이므로 화면 캡처와 성능 측정은 해당하지 않습니다.

## 변경 파일

- `skills/issue-create/scripts/issue-create.mjs`
- `skills/issue-create/scripts/issue-create.test.mjs`

## 검증

- `node --test skills/issue-create/scripts/issue-create.test.mjs`: 115개 통과.
- `create`와 `link`의 부분 성공 및 전체 실패에서 성공 목록, 미완료 목록, `RELATIONS=incomplete`, 종료 코드 3을 확인했습니다.
- 독립 코드 리뷰: critical 0, high 0, medium 0, low 0.

## 남은 이슈

없음.
