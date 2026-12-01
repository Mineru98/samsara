## 작업 요약

QA cycle 2(68bd973)의 E18(V09)을 고쳤습니다. herdr-orch 오케스트레이터가 문서대로 merge 후보를 판정하면 작업 저장소의 워크트리와 PR 을 보게 하는 것이 목표입니다.

`issue-merge.mjs` 의 `schedule`·`candidates` 는 cwd 의 git 저장소를 판정합니다. 그런데 `skills/herdr-orch/SKILL.md` 와 `references/codex.md` 는 이 명령을 `node ../issue-merge/...` 로 적고 "이 스킬 폴더 기준" 이라고 안내했습니다. 문서대로 스킬 폴더에서 돌리면 플러그인 저장소를 조회해 `rows: []`·`action: none` 이 나옵니다. 오류가 없어서 "후보 없음" 으로 읽힙니다.

이제 두 문서는 `cd <작업 저장소 루트>` 뒤에 `node <herdr-orch 스킬 폴더 절대 경로>/../issue-merge/scripts/issue-merge.mjs schedule …` 로 부르라고 안내합니다. `candidates` 와 `schedule release` 도 같은 형태입니다. Codex 판(`codex.md`)에도 SKILL.md 와 같은 `candidates` 대체 안내를 넣었습니다. 잘못된 위치에서 부르면 어떻게 되는지도 적었습니다. 설치 폴더가 git 저장소면 그 저장소를 판정하고, 아니면 git 저장소가 아니라는 오류로 끝납니다. 어느 쪽도 후보 없음으로 읽지 말라고 적었습니다.

## 완료 기준 (QA cycle 2 추가분 V09)

| 기준 | 결과 | 근거 |
| --- | --- | --- |
| herdr-orch SKILL.md 와 `references/codex.md` 가 `schedule`·`candidates` 를 작업 저장소 cwd 에서 스크립트 절대 경로로 부르게 적는다. 문서 문구 그대로 실행하면 작업 저장소의 워크트리가 `rows` 에 나온다. `doc-claims.mjs` 어긋남 0 | 충족 | 문서의 명령 블록을 그대로 꺼내 실행했다. before 는 3곳 모두 `rows: []`(codex.md 에는 `candidates` 안내가 없었다). after 는 4곳(두 문서의 `schedule` 블록과 `candidates` 안내) 모두 `rows` 에 작업 저장소 워크트리 `fix/61-issue-61` 이 나온다(`v09-repro.txt`). doc-claims 48개 대조, 어긋남 0 |
| 전체 회귀 실패 0. `check-shared`·`build-phase-capability-bundle --check`·`platform-table --check` 통과 | 충족 | `platform-table.mjs` 측정(1834569) 1058건 중 1046 통과, 실패 0, skip 12. 세 검사 모두 exit 0(`checks.txt`). 아래 `검증` 의 flaky 메모 참고 |
| 수정 뒤 독립 QA(fe-qa) cycle 3 재검증 | 이 세션 범위 밖 | 오케스트레이터가 cycle 3 에서 확인. 체크하지 않음 |

## 변경 전후

| 항목 | before (origin/main 68bd973) | after (1834569) |
| --- | --- | --- |
| SKILL.md 5절 `schedule` 블록 | 스킬 폴더 cwd, `rows: []`, `action: none` | 작업 저장소 cwd, `rows` 에 #61 워크트리 |
| SKILL.md `candidates` 안내 | 스킬 폴더 cwd, `rows: []` | 작업 저장소 cwd, `rows` 에 #61 워크트리 |
| codex.md 5절 `schedule` 블록 | 스킬 폴더 cwd, `rows: []` | 작업 저장소 cwd, `rows` 에 #61 워크트리 |
| codex.md `candidates` 안내 | 없음 | 작업 저장소 cwd, `rows` 에 #61 워크트리 |
| doc-claims (두 문서) | 47개, 어긋남 0 | 48개, 어긋남 0 |

