## 작업 요약

`issue-merge` 가 끝나면 메인 체크아웃, Parent, 밖에서 merge 된 이슈의 상태를 실제와 맞추는 명령 세 개를 추가했습니다. `merge`·`close` 와 따로 실행하므로 여기서 실패해도 이미 끝난 결과는 그대로 보고됩니다.

| 명령 | 하는 일 |
| --- | --- |
| `sync-base` | 메인 체크아웃의 기본 브랜치를 최신화합니다. 기존 `sync-base` 판정을 그대로 쓰고, 받아올 내용과 다른 미커밋 변경이 있거나 다른 브랜치면 바꾸지 않고 사유를 냅니다 |
| `close-parents <닫은 번호>...` | 하위 이슈가 모두 닫혔고 본문에 체크 안 된 항목이 없는 Parent 를 위로 올라가며 닫습니다. 하위 이슈의 번호와 제목만 적은 항목은 빼고, `#11 결과를 운영에서 확인` 처럼 다른 글이 있으면 남깁니다. 조회하지 못하면 닫지 않습니다 |
| `external-merged [<번호>...]` | 밖에서 merge 됐는데 열려 있는 이슈를 목록으로 보여 줍니다. 목록에 나온 `--close <이슈 URL> <PR URL>` 로 확인받은 것만 닫습니다. 번호만 주면 거부하고, 닫기 직전에 조회한 주소가 다르면 아무것도 쓰지 않습니다. 같은 이슈의 열린 PR 이 있거나 열린 PR 을 다 조회하지 못하면 닫지 않습니다 |

## 전후 비교

임시 저장소와 가짜 gh 로 같은 시나리오를 돌렸습니다. 실제 이슈는 바꾸지 않았습니다.

| 지표 | 전 | 후 |
| --- | --- | --- |
| 메인 체크아웃이 뒤처진 커밋 | 2 | **0** |
| 하위 이슈가 모두 닫히고 기준을 다 체크한 Parent | OPEN, status:open | **CLOSED, status:close** |
| 완료 기준이 남은 상위 Parent | OPEN, 사유 없음 | OPEN, **남은 기준을 표시** |
| 웹에서 merge 된 이슈 | OPEN, status:review | **CLOSED, status:close** |

밖에서 merge 된 이슈에는 PR 번호, merge 커밋, 통합 검증을 거치지 않았다는 사실을 코멘트로 남깁니다. 원본은 `.issue/619/evidence/` 의 `before/scenario.txt`, `after/scenario.txt`, `scenario.mjs` 입니다. 마무리 명령이 모두 실패하는 경우는 `scenario-failure.mjs` 와 `after/scenario-failure.txt` 에 있습니다.

## 함께 고친 것

- `close` 가 닫힘을 확인하지 못했을 때는 `--until` 진행 범위 기록을 지우지 않습니다.
- 공유 `syncBaseCheckout` 은 정규화한 해시만 같고 바이트가 다른 미커밋 파일(`ident`, 줄바꿈 섞임)을 받아올 내용과 같다고 보고 덮어썼습니다. 이제 바이트로 비교해 다르면 `dirty` 로 멈춥니다.
- 공유 `syncBaseCheckout` 은 받아올 내용과 같은 파일을 먼저 치운 뒤 최신화합니다. 치우다가 또는 최신화에 실패하면 그 파일이 치워진 채 남던 문제를 고쳐, 내용·권한·링크를 되돌립니다. 바뀌지 않은 파일은 다시 쓰지 않습니다. issue-start 와 issue-end 의 `sync-base` 에도 적용됩니다.

## 변경 파일

