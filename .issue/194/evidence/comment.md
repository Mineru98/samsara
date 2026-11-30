## 작업 요약

0.4.0 요구사항(`.omc/architectures/0.4.0.md` 7장 Phase 0)과 현재 구현을 대조한 결과를 `docs/architecture/0.4.0/` 에 문서 14개로 남겼습니다. 후속 0.4.0 이슈가 범위와 근거를 정할 때 이 문서를 인용하면 됩니다. 코드·설정·원격 상태는 바꾸지 않았습니다.

분석 기준은 `main` `58c9350` 입니다. 코드가 마지막으로 바뀐 커밋은 `d874fe8` (#253) 입니다. 처음에는 `c76d83a`(v0.3.15)에서 분석했고, 오케스트레이터 요청에 맞춰 두 가지를 반영해 다시 확인했습니다. 하나는 0.3.11~0.3.15 계약(merge 일괄 승인, `merge.autoProceed`, `merge.noCi`/`ciGate`, attribution 금지, issue-watch watchdog, herdr 착수 연동, cleanup 원격 작업 브랜치 삭제)입니다. 다른 하나는 #256·#257·#259 등 새로 등록된 0.4.0 이슈입니다.

## 변경 전후

화면이 없는 문서 이슈라 캡처 대신 텍스트 증거를 남겼습니다.

| 전 | 후 |
| --- | --- |
| `docs/architecture/0.4.0` 없음 ([before/state.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/194/evidence/before/state.txt)) | 7.6 산출물 13종 + 색인 README ([after/state.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/194/evidence/after/state.txt)) |

## 핵심 발견

1. 7.3 A~H 중 new-feature 는 없습니다. 워크트리 수명주기는 기능이 모두 있고, 정책과 실행을 나누는 경계가 없습니다(A: requires-refactoring).
2. 설치된 플러그인 v0.3.15 에는 `tools/issue-ontology/node_modules` 가 없습니다. 그래서 `gateAction` 이 `ok: true, skipped: true` 를 돌려주고, ontology guard 가 꺼진 채 동작합니다. 실측한 결과입니다(R-01, 이제 #261).
3. `merge`, `close`, `cleanup`, `resolve --push` 를 직접 호출하면 phase 의 승인·checkpoint 검사가 빠집니다(D, R-02). 0.3.11~0.3.15 의 일괄 승인·autoProceed 결속과 #253 의 dry-run·HEAD 결속도 phase 안에만 있습니다.
4. `worktree --dry-run` 이 `.issue/settings.json`, `.gitignore`, `~/.issue/settings.json` 을 씁니다. 임시 저장소에서 재현했습니다(B).
5. `merge-candidates.py` 는 로컬 git 조회가 실패하면 미push·dirty 검사를 건너뜁니다. 또 `merge.noCi` 를 읽지 않아서 issue-merge 의 `ciGate` 와 판정이 다릅니다(G).
6. 0.3.11~0.3.15 계약은 0.4.0 의 승인 레코드·설정 저장·cleanup 재구성 과정에서 잃기 쉽습니다. 계약별 코드 위치와 회귀 기준을 `02` 7절과 R-28 에 정리했습니다.

## 변경 파일

- `docs/architecture/0.4.0/README.md`. 분석 기준 정보(SHA, 도구 버전, OS, 라이선스)와 색인.
- `01-as-is-architecture.md` ~ `13-phase-acceptance-criteria.md`. 7.6 산출물 13종. 7.3 A~H 는 `07-gap-analysis.md` 에 있고, 각 표에 "0.3.11~0.3.15 영향" 행이 있습니다.

## 완료 기준 대조

| 완료 기준 | 결과 | 근거 |
| --- | --- | --- |
| 7.6 의 13개 산출물이 `docs/architecture/0.4.0/` 에 커밋 | 충족 | README 산출물 표, acceptance-check `deliverable` 13건 ok |
| 7.3 A~H 각 항목에 구현 파일·함수·현재 계약·분류·검증 방법 | 충족 | `07-gap-analysis.md`, acceptance-check 필드 40건 ok |
| 기준선 테스트 보고에 명령·exit code, 미실행 표시 | 충족 | `08-baseline-test-report.md` (21개 파일 행, 검사 2개, 미실행 표, 처음 기준과의 차이) |
| 백로그 의존 관계에 cycle 없음 | 충족 | `backlog-dag-check` exit 0, `cycle: none` (열린 0.4.0 이슈 38개 전부, edges 96, 닫힌 외부 선행 7개) |
| 코드·설정·원격 상태 변경 없음 | 충족 | `git diff --name-only origin/main...HEAD` 가 `docs/architecture/0.4.0/` 만 포함. 증거는 `.issue/194/evidence/` |

## 검증

- 기준선 테스트(`7d6b1b8`, 문서·증거 외 파일은 `main` `58c9350` 과 같음): 추적 중인 `*.test.mjs` 21개를 파일 단위 `node --test` 로 실행했습니다. 20개 exit 0, 212건 중 209건이 통과했습니다. 실패 3건은 `tools/issue-ontology/ontology.test.mjs` 이고 원인은 `ajv` 미설치입니다. `npm ci` 를 하고 git 저장소로 만든 사본에서는 7/7 이 통과했습니다. `check-shared.sh` 와 번들 `--check` 는 exit 0 입니다. 처음 기준 `c76d83a` 의 결과는 209/206/3 이었고, 차이는 #253 이 추가한 phase-auto 테스트 3건입니다. 원본은 [baseline-tests.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/194/evidence/after/baseline-tests.txt), [baseline-ontology-with-deps.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/194/evidence/after/baseline-ontology-with-deps.txt), [baseline-tests-c76d83a.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/194/evidence/after/baseline-tests-c76d83a.txt) 입니다.
- 완료 기준 기계 검사: [acceptance-check.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/194/evidence/after/acceptance-check.txt) 77건 ok, exit 0.
- 백로그 DAG: [backlog-dag-check.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/194/evidence/after/backlog-dag-check.txt).
- 코드 리뷰: `ocr delegate preview` 기준 리뷰 대상 파일이 0개입니다(변경 파일이 전부 `.md`, unsupported_ext). 그래서 `issue-review skip` 으로 기록했습니다. 대신 구현 맥락을 받지 않은 별도 에이전트가 두 번 문서 주장을 코드·git 이력·이슈 본문과 대조했습니다. 1차 지적 10건(테스트 합계 오기, G절 과장, 줄 번호)은 `e2eed77` 에서 반영했습니다. 2차 지적 8건(분석 중 등록된 #260~#264 누락, 닫힌 #231, 줄 번호, PR 대응 표기)은 `276c5ef` 에서 반영했습니다.
- 외부 사실: Worktrunk v0.83.0 `MIT OR Apache-2.0`, GitButler release/0.23.5 FSL-1.1-MIT 는 `gh` 로 원문을 다시 확인했습니다. Worktrunk 는 이 기계에 설치되어 있지 않아서, capability 표는 "문서 확인, 로컬 미검증" 으로 표시했습니다.

## 남은 이슈

처음 남긴 후속 등록 후보 중 정규식·없는 파일 참조·model 누락은 #260 으로, ontology fail-open 은 #261 로 등록됐습니다. 미대응 설계 백로그 GIT-05·33·34 는 #262·#263·#264 로, #222←#221 선행도 반영됐습니다. 남은 것은 다음과 같습니다. 모두 이 이슈의 완료 기준과는 무관합니다.

- 설계 백로그 GIT-30(Restack·Retargeting)과 GIT-32(Provider 계약·회귀 테스트)는 독립 이슈가 없습니다. 판단은 `12-backlog.md` 에 적었습니다.
- `merge-candidates.py` 와 `gh-env.{sh,ps1,py,mjs}` 에 테스트가 없습니다(`07` 후속 목록 5).
