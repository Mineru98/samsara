## 작업 요약 (QA cycle 2 · V04)

gh 가 PR 리뷰 조회에 `{}` 나 `reviews` 가 없는·`null` 인 PR 항목을 돌려줘도 `attribution-cleanup.mjs` 가 더는 TypeError 스택으로 죽지 않습니다.
PR 항목 모양을 확인해 `✗ gh api graphql 응답의 PR 항목에 number·reviews 가 없습니다: {}` 한 줄과 exit 1 로 멈춥니다. 수집이 쓰기 전에 끝나므로 `--apply` 여도 수정 호출은 0회입니다.
해당 PR 만 건너뛰는 대신 멈추게 했습니다. 건너뛰면 `--apply` 가 일부 리뷰의 attribution 줄을 조용히 남기기 때문입니다.

- 브랜치 `fix/353-qa2-attrib-missing-reviews`(origin/main `68bd973` 기준), 구현 커밋 `dd550bc`

## 변경 전후

QA cycle 2 의 가짜 gh 두 개(a11y `fake-gh.sh`, qa-edge `fake-gh`)를 그대로 쓰고, `reviews` 누락·`null` 항목을 주는 가짜 gh 를 하나 더해 같은 스크립트로 전후를 돌렸습니다. HOME 은 매번 임시 폴더입니다.

| 행 | 전 (68bd973) | 후 (dd550bc) |
| --- | --- | --- |
| a11y `run-matrix` attrib (pipe·tty40·tty20) | rc=1, 스택 10~11줄 | rc=1, 스택 0, 한 줄 오류 |
| qa-edge s11 `emptyobj` (dry-run·`--apply`) | rc=1, 스택 11줄 | rc=1, 스택 0, 한 줄 오류 |
| `reviews` 누락·`null` PR 항목 (dry-run·`--apply`) | rc=1, 스택 11줄 | rc=1, 스택 0, 한 줄 오류 |
| qa-edge s11 나머지 9개 모드 × 2 | 스택 0 (이미 한 줄 오류) | 스택 0 (변화 없음) |
| 쓰기 호출(`gh api -X`) | 전 행 0 | 전 행 0 |
| **전체 스택 줄 수** | **75** | **0** |

`analyze-matrix.sh` 를 attrib 행에 돌린 결과 TypeError 3 → 0, undefined 3 → 0, pipe=tty `diff` → `same` 입니다.

원본: [qa2-before/summary.txt](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/qa2-before/summary.txt) · [qa2-after/summary.txt](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/qa2-after/summary.txt) · [analyze-matrix-attrib.txt](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/qa2-after/analyze-matrix-attrib.txt) · 재현 스크립트 [lever/repro.sh](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/lever/repro.sh)

## 변경 파일

- `skills/issue-create/scripts/attribution-cleanup.mjs` 의 `listReviews` 가 PR 항목의 `number`(정수)와 `reviews`(배열, `more` 가 true 면 REST 로 다시 받으므로 생략 가능)를 확인합니다.
- `skills/issue-create/scripts/attribution-cleanup.test.mjs` 에 `{}`·`reviews` 누락·`reviews: null`·`number` 누락·`[]`·`null` 응답 테스트를 더했습니다. 수정 전 코드에서는 이 테스트가 같은 TypeError 로 실패하고, 수정 후 통과합니다.

## 검증

- 전체 회귀 `node --test $(git ls-files '*.test.mjs')` (TMPDIR 은 `~/.cache` 아래): 1059건, 통과 1047, 실패 0, skip 12(Worktrunk·pwsh 미설치)
- `sh scripts/check-shared.sh` 통과(19 sources, 71 copies match), `node scripts/build-phase-capability-bundle.mjs --check` 통과, `node scripts/platform-table.mjs --check` 통과
- 코드 리뷰(issue-review, 별도 서브에이전트): critical 0 / high 0 / medium 0 / low 2
- 수정 뒤 fe-qa cycle 3 재검증은 오케스트레이터가 확인할 항목이라 체크하지 않았습니다.

## 남은 이슈

- (리뷰 low) `reviews` 배열 안 항목의 `id` 는 확인하지 않습니다. `id` 가 없는 리뷰 본문에 attribution 줄이 있으면 `--apply` 가 `.../reviews/undefined` 로 쓰기를 보낼 수 있습니다. REST 목록과 다른 목록도 이번 변경 전부터 같은 빈틈이 있고 V04 기준 밖이라 손대지 않았습니다. 필요하면 별도 이슈로 다룹니다.
- (리뷰 low) 새 테스트에서 `[]`·`null` 은 기존 `jsonLines` 검사가 막습니다. 정규식이 두 오류 문구를 함께 받아서, 둘 중 어느 검사가 깨졌는지는 실패 메시지로 구분되지 않습니다.
