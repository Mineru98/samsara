## 작업 요약

0.3.x 사용자가 문서만 보고 0.4.0 으로 올리고 선택 기능을 켤 수 있게 사용자 문서를 정리했습니다. 새 마이그레이션 가이드(`docs/migration-0.4.0.md`)를 썼습니다. README 에 상태 조회·복구, Worktrunk 선택 사용, 강제 범위와 한계, 신뢰 경계, 플랫폼별 확인 결과 절을 더했습니다. 스킬 문서에서 코드와 어긋난 곳을 고쳤습니다.

가이드의 업데이트와 되돌리기 절차는 격리 환경에서 실제로 돌렸습니다. 임시 `HOME`, 임시 저장소, 가짜 `gh` 를 써서 실제 `~/.claude`·`~/.codex`·`~/.issue` 와 GitHub 는 건드리지 않았습니다. 확인 항목 58개가 모두 통과했습니다.

## 완료 기준

| 기준 | 결과 | 근거 |
| --- | --- | --- |
| README 와 관련 스킬 문서가 0.4.0 동작과 일치한다 | 충족 | 읽기 전용 에이전트 대조 11건과 새 문서 사실 검토 18건을 반영했다. 문서의 하위 명령·오류 코드·설정 키·링크 504개를 코드와 기계 대조해 어긋남 0개(`after/doc-claims.txt`) |
| 마이그레이션 가이드대로 0.3.x 설정 환경에서 올렸을 때 기존 흐름이 동작한다 | 충족 | `after/migration/run.log` 의 확인 항목 58/58 |
| 강제 범위와 한계 절이 있다 | 충족 | README `SAMSARA 가 강제하는 범위와 한계`, `hook 과 환경 준비의 신뢰 경계` |
| 플랫폼별 설치·실행 확인 결과는 실제 실행한 것만(T40) | 충족 | README `플랫폼별 설치·실행 확인 결과` 표, 16 보고서 T40 행. 실행하지 않은 것은 미확인과 사유로 남김 |

## 격리 마이그레이션 실험

`run.sh <work> <repo> a31c2c8` 가 아래 순서를 돌립니다. 0.4.0 은 릴리즈 전이라 실험용 사본에서만 버전 소스 7곳을 0.4.0 으로 올려 업데이트를 흉내 냈습니다.

1. 로컬 마켓플레이스로 v0.3.15 설치(Claude Code 2.1.333, Codex CLI 0.172.0)
2. 0.3.x 형식의 사용자·저장소 설정으로 0.3.15 의 `base`·`fetch`·`worktree`·`guard`·`evidence-commit`
3. `claude plugin update`, `codex plugin add` 로 0.4.0. 설치본 `hooks.json` 명령 실행
4. 0.3.15 가 만든 워크트리에서 0.4.0 의 `guard`·`commit-check`·`issue-end context`·`evidence-commit`, 새 워크트리 생성, `issue-merge deps`·`ci`
5. `operations`·`worktrees`·`locks`·`doctor --offline`
6. 설정 쓰기 뒤 기존 키 보존(hook 은 `cli`·`schemaVersion`·`updatedAt` 만 더함)
7. `git.provider: auto` 를 남긴 채 가이드의 되돌리기 명령 그대로 0.3.15 재설치, 0.3.15 의 `base`·`fetch`·`worktree`·`guard`

## 플랫폼별 확인 결과 (T40)

| 플랫폼 | 결과 |
| --- | --- |
| Linux aarch64 · Claude Code 2.1.333 | 확인. 설치·업데이트·제거·재설치와 스크립트·hook 명령 실행 |
| Linux aarch64 · Codex CLI 0.172.0 | 확인. 설치·갱신·제거·재설치 |
| 실제 세션 안의 hook 실행, Codex `/hooks` 신뢰 | 미확인. 로그인된 대화형 세션이 필요 |
| GitHub 원본 마켓플레이스 | 미확인. 0.4.0 릴리즈 전 |
| Grok Build | 미확인. 이 기계에 Grok CLI 없음 |
| macOS · Windows | 미확인. 실행 환경 없음 |

T40 상태는 not-run 그대로 두고 Actual Result 에 이번 실측을 적었습니다.

## 변경 파일

