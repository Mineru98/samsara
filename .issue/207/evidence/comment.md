## 작업 요약

Worktrunk(`wt`)를 선택적 Provider 로 붙이기 전에, 설치된 버전이 실제로 무엇을 지원하는지 판정하는 코드와 실측 근거를 만들었습니다.
공식 릴리즈 바이너리 v0.80.0 ~ v0.83.0 을 임시 저장소에서 같은 시나리오로 실행했고, 최소 지원 버전을 **v0.81.0** 으로 정했습니다. v0.80.0 은 SAMSARA 경로를 지키는 데 필요한 `switch --path` 를 exit 2 로 거부합니다.
판정 결과는 `tools/shared/worktree-provider.mjs` 의 `worktrunkDetection.detect()`·`capabilities()` 가 돌려주고, CLI 점검 hook 의 `wt` 최소 버전도 같은 상수를 읽습니다.

## 변경 전후

화면 변경이 없어서 캡처 대신 실행 로그를 남깁니다.

| 항목 | 전 (582b5c9) | 후 (59602de) |
| --- | ---: | ---: |
| Worktrunk 판정 코드 | 없음 | **`detect`·`capabilities`·`parseWorktrunkListJson`** |
| 04 매트릭스의 로컬 검증 | 미실행 | **4개 버전 실측, 항목별 명령·exit·출력 기록** |
| check-cli 의 `wt` 최소 버전 | 없음 | **0.81.0** |
| `worktree-provider.test.mjs` | 10 / 10 | **16 / 16** |
| `check-cli.test.mjs` | 28 / 28 | **30 / 30** |
| 추적 테스트 전체 (`wt` 없는 PATH, T01) | 32개 파일, 361 / 361 | **32개 파일, 369 / 369** |

버전별 실측 판정 (원본: `docs/architecture/0.4.0/worktrunk-probe/v<버전>.json`)

| 항목 | v0.80.0 | v0.81.0 | v0.82.0 | v0.83.0 |
| --- | --- | --- | --- | --- |
| 생성·base ref·사용자 지정 경로 | unknown (`--path` exit 2) | supported | supported | supported |
| 기존 브랜치·원격 브랜치·재사용 | unknown | supported | supported | supported |
| JSON 출력, list 스키마 2 | 스키마 2 만 확인 | supported | supported | supported |
| hook 억제 (`--yes` 대조 실험) | unknown | supported | supported | supported |
| 브랜치 보존·foreground 제거 | unknown | supported | supported | supported |
| exit code (0 / 1 / 2) | 사용법 오류 2 만 확인 | supported | supported | supported |
| dry-run, detached 생성, 구조화 오류 | unsupported | unsupported | unsupported | unsupported |

