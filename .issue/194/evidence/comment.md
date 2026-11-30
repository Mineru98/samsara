## 작업 요약

0.4.0 요구사항(`.omc/architectures/0.4.0.md` 7장 Phase 0)과 현재 구현(`c76d83a`, v0.3.15)을 대조한 결과를 `docs/architecture/0.4.0/` 에 문서 14개로 남겼습니다. 후속 0.4.0 이슈가 범위와 근거를 정할 때 이 문서를 인용하면 됩니다. 코드·설정·원격 상태는 바꾸지 않았습니다.

## 변경 전후

화면이 없는 문서 이슈라 캡처 대신 텍스트 증거를 남겼습니다.

| 전 | 후 |
| --- | --- |
| `docs/architecture/0.4.0` 없음 ([before/state.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/194/evidence/before/state.txt)) | 7.6 산출물 13종 + 색인 README ([after/state.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/194/evidence/after/state.txt)) |

## 핵심 발견

1. 7.3 A~H 중 new-feature 는 없습니다. 워크트리 수명주기는 기능이 모두 있고, 정책과 실행을 나누는 경계가 없습니다(A: requires-refactoring).
2. 설치된 플러그인 v0.3.15 에는 `tools/issue-ontology/node_modules` 가 없습니다. 그래서 `gateAction` 이 `ok: true, skipped: true` 를 돌려주고, ontology guard(증거 완결성·선행 이슈 확인 포함)가 꺼진 채 동작합니다. 실측한 결과입니다(Risk R-01).
3. `merge`, `close`, `cleanup`, `resolve --push` 를 직접 호출하면 phase 의 승인·checkpoint 검사가 빠집니다(D, R-02).
4. `worktree --dry-run` 이 `.issue/settings.json`, `.gitignore`, `~/.issue/settings.json` 을 씁니다. 임시 저장소에서 재현했습니다(B).
5. `merge-candidates.py` 는 로컬 git 조회가 실패하면 미push·dirty 검사를 건너뛰고 MERGE 로 판정할 수 있습니다(G).
6. 백로그에 대응한 0.4.0 이슈 27개(#194 포함)의 의존 관계에 cycle 이 없습니다. 설계 백로그 중 GIT-05, 30, 32, 33, 34 는 대응하는 독립 이슈가 없습니다.

## 변경 파일

- `docs/architecture/0.4.0/README.md`. 분석 기준 정보(SHA, 도구 버전, OS, 라이선스)와 색인.
- `01-as-is-architecture.md` ~ `13-phase-acceptance-criteria.md`. 7.6 산출물 13종. 7.3 A~H 는 `07-gap-analysis.md` 에 있습니다.

## 완료 기준 대조

| 완료 기준 | 결과 | 근거 |
| --- | --- | --- |
| 7.6 의 13개 산출물이 `docs/architecture/0.4.0/` 에 커밋 | 충족 | README 산출물 표, acceptance-check `deliverable` 13건 ok |
| 7.3 A~H 각 항목에 구현 파일·함수·현재 계약·분류·검증 방법 | 충족 | `07-gap-analysis.md`, acceptance-check 필드 40건 ok |
| 기준선 테스트 보고에 명령·exit code, 미실행 표시 | 충족 | `08-baseline-test-report.md` (21개 파일 행 + 검사 2개 + 미실행 표) |
| 백로그 의존 관계에 cycle 없음 | 충족 | `backlog-dag-check` exit 0, `cycle: none` (nodes 27, edges 64) |
| 코드·설정·원격 상태 변경 없음 | 충족 | `git diff --name-only origin/main...HEAD` 가 `docs/architecture/0.4.0/` 와 이 이슈의 증거 `.issue/194/evidence/` 만 포함 |

## 검증

- 기준선 테스트: 추적 중인 `*.test.mjs` 21개를 파일 단위 `node --test` 로 실행했습니다. 20개 exit 0, 209건 중 206건이 통과했습니다. 실패 3건은 `tools/issue-ontology/ontology.test.mjs` 이고 원인은 `ajv` 미설치입니다. 같은 커밋을 `npm ci` 하고 git 저장소로 만든 사본에서는 7/7 이 통과했습니다. `check-shared.sh` 와 번들 `--check` 는 exit 0 입니다. 원본은 [baseline-tests.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/194/evidence/after/baseline-tests.txt), [baseline-ontology-with-deps.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/194/evidence/after/baseline-ontology-with-deps.txt) 입니다.
- 완료 기준 기계 검사: [acceptance-check.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/194/evidence/after/acceptance-check.txt) 77건 ok, exit 0.
- 백로그 DAG: [backlog-dag-check.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/194/evidence/after/backlog-dag-check.txt).
- 코드 리뷰: `ocr delegate preview` 기준 리뷰 대상 파일이 0개입니다(14개 모두 `.md`, unsupported_ext). 그래서 `issue-review skip` 으로 기록했습니다. 대신 구현 맥락을 받지 않은 별도 에이전트가 문서 주장 약 70개를 코드와 대조했습니다. 지적 10건(테스트 합계 197→209 오기, G절 "조회 실패 경로 3개" 과장, 줄 번호 6곳 등)은 `e2eed77` 에서 모두 반영했습니다.
- 외부 사실: Worktrunk v0.83.0 `MIT OR Apache-2.0`, GitButler release/0.23.5 FSL-1.1-MIT 는 `gh` 로 원문을 다시 확인했습니다. Worktrunk 는 이 기계에 설치되어 있지 않아서, capability 표는 "문서 확인, 로컬 미검증" 으로 표시했습니다.

## 남은 이슈

이 이슈의 완료 기준과는 무관합니다. Phase 0 은 원격 이슈를 만들지 않으므로 후속 등록 후보로만 남깁니다.

- 이슈 번호 정규식 3종 불일치. `guard` 가 `-` 앞자리를 허용합니다(07 7.2 표).
- `issue-tracker.mjs` 머리 주석과 `provider-settings.md` 가 없는 파일(`tools/issue-tracker.mjs`, `scripts/sync-shared.sh`)을 가리킵니다.
- `agents/yamato-merge-resolver.toml` 에 `model` 줄이 없습니다.
- ontology guard fail-open 과 플러그인 배포의 `ajv` 부재. #206 범위에 넣거나 별도로 등록할 대상입니다.
- 설계 백로그 GIT-05, GIT-33, GIT-34 의 독립 이슈 등록 여부. 문서 `12-backlog.md` 에 판단을 적었습니다.
- #222 선행에 #221 추가를 권합니다(`12-backlog.md` "설계 DAG 와 다른 점").