재현 방법은 `qa2-v09-repro.sh` 입니다. 임시 `HOME`, 임시 저장소(`proj` 와 워크트리 `fix/61-issue-61`), 가짜 `gh` 를 씁니다. 플러그인 사본을 git 저장소로 만들고, 문서의 5절 bash 블록을 꺼내 자리표시자만 채워 실행합니다. 블록에 `cd <작업 저장소 루트>` 가 있으면 작업 저장소에서, 없으면 문서 안내("이 스킬 폴더 기준")대로 스킬 폴더에서 실행합니다. 실제 `~/.issue`·`~/.claude`·`~/.codex` 는 건드리지 않았습니다.

## 변경 파일

- `skills/herdr-orch/SKILL.md`. 11행에 `scripts/` 는 스킬 폴더 기준 경로이고 실행은 작업 저장소 루트에서 한다고 적었습니다. `start-tab.sh`·`watch-tab.sh` 가 `$PWD` 를 쓰기 때문입니다. 5절 `schedule` 블록, `candidates` 안내, 265행 `schedule release` 를 작업 저장소 cwd 와 절대 경로로 바꿨고, 잘못된 cwd 의 결과를 설명하는 단락을 더했습니다.
- `skills/herdr-orch/references/codex.md`. 같은 내용입니다. 18행 표 칸(실행 위치와 `$PWD` 의존 이유), 5절 `schedule` 블록, 설명 단락, 0.3.x `merge-candidates.py` 를 대신하는 `candidates` 안내, 243행 `schedule release`.
- `README.md`. 플랫폼 표의 저장소 검사 행을 `node scripts/platform-table.mjs` 로 다시 쟀습니다. README·`.issue/` 밖의 문서도 코드 트리 해시에 들어가서 문서만 바꿔도 `--check` 가 실패하기 때문입니다. 최종 측정 기준은 1834569 입니다.

## 검증

- 리뷰. ocr 은 `.md` 를 리뷰 대상에서 빼서(`unsupported_ext`) 건너뜀으로 기록했습니다. 대신 구현과 분리된 읽기 전용 서브에이전트가 세 번 검토했습니다. 1차에서 medium 2건이 나와 de86625 에서 고쳤습니다. 하나는 잘못된 cwd 의 결과를 "오류 없이 `rows: []`" 로 단정한 문장입니다. Claude 캐시 설치본은 git 저장소가 아니라 오류가 납니다. 다른 하나는 `scripts/*.sh` 도 `$PWD` 에 의존하는데 "스킬 폴더 기준" 으로만 적힌 11행입니다. 2차 검토는 critical·high·medium 이 0 이었습니다. 남은 low 2건(codex.md 의 `candidates` 안내 누락, `$PWD` 이유 누락)은 오케스트레이터 지시대로 1834569 에서 고쳤습니다. 3차 검토에서는 문제가 나오지 않았습니다.
- 전체 회귀. TMPDIR 은 저장소 밖 `~/.cache` 였고 끝난 뒤 남은 임시 파일은 0 입니다. f884cb9 에서 1058건 중 1046 통과, 실패 0 이었습니다. 최종 문서(1834569)는 `platform-table.mjs` 측정으로 1058건 중 1046 통과, 실패 0 입니다.
- flaky 메모. 측정 중 `tools/shared/issue-lock.test.mjs:607` "a brief waiter still waits out its timeout…" 가 여러 번 실패했습니다. QA E17(V08, #373)과 같은 부하 의존 실패입니다. 기계 load 가 35~68(코어 20)이었습니다. origin/main 에서도 그 파일만 6회 돌려 4회 실패해, 이 변경과 무관함을 확인했습니다. 이 이슈에서는 고치지 않았습니다. 통과한 측정으로 README 를 갱신했습니다. de86625 는 8번째 시도에서, 1834569 는 첫 시도에서 통과했습니다. 시도 기록은 `platform-table-attempts.txt` 에 있습니다.
- `herdr-orch`·`issue-watch` 테스트 82건 통과(1834569).

## 남은 이슈

- low. codex.md 243행 `schedule release` 예시에는 `ORCH=codex` 가 없습니다. 검토에서 `ORCH` 는 sync 경로에서만 쓰여 `release` 동작에는 영향이 없다고 코드로 확인했습니다. 표기 차이뿐이라 그대로 두었습니다.
- E17 flaky 테스트는 #373 에서 다룹니다.
