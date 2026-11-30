## 작업 요약

공통 모듈 8종의 원본을 `tools/shared/` 한 곳에 두고, `node scripts/build-shared-modules.mjs` 한 번으로 6개 스킬의 사본 30개를 다시 만듭니다.
`scripts/check-shared.sh` 는 `issue-common.mjs` 의 `resolveStatus` 이후 블록만 보던 방식에서 원본과 사본 30개를 파일 전체 바이트로 비교하는 방식으로 바뀌었습니다. 사본 누락과 표에 없는 사본도 잡습니다.
capability bundle closure 에 빠져 있던 생성 사본 10개(issue-create 5개, `prototype-serve.sh` 4개, issue-version 의 `issue-media.mjs`)를 넣었습니다. `issue-version.mjs` 는 이제 다른 스킬 폴더 대신 자기 사본을 import 하므로, 그 폴더만 설치해도 실행됩니다.

## 완료 기준 대조

| 완료 기준 | 결과 | 근거 |
| --- | --- | --- |
| 공통 모듈마다 원본이 하나이고 빌드 한 번으로 모든 사본 재생성 | 충족 | 원본 `tools/shared/` 8종, 사본 위치는 `SHARED_MODULES` 표 하나가 정함. 원본 8종을 모두 고친 뒤 빌드 한 번으로 사본 30개가 원본과 같아지는 테스트. 재빌드해도 사본이 바뀌지 않음 (after/rebuild-idempotent.txt) |
| 사본 하나의 임의 위치를 바꾸면 `check-shared.sh` 실패 (T34) | 충족 | 사본 30개 각각의 처음·가운데·끝 바이트를 바꾸는 90가지 경우가 모두 drift 로 잡힘. 예전 비검사 구역(`issue-common.mjs` 1번째 줄)과 `issue-tracker.mjs` 사본 변조 CLI 테스트 포함. 탐침 4건이 before exit 0 → after exit 1 (drift-probe.txt) |
| capability bundle 재생성 시 검증 일치 (T35) | 충족 | closure 43 → 53, `--check` 53/53. 원본을 고치고 사본만 다시 만들면 `--check` 가 drift 를 보고하고, 번들까지 다시 만들면 일치하는 테스트 (bundle-check.txt) |
| 스킬 디렉터리만 복사한 상태에서 각 스킬 스크립트 실행 (T36) | 충족 | `skills/` 아래 모든 스킬을 하나씩 따로 복사해 테스트가 아닌 `.mjs` 전부를 `--help` 로 실행. before 는 issue-version 이 `ERR_MODULE_NOT_FOUND`, after 는 사용법 출력 (standalone.txt) |
| 기존 테스트가 변경 전과 같은 결과로 통과 | 충족 | 현재 main(`ad3d5ec`) 274건 전부 통과, 이 브랜치 281건 전부 통과. 늘어난 7건은 새 테스트이고 나머지 파일별 결과는 같음 (before/tests-main-ad3d5ec.txt, after/tests.txt). 착수 시점 main(`e819408`) 기준선은 270건 중 267건 통과였고, 실패 3건은 `ajv` 미설치로 #272 가 고쳤음 (before/tests.txt) |

## 검사 결과 비교

| 항목 | 전 | 후 |
| --- | --- | --- |
| `check-shared.sh` 검사 범위 | `issue-common.mjs` 4사본의 일부 블록 | 원본 8종과 사본 30개 전체 |
| 사본 변조 탐침 4건 (tracker 3행, common 1행, phase-contract 2행, prototype-serve.sh 5행) | 4건 모두 exit 0 (못 잡음) | 4건 모두 exit 1, 파일 경로 보고 |
| bundle closure | 43개 | 53개 |
| issue-version 단독 실행 | `ERR_MODULE_NOT_FOUND` | 사용법 출력, 원래 exit 2 |

