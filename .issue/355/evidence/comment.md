## 작업 요약 (QA cycle 4 X04 갱신)

[첫 리포트](https://github.com/Mineru98/samsara/issues/355#issuecomment-7327938385) 뒤에 검토하며 "이 이슈 더 손보기"를 골라 남은 이슈 두 가지를 마저 고쳤습니다. 이 리포트는 최종 코드(`ae32c68`, 이후 커밋은 README 표뿐) 기준입니다.

1. Journal 에 쓰는 경로(`beginOperation`·`transition`·`checkpoint`)가 `journal/`·`samsara/` 쓰기 불가에서 EACCES 스택을 내던 것을 `JOURNAL_PERMISSION_DENIED` 한 줄과 조치로 바꿨습니다. 읽기 전용 파일 시스템이면 권한 대신 다시 마운트하라고 안내합니다.
2. Journal 기록 파일 하나가 symlink 거나 읽기 불가일 때 폴더 단위 조치 대신 그 기록 파일에 맞는 조치를 안내합니다. 폴더에 들어갈 수 없어서 읽지 못한 것이면 폴더 조치를 냅니다.

이어진 리뷰(5~8회차)에서 나온 지적도 함께 고쳤습니다. issue-merge `merge`·`close`·`cleanup`·`resolve --push` 가 Journal 권한 오류를 다른 경로 오류처럼 hold(exit 3)로 처리하고, doctor 가 Journal 폴더(없으면 `samsara/`) 쓰기 불가와 읽기 전용 파일 시스템(EROFS)을 `[error]` 로 진단합니다.

## 변경 전후

| 재현 | 전 | 후 (ae32c68) |
| --- | --- | --- |
| `samsara/journal` 0500·000 → `issue-start worktree 129` | (main `6cb6ac9`) `Error: EACCES: permission denied, open '…/journal/….tmp'` 스택 | `✗ JOURNAL_PERMISSION_DENIED: 읽고 쓸 권한이 없다: <journal> — 권한을 되돌린 뒤(chmod u+rwx) 다시 실행한다` 한 줄, exit 1 |
| 같은 상태 → `issue-merge merge` | (중간 커밋 `7793c9e`, 리뷰 5회차 재현) hold 대신 `✗` 줄, exit 1 | `{"held":true,"holdCode":"JOURNAL_PERMISSION_DENIED",…}`, exit 3, 외부 호출 0 |
| 같은 상태 → `doctor --offline` | (중간 커밋 `7793c9e`, 리뷰 5회차 재현) `[ok] journal`, "조치가 필요한 문제 없음" | `[error] journal`, `✗ JOURNAL_PERMISSION_DENIED  Journal 폴더를 쓰거나 읽을 수 없다: …` 와 `조치:` |
| 기록 파일 하나 000 → `transition` | (리뷰 4회차 재현) 폴더 단위 조치 | `✗ JOURNAL_PERMISSION_DENIED: 읽을 권한이 없다: <파일> — 기록 파일 권한을 되돌린 뒤(chmod u+rw) 다시 실행한다` |
| 기록 파일 하나가 symlink → `transition` | (리뷰 4회차 재현) 폴더를 되돌리라는 조치 | `— 그 기록을 쓰는 작업이 없는지 확인한 뒤 symlink 를 지우고 다시 실행한다` |
| 읽기 전용 파일 시스템(EROFS) → `doctor --offline` | (첫 수정 뒤) `✗ EROFS` 원문 exit 1 | `LOCK_UNSAFE_PATH … (읽기 전용 파일 시스템이라 lock 을 만들 수 없다)`·`JOURNAL_PERMISSION_DENIED … 읽기 전용 파일 시스템이다` 와 다시 마운트 조치, exit 0 |

X04 재현 스크립트 6개(`s43`, `s43b`, `19`, `c4a`, G02, `x04-doctor`)는 최종 코드에서 다시 돌렸고 결과는 첫 리포트와 같습니다. ELOOP·lstat / ENOTDIR·EEXIST·EACCES / 스택이 모두 0이고, c4a 의 `(ELOOP)` 괄호 표기 1건만 전후가 같습니다. [after-qa4/](https://github.com/Mineru98/samsara/tree/main/.issue/355/evidence/after-qa4)

## 변경 파일

- `tools/shared/issue-journal.mjs`. 쓰기 확인을 `ensureDir` 한 곳(모든 기록 명령이 지난다)에서 하고, 권한·읽기 전용 오류를 `writeDenied` 로 `JOURNAL_PERMISSION_DENIED` 로 바꿉니다. `JournalError` 가 기록 파일 오류에는 그 파일에 맞는 조치를 받습니다. doctor 용 `checkJournalWritable` 을 더했습니다.
- `tools/shared/issue-lock.mjs`. 읽기 전용 파일 시스템을 `LOCK_UNSAFE_PATH` 사유 `read-only` 로 냅니다.
- `skills/issue-start/scripts/issue-observe.mjs`. doctor 가 `checkJournalWritable` 로 Journal 쓰기 불가를 진단합니다. 진단 문구를 "Journal 폴더를 쓰거나 읽을 수 없다"로 바꿨습니다.
- `skills/issue-merge/scripts/issue-merge-guard.mjs`. `JOURNAL_PERMISSION_DENIED` hold 안내를 더했습니다.
- `hooks/check-cli.mjs`. 읽기 전용 파일 시스템도 "쓸 수 없어 기록하지 않았다" 경고로 처리합니다.
- 테스트. Journal 쓰기 권한·기록 파일·폴더 실행 권한, doctor 의 Journal 쓰기 불가·EROFS(preload 로 흉내), merge hold 회귀 테스트를 더했습니다. 공유 모듈 사본·계약 번들은 빌드로 재생성했고 README 플랫폼 표를 다시 측정했습니다.

## 검증

- 전체 회귀 `node --test $(git ls-files '*.test.mjs')`(TMPDIR 은 저장소 밖): 1099건 pass 1087 / fail 0 / skip 12. `sh scripts/check-shared.sh`, `node scripts/build-phase-capability-bundle.mjs --check`, `node scripts/platform-table.mjs --check` 통과. [after-qa4/tests.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/after-qa4/tests.txt)
- 코드 리뷰(issue-review, 별도 서브에이전트) 5~8회차. 5회차 medium 2, 6회차 low 3, 7회차 low 2 를 고쳤습니다. 8회차(최종 `e788976`)는 critical 0 / high 0 / medium 0 / low 3 입니다. 회차별 결과는 `evidence/review-qa4-round1~8.json`.
- 독립 QA(fe-qa) 재검증은 오케스트레이터의 QA cycle 5 에서 확인합니다.

## 남은 이슈

- `.git/samsara` 가 일반 파일이면 doctor 가 맞는 lock 진단("디렉터리가 아닌 파일이다") 옆에 `JOURNAL_PERMISSION_DENIED` 진단도 내고 `chmod u+rwx` 를 안내합니다. 그 조치로는 고쳐지지 않습니다. (리뷰 8회차 low)
- issue-merge hold 의 `JOURNAL_PERMISSION_DENIED` hint 는 늘 권한을 되돌리라고 하므로, Journal 폴더만 읽기 전용으로 마운트된 드문 경우에는 detail(다시 마운트)과 어긋납니다. 보통은 repository lock 이 먼저 멈춥니다. (리뷰 8회차 low)
- hook 의 `read-only` 처리에 전용 회귀 테스트가 없습니다. (리뷰 8회차 low)
- `.git/samsara` 가 파일·대상 없는 symlink·링크 루프일 때 `beginOperation` 의 mkdir 원문은 그대로입니다. 기록 명령은 모두 repository lock 을 먼저 잡아 `LOCK_UNSAFE_PATH` 로 멈추므로 실제 명령에서는 나오지 않습니다. (리뷰 5회차 low)
- 첫 리포트의 남은 이슈 중 `issue-merge-guard` hold 의 detail·hint 조치 중복과 doctor `검사하지 못한 lock 폴더` 라벨은 그대로입니다.