- `skills/issue-merge/scripts/issue-merge-wrapup.mjs` (신규), `issue-merge.mjs`, `issue-merge-sweep.mjs`
- `tools/shared/issue-common.mjs` 와 생성된 사본 5개, `tools/shared/issue-tracker.mjs` 와 생성된 사본 4개, capability bundle 3개
- `skills/issue-merge/SKILL.md`, `references/verify-and-close.md` 5.1절, `inventory.md`, `ask.md`, `docs/operations.md`, `docs/security.md`
- 테스트: `issue-merge-wrapup.test.mjs` (신규 33건), `issue-merge-guard.test.mjs`, `scripts/cli-usage.test.mjs`

## 검증

- 마지막 코드 `3d6078df` 로 `scripts/release-check.sh` 전체를 돌렸습니다. 테스트 3,327건 중 통과 3,325, 실패 0, 건너뜀 2(pwsh 없음)이고 배포본 검사는 통과 12, 실패 0, 실행 안 함 2입니다.
- 실패한 항목은 `platform-table` 하나입니다. `docs/platforms.md` 의 측정값이 낡은 것이며 릴리즈 PR 에서 갱신합니다.
- 독립 코드 리뷰: critical 0, high 0, medium 3, low 10. 모두 고치지 않고 아래 `남은 이슈` 에 적었습니다.
- 완료 기준 6: `close` 가 성공한 뒤 세 명령을 모두 실패시켜도 이슈 상태·라벨·Journal 이 그대로인 것을 테스트와 임시 저장소 시나리오(`after/scenario-failure.txt`)로 확인했습니다. 최종 보고에 merge·close 결과를 그대로 적는 것은 에이전트 절차(`verify-and-close.md` 5.1절)라 테스트로 확인한 것이 아닙니다.
- 실제 저장소에서는 읽기 전용 명령만 돌렸습니다. 실제 이슈를 닫아 본 적은 없습니다.

## 남은 이슈

### Parent 가 잘못 닫힐 수 있는 본문 4종

`close-parents` 는 사람의 확인 없이 닫으므로, 하위 이슈가 모두 닫힌 Parent 의 본문이 아래 형식이면 할 일이 남아 있어도 닫힐 수 있습니다. 먼저 `close-parents <닫은 번호> --dry-run` 으로 닫을 목록을 볼 수 있고, 잘못 닫힌 Parent 는 다시 열 수 있습니다.

| 본문 예시 (`\n` 은 줄바꿈) | 놓치는 이유 | 재현 |
| --- | --- | --- |
| `- [ ] 운영<U+2028>배포` | 항목 글 안에 특수 줄바꿈 문자(U+2028)가 있으면 체크박스로 보지 못함 (medium) | 직접 재현 |
| `완료 기준\n---\n- 운영 확인`, `> ## 완료 기준\n> - 운영 확인` | 밑줄로 적거나 인용·목록 안에 적은 완료 기준 제목을 제목으로 보지 못함. 기준을 체크박스 없이 적었을 때만 생김 (medium) | 직접 재현 |
| `## \<!-- 완료 기준 -->\n- 운영 확인` | 제목의 일부가 주석으로 잘리면 완료 기준 제목인지 알 수 없음 (low) | 직접 재현 |
| `## 선행 이슈\n- #41\n  <!-- 메모\n## 할 일\n- a -->\n- [ ] #42 운영 확인` | 가려진 제목을 제목으로 치지 않아 선행 이슈 목록이 이어진 것으로 봄 (low) | 리뷰어만 재현 |

"직접 재현" 은 구현 세션이 본문 판정 함수로 남은 항목이 없다고 나오는 것을 확인했다는 뜻입니다. 목록 안에 적은 제목은 리뷰어만 확인했습니다. 가짜 gh 로 `close-parents` 가 Parent 를 실제로 닫는 것까지는 리뷰어가 4종 모두 확인했습니다.

### 그 밖의 한계

