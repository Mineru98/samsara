## 작업 요약 (QA cycle 3 W02)

설정 폴더 `~/.issue` 의 링크가 꼬인 사용자가 진단 명령으로 원인을 알 수 있게 하는 것이 목표입니다. G02 를 최신 main(fca7ebc)에서 다시 재현했고 고쳤습니다. 이 리포트는 최종 커밋(8feca00) 기준입니다.

| 명령 (`~/.issue` 가 자기 자신을 가리키는 HOME) | 전 (fca7ebc) | 후 (8feca00) |
| --- | --- | --- |
| `issue-start operations` | `✗ ELOOP: too many symbolic links encountered, lstat '<T>/home/.issue/locks'`, exit 1 | `✗ LOCK_UNSAFE_PATH: global-user-settings (<T>/home/.issue/locks)`, exit 1 |
| `issue-start locks` | 같은 `ELOOP … lstat` 줄, exit 1 | 같은 `LOCK_UNSAFE_PATH` 한 줄, exit 1 |
| `issue-start doctor --offline` | 같은 `ELOOP … lstat` 줄, exit 1. 진단 없음 | exit 0. `[error] settings`, `[error] locks: lock 폴더를 검사하지 못했다(LOCK_UNSAFE_PATH)` 와 `✗ SETTINGS_SYMLINK_LOOP`·`✗ LOCK_UNSAFE_PATH` 진단, 각각 `조치:` 줄 |
| `gh-env.mjs detect`·`gh_env.py detect`·`gh-env.mjs config set` | `✗ SETTINGS_SYMLINK_LOOP: …`, exit 1 | 같음(전후 출력 diff 0줄) |

원인. `tools/shared/issue-lock.mjs` 의 `checkLockDirectory` 는 lock 폴더가 symlink 이거나 다른 사용자 소유면 `LOCK_UNSAFE_PATH` 로 멈췄습니다. 그런데 상위 `~/.issue` 가 순환하면 `lstatSync` 가 `ELOOP` 를 던지고, 이 오류는 그대로 올라갔습니다. lock 을 잡는 `withLocks` 의 `mkdirSync(recursive)` 도 같은 상태에서 원문 `ELOOP` 를 냈습니다(직접 호출로 확인). 두 곳 모두 `LOCK_UNSAFE_PATH` 로 바꿨습니다. doctor 는 Journal 진행 중 판정이 lock 목록을 먼저 읽어서, lock 조회 실패가 진단 전체를 멈췄습니다. 이제 doctor 는 lock 조회를 한 번 먼저 하고, `LOCK_UNSAFE_PATH` 면 `[error]` 진단과 조치를 남긴 뒤 lock 없이 나머지 진단을 이어 갑니다.

`operations`·`locks` 의 exit 1 은 그대로 뒀습니다. `references/observe.md` 는 안전하지 않은 lock 경로를 조회 실패(exit 1)로 정해 두었고, symlink 된 lock 폴더도 이미 같은 한 줄로 끝납니다. doctor 의 진단 줄은 doctor 의 기존 형식(`✗ <CODE>  <내용>` 과 `조치:`)을 따릅니다.

원본 출력.

- before: [qa3-loop.out](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/before/qa3-loop.out)
- after: [qa3-loop.out](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/after/qa3-loop.out) · [qa3-doctor-full.out](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/after/qa3-doctor-full.out)
- 재현 도구: [loop.sh](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/tools/qa3/loop.sh). `sh loop.sh <체크아웃 경로>` 로 실행합니다. HOME 은 `mktemp -d` 아래 임시 폴더만 쓰고, 세 명령과 `queue`, gh-env 세 경로를 돌립니다. QA 증거 폴더에 재현 스크립트가 없어 `qa-func-merge.md` §7 문제 1 의 재현 절차대로 만들었습니다.

## 변경 파일

- `tools/shared/issue-lock.mjs`. lock 폴더 검사와 생성에서 `ELOOP` 를 `LOCK_UNSAFE_PATH` 로 바꿉니다. 스킬 사본 7개와 capability bundle 3개는 빌드로 다시 만들었습니다.
- `skills/issue-start/scripts/issue-observe.mjs`. doctor 의 lock 조회 부분만 바꿨습니다(#382 와 겹치지 않게).
- `tools/shared/issue-lock.test.mjs`. 루프 HOME 에서 `withLocks`·`inspectLocks` 가 `LOCK_UNSAFE_PATH` 와 해당 경로를 내는지 확인합니다.
- `skills/issue-start/scripts/issue-observe.test.mjs`. 루프 HOME 에서 `operations`·`locks` 의 stderr 가 정확히 한 줄인지, doctor 가 exit 0 과 `[error] locks`, `✗ LOCK_UNSAFE_PATH` 와 `조치:`, `✗ SETTINGS_SYMLINK_LOOP` 를 내고 ELOOP·lstat 이 없는지 확인합니다.
- `skills/issue-start/references/observe.md`, `docs/architecture/0.4.0/19-error-code-map.md`. doctor 의 `LOCK_UNSAFE_PATH` 진단을 적었습니다.
- `README.md`. 플랫폼 표 저장소 검사 행을 a7a6e9d 의 코드 트리 실측으로 다시 만들었습니다.

## 검증

- 새 테스트 두 개는 fca7ebc 코드에서 `ELOOP` 로 실패하고, 수정 뒤 통과합니다.
- 전체 회귀 `node --test $(git ls-files '*.test.mjs')`(TMPDIR 은 `~/.cache` 아래). 1075건 중 1063 통과, 실패 0, skip 12. `platform-table.mjs` 재생성 실행에서도 같은 결과입니다.
- `sh scripts/check-shared.sh` 19개 원본·71개 사본 일치. `node scripts/build-phase-capability-bundle.mjs --check` 사본 3개 일치. `node scripts/platform-table.mjs --check` 통과.
- 코드 리뷰 1회. critical 0 · high 0 · medium 1 · low 0.

## 남은 이슈

- 리뷰 medium 1건. `inspectLocks` 는 사용자 범위 lock 폴더에서 먼저 멈춰 저장소 lock 폴더를 읽지 않습니다. 그래서 `~/.issue` 만 꼬였을 때 doctor 는 lock 이 하나도 없다고 보고, 실제로 도는 작업도 `RECOVERY_REQUIRED` 로 보일 수 있습니다. doctor 의 `LOCK_UNSAFE_PATH` 문구와 `observe.md` 에 이 한계를 적었습니다. 범위별로 나눠 읽으려면 공통 `inspectLocks` 의 조회 방식을 바꿔야 해서 이번 최소 수정에는 넣지 않았습니다. 이 조합(루프 HOME 과 살아 있는 이슈 lock)을 다루는 테스트도 없습니다.
- 기존 워크트리 `samsara-issue-355`·`samsara-issue-355-qa2` 의 저장 안 된 `pr-body.md` 는 그대로 두었습니다.
- fe-qa cycle 4 재검증은 오케스트레이터가 확인합니다.