원본 로그는 [after/probe-summary.txt](https://github.com/Mineru98/samsara/blob/main/.issue/207/evidence/after/probe-summary.txt), [after/tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/207/evidence/after/tests.txt), [after/t01-all-tests.tsv](https://github.com/Mineru98/samsara/blob/main/.issue/207/evidence/after/t01-all-tests.tsv), [after/detect-real-binaries.txt](https://github.com/Mineru98/samsara/blob/main/.issue/207/evidence/after/detect-real-binaries.txt), [after/build-checks.txt](https://github.com/Mineru98/samsara/blob/main/.issue/207/evidence/after/build-checks.txt), [before/structure.txt](https://github.com/Mineru98/samsara/blob/main/.issue/207/evidence/before/structure.txt), [before/t01-all-tests.tsv](https://github.com/Mineru98/samsara/blob/main/.issue/207/evidence/before/t01-all-tests.tsv) 에 있습니다.

## 완료 기준 대조

- [x] 검증한 `wt` 버전·태그 커밋·바이너리 sha256 과 실행한 명령·결과를 `docs/architecture/0.4.0/04-worktrunk-capability-matrix.md` 에 적었습니다. 항목별 원본(명령, exit, stdout, stderr, 판정)은 `worktrunk-probe/v0.80.0.json` ~ `v0.83.0.json` 에 있습니다. `node scripts/probe-worktrunk.mjs --wt <바이너리>` 로 다시 만들 수 있습니다.
- [x] 미설치, 최소 버전 미달(v0.80.0), 지원 버전(v0.81.0) 세 경우를 가짜 실행 파일로 테스트합니다. 검증 상한보다 새 버전(v0.84.0)과 이름만 같은 다른 프로그램도 함께 다룹니다. 실제 바이너리로도 같은 결과(`PROVIDER_UNAVAILABLE`, `PROVIDER_VERSION_UNSUPPORTED`, `ok`)를 확인했습니다.
- [x] T46. `parseWorktrunkListJson` 은 스키마 2 envelope 만 정상으로 받습니다. 스키마 1 bare array(사용자 설정 `[list] json-schema = 1` 의 실제 출력), 스키마 3, 스키마 누락, `items` 누락은 `JSON_SCHEMA_UNSUPPORTED`, 사람용 문장은 `JSON_PARSE_FAILED` 입니다.
- [x] T01. `wt`·`git-wt` 가 PATH 에 없는 상태에서 추적 테스트 32개 파일이 모두 통과했습니다. 기준선과 다른 점은 새로 넣은 테스트 8건뿐입니다. 판정 코드를 부르는 실행 경로가 아직 없어서 기존 흐름은 바뀌지 않습니다.

요구사항 중 판정 항목은 이슈 목록에 설계 14.2 의 Detached Worktree 를 더해 15개입니다. 확인하지 못한 항목은 `unknown` 이고 지원으로 치지 않습니다. 검증 상한 v0.83.0 보다 새 버전은 `status: ok` 이지만 모든 항목이 `unknown` 입니다. 판정은 `wt --version` 만 실행하고, 가짜 실행 파일이 받은 인자를 기록해 이를 테스트로 고정했습니다. 설정 영향(환경변수 `WORKTRUNK_WORKTREE_PATH`, 사용자 설정 `worktree-path`·`[remove] delete-branch`·`[list] json-schema`, 프로젝트 hook 승인, 백그라운드 제거, 셸 통합)은 매트릭스의 별도 표에 실측값으로 적었습니다.

## 변경 파일

- `tools/shared/worktree-provider.mjs` 에 Worktrunk 판정부를 추가했습니다. `WORKTRUNK_MIN_VERSION`, `WORKTRUNK_VERIFIED_THROUGH`, 실측 판정표, `worktrunkDetection.detect`·`capabilities`, `parseWorktrunkListJson` 입니다. 사본 `skills/issue-start/scripts/worktree-provider.mjs` 는 빌드로 만들었습니다.
- `hooks/check-cli.mjs` 의 `wt` 항목이 `min: WORKTRUNK_MIN_VERSION` 을 씁니다. 기존 Windows 테스트의 가짜 버전 `wt 0.9.0` 은 새 최소 버전에서 outdated 가 되므로 실제 출력 형식 `wt v0.83.0` 으로 바꿨습니다. 테스트가 확인하는 내용(`git-wt` 를 `wt` 설치로 기록)은 같습니다.
- `scripts/probe-worktrunk.mjs` 는 실측 스크립트입니다. 격리된 HOME 과 임시 저장소에서만 실행합니다.
- `docs/architecture/0.4.0/04-worktrunk-capability-matrix.md` 를 실측 기준으로 다시 썼습니다. `docs/architecture/0.4.0/worktrunk-probe/*.json` 를 추가했습니다.
- 생성물인 `skills/issue-{start,end,merge}/contracts/issue-phase-capability-bundle-v1.json` 을 다시 만들었습니다.

## 검증

- `node --test skills/issue-start/scripts/worktree-provider.test.mjs` 16건, `node --test hooks/check-cli.test.mjs` 30건이 통과했습니다.
- `wt` 없는 PATH 에서 `git ls-files '*.test.mjs'` 32개 파일을 파일 단위로 돌려 369건이 통과했습니다. 이 실행은 구현 커밋 e51c4ca 기준입니다. 뒤 커밋 59602de 는 실측 스크립트와 문서만 바꿨습니다.
- `node scripts/build-shared-modules.mjs --check` 와 `node scripts/build-phase-capability-bundle.mjs --check` 가 통과했습니다.
- 코드 리뷰는 별도 서브에이전트가 2회 했습니다. 최종 결과는 critical 0 / high 0 / medium 0 / low 4 입니다. 1회차 medium 지적(승인 안 된 hook 은 원래 돌지 않으므로 표식 부재만으로는 hook 억제를 증명할 수 없음)은 `--yes` 대조군·실험군 실험으로 고쳤습니다.

## 남은 이슈

- 리뷰 low 4건은 고치지 않았습니다. `create-no-cd` 는 플래그 수용만 봅니다. 하위 프로세스라 cwd 변경을 관측할 방법이 없습니다. `user-config-untouched` 는 관측값을 적을 뿐 판정은 고정입니다. 최소 버전 미만일 때 항목을 `unknown` 대신 `unsupported` 로 채웁니다. 대조군 probe 가 `hookSuppression` 이름 아래 기록됩니다.
- 생성 뒤 hook·`--execute` 가 실패할 때의 JSON(v0.82.0 CHANGELOG)은 실측하지 않았습니다. 생성 후 실패의 출력 형태와 postcondition 검증은 #210 이 다룹니다.
- 실측 환경은 Linux aarch64 하나입니다. macOS·Windows 바이너리는 실행하지 않았습니다.