원본: [before/check-shared.txt](https://github.com/Mineru98/samsara/blob/main/.issue/196/evidence/before/check-shared.txt) · [after/check-shared.txt](https://github.com/Mineru98/samsara/blob/main/.issue/196/evidence/after/check-shared.txt) · [before/drift-probe.txt](https://github.com/Mineru98/samsara/blob/main/.issue/196/evidence/before/drift-probe.txt) · [after/drift-probe.txt](https://github.com/Mineru98/samsara/blob/main/.issue/196/evidence/after/drift-probe.txt) · [before/standalone.txt](https://github.com/Mineru98/samsara/blob/main/.issue/196/evidence/before/standalone.txt) · [after/standalone.txt](https://github.com/Mineru98/samsara/blob/main/.issue/196/evidence/after/standalone.txt) · [before/bundle-check.txt](https://github.com/Mineru98/samsara/blob/main/.issue/196/evidence/before/bundle-check.txt) · [after/bundle-check.txt](https://github.com/Mineru98/samsara/blob/main/.issue/196/evidence/after/bundle-check.txt) · [before/tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/196/evidence/before/tests.txt) · [before/tests-main-ad3d5ec.txt](https://github.com/Mineru98/samsara/blob/main/.issue/196/evidence/before/tests-main-ad3d5ec.txt) · [after/tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/196/evidence/after/tests.txt) · [after/rebuild-idempotent.txt](https://github.com/Mineru98/samsara/blob/main/.issue/196/evidence/after/rebuild-idempotent.txt)

## 변경 파일

- `tools/shared/` 는 공통 모듈 8종의 원본입니다. 기존 사본을 옮겼고, 바뀐 곳은 없는 `tools/*.mjs`·`scripts/sync-shared.sh` 를 가리키던 머리 주석뿐입니다
- `scripts/build-shared-modules.mjs` 는 원본과 대상 스킬을 짝지은 표를 갖고, 사본 쓰기와 `--check` 바이트 비교를 합니다
- `scripts/check-shared.sh` 는 위 `--check` 를 실행합니다
- `scripts/build-phase-capability-bundle.mjs` 는 같은 표에서 사본 경로를 받아 closure 에 넣습니다. 세 번들을 다시 만들었습니다
- `skills/issue-version/scripts/issue-version.mjs` 는 `./issue-media.mjs` 를 import 합니다. 사본은 빌드가 만듭니다
- `skills/*/scripts/` 의 공통 사본은 원본 머리 주석 변경이 빌드로 반영된 것입니다
- `skills/issue-create/references/provider-settings.md` 의 정본 경로를 실제 위치로 고치고, 없는 `scripts/test-tracker.mjs` 안내를 지웠습니다
- `scripts/check-shared.test.mjs` 는 파일 단위 비교로 바뀐 계약에 맞춰 다시 썼습니다. 예전 3건 중 "resolveStatus 표식이 없으면 not found" 는 블록 비교가 없어져 삭제했고, 나머지 두 건(현재 사본 통과, 한 사본 drift 실패)은 같은 의도로 유지했습니다
- `scripts/build-shared-modules.test.mjs` 는 빌드 재생성과 T36 을 검사하는 새 테스트입니다
- `scripts/build-phase-capability-bundle.test.mjs` 는 fixture 가 새 의존 파일을 복사하도록 고쳤고, closure 포함과 T35 테스트를 추가했습니다

## 검증

- `sh scripts/check-shared.sh` exit 0, `node scripts/build-phase-capability-bundle.mjs --check` exit 0 (53/53)
- 추적 중인 `*.test.mjs` 전체를 파일 단위 `node --test` 로 실행했습니다. main 274/274, 이 브랜치 281/281 입니다
- 작업 중 main 에 #266·#272 가 들어와 같은 사본의 머리 주석과 `issue-ontology.mjs` 를 바꿨습니다. origin/main 을 merge 하고 `tools/shared/` 원본을 main 내용 기준으로 다시 만들었습니다. `tools/shared/issue-ontology.mjs` 는 main 사본과 바이트가 같아 #272 수정이 빌드로 되돌려지지 않습니다
- T36 테스트가 실제로 스킬 간 import 를 잡는지 확인하려고 `issue-version.mjs` 의 import 를 예전 경로로 되돌렸더니 실패했고, 원래대로 돌리니 통과했습니다
- 코드 리뷰(ocr delegation): critical 0 / high 0 / medium 0 / low 3

## 남은 이슈

- low: `buildShared` 는 대상 `scripts/` 폴더를 만들지 않습니다. 아직 `scripts/` 가 없는 스킬을 표에 추가하면 ENOENT 로 멈춥니다. 지금 표의 스킬은 모두 폴더가 있습니다
- low: `capture.mjs`, `issue-ontology.mjs`, `prototype-serve.sh` 에는 "원본은 `tools/shared/`" 머리 주석이 없습니다. 사본을 고치면 `check-shared.sh` 가 잡지만, 파일만 열어서는 생성 사본인지 알 수 없습니다
- low: T36 테스트는 모듈 해석 오류만 보고 exit code 는 보지 않습니다. 다른 스킬 파일을 `readFileSync` 로 읽는 의존이 생기면 놓칠 수 있습니다. 지금 코드에는 그런 의존이 없습니다
- `check-shared.sh` 의 성공·실패 문구가 `shared block: 4 copies match` 에서 `shared modules: 8 sources, 30 copies match` 로 바뀌었습니다. exit code(0/1)는 같고, 저장소 안에서 이 문구를 읽는 곳은 없습니다
