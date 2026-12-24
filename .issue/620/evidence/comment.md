## 작업 요약

`/issue-version patch --until release` 한 번으로 릴리즈 전 검사, 버전 PR, check 대기, merge, 태그, 릴리즈, `release/vX.Y.Z` 브랜치 정리, 후속 작업까지 이어집니다. 끊기면 같은 명령을 다시 불러 남은 단계부터 잇습니다. 옵션과 저장소 설정 `flow.until` 이 모두 없으면 지금처럼 PR 에서 멈춥니다.

릴리즈 뒤에 실행할 명령과 스킬은 저장소 설정 `release.commands`, `release.skills` 에 적습니다. 처음이거나 내용이 바뀌었으면 전체를 보여 주고 확인받은 뒤에만 실행합니다.

## 변경 전후

| | 전 | 후 |
| --- | --- | --- |
| `run patch --until release` | `알 수 없는 명령: run` (exit 2) | 릴리즈까지 진행 |
| 릴리즈 생성에서 끊긴 뒤 같은 명령 | 해당 없음 | PR 1개, v0.3.3 하나로 이어서 완료 |
| `issue-version` 테스트 | 66개 통과 | 93개 통과 (기존 66개는 고치지 않음) |

원본: `.issue/620/evidence/before/run.txt`, `.issue/620/evidence/after/run.txt`, `.issue/620/evidence/after/tests.txt`

## 완료 기준

- [x] head 를 고정해 merge 하고 같은 버전의 태그와 릴리즈를 만든다. 직접 만든 커밋과 다르거나 버전 값 말고 다른 변경이 섞이면 멈춘다
- [x] 끊겨도 남은 단계부터 잇고 버전을 두 번 올리지 않는다
- [x] `release-check.sh` 가 실패하면 PR 을 만들지 않는다
- [x] check 가 실패한 버전 PR 은 merge 하지 않는다
- [x] 후속 명령이 실패해도 릴리즈는 성공으로 남고 `AFTER_STATUS=failed` 로 따로 알린다
- [x] 릴리즈 뒤 `release/vX.Y.Z` 를 로컬과 origin 에서 지운다. merge 된 PR 에 없는 커밋이 있으면 남긴다
- [x] 옵션이 없는 기존 흐름의 테스트가 그대로 통과한다

## 변경 파일

- `skills/issue-version/scripts/issue-version-run.mjs` (신규) — `run`, `after`, `cleanup`, `forget`
- `skills/issue-version/scripts/issue-version.mjs` — 명령 연결, 게시된 릴리즈의 태그를 되돌리지 않게 수정, 연결된 워크트리에서 릴리즈가 실패하던 경로 수정
- `skills/issue-version/references/until-release.md` (신규), `skills/issue-version/SKILL.md`, `skills/issue-start/references/flow-until.md`
- `tools/shared/issue-settings.mjs` — `release.commands`, `release.skills`
- `tools/shared/issue-exec.mjs` — PR check 판정을 옮겨 issue-merge 와 issue-version 이 같이 쓴다
- `docs/configuration.md`, `README.md`, `REVIEW.md`, ADR-019, 생성기로 만든 공유 사본과 capability bundle

## 검증

- 최종 코드 9c1237cd 로 전체 `release-check.sh` 를 한 번 돌렸습니다. 테스트 3,270개 중 3,268개 통과, 2개 건너뜀, 실패 0이고 `platform-table` 만 실패했습니다. `docs/platforms.md` 의 측정 기록이 낡아서이며 릴리즈 PR 에서 갱신합니다. 원본: `.issue/620/evidence/after/release-check.txt`
- 독립 리뷰의 마지막 결과는 critical 0 / high 0 / medium 0 / low 4 입니다
- merge, 태그, 릴리즈 경로는 가짜 `gh` 와 임시 저장소로만 확인했습니다. **실제 GitHub 에서 `run` 을 돌려 본 적은 없습니다**

## 남은 이슈

- samsara 저장소에서는 코드가 바뀔 때마다 `platform-table` 이 낡아 `release-check.sh` 가 실패합니다. 그러면 `run` 은 버전 PR 을 만들기 전에 멈춥니다. `docs/platforms.md` 를 기본 브랜치에 먼저 갱신해야 끝까지 갑니다
- check 가 통과를 두 번 확인한 뒤에야 등록되면 놓칠 수 있습니다. 필수 check 로 지정하면 GitHub 가 막습니다
- low: 릴리즈 생성과 조회가 모두 실패해 태그만 남으면 옵션 없는 `release` 는 막힙니다. `run <level> --until release` 로 이어 갈 수 있는데 오류 문구에 그 안내가 없습니다
- low: `VERSION_DRIFT` 로 멈췄을 때 문서가 가리키는 표가 origin 이 더 높은 버전인 경우를 설명하지 않습니다. 출력된 이유는 맞습니다
- low: 중첩 삼항 연산자 1곳, 쓰지 않는 import 1개
