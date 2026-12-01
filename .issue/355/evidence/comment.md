## 작업 요약 (QA cycle 4 X04)

QA cycle 4 가 남긴 X04(H10~H13)를 고쳤습니다. 목표는 lock·Journal 경로가 깨진 환경에서 사용자가 Node 원문이나 스택 대신 원인과 조치를 한 줄로 받고, doctor 가 그 상태를 스스로 진단하는 것입니다.

원인은 공통 모듈 두 곳이었습니다. `tools/shared/issue-lock.mjs` 가 ELOOP 외의 fs 오류(ENOTDIR·EEXIST·EACCES)를 그대로 던졌고, lock 폴더 권한을 보지 않아 임시 파일 쓰기에서 EACCES 스택이 났습니다. `tools/shared/issue-journal.mjs` 는 상위 경로 링크 루프의 ELOOP 를 그대로 던졌고, doctor 는 Journal 오류를 진단으로 바꾸지 않았습니다. gh-env 스택도 모두 `issue-lock.mjs` 에서 나왔으므로 `gh-env.mjs` 본체는 고치지 않았습니다(#356 과 겹치지 않음).

재현은 QA 스크립트 사본(`s43-355-loops.sh`, `s43b-doctor-full.sh`, `19-nonwritable-locks.sh`, `c4a.sh`, `g-core.sh` G02 구간)을 코드 경로만 바꿔 같은 절차로 돌렸습니다. HOME 은 매번 임시 폴더입니다. 전은 최신 main `1a5c945`, 후는 작업 브랜치 `a405ddf` 입니다.

## 변경 전후

| 결함 | 재현 | 전 (main 1a5c945) | 후 (a405ddf) |
| --- | --- | --- | --- |
| H10 | s43b `.git/samsara` 자기 루프 → `doctor --offline` | `✗ ELOOP: … lstat '…/.git/samsara/journal'`, exit 1. `--json` `error.code=ELOOP` | exit 0. `[error] journal`·`[error] locks`, `✗ JOURNAL_UNSAFE_PATH`·`✗ LOCK_UNSAFE_PATH … (lock 경로가 링크 루프다)` 와 `조치:`. `--json` 에 `error` 없음, `ok:false`. ELOOP·lstat 0건 |
| H11 | 19 issue-is-file → `doctor`·`operations`·`locks` | `✗ ENOTDIR: not a directory, lstat '…/.issue/locks'`, exit 1 | doctor exit 0 `[error] locks … (디렉터리가 아닌 파일이다)`. 조회는 `✗ LOCK_UNSAFE_PATH: global-user-settings (…/.issue): 디렉터리가 아닌 파일이다 — 그 파일을 옮기거나 지운 뒤 다시 실행한다`, exit 1 |
| H12 | 19 nonwritable-locks·nonwritable-issue·issue-is-file → `gh-env detect`·`status`·`config set` | node:fs 스택 10줄(1.7KB), `EACCES`·`EEXIST` 원문 | `✗ LOCK_UNSAFE_PATH: global-user-settings (<경로>): <사유> — <조치>` 한 줄, exit 1. 스택 0, Node 원문 0 |
| H12 | 같은 상태 → `doctor --offline` | "조치가 필요한 문제 없음" | `[error] locks … (권한이 없어 lock 을 만들거나 읽을 수 없다)` 와 `조치: 폴더 권한을 되돌린 뒤(chmod u+rwx) 다시 실행한다` |
| H13 | s43·c4a B·C·D → `operations`·`locks`·`overview` | `✗ LOCK_UNSAFE_PATH: global-user-settings (<경로>)` 뿐 | `✗ LOCK_UNSAFE_PATH: <범위> (<경로>): <사유> — <조치>`. 사유는 symlink·링크 루프·대상 없는 symlink·다른 사용자 소유·디렉터리 아님·권한 없음·lock 파일 symlink·lock 파일 읽기 불가. `--json` `suggestedAction` 도 채운다 |
| ④ | G02 `~/.issue` 자기 루프 → `operations`·`doctor`·`locks`·`gh-env status` | gh-env `✗ SETTINGS_SYMLINK_LOOP` 한 줄 | 그대로(gh-env 줄 동일). 조회 줄만 사유와 조치가 붙었다 |

스크립트별 집계(ELOOP·lstat / ENOTDIR·EEXIST·EACCES / 스택줄): `s43-355-loops` 1/0/0 → 0/0/0, `s43b-doctor-full` 3/0/0 → 0/0/0, `19-nonwritable-locks` 3/3/9 → 0/0/0. `c4a` 의 ELOOP 1건은 F 절 `base --default` 의 설정 읽기 안내 `(ELOOP)` 괄호 표기로, 전후가 같고 규칙이 허용하는 형태입니다.

원본 출력: [before-qa4/](https://github.com/Mineru98/samsara/tree/main/.issue/355/evidence/before-qa4) · [after-qa4/](https://github.com/Mineru98/samsara/tree/main/.issue/355/evidence/after-qa4). doctor·gh-env 본문 전후: [before x04-doctor.out](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/before-qa4/x04-doctor.out) · [after x04-doctor.out](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/after-qa4/x04-doctor.out). 재현 도구: [tools-qa4/](https://github.com/Mineru98/samsara/tree/main/.issue/355/evidence/tools-qa4) (`run.sh <label> <checkout>`).

## 변경 파일

- `tools/shared/issue-lock.mjs`. `LOCK_UNSAFE_PATH` 가 사유와 조치를 메시지와 `why`·`suggestedAction` 에 싣습니다. fs 오류를 사유로 바꾸는 `lockPathError`, lock 을 잡을 때 rwx 를 보는 `assertUsable`(사용자 범위는 `~/.issue` 와 `locks/`), `inspectLocks({ checkWritable })` 를 더했습니다.
- `tools/shared/issue-journal.mjs`. 상위 경로 링크 루프를 symlink 로 보고, Journal 폴더 권한 오류를 `JOURNAL_PERMISSION_DENIED` 로 냅니다. `JOURNAL_UNSAFE_PATH`·`JOURNAL_PERMISSION_DENIED` 메시지가 조치를 담습니다.
- `tools/shared/issue-settings.mjs`. 메시지가 조치를 담게 된 코드의 `NEXT_STEP` 항목을 지웠고, 설정 경로 symlink 확인의 권한 오류를 `SETTINGS_UNREADABLE` 로 냅니다.
- `skills/issue-start/scripts/issue-observe.mjs`. doctor 가 Journal 경로·권한 오류와 lock 폴더 권한을 `[error]` 진단으로 냅니다. 조회 오류 `--json` 의 `suggestedAction` 을 채웁니다.
- `hooks/check-cli.mjs`. 권한·디렉터리 아님·대상 없는 symlink 사유는 예전처럼 "쓸 수 없어 기록하지 않았다" 경고로 처리하고, 남은 임시 파일을 찾다 폴더를 못 읽어도 멈추지 않습니다.
- `skills/issue-merge/scripts/issue-merge-guard.mjs`. `LOCK_UNSAFE_PATH` hold 안내 문구를 새 사유에 맞췄습니다.
- 문서 `docs/architecture/0.4.0/19-error-code-map.md`, `skills/issue-start/references/observe.md`. 공유 모듈 사본·계약 번들은 빌드로 재생성했고 README 플랫폼 표를 다시 측정했습니다.
- 테스트. lock·observe·gh-env·settings 에 회귀 테스트를 더하고 바뀐 문구의 기대값을 고쳤습니다. `gh-env.test.mjs` 는 테스트 1건 추가와 기존 기대 문구 1줄만 바뀌었습니다.

## 검증

- 전체 회귀 `node --test $(git ls-files '*.test.mjs')`(TMPDIR 은 저장소 밖): 1095건 pass 1083 / fail 0 / skip 12. `sh scripts/check-shared.sh`, `node scripts/build-phase-capability-bundle.mjs --check`, `node scripts/platform-table.mjs --check` 통과. [after-qa4/tests.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/after-qa4/tests.txt)
- 코드 리뷰(issue-review, 별도 서브에이전트) 4회. 1회차 high 1·medium 2, 2회차 high 2·medium 2, 3회차 medium 3 을 모두 고쳤습니다. 4회차는 critical 0 / high 0 / medium 0 / low 1 입니다. 회차별 결과는 `evidence/review-qa4-round1~4.json`.
- 판단 하나를 적습니다. 기존 D39 기준 "journal dangling symlink 는 observe.md 대로 exit 1" 과 X04 ① "doctor exit 0, `[error]`" 가 doctor 에서 겹칩니다. `operations` 는 exit 1 을 유지했고, doctor 는 다른 손상 진단과 같이 exit 0 과 `[error] journal` 로 맞췄습니다. observe.md 진단 표가 이미 `JOURNAL_UNSAFE_PATH` 를 doctor finding 으로 적고 있었고, exit 표에 doctor 예외를 적었습니다.
- 독립 QA(fe-qa) 재검증은 오케스트레이터의 QA cycle 5 에서 확인합니다.

## 남은 이슈

- Journal 기록 파일 하나가 symlink 거나 읽기 불가일 때 `transition`·`checkpoint` 의 한 줄 오류가 폴더 단위 조치(폴더 되돌리기, `chmod u+rwx`)를 안내합니다. 오류 코드로만 조치를 고르기 때문입니다. 조회 명령과 doctor 는 영향이 없습니다. (리뷰 4회차 low)
- Journal 에 쓰는 경로(`beginOperation`)는 Journal·`samsara` 폴더 쓰기 불가에서 아직 EACCES 를 코드로 바꾸지 않습니다. 이번 변경 전부터 있던 동작입니다. (리뷰 3회차 low)
- `issue-merge-guard` hold 의 `detail` 은 이제 오류 메시지에 조치가 들어 있어 `hint` 와 조치가 두 번 보일 수 있습니다. lock 오류와 같은 모양입니다.
- doctor 의 `검사하지 못한 lock 폴더` 라벨은 권한 문제(폴더는 읽히지만 쓸 수 없음)에도 같이 쓰입니다. 괄호 안 사유가 실제 원인을 말합니다.
