## 작업 요약 (QA cycle 2 · V04)

gh 가 PR 리뷰 조회에 `{}` 나 `reviews` 가 없는·`null` 인 PR 항목을 돌려줘도 `attribution-cleanup.mjs` 가 더는 TypeError 스택으로 죽지 않습니다.
PR 항목 모양을 확인해 `✗ gh api graphql 응답의 PR 항목에 number·reviews 가 없습니다: {}` 한 줄과 exit 1 로 멈춥니다. 수집이 쓰기 전에 끝나므로 `--apply` 여도 수정 호출은 0회입니다.
해당 PR 만 건너뛰는 대신 멈추게 했습니다. 건너뛰면 `--apply` 가 일부 리뷰의 attribution 줄을 조용히 남기기 때문입니다.

추가 수정(오케스트레이터 지시): 리뷰 항목에 `id` 가 없거나 `null` 이면 `--apply` 가 `.../reviews/undefined`·`.../reviews/null` 로 쓰기를 보냈습니다. 이제 쓰기 전에 모든 대상(이슈·PR·코멘트·리뷰·리뷰 코멘트·릴리즈)의 id 가 양의 정수인지 확인합니다. 아니면 그 대상만 빼고 `! review 건너뜀: id(없음)가 올바르지 않아 수정할 경로를 만들 수 없습니다 <url>` 를 stderr 에 남깁니다. 나머지 대상은 그대로 정리합니다.

- 브랜치 `fix/353-qa2-attrib-missing-reviews`(origin/main `68bd973` 기준), 구현 커밋 `dd550bc`(필드 누락) · `9391677`(id 확인) · `5d7b1ae`(README 플랫폼 표 재측정)

## 변경 전후

QA cycle 2 의 가짜 gh 두 개(a11y `fake-gh.sh`, qa-edge `fake-gh`)를 그대로 쓰고, `reviews` 누락·`null` 항목을 주는 가짜 gh 를 하나 더해 같은 스크립트로 전후를 돌렸습니다. HOME 은 매번 임시 폴더입니다.

| 행 | 전 (68bd973) | 후 (5d7b1ae) |
| --- | --- | --- |
| a11y `run-matrix` attrib (pipe·tty40·tty20) | rc=1, 스택 10~11줄 | rc=1, 스택 0, 한 줄 오류 |
| qa-edge s11 `emptyobj` (dry-run·`--apply`) | rc=1, 스택 11줄 | rc=1, 스택 0, 한 줄 오류 |
| `reviews` 누락·`null` PR 항목 (dry-run·`--apply`) | rc=1, 스택 11줄 | rc=1, 스택 0, 한 줄 오류 |
| qa-edge s11 나머지 9개 모드 × 2 | 스택 0 (이미 한 줄 오류) | 스택 0 (변화 없음) |
| 쓰기 호출(`gh api -X`), 위 행 전체 | 0 | 0 |
| `id` 없음·`null` 리뷰 + attribution 줄, `--apply` | rc=0, 쓰기 2회 (`.../reviews/undefined`, `.../reviews/null`) | rc=0, 쓰기 0회, 건너뜀 안내 2줄 |
| **전체 스택 줄 수** | **75** | **0** |
| **잘못된 경로 쓰기** | **2** | **0** |

`analyze-matrix.sh` 를 attrib 행에 돌린 결과 TypeError 3 → 0, undefined 3 → 0, pipe=tty `diff` → `same` 입니다.

원본: [qa2-before/summary.txt](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/qa2-before/summary.txt) · [qa2-after/summary.txt](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/qa2-after/summary.txt) · [analyze-matrix-attrib.txt](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/qa2-after/analyze-matrix-attrib.txt) · 재현 스크립트 [lever/repro.sh](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/lever/repro.sh)

## 변경 파일

- `skills/issue-create/scripts/attribution-cleanup.mjs` 의 `listReviews` 가 PR 항목의 `number`(정수)와 `reviews`(배열, `more` 가 true 면 REST 로 다시 받으므로 생략 가능)를 확인합니다. `collectTargets` 는 대상마다 `id` 를 싣고, id 가 양의 정수가 아닌 대상은 건너뛰며 사유를 알립니다.
- `skills/issue-create/scripts/attribution-cleanup.test.mjs` 에 테스트 세 개를 더했습니다. 새 PR 항목 검사(`{}`·`reviews` 누락·`reviews: null`·`number` 누락)와 기존 `jsonLines` 검사(`[]`·`null`)는 각자의 오류 문구를 따로 단언합니다. id 없음·`null` 리뷰 테스트는 리뷰 쓰기 0회를 고정합니다. 수정 전 코드에서는 앞의 테스트가 TypeError 로, id 테스트가 건너뜀 안내가 없어 실패합니다.
- `README.md` 의 플랫폼 표 저장소 검사 행을 `node scripts/platform-table.mjs` 로 다시 측정했습니다.

## 검증

- 전체 회귀 `node --test $(git ls-files '*.test.mjs')` (TMPDIR 은 `~/.cache` 아래): 1061건, 통과 1049, 실패 0, skip 12(Worktrunk·pwsh 미설치). platform-table 재측정(같은 전체 회귀와 verify-distribution pass 11 / fail 0)도 실패 0
- `sh scripts/check-shared.sh` 통과(19 sources, 71 copies match), `node scripts/build-phase-capability-bundle.mjs --check` 통과, `node scripts/platform-table.mjs --check` 통과
- 코드 리뷰(issue-review, 별도 서브에이전트, `5d7b1ae` 기준): critical 0 / high 0 / medium 0 / low 3
- 수정 뒤 fe-qa cycle 3 재검증은 오케스트레이터가 확인할 항목이라 체크하지 않았습니다.

## 남은 이슈

- (리뷰 low) PR 항목 검사는 `number` 가 정수인지만 봅니다. 0·음수도 통과해 `pulls/0/reviews/<id>` 로 쓸 수 있고, 정수가 아닌 `number` 도 오류 문구는 "없습니다"라고 말합니다. GitHub 가 돌려주지 않는 값이라 이번 범위에서 고치지 않았습니다.
- (리뷰 low) PR 항목 검사는 `more === true` 만 참으로 보지만 분기는 truthy 로 읽습니다. 지금은 잘못 쓰는 경우가 없습니다.
- (리뷰 low) id 건너뜀 테스트는 GraphQL 리뷰만 다룹니다. 이슈·코멘트·릴리즈, `more` 로 REST 에서 다시 받은 리뷰, dry-run 의 안내 문구는 테스트로 고정하지 않았습니다. 코드 경로는 모두 같은 필터를 지납니다.
- `tools/shared/issue-lock.test.mjs` 의 "brief waiter ... took the lock just now" 는 부하(load 60~75 / 20코어)에서 대기 시간 단언이 흔들립니다. main(68bd973)에서도 단독 3회 중 1회 실패해 이번 변경과 무관합니다. 전체 회귀와 표 측정은 다시 돌려 실패 0 으로 기록했습니다.
