## 작업 요약

`attribution-cleanup.mjs` 가 PR 리뷰 본문, 리뷰 코멘트(`pulls/comments`), 릴리즈 노트까지 검색하고, `--apply` 때 종류별 수정 API(리뷰는 `PUT`, 나머지는 `PATCH`)로 attribution 줄만 지웁니다.
`--repo` 값이 없거나 `--` 로 시작하면 gh 를 부르기 전에 사용법 오류(exit 1)로 끝납니다.
이 이슈의 나머지 두 항목(close 코멘트 검사, 인용·목록 안 펜스)은 [코멘트](https://github.com/Mineru98/samsara/issues/201#issuecomment-7259027016) 대로 336c4cc 에 이미 반영돼 범위에서 뺐습니다.

## 변경 전후

화면이 없는 CLI 변경이라 캡처 대신, 가짜 gh 로 같은 시나리오를 변경 전후에 돌린 출력을 남겼습니다.
픽스처는 이슈 본문·이슈 코멘트·PR 리뷰 본문·리뷰 코멘트·릴리즈 노트에 attribution 줄을 하나씩 둔 5곳입니다.

| 시나리오 | 전 | 후 |
| --- | --- | --- |
| `--repo o/r` dry-run | `FOUND=2` (issue, comment 만) | `FOUND=5` (+ review, review-comment, release) |
| `--repo --apply` | exit 0, `repos/--apply/...` 조회 2회 | exit 1 Usage, gh 호출 0회 |
| `--repo` / `--repo ''` | exit 1 Usage | exit 1 Usage (변화 없음) |

원본: [before/scope.txt](https://github.com/Mineru98/samsara/blob/main/.issue/201/evidence/before/scope.txt) · [after/scope.txt](https://github.com/Mineru98/samsara/blob/main/.issue/201/evidence/after/scope.txt) · [before/repo-arg.txt](https://github.com/Mineru98/samsara/blob/main/.issue/201/evidence/before/repo-arg.txt) · [after/repo-arg.txt](https://github.com/Mineru98/samsara/blob/main/.issue/201/evidence/after/repo-arg.txt)

## 변경 파일

- `skills/issue-create/scripts/attribution-cleanup.mjs` — 리뷰·리뷰 코멘트·릴리즈 수집 추가, 대상별 HTTP 메서드, `--repo` 값 검증
- `skills/issue-create/scripts/attribution-cleanup.test.mjs` — 신규. 가짜 gh 로 검색 범위, `--apply` 수정 API·본문, `--repo` 오류 3건 검증
- `skills/issue-create/references/attribution-cleanup.md` — 대상·종류 목록과 `--repo` 오류 설명

## 검증

- `node --test skills/issue-create/scripts/attribution-cleanup.test.mjs` 3/3 통과. 변경 전 코드에서는 3/3 실패해 테스트가 버그를 잡는 것을 확인
- 전체 `*.test.mjs` 178개 중 175 통과. 실패 3건은 `tools/issue-ontology/ontology.test.mjs` 로, 새 워크트리에 `ajv` 가 설치되지 않은 환경 문제입니다. `node_modules` 가 있는 메인 체크아웃에서는 7/7 통과
- `sh scripts/check-shared.sh` 통과 (shared block: 4 copies match)
- 코드 리뷰(issue-review): critical 0 / high 0 / medium 0 / low 4

## 남은 이슈

- (low, performance) PR 마다 리뷰를 순차 조회해 PR 이 수백 개인 저장소에서는 dry-run 도 느립니다.
- (low, maintainability) 리뷰 경로의 PR 번호를 표시용 `ref` 에서 `slice(1)` 로 되찾습니다. 별도 `number` 필드가 더 안전합니다.
- (low, style) 종류 칸이 7자 폭이라 `review-comment` 줄은 열이 어긋납니다. 기존 출력 예시를 지키려고 폭은 그대로 뒀습니다.
- (low, test) 가짜 gh 가 `--jq` 를 해석하지 않아 새 투영식(`{id, url: .html_url, body}`)은 실제 API 응답과 대조되지 않습니다.
