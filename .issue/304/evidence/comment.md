> 갱신: 첫 리포트 뒤 오케스트레이터 지시로 남은 low 중 네 건(아래 `## 추가 수정`)을 이 이슈에서 고쳤습니다. 이 리포트가 최신본입니다.

## 작업 요약

설정 reader 7곳이 `resolveSetting`(명시적 값 → 저장소 설정 → 사용자 설정 → 기본값) 하나로 값을 정합니다. 그래서 같은 설정이 경로마다 다르게 해석되지 않습니다. 허용값과 기본값은 `SETTINGS_SCHEMA` 에만 남았습니다. 스크립트마다 들고 있던 상수(`CREATE_MODES`, `PROVIDERS`, `DOC_TYPES`, `WORKTREE_LAYOUTS`, `RUNNERS`, check-cli 의 `'native'`)는 지우거나 스키마에서 꺼내 쓰게 바꿨습니다.

대상 키는 `issue.createMode`, `provider.type`, `docs.type`, `worktree.layout`(`--layout` 은 override), `merge.resolverRunner`, `git.provider`(세션 시작 CLI 점검), `merge.autoProceed` 입니다. 접속 설정(`provider.github`·`provider.jira`·`docs.confluence`)은 이전처럼 사용자 설정에서 읽습니다. 저장소 설정에 일부 값만 있을 때 사용자의 접속 정보 전체가 가려지지 않게 하려는 것입니다.

## 잘못된 값 처리 (이번에 정한 동작)

| 키 | 동작 | 이유 |
| --- | --- | --- |
| `issue.createMode` | 경고, `INVALID_MODE=1`, `issue-first` (기존 계약 유지) | issue-first 가 안전한 쪽입니다 |
| `worktree.layout` | 파일 경로를 담은 경고 뒤 배치를 다시 묻기 | 폐기된 `nested` 계약을 유지합니다. 고칠 파일을 알려 같은 질문이 되풀이되지 않게 합니다 |
| `merge.resolverRunner` | 경고 뒤 미설정으로 보고 설치 상태·질문으로 정하기 | 질문 흐름이 이미 있습니다 |
| `git.provider` (check-cli) | `native` 로 보고 점검 계속(파일 읽기 오류 포함) | SessionStart hook 은 멈추면 안 됩니다 |
| `provider.type` | **바뀜**: 조용한 `github` 대신 `SettingsError` 로 멈춤 | 오타 하나로 다른 트래커에 이슈·코멘트를 쓰면 되돌리기 어렵습니다 |
| `docs.type` | **바뀜**: 조용한 `none` 대신 게시 경고 | 게시됐다고 믿게 두지 않습니다. 다른 게시 실패처럼 커밋은 막지 않습니다 |
| `merge.autoProceed` | `SettingsError` 와 파일 읽기 오류(EISDIR·권한) 모두 경고 뒤 `false` | 승인 정책의 안전한 쪽입니다. commit·push 뒤에 불리므로 멈추지 않습니다 |

## 완료 기준 검사 (전후)

같은 검사 스크립트(`.issue/304/evidence/probe-readers.mjs`)를 임시 HOME·임시 저장소에서 main(949d93b)과 이 브랜치(10460b5)에 돌렸습니다.

| 검사 | 전 (949d93b) | 후 (10460b5) |
| --- | --- | --- |
| 저장소 설정이 사용자 설정보다 먼저인가 (7개 reader) | 0/7. 전부 사용자 값을 씀. check-cli 는 저장소의 `worktrunk` 를 무시 | **7/7**. `direct`·`jira`·`confluence`·`children`·`codex`·`worktrunk`, autoProceed 도 저장소·사용자 반영 |
| `provider.type: "jria"` | 조용히 `github` | **멈춤** `SETTINGS_INVALID ... provider.type: "jria"` |
| `docs.type: "confluense"` | 조용히 게시 건너뜀 | **경고** `SETTINGS_INVALID ... docs.type` |
| `worktree.layout: "nested"` | `null`, 경고 없음 | `null` + 고칠 파일을 담은 경고 |
| `merge.resolverRunner: "gpt"` | 경고 없이 질문 | 경고 뒤 질문 |
| `merge.autoProceed` 저장소 설정 EISDIR (resolve --continue, 커밋 뒤) | **exit 1** 원시 `EISDIR` 스택 | `committed=true autoProceed=false` + 경고 |
| 스키마 밖 허용값·기본값 (`git grep`) | 10곳 | **0곳** |

원본은 `.issue/304/evidence/before/probe.txt`, `.issue/304/evidence/after/probe.txt` 입니다.

## 추가 수정

수정 전 코드에서 실패하던 회귀 테스트 4건을 먼저 쓰고 고쳤습니다(`.issue/304/evidence/before/regression-tests.txt` 는 4건 ✖, `.issue/304/evidence/after/regression-tests.txt` 는 4건 ✔).

