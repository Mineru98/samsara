## 작업 요약

lock 을 잡는 쪽이 남긴 기록 파일과 고부하에서만 깨지던 테스트 두 개를 결정적으로 만들었습니다. 받는 사람은 0.4.0 의 모든 이슈입니다. 공통 완료 기준 "전체 회귀 실패 0" 이 부하 높은 기계에서 거짓으로 깨지지 않습니다.

- **E13.** 대기자가 `<lock>.<token>.tmp` 를 만든 직후, 기록을 쓰기 전에 죽으면 0바이트 파일이 남았습니다. 이제 lock 을 잡을 때 JSON 으로 읽히지 않고 60초보다 오래된 `.tmp` 를 지웁니다. 살아 있는 대기자는 파일을 만들자마자 기록을 쓰므로 이 상태가 60초 이어지지 않습니다. 형식만 다른 기록(다른 버전의 대기자)은 살아 있을 수 있어 둡니다.
- **E17.** 기한 기준을 **lock 파일 나이**(소유자가 잡은 시각으로 맞춘 mtime) 하나로 정했습니다. 구현은 원래 이 기준이었고 주석에 적었습니다. 테스트는 요청 시점이 아니라 포기 시점의 lock 나이가 timeout 이상인지 단언합니다. 요청 직후 포기하는 회귀는 그대로 잡습니다(돌연변이 확인: `gave up when the lock was 2ms old`).
- **T48 (범위 추가).** 신호를 받은 setup 프로세스가 hook 그룹을 SIGKILL 한 뒤 자기 자식 `sh` 를 거두기 전에 끝났습니다. 그래서 `sh` 가 좀비로 남았고, 입양한 프로세스가 거둘 때까지 `kill(pid, 0)` 이 성공했습니다. 테스트는 그 회수가 3초 안에 끝난다고 가정했습니다. 이제 `sh` 의 exit(회수)를 받은 뒤 같은 신호로 다시 끝납니다(상한 1초). 테스트는 3초 대기 없이 setup 프로세스가 끝난 순간 `sh` 가 없는지 바로 단언합니다. 더 엄격해졌습니다.

## 변경 전후

| 재현 | 전 | 후 |
| --- | --- | --- |
| E13. s07 E 구간(SIGKILL 40회) 뒤, `.tmp` 를 2분 전으로 당기고 git-admin 을 한 번 잡고 풀기 | 0바이트 `.tmp` 2개 그대로. `pending/unknown` **2** | 0바이트 `.tmp` 1개 → **0**. `pending/unknown` **0** |
| E17. `19-gap-repro.diff` 와 같은 자리 지연 주입 | GAP 0 통과 · 10 **실패**(287ms) · 50 **실패**(256ms) | GAP 0·10·50 모두 통과 |
| T48. 그대로 3회 | 1회 **실패** | 3회 통과 |
| T48. 입양 프로세스가 좀비를 거두지 않게 주입(subreaper) 3회 | 3회 **실패**(상태 `Z`, 부모는 입양 프로세스) | 3회 통과 |

E13 after 는 SIGKILL 시점이 무작위라 0바이트 `.tmp` 가 생긴 회차(17회째)를 기록했습니다. 원본은 `.issue/373/evidence/before`·`after`, 재현 스크립트는 `.issue/373/evidence/scripts` 입니다. QA 재현은 모두 HOME 을 임시 폴더로 두고 돌렸습니다.

## 변경 파일

- `tools/shared/issue-lock.mjs` 는 `removeLeftovers` 의 읽을 수 없는 `.tmp` 정리와 brief 기한 기준 주석을 담습니다. `readRecord` 는 JSON 파싱 실패를 `unparsable` 로 구분합니다.
- `tools/shared/issue-lock.test.mjs` 는 E17 단언을 lock 나이 기준으로 바꾸고, leftovers 테스트에 오래된 빈 `.tmp`(지움)·방금 만든 빈 `.tmp`(둠)·다른 형식 기록(둠)을 더했습니다.
- `tools/shared/worktree-environment.mjs` 는 신호를 받으면 `sh` 를 거둔 뒤 한 번만 다시 끝냅니다.
- `tools/shared/worktree-environment.test.mjs` 는 T48 신호 테스트를 즉시 단언으로 바꿨습니다.
- 사본 14개는 `node scripts/build-shared-modules.mjs`, capability bundle 3개는 `node scripts/build-phase-capability-bundle.mjs`, README 플랫폼 표는 `node scripts/platform-table.mjs` 로 다시 만들었습니다.

## 검증

- load 40 이상(load 43~65)에서 `12-full-suite.sh` 3회 연속 exit 0. 1058건 중 1046 통과, 실패 0, skip 12, TMPDIR 잔여 0.
- 같은 부하에서 `verify-distribution` 3회 연속 exit 0. 3회 모두 pass 11, fail 0, not-run 2.
- `node scripts/platform-table.mjs` 가 최종 코드에서 전체 회귀 실패 0 을 실측했습니다. `--check`·`sh scripts/check-shared.sh`·`node scripts/build-phase-capability-bundle.mjs --check` 통과.
- lock 회귀 `s01~s03`·`lockjournal.sh`·`t53.sh` 는 exit 0 이고 QA 기준 출력과 같습니다. 다른 점은 s01 마지막 `ls` 의 locks 폴더 권한 표기 한 줄뿐입니다. 이 변경은 폴더 생성 코드를 건드리지 않았으므로 sandbox 차이로 봅니다(추정).
- 모든 `*.test.mjs` 는 저장소 밖 TMPDIR 에서 돌렸습니다.
- 코드 리뷰는 `.issue/373/evidence/review.json` 에 있습니다. 1차 low 2건(다른 형식 `.tmp` 삭제, 신호 재발생 중복)은 고쳐 다시 리뷰했습니다.

## 남은 이슈

- 리뷰 low 1건. `worktree-environment.mjs` 242~249행의 신호 재발생은 호스트 프로세스가 같은 신호에 자기 처리기를 달아 둔 경우에만 두 번 날 수 있습니다. 기본 처리에서는 첫 재발생으로 프로세스가 끝납니다. 고치지 않았습니다.
- `T48 hook 이 백그라운드 프로세스를 남기면…` 테스트도 subreaper 주입에서는 실패합니다. 손자 프로세스는 이 프로세스의 자식이 아니라 거둘 수 없기 때문입니다. 현장 실패 보고는 없고, 3회 부하 실행에서도 통과했습니다. 필요하면 별도 이슈로 다룹니다.
- T48 현장 실패(load 84)가 입양 프로세스의 회수 지연 때문이라는 판단은 주입 재현과 상태 `Z` 관찰에 근거한 추정입니다. 현장의 입양 프로세스가 무엇이었는지는 확인하지 못했습니다.
- 완료 기준 "수정 뒤 독립 QA(fe-qa) 재검증" 은 이 세션이 판정하지 않습니다.
