## 작업 요약

여러 에이전트가 같은 저장소의 서로 다른 워크트리에서 SAMSARA 스크립트를 동시에 돌려도 공유 상태를 지킬 수 있도록 파일 기반 로컬 lock 공통 모듈 `tools/shared/issue-lock.mjs` 를 추가했습니다.
저장소 식별은 정규화한 git common dir 로 하고, lock 은 `<git-common-dir>/samsara/locks/` 에 둡니다(`global-user-settings` 만 `~/.issue/locks/`).
이슈 범위대로 기존 스킬 흐름에는 연결하지 않았고, 스킬 사본 배포는 첫 사용처(#204·#203)가 연결할 때 `SHARED_MODULES` 에 추가합니다.

## 변경 전후

화면이 없는 공통 모듈 작업이라 이미지 캡처 대신 원본 출력을 남겼습니다.

| 항목 | 전 | 후 |
| --- | --- | --- |
| lock 모듈 | 없음 (`tools/shared/issue-lock.mjs` absent) | `withLocks` · `repoIdentity` · `lockPath` · `LockError` |
| lock 테스트 | 없음 | **23개 통과**, 10회 반복 실패 0/10 |
| 공통 모듈 drift 검사 | 30 copies match | 30 copies match (변화 없음) |
| capability bundle 폐쇄 | 53/53 | 53/53 (변화 없음) |
| `scripts/*.test.mjs` | 27 통과 | 27 통과 (변화 없음) |

원본: [before/lock-probe.txt](https://github.com/Mineru98/samsara/blob/feat/202-repo-issue-worktree-lock/.issue/202/evidence/before/lock-probe.txt) · [after/lock-tests.txt](https://github.com/Mineru98/samsara/blob/feat/202-repo-issue-worktree-lock/.issue/202/evidence/after/lock-tests.txt)

## 완료 기준 대응

| 완료 기준 | 테스트 (`tools/shared/issue-lock.test.mjs`) |
| --- | --- |
| T52 두 linked worktree 동시 요청 시 하나만 획득 | 주 체크아웃·linked worktree 에서 6개 프로세스를 같은 시각에 출발시켜 정확히 1개만 획득, 나머지 5개 `LOCK_TIMEOUT` |
| T69 다른 clone 은 서로 막지 않음 | 같은 origin 의 두 clone 에서 같은 키를 동시에 보유 |
| T27 죽은 소유자 lock 회수 | SIGKILL 된 소유자 lock 회수, 죽은 lock 을 6개 프로세스가 동시에 회수해도 1개만 획득 |
| T28 살아 있는 소유자 lock 강제 해제 금지 | 대기 측이 `LOCK_TIMEOUT`(ownerState `alive`), lock 파일 바이트 그대로 |
| T53 PID 재사용·자식 생존 | 살아 있는 PID 의 시작 토큰이 다르면 재사용으로 보고 회수. 부모가 죽고 자식이 살아 있으면 `child-alive` 로 보류, 자식 종료 뒤 회수 |
| timeout 시 `LOCK_TIMEOUT` 구조화 오류 | `code`, `scope`, `id`, `path`, `owner`(pid·operation), `ownerState`, `waitedMs` 확인 |
| 격리된 임시 저장소 | 모든 저장소·HOME 을 `mkdtemp` 아래에 만들고 끝나면 삭제(잔여 0개 확인) |

그 밖에 확인한 것은 다음과 같습니다. 다른 host 의 lock 과 깨진 소유자 기록은 `LOCK_OWNER_UNKNOWN` 으로 보류하고 파일을 남깁니다. 여러 키는 고정 순서로 잡고 같은 흐름에서 역순 중첩은 `LOCK_ORDER_VIOLATION` 입니다. 일부만 잡고 timeout 나면 잡은 키를 되돌립니다. 남이 가진 lock 은 해제하지 않습니다(`LOCK_NOT_OWNER`).

## 변경 파일

- `tools/shared/issue-lock.mjs` 는 범위 표(`SCOPES`), link 기반 원자 획득, 소유자 판정(PID·시작 토큰·zombie·자식 토큰), claim 기반 회수, `withLocks` 를 담습니다.
- `tools/shared/issue-lock.test.mjs` 는 실제 자식 프로세스 경쟁으로 위 기준을 검증합니다.
- `docs/architecture/0.4.0/11-adr.md` 의 ADR-006 에 lock 위치 결정을, ADR-007 에 로컬 lock 범위(GitHub 전역 lock 아님)와 lock 계약을 기록했습니다.

## 검증

- `node --test tools/shared/issue-lock.test.mjs` 23/23 통과, 10회 반복 실패 0회
- 변형 검사: 소유자 판정·host 검사·시작 토큰 비교·원자 획득·자식 검사·순서 검사·오류 코드·부분 획득 되돌리기를 각각 일부러 깨뜨리면 테스트가 실패함을 확인
- `node scripts/build-shared-modules.mjs --check`, `node scripts/build-phase-capability-bundle.mjs --check`, `node --test scripts/*.test.mjs` 통과
- 코드 리뷰 2회: 1차 high 1 / medium 4 / low 3 → 근거 있는 지적을 `e8b57d7` 로 수정. 2차 critical 0 / high 0 / medium 2 / low 4

## 남은 이슈

후속 이슈 [#289 로컬 lock 의 비 Linux 소유자 판정과 async 동일 키 대기 보강](https://github.com/Mineru98/samsara/issues/289) 로 넘겼습니다.

- 남은 자식 프로세스 확인은 Linux `/proc` 에서만 합니다. 그 밖의 플랫폼에서는 소유자가 죽은 lock 도 `LOCK_OWNER_UNKNOWN` 으로 보류됩니다(요구사항의 안전 방향, ADR-007 기록).
- 같은 프로세스의 두 async 흐름이 같은 키를 요청하면 `Atomics.wait` 대기가 이벤트 루프를 막아 두 번째가 timeout 까지 기다립니다.
- 자식 표식 토큰이 lock 이 아니라 프로세스 단위입니다.
- crash 뒤 남은 회수 claim·`.tmp` 파일은 자동 정리하지 않고 보류합니다(#217 doctor 와 연계).
- claim 경쟁 방어는 막는 구간이 짧아 프로세스 경쟁 테스트로 재현되지 않았습니다.
