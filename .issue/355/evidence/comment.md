## 작업 요약 (QA cycle 3 W02)

설정 폴더 `~/.issue` 의 링크가 꼬인 사용자가 진단 명령으로 원인을 알 수 있게 하는 것이 목표입니다. G02 를 최신 main(fca7ebc)에서 다시 재현했고 고쳤습니다. 이 리포트는 최종 커밋(30fdc22) 기준입니다. 첫 리포트 뒤 오케스트레이터 지시로 리뷰 medium(사용자 lock 폴더 실패가 저장소 lock 조회까지 막아 살아 있는 작업을 `RECOVERY_REQUIRED` 로 오보)도 고쳤습니다.

| 명령 (`~/.issue` 가 자기 자신을 가리키는 HOME) | 전 (fca7ebc) | 후 (30fdc22) |
| --- | --- | --- |
| `issue-start operations` | `✗ ELOOP: too many symbolic links encountered, lstat '<T>/home/.issue/locks'`, exit 1 | `✗ LOCK_UNSAFE_PATH: global-user-settings (<T>/home/.issue/locks)`, exit 1 |
| `issue-start locks` | 같은 `ELOOP … lstat` 줄, exit 1 | 같은 `LOCK_UNSAFE_PATH` 한 줄, exit 1 |
| `issue-start doctor --offline` | 같은 `ELOOP … lstat` 줄, exit 1. 진단 없음 | exit 0. `[error] settings`, `[error] locks: lock 파일 0개, 검사하지 못한 lock 폴더 1개(LOCK_UNSAFE_PATH)` 와 `✗ SETTINGS_SYMLINK_LOOP`·`✗ LOCK_UNSAFE_PATH` 진단, 각각 `조치:` 줄 |
| `gh-env.mjs detect`·`gh_env.py detect`·`gh-env.mjs config set` | `✗ SETTINGS_SYMLINK_LOOP: …`, exit 1 | 같음(전후 출력 diff 0줄) |

원인. `tools/shared/issue-lock.mjs` 의 `checkLockDirectory` 는 lock 폴더가 symlink 이거나 다른 사용자 소유면 `LOCK_UNSAFE_PATH` 로 멈췄습니다. 그런데 상위 `~/.issue` 가 순환하면 `lstatSync` 가 `ELOOP` 를 던지고, 이 오류는 그대로 올라갔습니다. lock 을 잡는 `withLocks` 의 `mkdirSync(recursive)` 도 같은 상태에서 원문 `ELOOP` 를 냈습니다(직접 호출로 확인). 두 곳 모두 `LOCK_UNSAFE_PATH` 로 바꿨습니다. doctor 는 Journal 진행 중 판정이 lock 목록을 먼저 읽어서, lock 조회 실패가 진단 전체를 멈췄습니다. 이제 `inspectLocks` 는 `onUnsafe` 를 받으면 lock 폴더가 안전하지 않은 범위(`~/.issue/locks/` 또는 저장소 `samsara/locks/`)만 그 오류로 넘기고 다음 범위를 계속 읽습니다. doctor 는 이 콜백으로 lock 을 먼저 모아, 못 읽은 범위를 `[error]` 진단과 조치로 남기고 나머지 진단을 이어 갑니다. `~/.issue` 만 꼬였을 때도 저장소 lock 은 읽히므로 진행 중인 작업은 `OPERATION_RUNNING` 으로 보입니다. 이 경우를 재현하는 테스트는 8feca00 코드에서 `RECOVERY_REQUIRED` 로 실패하고 지금은 통과합니다.

`operations`·`locks` 의 exit 1 은 그대로 뒀습니다. `references/observe.md` 는 안전하지 않은 lock 경로를 조회 실패(exit 1)로 정해 두었고, symlink 된 lock 폴더도 이미 같은 한 줄로 끝납니다. doctor 의 진단 줄은 doctor 의 기존 형식(`✗ <CODE>  <내용>` 과 `조치:`)을 따릅니다.

원본 출력.

- before: [qa3-loop.out](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/before/qa3-loop.out)
- after: [qa3-loop.out](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/after/qa3-loop.out) · [qa3-doctor-full.out](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/after/qa3-doctor-full.out)
- 재현 도구: [loop.sh](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/tools/qa3/loop.sh). `sh loop.sh <체크아웃 경로>` 로 실행합니다. HOME 은 `mktemp -d` 아래 임시 폴더만 쓰고, 세 명령과 `queue`, gh-env 세 경로를 돌립니다. QA 증거 폴더에 재현 스크립트가 없어 `qa-func-merge.md` §7 문제 1 의 재현 절차대로 만들었습니다.

