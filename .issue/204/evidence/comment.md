## 작업 요약

사용자 설정(`~/.issue/settings.json`)과 저장소 설정(`<주 체크아웃>/.issue/settings.json`)을 여러 스킬·에이전트가 동시에 써도 값이 사라지지 않게 했습니다.
쓰기 알고리즘을 공유 모듈 `tools/shared/issue-settings.mjs` 하나로 모으고, issue-* 스킬, gh-setup, 세션 시작 훅(check-cli)이 모두 이 모듈로 씁니다.
기준선 위험 R-07(gh-setup 폴백이 파일 전체를 덮음)과 R-08(lock·원자적 rename 없음)을 함께 고쳤습니다.

## 변경 전후

같은 재현 도구(`.issue/204/evidence/repro.mjs`)를 수정 전 워크트리와 최종 코드에 돌린 결과입니다. 임시 HOME·임시 저장소에서 실행했습니다.

| 시나리오 | 전 | 후 |
| --- | ---: | ---: |
| T50 사용자 설정, 같은 최상위 키 아래 다른 중첩 키 | 기존 중첩 키 유실 | **보존** |
| T50 저장소 설정, 같은 경우 | 기존 중첩 키 유실 | **보존** |
| T51 사용자 설정, 6프로세스 × 25회 병렬 기록 | 2 / 150 남음 | **150 / 150** |
| T51 저장소 설정, 같은 조건 | 6 / 150 남음 | **150 / 150** |
| 잘린 JSON 위에 쓰기 (issue-common 사용자·저장소, gh-env.mjs) | 3건 모두 원본 덮음, exit 0 | **3건 모두 원본 보존, exit 1** |
| 8MB 설정 기록 중 SIGKILL 30회 | 깨진 파일 2 / 30 | **0 / 30** |
| legacy `~/.issue-plugin` 읽기·1회 이관 | 통과 | 통과 |
| 현재 형식 설정 그대로 읽기 | 통과 | 통과 |
| gh-env.mjs 기록 뒤 issue-common 이 `worktree.decidedAt` 기록 | `worktree.layout` 유실 | **보존** |
| gh_env.py 가 issue-* 키 보존 | 통과 | 통과 |
| R-07 gh-env.sh 폴백(node·python 없음)이 기존 키 보존 | `worktree`·`provider`·`merge` 삭제 | **보존** |
| R-07 폴백이 설정이 없을 때 새로 만듦 | 통과 | 통과 |
| 합계 | **4 / 14** | **14 / 14** |

