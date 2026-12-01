## 작업 요약

QA cycle 2 의 V05(E14·E15)를 고쳤습니다. `issue-merge deps 0` 은 이제 gh 를 부르기 전에 거부하고, `issue-end context abc` 처럼 위치 인자를 준 호출은 조용히 무시하지 않고 사용법 오류로 끝냅니다. 두 거부 모두 CLI 출력 규칙(`✗ <원인>`, 빈 줄, 사용법, exit 2)을 따릅니다.

## 재현 비교

QA 의 `s21-number-args.sh`(deps 행)와 위치 인자를 더 재는 `v05-probe.sh` 를 임시 HOME·가짜 gh 로 최신 main(5c37964)과 브랜치 HEAD(87fb524)에 같은 조건으로 돌렸습니다. `gh` 는 그 명령이 부른 가짜 gh 호출 수입니다.

| 케이스 | 전 (main 5c37964) | 후 (87fb524) |
| --- | --- | --- |
| `deps 0`·`deps 00`·`deps '#0'` | exit 2, gh 1회(`issue view 0`), stdout 222B | **exit 2, gh 0회**, stdout 0B, `✗ deps … 받은 값: 0` |
| `deps 7 0` | exit 2, gh 2회 | **exit 2, gh 0회** |
| `deps abc`·`-1`·`1.5`·`7;id`·`../7`·빈 값 등 | exit 1, gh 0회 | **exit 2**, gh 0회 |
| `context abc`·`context 7`·`context ../7` | exit 0, gh 4회, 인자 없는 호출과 같은 JSON(1386B) | **exit 2, gh 0회**, `✗ context 는 이슈 번호를 --issue <번호> 로 받는다. 받은 값: abc` |
| `deps 7`·`007` (정상 번호) | exit 2(가짜 gh 가 빈 배열이라 조회 실패), gh 1회 | 같음 |
| `context` (인자 없음)·`context --issue 7` | exit 0, JSON | 같음 |

원본 출력은 [전](https://github.com/Mineru98/samsara/blob/main/.issue/349/evidence/before-qa2/v05-main-5c37964.txt) / [후](https://github.com/Mineru98/samsara/blob/main/.issue/349/evidence/after-qa2/v05-87fb524.txt) 입니다. 하네스 설명과 추가 프로브는 [tools-qa2/README.md](https://github.com/Mineru98/samsara/blob/main/.issue/349/evidence/tools-qa2/README.md)·[v05-probe.sh](https://github.com/Mineru98/samsara/blob/main/.issue/349/evidence/tools-qa2/v05-probe.sh) 에 있습니다. 화면이 없는 CLI 변경이라 캡처 대신 명령 출력을 남겼습니다.

## 변경 내용

- 원인(E14). `parseIssueNumber('0')` 은 `0` 을 돌려주는데 `cmdDeps` 는 `roots.includes(null)` 로만 걸렀습니다. 같은 파일의 `cmdUnblocked` 처럼 `!n` 으로 거르게 바꿨습니다.
- 원인(E15). `cmdContext` 는 번호를 `--issue` 로만 받고 `args._` 를 읽지 않아 위치 인자가 버려졌습니다. 위치 인자가 있으면 repoRoot·gh 호출 전에 받은 값과 `--issue <번호>` 안내를 보이고 exit 2 로 끝냅니다. `context 7` 도 같은 이유로 거부합니다. 브랜치에서 추론한 다른 이슈의 결과를 성공으로 내던 동작이기 때문입니다.
- `cmdClose`·`settleEarlier`(PR #379 범위)는 건드리지 않았습니다.

## 변경 파일

- `skills/issue-merge/scripts/issue-merge.mjs` 의 `cmdDeps` 거부 조건과 출력 형식.
- `skills/issue-end/scripts/issue-end.mjs` 의 `cmdContext` 위치 인자 거부.
- `skills/issue-merge/scripts/issue-deps.test.mjs` 는 `deps 3 abc`·`0`·`3 #0`·인자 없음이 exit 2, stdout 빈 값, gh 0회인지 봅니다.
- `skills/issue-end/scripts/issue-end-args.test.mjs` 는 `context abc`·`7`·`../7` 거부와 gh 0회, 인자 없는 `context` 는 그대로 진행하는지 봅니다.
- 세 `issue-phase-capability-bundle-v1.json` 은 바뀐 스크립트 해시로 다시 만들었습니다. `README.md` 플랫폼 표 저장소 검사 행은 HEAD 에서 다시 쟀습니다.

## 검증

- 새 테스트 두 건은 수정 전 코드에서 실패하고 수정 뒤 통과합니다(소스만 되돌려 확인).
- `node --test $(git ls-files '*.test.mjs')` (TMPDIR 저장소 밖) 1059건 중 1047 통과, 실패 0, skip 12(wt·pwsh 없음). [checks.txt](https://github.com/Mineru98/samsara/blob/main/.issue/349/evidence/after-qa2/checks.txt)
- `sh scripts/check-shared.sh`(71 사본 일치), `node scripts/build-phase-capability-bundle.mjs --check`(99/99), `node scripts/platform-table.mjs --check` 통과.
- 코드 리뷰(issue-review, 별도 서브에이전트): critical 0 / high 0 / medium 0 / low 3.
- fe-qa cycle 3 재검증 항목은 독립 QA 의 몫이라 체크하지 않았습니다.

## 남은 이슈

- (low) `deps` 의 exit 2 는 이제 의존 판정(순환·없는 번호)과 사용법 오류 둘을 뜻합니다. `watchdog.sh` 는 gh 가 준 양수 번호만 넘겨 사용법 오류가 날 수 없고, 나더라도 stdout 이 비어 다음 파싱에서 오류로 기록됩니다. 두 경우는 stdout 이 비었는지로 구분됩니다.
- (low) `plan-dir 0` 은 같은 `.includes(null)` 패턴이라 `.issue/merge/0` 을 만듭니다. gh 호출은 없고 이번 완료 기준 밖이라 손대지 않았습니다. V06(#356)의 plan-dir 정리에서 함께 다루는 편이 충돌이 적습니다.
- (low) `issue-end-args.test.mjs` 의 정규식 이스케이프가 첫 `.` 만 바꿔 `../7` 케이스가 조금 느슨합니다. 테스트는 거부 여부를 여전히 잡습니다.
- `context --issue abc` 는 공유 모듈 `evidenceKey` 경로라 여전히 exit 1 `INVALID_REQUEST` 입니다. 이번 기준(`context abc`) 밖이고 공유 모듈 전체에 닿아 V06 쪽에 남깁니다.