| 결함 | 전 | 후 |
| --- | --- | --- |
| 사용자 설정 파일이 EISDIR 등 파일 오류일 때 check-cli(SessionStart hook) | 원시 예외로 hook 이 멈춤 | `git.provider` 를 `native` 로 보고 경고 한 줄 뒤 점검 계속. #306 범위인 lock·기록 문구는 건드리지 않았습니다 |
| 손상된 설정 파일이 있을 때 명시적 override(`--layout`) | `SETTINGS_CORRUPT` 로 멈춤 | override 가 있으면 설정 파일을 읽지 않습니다(#262 의 "명시적 값이 최우선"). 정책 키는 여전히 안전값 override 만 받습니다 |
| 손상·읽을 수 없는 설정에서 docs 게시 | 예외 | "throw 하지 않는다" 계약대로 게시 경고 |
| 저장소 설정의 `provider.github`·`provider.jira`·`docs.confluence` | 말없이 무시 | 읽지 않는다는 경고와 함께 사용자 접속 설정을 그대로 씀 |

## 테스트로 고정한 동작

- `tools/shared/issue-settings.test.mjs`. `provider.type`·`docs.type`·`worktree.layout` 의 우선순위와 잘못된 값 처리, 저장소의 일부 접속 설정이 사용자 접속 설정을 가리지 않음과 그 경고, 손상 설정에서 override 와 docs 게시
- `skills/issue-create/scripts/issue-create.test.mjs`. `mode` 의 저장소 우선, 잘못된 값의 경고와 `INVALID_MODE=1`
- `skills/issue-merge/scripts/issue-merge-resolver.test.mjs`. 저장소 우선, 잘못된 값의 경고와 질문
- `hooks/check-cli.test.mjs`. 저장소 `git.provider` 우선, 잘못된 값과 저장소·사용자 설정 읽기 오류에서 `native`
- `skills/issue-merge/scripts/issue-merge-cleanup.test.mjs`. `autoProceed` 의 잘못된 값(`"no"`), 그리고 커밋 뒤 EISDIR 에서 `false` 폴백

## 변경 파일

- `tools/shared/issue-common.mjs`. `resolveSetting` 에 `settings` 주입과 `persist` 를 추가했고, override 가 있으면 파일을 읽지 않습니다. 저장소의 접속 설정을 경고하는 `warnRepoOnlyKeys` 를 더했습니다. 잘못된 값만 따로 받는 `resolveSettingOrInvalid`, 저장소 밖에서 null 을 돌려주는 `findRepoRoot` 를 더했습니다. `getWorktreeLayout({ root, override, persist })` 로 바꾸고 `WORKTREE_LAYOUTS` 는 스키마에서 꺼냅니다
- `tools/shared/issue-tracker.mjs`, `tools/shared/issue-docs.mjs`. `type` 을 `resolveSetting` 으로 읽습니다
- `skills/issue-create/scripts/issue-create.mjs`, `skills/issue-merge/scripts/issue-merge-resolver.mjs`, `skills/issue-start/scripts/issue-start.mjs`, `hooks/check-cli.mjs`, `skills/issue-merge/scripts/issue-merge.mjs`. 각 reader 를 바꿨습니다
- `README.md`, `docs/architecture/0.4.0/adr/ADR-019-configuration-schema-precedence.md`, `skills/issue-merge/SKILL.md`. "아직 사용자 설정만" 이라던 서술과 잘못된 값 처리를 갱신했습니다
- `skills/*/scripts/issue-{common,tracker,docs}.mjs`, `skills/*/contracts/issue-phase-capability-bundle-v1.json`. 빌드로 다시 만든 사본입니다

## 검증

- `node --test` 전체 544건 통과 (`.issue/304/evidence/after/tests.txt`)
- `node scripts/build-shared-modules.mjs --check` 48개 사본 일치, `node scripts/build-phase-capability-bundle.mjs --check` 통과
- 코드 리뷰(issue-review)를 4회 했습니다. 1회차 medium 2건(저장소 설정 EISDIR 에서 hook 이 멈춤, 잘못된 저장소 배치 값 때문에 질문이 반복됨)과 2회차 medium 1건(저장소의 일부 jira 설정이 사용자 접속 설정을 가림)을 고쳤습니다. 3회차 low 중 4건은 위 `## 추가 수정` 으로 고쳤습니다. 최종 결과는 critical 0 / high 0 / medium 0 / low 6 입니다
- #306 과 겹치는 `hooks/check-cli.mjs` 는 `git.provider` 읽기(`gitProvider`)만 바꿨습니다. lock·기록 문구 쪽은 건드리지 않았습니다

## 남은 이슈

- low: `resolveProviderConfig`·`resolveDocsConfig` 는 설정 파일을 여러 번 읽습니다. 결과는 같고 비용만 늘어납니다
- low: 저장소의 접속 설정 경고는 스크립트를 실행할 때마다 다시 나옵니다. 저장소 값을 지우면 사라집니다
- low: docs 게시 경고에 fs 오류가 그대로 실리면 어느 파일인지 나오지 않습니다(예: EISDIR)
- low: check-cli 는 사용자 설정을 읽지 못하면 저장소의 올바른 `git.provider` 도 쓰지 않고 `native` 로 봅니다. 안내 문구에 실제로 쓴 값이 나옵니다
- low: 저장소 설정의 잘못된 `merge.resolverRunner` 는 `--set`(사용자 설정에 저장)으로 고쳐지지 않아 실행마다 경고가 반복됩니다. 경고에 고칠 파일이 나옵니다
- low: `DEFAULT_RUNNER = 'codex'` 는 설정 기본값이 아니라 질문할 때의 권장값이라 스키마 밖에 남겼습니다
