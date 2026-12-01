## 작업 요약 (QA cycle 4 X04 merge 전 리뷰 후속)

PR #388(X04)이 merge 되기 직전 독립 리뷰가 medium 2건을 남겼습니다([review-qa4-premerge.json](https://github.com/Mineru98/samsara/blob/main/.issue/355/evidence/review-qa4-premerge.json)). 두 건 모두 doctor 나 lock 조회가 실제 원인과 다른 조치를 안내하는 문제였고, 이번에 둘 다 고쳤습니다.

1. lock 폴더(예: `~/.issue/locks`)가 0600 이면 목록은 읽히지만 검색(x) 권한이 없어 안의 정상 lock 파일을 열 수 없습니다. 지금까지는 이것을 lock 파일 권한 문제로 분류해 파일을 chmod 하거나 지우라고 안내했습니다. 이제는 폴더 권한 문제로 보고하고 폴더 권한을 되돌리라고 안내합니다.
2. `journal/` 이 아직 없을 때 doctor 가 만들 수 있는지 제대로 보지 않았습니다. `.git` 이 0555 이거나 `.git/samsara` 가 일반 파일이면 doctor 는 `[ok] journal` 을 냈지만 실제 기록(`beginOperation`)은 실패했습니다. 이제 doctor 가 기록 명령과 같은 자리를 같은 기준으로 검사해 `[error] journal` 로 보고합니다. 리뷰 1회차 지적(`journal` 이 symlink 일 때도 doctor 가 ok)도 함께 고쳤습니다.

## 변경 전후

| 재현 | 전 (main `f093806`) | 후 (`5ee4ab2`) |
| --- | --- | --- |
| `~/.issue/locks` 0600 + 정상 lock 파일 → `issue-start locks` | `✗ LOCK_UNSAFE_PATH: file (…/locks/global-user-settings.lock): lock 파일을 읽을 권한이 없다 — … 권한을 되돌리거나(chmod u+rw) 지운다` | `✗ LOCK_UNSAFE_PATH: global-user-settings (…/locks): 권한이 없어 lock 을 만들거나 읽을 수 없다 — 폴더 권한을 되돌린 뒤(chmod u+rwx) 다시 실행한다` |
| 같은 상태 → `doctor --offline` | 폴더 진단과 파일 진단 2개(파일 chmod·삭제 조치 포함) | 폴더 진단 1개 |
| `journal/` 없음 + `.git` 0555 → `doctor --offline` | `[ok] journal` (같은 환경의 `beginOperation` 은 `JOURNAL_PERMISSION_DENIED`) | `[error] journal`, `✗ JOURNAL_PERMISSION_DENIED … 쓸 권한이 없다: …/.git` 와 조치 |
| `journal/` 없음 + `.git/samsara` 가 0755 일반 파일 → `doctor --offline` | `[ok] journal` (`beginOperation` 은 `ENOTDIR`) | `[error] journal`, `✗ JOURNAL_UNSAFE_PATH … 디렉터리가 아니거나 symlink 다: …/.git/samsara` 와 조치 |
| `journal` 이 대상 없는 symlink 또는 다른 폴더로 가는 symlink → `checkJournalWritable` | 통과 (`beginOperation` 은 `JOURNAL_UNSAFE_PATH`) | `JOURNAL_UNSAFE_PATH` |

재현 스크립트와 출력은 [before-qa5/](https://github.com/Mineru98/samsara/tree/main/.issue/355/evidence/before-qa5)·[after-qa5/](https://github.com/Mineru98/samsara/tree/main/.issue/355/evidence/after-qa5) 에 있습니다. 회귀 테스트가 수정 전 코드에서 실패한 출력은 [before-qa5/tests-failing.txt](https://github.com/Mineru98/samsara/blob/main/.issue/355/evidence/before-qa5/tests-failing.txt) 입니다.

## 변경 파일

- `tools/shared/issue-lock.mjs`. `readLockDirectory` 가 목록을 읽은 뒤 폴더 검색(x) 권한도 확인합니다. 없으면 안의 파일을 하나씩 열기 전에 폴더 `permission` 으로 멈춥니다.
- `tools/shared/issue-journal.mjs`. `checkJournalWritable` 이 `journal/` 을 lstat 로 판정하고, 있으면 기록 명령과 같은 안전 검사(`assertSafeDirs`)와 권한 검사를 합니다. 없으면 만들어질 자리(`samsara/`, 그것도 없으면 git 폴더)가 실제 디렉터리인지와 쓸 수 있는지 봅니다. 폴더 하나 검사를 `assertSafeDir` 로 떼어 두 곳이 함께 씁니다.
- 테스트. `tools/shared/issue-lock.test.mjs` 에 검색 불가 lock 폴더 테스트, `tools/shared/issue-journal.test.mjs` 에 doctor 검사와 기록 명령이 어긋나지 않는지 보는 테스트(4가지 상태와 정상 저장소)를 더했습니다. 재현 테스트 커밋(`9757147`)이 수정 커밋보다 먼저 있습니다.
- 공유 모듈 사본(`skills/*/scripts/issue-lock.mjs`·`issue-journal.mjs`)과 계약 번들은 빌드로 재생성했고 README 플랫폼 표를 다시 측정했습니다. `issue-observe.mjs` 는 건드리지 않았습니다.

## 검증

- 재현 테스트. 수정 전 코드에서 두 테스트 모두 리뷰가 지적한 이유로 실패하고, 수정 뒤 통과합니다. 리뷰 2회차가 merge base 와 `acfea3e` 코드로 되돌려 실패하는 것을 따로 확인했습니다.
- 전체 회귀 `node --test $(git ls-files '*.test.mjs')`(TMPDIR·HOME 은 저장소 밖 임시 폴더): 1117건 pass 1105 / fail 0 / skip 12. [after-qa5/tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/355/evidence/after-qa5/tests.txt). `sh scripts/check-shared.sh`, `node scripts/build-phase-capability-bundle.mjs --check`, `node scripts/platform-table.mjs --check` 통과.
- 코드 리뷰(issue-review, 별도 서브에이전트) 3회. 1회차 medium 1(journal symlink 에서 doctor ok)을 고쳤습니다. 2회차는 critical 0 / high 0 / medium 0 / low 1 이고, doctor 검사와 기록 명령을 12가지 폴더 상태에서 나란히 돌려 모두 같은 판정임을 확인했습니다. 3회차는 README 표 커밋까지 포함한 최종 커밋 기준입니다. 결과는 `evidence/review-qa5-round1~2.json`, `evidence/review.json`.
- 독립 QA(fe-qa) 재검증은 오케스트레이터의 QA cycle 5 에서 확인합니다.

## 남은 이슈

- `.git/samsara` 가 자기 자신을 가리키는 symlink 면 `checkJournalWritable` 단독 호출은 `JOURNAL_UNSAFE_PATH` 대신 ELOOP 원문을 던집니다. doctor 는 앞선 Journal 목록 읽기에서 `JOURNAL_UNSAFE_PATH` 를 먼저 내므로 사용자에게는 보이지 않습니다. (리뷰 2회차 low)
- `.git/samsara` 가 일반 파일일 때 `beginOperation` 의 mkdir 원문(`ENOTDIR`)은 그대로입니다. 기록 명령은 repository lock 을 먼저 잡아 `LOCK_UNSAFE_PATH` 로 멈추므로 실제 명령에서는 나오지 않습니다. (이전 리뷰 5회차 low, 이번 변경 범위 밖)