- PR 과 이슈는 브랜치 이름의 번호로만 잇습니다. 본문에만 이슈 번호가 있는 PR 은 목록에 나오지 않습니다.
- issue-merge 가 merge 했는지는 이 clone 의 기록으로 봅니다. 다른 clone 에서 merge 했거나 기록이 정리됐거나 `MERGE_FAILED` 로 끝났으면 막지 못합니다. `external-merged` 는 닫기 전에 사람이 확인하지만, `close-parents` 는 확인 없이 닫습니다.
- `close-parents` 는 Parent 자신의 열린 PR 을 보지 않습니다.
- `## 완료 기준 (p95 200ms 이하)` 처럼 기준을 제목에만 적고 아래를 비워 두면 남은 기준으로 보지 못해 Parent 를 닫을 수 있습니다. 체크박스와 섞어 적은 일반 글머리도 세지 않습니다.
- 반대로 다 끝났어도 Parent 가 닫히지 않고 남는 경우가 있습니다. 하위 이슈 목록 바로 뒤에 설명 문단이나 인용이 있을 때, 주석이나 코드 안에 예시로 적은 `- [ ]` 가 있을 때, 완료 기준 제목 아래에 `- [ ] #12` 를 적었을 때, 체크박스가 더 깊은 제목 아래에만 있을 때입니다. 앞의 세 경우는 보고의 사유에 그 항목이 나옵니다.
- GitHub 가 GraphQL 을 rate limit 으로 거부해 REST 로 조회하면 하위 이슈 제목을 알 수 없어, `- [ ] [#12](url) <제목>` 을 남은 할 일로 보고 Parent 를 남깁니다.
- 제목 줄에 공백이 수천 개 이어지면 본문 판정이 수 초 이상 걸립니다.
- 일부가 주석으로 잘린 줄은 남은 항목 사유에 두 번 나올 수 있습니다. 열린 PR 조회 결과를 가르는 코드에 중첩 삼항이 남아 있습니다. 동작에는 영향이 없습니다.
- `sync-base` 가 치운 파일을 되돌리지 못해도 `restored` 는 true 일 수 있습니다. HEAD 만 보는 값입니다. 되돌리지 못한 파일은 `unrestored` 와 `reason` 에 나옵니다.
- `sync-base` 는 Git 이 변경 없음으로 보는 파일의 바이트를 비교하지 않습니다(medium). `ident`·줄바꿈 변환·clean 필터 때문에 바이트가 달라도 `git add` 뒤에는 `git status` 가 깨끗하고, 받아올 커밋이 같은 파일을 바꾸면 로컬 바이트가 사라집니다. 전부터 있던 동작입니다. 임시 저장소의 `ident` 파일과 줄바꿈이 섞인 파일로 확인하니 일반 `git pull`(`--ff-only`, `--rebase`)도 똑같이 덮어씁니다.
- `core.symlinks=false` 저장소에서 링크를 checkout 한 그대로인 미커밋 파일과, 저장소 최상위에서 이름이 `:` 로 시작하는 파일은 받아올 내용과 같아도 `dirty` 로 멈춥니다(low). 파일은 그대로 남습니다.
- `external-merged --close` 는 이슈 저장소를 고정하지만 PR 조회는 고정하지 않습니다(low). 닫기 전 판정을 하는 도중에 gh 기본 저장소가 바뀌면 다른 저장소의 PR 로 판정하고 그 merge 커밋을 코멘트에 적을 수 있습니다. 닫히는 이슈는 확인받은 이슈입니다.
- 저장소가 바뀌었을 때 쓰기가 없는지 보는 테스트의 가짜 gh 는 이슈 라벨 변경·코멘트·close 만 셉니다(low). 라벨 생성까지 0건인 것은 리뷰어가 따로 확인했습니다.
- `sync-base` 에 전부터 있던 동작 세 가지는 바꾸지 않았습니다. 받아올 커밋과 경로가 겹치는 gitignore 대상 파일을 덮어씁니다. 받아올 내용과 같은 파일의 실행 권한만 바꿔 두었으면 최신화할 때 그 권한 변경이 사라집니다. `rebase.autoStash=true` 설정에서는 성공으로 나와도 충돌 상태가 남을 수 있습니다.