- `docs/migration-0.4.0.md` 새 사용자 문서. 업데이트, 그대로인 것과 바뀌는 것, 설정 변화, 상태 조회와 복구, Worktrunk, 되돌리기, 확인 결과
- `README.md` 현재 릴리즈 표기(v0.3.8 → v0.3.15 와 0.4.0 설명), `wt` 최소 버전 0.81.0, 설정 저장 경로 예외, 새 절 다섯 개, 버전 파일 수 8 → 7
- `docs/architecture/0.4.0/16-test-status-report.md` T40 행만. T32·T56 행은 #339 범위라 건드리지 않음
- `skills/issue-create/references/create-and-handoff.md`, `label-audit.md` 필수인 `--duplicate-review-file` 을 예시에 넣음(없으면 exit 2 를 실행으로 확인), 라벨 오류 문구를 코드와 맞춤
- `skills/issue-version/SKILL.md` 버전 파일 수 6 → 7(`VERSION_SOURCES`)
- `skills/issue-start/references/worktree.md` `autoSetup`·`hooksEnabled` 를 따로 켠다는 점
- `skills/issue-merge/references/inventory.md` bare 저장소의 `merge.noCi` 위치
- `skills/herdr-orch/SKILL.md`, `references/codex.md` 없어진 `dev/0.4.0-alpha` 예시를 일반화

`skills/issue-merge/references/verify-and-close.md` 는 #339 가 고치는 파일이라 건드리지 않았습니다.

## 검증

- 전체 회귀 `sh .issue/219/evidence/regression.sh`(`git ls-files '*.test.mjs'` 54개 파일): 876건 중 865 통과, 실패 0, skip 11. skip 은 실제 `wt` 가 없어 돌지 않은 Worktrunk 테스트 10건과 `pwsh` 테스트 1건. 이 PR 은 `.md` 만 바꿔서 제품 코드는 `a31c2c8` 그대로
- `check-shared` exit 0, `build-phase-capability-bundle --check` exit 0, `verify-distribution` pass 11 · fail 0 · not-run 2(T40)
- 격리 마이그레이션 실험 58/58
- 문서 대조 검사 `doc-claims.mjs` 504개 주장 어긋남 0. 일부러 틀린 문서 5건은 모두 잡는 것을 확인
- 코드 리뷰(`issue-review`)는 건너뜀. ocr 기준 리뷰 대상 파일이 0개(변경 10개 모두 `.md`)라서다. 대신 구현과 분리된 읽기 전용 에이전트 두 번으로 문서 사실 검토를 했다

## 증거 원본

- [before/state.txt](https://github.com/Mineru98/samsara/blob/main/.issue/220/evidence/before/state.txt) 변경 전 README 버전 줄, 관련 용어 0건, 마이그레이션 문서 없음
- [after/migration/run.sh](https://github.com/Mineru98/samsara/blob/main/.issue/220/evidence/after/migration/run.sh), [fake-gh.sh](https://github.com/Mineru98/samsara/blob/main/.issue/220/evidence/after/migration/fake-gh.sh), [run.log](https://github.com/Mineru98/samsara/blob/main/.issue/220/evidence/after/migration/run.log)
- [after/regression.txt](https://github.com/Mineru98/samsara/blob/main/.issue/220/evidence/after/regression.txt)
- [after/doc-claims.mjs](https://github.com/Mineru98/samsara/blob/main/.issue/220/evidence/after/doc-claims.mjs), [doc-claims.txt](https://github.com/Mineru98/samsara/blob/main/.issue/220/evidence/after/doc-claims.txt)

캡처 이미지는 없습니다. 문서만 바뀐 이슈라 화면 비교가 의미가 없어서, 변경 근거를 위 텍스트 증거로 남겼습니다.

## 남은 이슈

- #339 와의 순서. close 에 통합 검증 실패를 기록하는 새 플래그는 이 리포트 시점에 main 에 들어오지 않아(`origin/main` 은 `a31c2c8` 위에 이 이슈의 증거 미러 커밋만 있음) 사용자 문서에 쓰지 않았습니다. #339 가 먼저 merge 되면 실제 옵션 이름을 확인해 반영합니다.
- 이슈 코멘트의 "같은 승인 레코드로 merge 를 다시 부르면 `PR_NOT_OPEN`" 은 코드와 다릅니다. PR 이 이미 MERGED 면 merge 를 다시 부르지 않고 `reconciled: true` 로 끝나고, `PR_NOT_OPEN` 은 merge 없이 닫힌 PR 에서만 나옵니다(`issue-merge-guard.test.mjs` T43). 문서는 코드대로 적었습니다.
- 제품 코드라 고치지 않은 것. `issue-start.mjs --help` 에 `overview`·`status`·`phase` 가 없고, `issue-end`·`issue-merge` 의 `--help` 에 `phase` 가 없습니다. `issue-version.mjs --help` 는 "6개 파일" 이라고 출력하지만 실제 버전 소스는 7개입니다.
- 스킬 문서의 `migrate-skill-agent.sh` 는 플러그인 밖의 외부 스킬이라 그대로 두었습니다.
