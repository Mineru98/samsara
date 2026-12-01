## 작업 요약

번호 자리 인자를 쓰기 전에 이슈·PR 번호로 해석하고, 해석되지 않으면 경로·gh·lock 에 닿기 전에 멈추게 했습니다.
`issue-end --issue ../../x` 가 저장소 밖에 워크트리를 만들거나 지우던 문제(D01), 숫자가 아닌 번호가 gh 로 전달되던 문제(D46), 값 없는 옵션이 조용히 무시되던 문제(D45), 안전 정수를 넘는 lock id 가 `1e20` 으로 바뀌던 문제(D47 lock)를 고쳤습니다.

## 변경 전후

QA cycle 1 의 재현 절차(`repro-F1-pure-tree-traversal.sh`, `s21`, `s14b`, `L-merge-args`, `s01` #8)를 임시 HOME·가짜 gh 로 묶은 `repro.sh` 를 워크트리 생성 직후(before)와 수정 뒤(after)에 같은 조건으로 돌렸습니다. `gh=` 는 그 명령이 부른 gh 호출 수입니다.

| 케이스 | 전 | 후 |
| --- | --- | --- |
| `pure-tree --remove --issue ../../victim` | exit 0, 저장소 밖 `victim/pure-tree/f.txt` 삭제 | exit 1 `INVALID_REQUEST`, 파일 남음 |
| `pure-tree`·`init --issue ../../…` | exit 0, 저장소 밖 디렉터리 생성 | exit 1 `INVALID_REQUEST`, 생성 없음 |
| `commit`·`mirror`·`urls --issue ../../…` | exit 1 (경로 오류·gh 1회) | exit 1 `INVALID_REQUEST`, gh 0회 |
| `context --issue abc` | exit 0, gh 5회 | exit 1 `INVALID_REQUEST`, gh 0회 |
| issue-create·issue-merge `status <abc·7;id·../7·빈 값·1.5> open` | exit 0, gh 3회(라벨 변경까지) | exit 2 `이슈 번호가 아닙니다`, gh 0회 |
| issue-merge `unblocked --issue <같은 값>` | exit 0, gh 1회 | exit 1, gh 0회 |
| issue-merge `merge --pr <같은 값>` | gh `pr view` 1회 | exit 1 `PR 번호가 아닙니다`, gh 0회 |
| issue-merge `merge --pr '#151'` (예전 형식) | 그대로 gh 에 전달 | 앞의 `#` 하나를 떼고 151 로 merge (테스트로 확인) |
| issue-merge `plan-dir 5 <같은 값>` | exit 0, `.issue/merge/5-NaN`·`1.5-5`·`0-5` 생성 | exit 1, 생성 없음 |
| `close --issue 5 --integration` (값 없음) | exit 3 (옵션 무시 뒤 승인 보류) | exit 1 `옵션에 값이 없습니다` + 사용법 |
| `ci --set` (값 없음) | exit 0 (현재값 출력) | exit 1 `옵션에 값이 없습니다` + 사용법 |
| lock id `99999999999999999999`·`9007199254740993`·`1e3` | ACQUIRED | 거부 (`양의 정수여야 한다`) |
| lock id `7` | ACQUIRED | ACQUIRED |

원본 출력은 [before.txt](https://github.com/Mineru98/samsara/blob/main/.issue/349/evidence/before.txt)·[after.txt](https://github.com/Mineru98/samsara/blob/main/.issue/349/evidence/after.txt), 재현 스크립트는 [repro.sh](https://github.com/Mineru98/samsara/blob/main/.issue/349/evidence/repro.sh) 입니다. 화면이 없는 CLI 변경이라 캡처 대신 명령 출력을 남겼습니다.

## 변경 파일

- `tools/shared/issue-common.mjs` 의 `evidenceKey` 는 `--issue` 가 주어지면 `parseIssueNumber` 로 해석하고, 실패하면 `INVALID_REQUEST` 로 exit 1 합니다. 키는 정규화한 숫자입니다.
- `tools/shared/issue-tracker.mjs` 의 `setTrackerStatus` 는 번호 해석에 실패하면 gh 를 부르기 전에 실패를 돌려줍니다. issue-create·start·end·merge 의 `status` 가 함께 고쳐집니다. Jira 키는 원문을 유지합니다.
- `tools/shared/issue-lock.mjs` 의 `issueId` 는 10진 숫자이면서 안전 정수인 값만 받습니다.
- `skills/issue-merge/scripts/issue-merge.mjs` 는 plan-dir·unblocked 번호와 `merge --pr` 를 검증하고(예전에 받던 `#59` 는 앞의 `#` 하나를 떼고 받습니다. `#59a`·`../59`·`##59`·PR URL 은 거부합니다), 옵션을 제한하는 서브커맨드(approve·merge·close·cleanup·resolve·resolver·ci)에서 값 없는 옵션을 사용법 오류로 끝냅니다.
- 공용 모듈 사본(`skills/*/scripts/issue-{common,lock,tracker}.mjs`)과 capability bundle 3개는 빌드 스크립트로 재생성했습니다.
- 회귀 테스트: `skills/issue-end/scripts/issue-end-args.test.mjs`(신규), `skills/issue-merge/scripts/issue-merge-args.test.mjs`, `tools/shared/issue-lock.test.mjs`.

## 검증

- `node --test $(git ls-files '*.test.mjs')`: 912건 중 pass 901, fail 0, skipped 11(Worktrunk `wt`·`pwsh` 미설치 환경). TMPDIR 은 `~/.cache` 아래.
- `sh scripts/check-shared.sh` 통과(17 sources, 64 copies match).
- `node scripts/build-phase-capability-bundle.mjs --check` 통과(closure 92/92, bundle 3 copies match).
- 코드 리뷰(issue-review, 별도 서브에이전트): 1차(`b0e9c33`) low 2건. `merge --pr` 호환성 지적을 고친 뒤 2차(`d919eb0`) 지적 0건.
- 완료 기준의 "수정 뒤 독립 QA(fe-qa) 재검증" 은 오케스트레이터의 QA cycle 2 몫이라 여기서 체크하지 않았습니다.

## 남은 이슈

- (리뷰 low) `setTrackerStatus` 는 GitHub 트래커에서도 `fix-12` 같은 Jira 형태 키를 그대로 넘깁니다. 수정 전과 같은 동작이며 gh 단계에서 실패합니다. `JIRA_KEY` 정규식이 `parseIssueNumber` 안의 것과 중복입니다.
- `merge --pr` 는 PR URL 을 거부합니다. 다른 저장소 PR 을 잘못 받을 수 있어 의도한 동작입니다.
- 이슈 번호 인자는 원래 `parseIssueNumber` 로 `#7` 을 받으므로 따로 바꾸지 않았습니다.
- 오류 접두어(`ERROR:`·`✗`)와 exit 코드 통일은 W12(CLI 사용법·오류 문구 일관성) 범위라 건드리지 않았습니다.