원본: [before/repro.txt](https://github.com/Mineru98/samsara/blob/main/.issue/204/evidence/before/repro.txt), [after/repro.txt](https://github.com/Mineru98/samsara/blob/main/.issue/204/evidence/after/repro.txt). 측정은 1회 실행 결과이고, 병렬·강제 종료 시나리오는 아래 테스트가 같은 조건을 매번 다시 확인합니다.

## 동작 요약

- 쓰기는 lock 안에서 파일을 다시 읽고, 중첩 병합한 뒤, 옆 임시 파일에 fsync 하고 rename 합니다. 사용자 설정은 `global-user-settings`, 저장소 설정은 `shared-settings` lock(ADR-006 위치)을 씁니다.
- 병합은 평범한 객체끼리만 재귀로 합칩니다. 배열·원시값·null 은 바꿉니다. 호출부는 `{ ...prev }` 를 조립하지 않고 바꿀 키만 넘깁니다. 기존 조립 코드(setter 3곳, `issue-start base --set`, `issue-merge ci --set`, resolver 실행 계열 기록)를 지웠습니다.
- JSON 이 아니거나 객체가 아닌 파일은 읽기·쓰기 모두 `SETTINGS_CORRUPT` 로 멈추고 원본을 그대로 둡니다. 읽기에서도 멈추는 이유는 `{}` 로 읽으면 `merge.autoProceed: false` 같은 승인 설정이 기본값으로 풀리기 때문입니다(설계 22.4). 세션 시작 훅만 점검을 계속하고 기록 단계에서 알립니다.
- 모르는 필드는 그대로 둡니다. 쓸 때 `schemaVersion: 1` 을 적고, `MIGRATIONS` 배열이 버전별 이관 자리입니다. 이 코드보다 새 `schemaVersion` 파일은 읽기만 하고 쓰지 않습니다.
- UTF-8 BOM 이 붙은 파일(Windows PowerShell 5.1 이 만든 파일)을 읽고, 심볼릭 링크로 둔 설정은 링크를 남긴 채 대상 파일을 갱신합니다.
- 파일 위치, 기본 브랜치 판별 우선순위, 워크트리 배치, legacy 이관은 그대로입니다. legacy 복사는 link 로 "없을 때만 생성"을 원자적으로 합니다. 새 기능 설정 키는 추가하지 않았습니다.
- gh-setup
  - `gh-env.mjs` 는 공유 모듈과 lock 을 쓰고, 자기 키(`version`·`platform`·`runtime`·`terminals`·`downloaders`·`packageManagers`·`gh`)만 통째로 바꿉니다.
  - `gh_env.py` 는 손상 파일이면 멈추고 임시 파일 + `os.replace` 로 씁니다.
  - `gh-env.sh`·`gh-env.ps1` 폴백은 JSON 을 병합할 수 없으므로 파일이 없을 때만 만들고, 있으면 건드리지 않습니다(R-07).
  - python·sh·ps1 경로는 node 가 없을 때만 돕니다. issue-* 스킬은 node 가 필요하므로 이 경로와 issue-common 이 동시에 쓰는 일은 없어 lock 은 node 경로만 참여합니다.
- 세션 시작 훅 `hooks/check-cli.mjs` 도 같은 파일에 `cli` 키를 lock 없이 읽고-고치고-쓰고 있어(구현 중 회귀 테스트로 발견) 같은 모듈로 옮겼습니다.

## 변경 파일

- `tools/shared/issue-settings.mjs` (신규) — 읽기·병합·schemaVersion·lock·원자적 쓰기 단일 원본
- `tools/shared/issue-common.mjs` — 설정 read/write 와 setter 를 위 모듈로 교체
- `tools/shared/issue-lock.mjs` — issue-common import 를 `spawnSync` 직접 호출로 바꿔 순환 import 를 없애고 gh-setup 에서도 쓸 수 있게 함
- `scripts/build-shared-modules.mjs` — `issue-lock.mjs`·`issue-settings.mjs` 를 issue-* 4개와 gh-setup 에 배포(12 원본, 43 사본)
- `skills/gh-setup/scripts/gh-env.mjs`, `gh_env.py`, `gh-env.sh`, `gh-env.ps1`, `references/settings.md`
- `hooks/check-cli.mjs`
- `skills/issue-start/scripts/issue-start.mjs`, `skills/issue-merge/scripts/issue-merge-ci.mjs`, `skills/issue-merge/scripts/issue-merge-resolver.mjs` — prev 조립 제거
- 테스트: `tools/shared/issue-settings.test.mjs`(14건), `skills/gh-setup/scripts/gh-env.test.mjs`(6건). 기존 테스트 3곳은 새 사본 개수, ADR-006 의 `locks/` 폴더, gh-setup 사본이 들어간 closure 경로(테스트 제목의 `skills/` 규칙)에 맞춰 단언을 고쳤습니다
- 생성물: `skills/*/scripts/` 공유 모듈 사본, `skills/*/contracts/issue-phase-capability-bundle-v1.json`

## 검증

- 전체 테스트 파일 35/35 통과, 테스트 439건 통과(`node --test` 파일별 실행). 원본 [after/regression.txt](https://github.com/Mineru98/samsara/blob/main/.issue/204/evidence/after/regression.txt)
- 설정·gh-setup·훅 테스트 50/50 통과. 원본 [after/tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/204/evidence/after/tests.txt)
- `sh scripts/check-shared.sh` 12 원본·43 사본 일치, `node scripts/build-phase-capability-bundle.mjs --check` closure 66/66 일치
- 코드 리뷰(issue-review, 별도 서브에이전트) 4회. 1~3차 지적 중 BOM 읽기, 심볼릭 링크, linked worktree 병렬 테스트, python BOM·심볼릭 링크, gh-setup 키 병합 회귀를 고쳤습니다. 최종 critical 0 / high 0 / medium 1 / low 7
- main 의 #296·#297·#298(issue-lock 보강)과 겹쳐 두 번 rebase 했고, rebase 뒤 전체 테스트를 다시 돌렸습니다
- `gh-env.ps1` 은 이 환경에 PowerShell 이 없어 실행하지 못했습니다. sh 폴백과 같은 규칙으로 고쳤고 미검증입니다

## 남은 이슈

- [#301 비 Linux 에서 강제 종료로 남은 설정 lock 회수](https://github.com/Mineru98/samsara/issues/301): 리뷰 medium. macOS·Windows 에서 쓰기 도중 강제 종료되면 lock 이 남아 이후 설정 쓰기가 10초 대기 후 실패합니다. issue-lock 의 Linux 전용 회수 계약에서 옵니다(코드로 확인, 비 Linux 실행 재현은 못 함)
- [#302 설정 위치 해석 통일(R-14)과 설정 저장 잔여 정리](https://github.com/Mineru98/samsara/issues/302): 리뷰 low 7건과 R-14. 손상 설정에서 issue-* CLI 가 스택 트레이스를 냄, `detectBase` 의 기록 lock 오류 전파, 함수 patch 반환값 미검사, 대상 없는 심볼릭 링크, `gh_env.py` lock 미참여, sh·ps1 폴백 경합, check-cli 문구
