## 작업 요약

브랜치 이름에서 이슈 번호를 읽는 세 곳(guard, `inferIssue`, `merge-candidates.py`)을 `inferIssue` 규칙 하나로 맞췄습니다. 이 규칙은 숫자 앞에 `/`·`_`·문자열 시작만 인정합니다. `worktree-cc-20260726-044434` 같은 타임스탬프 브랜치를 이슈 브랜치로 잘못 보는 사고를 막으려고 원래 이렇게 정해 둔 규칙입니다.
없는 파일(`tools/*.mjs`, `scripts/sync-shared.sh`, `scripts/test-tracker.mjs`)을 가리키던 공유 모듈 머리 주석과 `provider-settings.md` 를 실제 사본 목록으로 고쳤습니다. `yamato-merge-resolver.toml` 에는 codex 사다리 1단계 값(`gpt-6.1-sol` / `medium`)을 다른 세 toml 과 같은 형식으로 넣었습니다.

## 변경 전후

화면 변경이 없는 스크립트·문서 작업이라 캡처 대신 판정표와 명령 출력을 남깁니다. 아래 표는 임시 저장소의 링크드 워크트리에서 실제 `guard` CLI 를 돌려 만든 결과입니다.

| 브랜치 | 전: guard / inferIssue / merge-candidates | 후: guard / inferIssue / merge-candidates |
| --- | --- | --- |
| `worktree-cc-20260726-044434` | **true** / null / null (불일치) | false / null / null |
| `worktree-cc-20260726-044434-14199` | **true** / null / null (불일치) | false / null / null |
| `feat/123-x` | true / 123 / 123 | true / 123 / 123 |
| `fix/12_y` | true / 12 / **null** (불일치) | true / 12 / 12 |
| `chore/7` | true / 7 / **null** (불일치) | true / 7 / 7 |
| `fix/260-issue-260` | true / 260 / 260 | true / 260 / 260 |
| `feat/no-number` | false / null / null | false / null / null |

| 항목 | 전 | 후 |
| --- | ---: | ---: |
| 없는 파일 참조 줄 수 (`git grep`, `.issue` 제외) | 31 | **0** |
| `model` 을 가진 `agents/*.toml` | 3 / 4 | **4 / 4** |

원본: [전 판정표](https://github.com/Mineru98/samsara/blob/main/.issue/260/evidence/before/inference-table.md) · [후 판정표](https://github.com/Mineru98/samsara/blob/main/.issue/260/evidence/after/inference-table.md) · [전 참조 목록](https://github.com/Mineru98/samsara/blob/main/.issue/260/evidence/before/dangling-refs.txt) · [후 toml model](https://github.com/Mineru98/samsara/blob/main/.issue/260/evidence/after/toml-model.txt)

## 변경 파일

- `skills/issue-start/scripts/issue-start.mjs` 의 guard 는 별도 정규식 대신 `inferIssue(branch) !== null` 로 판정합니다.
- `skills/herdr-orch/scripts/merge-candidates.py` 의 `issue_no` 는 `inferIssue` 와 같은 정규식을 씁니다. 숫자는 `[0-9]` 로 한정해 Python `\d` 가 유니코드 숫자를 받는 차이도 없앴습니다.
- `scripts/issue-number-inference.test.mjs` 를 새로 넣었습니다. 표본 8개에서 `inferIssue` 네 사본, `merge-candidates.py` 의 `issue_no`, 실제 guard CLI 결과가 같은지 봅니다.
- `issue-tracker.mjs`·`issue-docs.mjs`·`issue-media.mjs`(각 4벌), `issue-phase-contract.mjs`(3벌)의 머리 주석과 `skills/issue-create/references/provider-settings.md` 의 참조를 고쳤습니다.
- `agents/yamato-merge-resolver.toml` 에 `model` 과 `model_reasoning_effort` 를 넣었고, `skills/issue-merge/SKILL.md` 의 "model 없음" 설명도 맞췄습니다. 실행 모델은 여전히 `resolver ladder` 가 정합니다. 사다리 코드는 toml 의 `model` 을 읽지 않습니다.
- 위 파일 변경에 따라 capability bundle 세 벌을 `build-phase-capability-bundle.mjs` 로 다시 만들었습니다.

## 검증

- 새 테스트를 변경 전 코드에 돌리면 실패합니다([출력](https://github.com/Mineru98/samsara/blob/main/.issue/260/evidence/before/tests-new-on-old-code.txt)). 변경 후에는 통과합니다([출력](https://github.com/Mineru98/samsara/blob/main/.issue/260/evidence/after/tests-new.txt)). 아랍 숫자 표본은 `merge-candidates.py` 만 되돌린 상태에서 실패하는 것을 따로 확인했습니다.
- 전체 `node --test $(git ls-files '*.test.mjs')` 213/213 통과. `sh scripts/check-shared.sh` 통과. `node scripts/build-phase-capability-bundle.mjs --check` 통과(closure 43/43). [출력](https://github.com/Mineru98/samsara/blob/main/.issue/260/evidence/after/checks.txt)
- 별도 서브에이전트 코드 리뷰 2회. 1회차 low 1건(Python `\d` 의 유니코드 숫자)은 고쳤습니다. 최종 결과는 critical 0 / high 0 / medium 0 / low 3 입니다. [review.json](https://github.com/Mineru98/samsara/blob/main/.issue/260/evidence/review.json)

## 남은 이슈

- 리뷰 low 3건은 모두 공유 모듈 사본(`issue-docs`·`issue-tracker`·`issue-phase-contract`)이 같은지 검사하는 곳이 없다는 지적입니다. 이번 변경이 만든 결함이 아니고, 열려 있는 [#196 공통 모듈 단일 원본화와 drift 검증 범위 확대](https://github.com/Mineru98/samsara/issues/196)가 그대로 다루므로 새 후속 이슈는 만들지 않았습니다.
- guard 는 이제 `fix/issue-260` 처럼 번호 앞이 `-` 인 브랜치를 무확인 커밋 대상으로 보지 않습니다. 의도한 통일입니다. 스킬이 만드는 브랜치(`fix/260-...`)는 영향이 없습니다.