## 변경 파일

- `tools/shared/issue-lock.mjs`. lock 폴더 검사와 생성에서 `ELOOP` 를 `LOCK_UNSAFE_PATH` 로 바꿉니다. `inspectLocks` 에 범위별로 건너뛰는 `onUnsafe` 를 더했습니다(주지 않으면 기존대로 멈춥니다). 스킬 사본 7개와 capability bundle 3개는 빌드로 다시 만들었습니다.
- `skills/issue-start/scripts/issue-observe.mjs`. doctor 의 lock 조회 부분만 바꿨습니다(#382 와 겹치지 않게).
- `tools/shared/issue-lock.test.mjs`. 루프 HOME 에서 `withLocks`·`inspectLocks` 가 `LOCK_UNSAFE_PATH` 와 해당 경로를 내는지 확인합니다.
- `skills/issue-start/scripts/issue-observe.test.mjs`. `~/.issue` 만 루프이고 저장소 이슈 lock 을 살아 있는 프로세스가 쥔 상태에서 doctor 가 `OPERATION_RUNNING`·`LOCK_HELD` 를 내고 `RECOVERY_REQUIRED` 가 없으며 `LOCK_UNSAFE_PATH` 는 사용자 범위 하나뿐인지 확인합니다. 루프 HOME 에서 `operations`·`locks` 의 stderr 가 정확히 한 줄인지, doctor 가 exit 0 과 `[error] locks`, `✗ LOCK_UNSAFE_PATH` 와 `조치:`, `✗ SETTINGS_SYMLINK_LOOP` 를 내고 ELOOP·lstat 이 없는지 확인합니다.
- `skills/issue-start/references/observe.md`, `docs/architecture/0.4.0/19-error-code-map.md`. doctor 의 `LOCK_UNSAFE_PATH` 진단을 적었습니다.
- `README.md`. 플랫폼 표 저장소 검사 행을 8a940d9 의 코드 트리 실측으로 다시 만들었습니다.

## 검증

- 새 테스트 두 개는 fca7ebc 코드에서 `ELOOP` 로 실패하고, 수정 뒤 통과합니다.
- 전체 회귀 `node --test $(git ls-files '*.test.mjs')`(TMPDIR 은 `~/.cache` 아래). 1076건 중 1064 통과, 실패 0, skip 12. 표 재생성 첫 실행에서 `scripts/external-calls.test.mjs` 의 `inventory 는 인증 뒤 워크트리별 PR·이슈 조회 실패…` 1건이 실패했습니다. 단독 3회와 재측정 전체 실행은 통과했고, 이 경로는 바뀐 `inspectLocks` 를 쓰지 않아 부하에 따른 흔들림으로 봅니다(추정). 실패 행은 커밋하지 않고 재측정 결과로 바꿨습니다.
- `sh scripts/check-shared.sh` 19개 원본·71개 사본 일치. `node scripts/build-phase-capability-bundle.mjs --check` 사본 3개 일치. `node scripts/platform-table.mjs --check` 통과.
- 코드 리뷰 2회. 1차 critical 0 · high 0 · medium 1 · low 0(위 범위별 조회로 고침). 2차 critical 0 · high 0 · medium 1 · low 2.

## 남은 이슈

- 2차 리뷰 medium. lock 폴더가 아니라 lock 파일 하나가 symlink 면 `readRecord` 가 `LOCK_UNSAFE_PATH`(scope `symlink`)를 던지고 doctor 는 진단 대신 그 한 줄과 exit 1 로 끝납니다. 이번 변경 전부터 같은 동작이고 링크 루프(W02) 범위 밖이라 고치지 않았습니다.
- 2차 리뷰 low. `collectLocks` 는 결과를 캐시해서 범위별 건너뛰기는 doctor 가 다른 수집보다 먼저 `onUnsafe` 로 부른다는 순서에 기댑니다. 저장소 범위 lock 폴더가 안전하지 않은 doctor 경우(경고 문구 포함)는 테스트가 없습니다.
- 기존 워크트리 `samsara-issue-355`·`samsara-issue-355-qa2` 의 저장 안 된 `pr-body.md` 는 그대로 두었습니다.
- fe-qa cycle 4 재검증은 오케스트레이터가 확인합니다.
