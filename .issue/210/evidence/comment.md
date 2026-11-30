## 작업 요약

`git.provider` 를 worktrunk 로 두면 issue-start 가 같은 워크트리 계획을 Worktrunk(`wt`)로 실행하고, 결과를 native 와 같은 계약으로 검증합니다. 설정이 없거나 native 면 출력과 동작이 지금과 같습니다.
지금까지는 이 설정을 아무 데서도 읽지 않아 worktrunk·auto 로 두어도 native 로 만들어졌습니다(before 증거).
Provider 는 실행 전에 고르고 Journal 에 남깁니다. 실행이 시작된 뒤의 실패는 native 로 다시 만들지 않고 재조정(#205)으로 넘깁니다.

## 변경 전후

| 상황 | 전 | 후 |
| --- | --- | --- |
| `git.provider` 없음·native | native 생성, 출력 3키 | 같음. wt 를 부르지도 않음 |
| worktrunk, wt 없음 | native 로 그냥 생성 (exit 0) | 아무것도 만들지 않고 `PROVIDER_HOLD=PROVIDER_UNAVAILABLE` · **exit 8** |
| auto, wt 없음 | native 로 그냥 생성 | 실행 전 native 대체, stderr·Journal 에 사유, `PROVIDER=native` |
| worktrunk·auto, wt v0.83.0 있음 | native 로 생성 (upstream `origin/main`) | Worktrunk 로 생성, `PROVIDER=worktrunk` (upstream 없음, T64) |
| 전체 테스트, wt 없음 | 559 통과 | 580 중 574 통과, **6 not-run** (실패 0) |
| 전체 테스트, 실제 wt v0.83.0 | 미측정 (실행 경로 없음) | **580 통과** |

원본: [before/provider-ignored.txt](https://github.com/Mineru98/samsara/blob/main/.issue/210/evidence/before/provider-ignored.txt) · [after/provider-selection.txt](https://github.com/Mineru98/samsara/blob/main/.issue/210/evidence/after/provider-selection.txt) · [before/tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/210/evidence/before/tests.txt) · [after/tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/210/evidence/after/tests.txt) · [after/tests-wt.txt](https://github.com/Mineru98/samsara/blob/main/.issue/210/evidence/after/tests-wt.txt) · 재현 스크립트 [provider-mode-check.mjs](https://github.com/Mineru98/samsara/blob/main/.issue/210/evidence/provider-mode-check.mjs)

## 완료 기준 대응

| 기준 | 근거 테스트 | 결과 |
| --- | --- | --- |
| T02·T03 계약 일치 | `T02·T03·T47 [native / worktrunk(scripted) / worktrunk(real)]` 가 같은 기대값 객체로 통과. CLI `T02 [real]` | 통과 (real 은 wt 있을 때) |
| T65 기대 base SHA | `T65 [*]`. 받아온 뒤 원격 ref 를 옮겨도 Worktrunk 는 `--base <SHA>` 로 기대 SHA 에서 만든다. native 는 성공으로 보지 않는다 | 통과 |
| T64 upstream 차이 | `T64`. native 신규 브랜치는 `origin/main`, Worktrunk 는 없음. 04 문서 `upstream 차이 (T64)` 에 기록 | 통과·문서화 |
| T07 실행 중 실패 | provider `T07·T38` (exit≠0, 사람용 출력, 스키마 3, 시간 초과) + CLI `T07` (실패 → exit 7 재조정 → `--recover`, wt switch 1회, 워크트리 1개) | 통과 |
| T38·T46 JSON | `T07·T38`, `T46`, `T38·T46 [real]` | 통과 |
| T47 브랜치 보존 | 계약 묶음의 제거 단계, `branch_outcome=deleted` 를 실패로 보는 테스트 | 통과 |
| T15·T62 설정·hook 우회 | 가짜 wt 로 인자·환경 고정(`--config <빈 파일>`, `WORKTRUNK_*` 제거, `--no-hooks`, `--yes`·force 없음) + 실제 wt 대조군(사용자 hook·승인된 저장소 hook·경로 템플릿·`delete-branch=true`·`list.json-schema=1` 이 대조군에서는 적용됨)에서 정책 유지 | 통과 |
| T01·T67 native 무변화 | CLI `T01·T67` (미설정과 native 의 stdout·stderr 동일, wt 호출 0), 기존 테스트 559건 유지 | 통과 |
| wt 없으면 not-run | wt 없이 실행 시 6건이 `# not-run: Worktrunk(wt) 없음` skip, pass 로 세지 않음 | 확인 |

## 결정

- 실행 전 native 대체를 허용하는 명시적 정책은 `auto` 하나로 두었습니다. 별도 `git.fallback` 키는 설계 22.3(같은 기능을 두 설정으로 제어하지 않는다)에 따라 만들지 않았습니다. ADR-010 을 accepted 로 갱신했습니다.
- 신규 브랜치 upstream 은 Provider 마다 달라 계약에 넣지 않았고 문서에 적었습니다. 10단계 `git push -u` 가 다시 잡으므로 차이는 첫 push 전 `issue-end context` 의 `upstream`·`ahead` 에만 보입니다.
- 이슈 메타데이터는 별도 실패 검사를 넣지 않았습니다. 넣으면 기존 #294 계약(워크트리 쪽 `.issue` 가 링크면 건너뛰고 성공)이 깨집니다. 완결성은 #205 Journal·재조정(`copy-issue-metadata`)이 지킵니다.
- issue-merge cleanup(0.3.15 원격 브랜치 삭제 포함)은 건드리지 않았습니다. Provider 제거 통합은 #256 입니다. cleanup 테스트는 회귀로 그대로 통과합니다.

## 변경 파일

- `tools/shared/worktree-provider.mjs` WorktrunkProvider, `selectProvider`·`providerFor`, 두 Provider 공통 postcondition(저장소·경로·브랜치·기대 SHA·upstream), JSON 파서
- `tools/shared/issue-journal.mjs` `providerSelection` 기록 필드
- `skills/issue-start/scripts/issue-start.mjs` 실행 전 선택, exit 8, 확정할 수 없는 실패를 recovery-required 로
- 테스트 `worktree-provider.test.mjs`, `issue-start-worktree.test.mjs`
- 문서 `docs/architecture/0.4.0/04`·`02`·`11`·`13`, `skills/issue-start/references/worktree.md`, `SKILL.md`
- 사본·번들은 `build-shared-modules.mjs`·`build-phase-capability-bundle.mjs` 로 생성

## 검증

- `node --test skills/*/scripts/*.test.mjs tools/shared/*.test.mjs scripts/*.test.mjs hooks/*.test.mjs` wt 없이 574/580 통과·6 not-run, `SAMSARA_TEST_WT=<wt v0.83.0>` 로 580/580
- `sh scripts/check-shared.sh`, `node scripts/build-phase-capability-bundle.mjs --check` 통과
- 실제 wt 는 공식 릴리즈 v0.83.0 aarch64 바이너리(sha256 `f1654092…`, 04 문서 값과 같음)를 작업 폴더에 받아 경로로만 실행했습니다. 전역 설치는 하지 않았습니다
- 코드 리뷰(분리된 서브에이전트, 3회): critical 0 / high 0 / medium 0 / low 3. 1·2차의 medium(시간 초과 판정)은 고쳐서 반영했습니다. [review.json](https://github.com/Mineru98/samsara/blob/main/.issue/210/evidence/review.json)

## 남은 이슈

- (low) 제거 실패 뒤 브랜치 소실을 다루는 새 테스트는 가짜 wt 가 워크트리를 먼저 지우는 형태라, 브랜치 검사 자체를 가려내지 못합니다. 워크트리를 남긴 채 브랜치만 지우는 시나리오와 제거 시간 초과 테스트가 필요합니다
- (low) 생성 시간 초과 직후 흔적이 없을 때 Journal 이 recovery-required 로 남는지를 issue-start 수준에서 고정하는 테스트가 없습니다. 시간 초과(120초)를 테스트에서 줄일 경로가 없어서입니다
- (low) 메타데이터 완결성은 위 결정대로 Journal·재조정에 맡겼습니다
