## 작업 요약

#202 lock 의 결함 세 가지를 고쳤습니다. 같은 프로세스의 async 흐름이 같은 키를 요청하면 timeout 까지 기다리지 않고 바로 `LOCK_HELD_IN_PROCESS` 를 냅니다. 자식 표식은 lock 단위가 되어 lock A 의 자식이 lock B 의 회수를 막지 않습니다. crash 로 남은 claim·`.tmp` 는 다음 획득자가 회수하거나 치웁니다.
macOS·Windows 의 자식 생존 확인은 지원하지 않기로 하고, 근거를 ADR-007 에 남겼습니다.

## 변경 전후

화면 변경이 없는 lock 모듈이라 캡처 대신 재현 스크립트와 테스트 출력을 남깁니다. 재현 스크립트는 `.issue/289/evidence/repro.mjs` 이고 수정 전 코드(main)와 수정 후 코드에 같은 스크립트를 돌렸습니다.

| 시나리오 | 전 | 후 |
| --- | ---: | ---: |
| 같은 프로세스 async 흐름이 같은 키 요청 (timeout 3000ms) | `LOCK_TIMEOUT`, 3017ms | **`LOCK_HELD_IN_PROCESS`, 103ms** |
| lock A 동안 띄운 자식이 살아 있고 lock B 소유자는 죽음 | `LOCK_TIMEOUT` (child-alive) | **획득** |
| 죽은 소유자 lock + 죽은 회수자가 남긴 claim | `LOCK_OWNER_UNKNOWN` (영구 보류) | **획득** |
| 획득 뒤 남은 claim·`.tmp` | 2개 남음 | **0개** |

시간은 3회 중앙값입니다. 후의 103ms 는 첫 흐름이 lock 을 쥐는 100ms 를 포함한 전체 시간이고, 두 번째 요청은 기다리지 않고 바로 오류를 받습니다. 원본은 `.issue/289/evidence/before/`, `.issue/289/evidence/after/` 에 있습니다.

## 완료 기준

- [x] macOS T27·T53: 지원하지 않는다는 결정을 ADR-007 `보강 (#289)` 에 근거와 함께 남김. macOS 에서 다른 프로세스 환경을 읽는 `ps -E` 는 다른 사용자·SIP·hardened 프로세스를 보여 주지 않아 자식을 놓치면 살아 있는 작업을 회수하게 되고(설계 13.4 와 충돌), Windows 는 표준 방법이 없으며, 이 저장소에 macOS·Windows CI 가 없어 검증할 수 없음. 비 Linux 에서는 죽은 소유자 lock 을 `LOCK_OWNER_UNKNOWN` 으로 보류하고 #217 doctor 가 보고함
- [x] 같은 프로세스 async 흐름의 같은 키 요청이 즉시 `LOCK_HELD_IN_PROCESS`(scope, id, path, owner, ownerState, waitedMs). 소유자 기록의 pid·threadId 로 판정해 모듈 사본이 둘이어도 같고, worker thread 는 기존처럼 기다림
- [x] 남은 claim 은 같은 claim 방식으로 재귀 회수, 소유자가 죽은 `.tmp` 는 획득자가 삭제. 확인할 수 없는 claimant 면 `LOCK_OWNER_UNKNOWN` 에 `claim` 경로를 담음. 테스트로 확인

그 밖에 child-alive 대기 중에는 마지막에 찾은 자식 pid 를 먼저 확인해 poll 마다 `/proc` 전체를 훑지 않습니다. 기록 형식이 바뀌어 version 을 2 로 올렸습니다.

## 변경 파일

- `tools/shared/issue-lock.mjs` 는 같은 이벤트 루프 즉시 오류, lock 단위 자식 표식, claim 재귀 회수, 잔여 파일 정리, 자식 pid 캐시를 담습니다
- `tools/shared/issue-lock.test.mjs` 는 새 테스트 7개(같은 프로세스 2, worker thread 1, 자식 표식 1, 잔여 파일 3)를 더했습니다. 재현 테스트 커밋이 수정 커밋보다 먼저 있습니다
- `docs/architecture/0.4.0/11-adr.md` 는 ADR-007 에 `보강 (#289)` 을 더했습니다

## 검증

- `node --test tools/shared/issue-lock.test.mjs`: 30 pass / 0 fail (수정 전 코드에서는 새 테스트 6개 실패, `before/tests-new-failing.txt`)
- worker thread 테스트는 thread 조건을 빼면 `LOCK_HELD_IN_PROCESS` 로 실패하는 것을 확인
- `node scripts/build-shared-modules.mjs --check`: 10 sources, 33 copies match. `node --test scripts/*.test.mjs`: 36 pass
- 코드 리뷰(issue-review, 2회): critical 0 / high 0 / medium 0 / low 1

## 남은 이슈

- 동시에 도는 async 흐름들은 `process.env` 를 공유해서, 한 흐름이 띄운 자식이 다른 흐름의 lock token 도 물려받습니다. 회수를 늦추는 쪽이라 안전하며 ADR-007 에 한계로 적었습니다
- 획득 직후 잔여 파일 정리에서 난 파일시스템 오류는 `LockError` 가 아닌 원래 오류로 올라가고, 중첩 claim 파일 이름은 단계마다 약 45자씩 길어집니다(회수자가 연달아 5번 이상 죽어야 문제)
- macOS 자식 확인은 macOS CI 가 생기면 다시 검토합니다
