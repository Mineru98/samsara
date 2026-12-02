## 작업 요약 (QA cycle 7 M02)

T48 "setup 프로세스가 신호로 끝나면 hook 그룹을 정리…" 의 부하 의존 실패는 **제품 경합**이었습니다. 받는 사람은 0.4.0 의 모든 이슈와 hook 을 쓰는 사용자입니다. 부하 높은 기계에서 "전체 회귀 실패 0" 이 거짓으로 깨지지 않고, setup 이 신호로 끝나도 hook 프로세스가 고아로 남지 않습니다.

- **원인.** `runHookCommand` 는 `spawn` 으로 hook `sh` 를 띄운 **뒤에** SIGINT·SIGTERM·SIGHUP 처리기를 달았습니다. `spawn` 이 돌아온 순간 `sh` 는 이미 돌고 있습니다. 부하로 setup 프로세스가 그 사이에 밀리면 `sh` 가 pid 파일을 쓰고, 테스트가 SIGTERM 을 보내고, 처리기가 없으니 기본 동작으로 setup 프로세스만 죽습니다. hook 그룹은 살아 있는 채 남습니다.
- **수정.** 처리기를 `spawn` 전에 답니다. Node 의 신호 처리기는 이벤트 루프에서만 돌므로, 처리기가 실행될 때 `child` 는 이미 정해져 있습니다. `spawn` 이 동기 예외를 던지면 처리기를 떼고 예외를 다시 던집니다.
- **테스트.** 기존 T48 단언은 그대로입니다(완화 없음). `spawn` 이 돌아온 바로 그 자리에서 SIGTERM 을 주입하는 결정적 회귀 테스트를 더했습니다.

## 원인 판정 근거

계측 사본(처리기 등록·신호 수신·재발생 시각과 실패 순간 hook pid 의 `/proc` 상태를 기록)을 CPU 루프 24개 부하에서 120회 돌렸습니다. 실패 2회 모두 아래와 같았습니다.

```text
== run 73 FAIL
TEST alive hook=3269534 runner=3269516 Name: sh | State: S (sleeping) | Tgid: 3269534 | PPid: 1
== run 84 FAIL
TEST alive hook=3270832 runner=3270806 Name: sh | State: S (sleeping) | Tgid: 3270832 | PPid: 1
```

- 실패 회차에는 `registered`(처리기 등록) 줄도 `onSignal` 줄도 없습니다. 통과 회차에는 `registered → onSignal → child exit null SIGKILL → reraise exit-event` 가 모두 남습니다.
- 남은 hook 은 좀비(Z)가 아니라 **살아 있는(S)** `sh` 이고 부모는 1 입니다. 입양 프로세스의 회수 지연(#373 1차 가설)이 아니라, 처리기가 서기 전에 setup 프로세스가 죽은 것입니다.
- 결정적 재현: 새 테스트를 수정 전 코드(eb2aca2)에 돌리면 3/3 실패하고 `sh -c sleep 30` 3개가 PPid 1 로 남습니다. 수정 뒤에는 10/10 통과합니다.

## 변경 전후

| 재현 | 전 (eb2aca2) | 후 |
| --- | ---: | ---: |
| CPU 루프 24개 부하, T48 30회 × 5라운드 | **3/150 실패** | **0/150** |
| 부하 없음(CPU 루프 0개), T48 40회 | 0/40 | 0/40 |
| 계측 사본, 부하 120회 | 2/120 실패(둘 다 처리기 등록 전 사망) | 미측정 (수정 뒤에는 원본 하네스 150회로 대신) |
| 새 결정적 테스트(spawn 직후 SIGTERM 주입) | **3/3 실패** | 10/10 통과 |
| load 40 이상 시작, 전체 묶음 3회 연속 | 미측정 (QA 원본: 01-full-tests-run1 실패) | **3회 모두 exit 0** |

전체 묶음 3회는 시작 load 40.68·45.44·46.39, 각 1210건 중 1198 통과, 실패 0, skip 12, TMPDIR 잔여 0 입니다. 부하 없음 after 40회의 load 는 40.96 이었습니다. 이 기계에서 다른 작업이 돌고 있었고, 하네스가 띄운 CPU 루프는 0개입니다.

## 같은 계열 전수

`git grep` 으로 신호 처리기·detached spawn·`process.on` 을 전수 조사했습니다. 자식을 띄운 뒤에 신호 처리기를 다는 제품 코드는 `runHookCommand` 한 곳입니다. `scripts/benchmark-worktree.mjs` 는 처리기를 모든 detached 자식보다 먼저 답니다. 표는 `same-family.md` 에 있습니다.

## 변경 파일

- `tools/shared/worktree-environment.mjs` 는 신호 처리기를 `spawn` 전에 달고, `spawn` 동기 예외 때 처리기를 뗍니다.
- `tools/shared/worktree-environment.test.mjs` 는 `syncBuiltinESMExports` 로 `child_process.spawn` 을 감싸 hook `sh` 를 띄운 직후 SIGTERM 을 보내는 결정적 테스트를 더했습니다. 기존 T48 단언은 바꾸지 않았습니다.
- 사본 2개(`skills/issue-start`·`skills/issue-end` 의 `worktree-environment.mjs`)는 `node scripts/build-shared-modules.mjs`, capability bundle 3개는 `node scripts/build-phase-capability-bundle.mjs`, README 플랫폼 표는 `node scripts/platform-table.mjs` 로 다시 만들었습니다.

## 검증

- 위 표의 측정 전부. 하네스는 첫 줄에 메인 체크아웃 cwd 가드를 두고, HOME 은 `H=$(mktemp -d …)` 로만 바꾸고, `rm` 은 `"${H:?}"` 만 대상으로 합니다.
- `sh scripts/check-shared.sh` 는 20 sources, 76 copies match. `node scripts/build-phase-capability-bundle.mjs --check` 는 closure 104/104, 3 copies match. `node scripts/platform-table.mjs --check` 통과(1210건 중 1198 통과, 실패 0).
- 모든 `*.test.mjs` 는 저장소 밖 TMPDIR 에서 돌렸습니다.
- 코드 리뷰는 `review.json` 에 있습니다. critical 0, high 0, medium 0, low 4 입니다. 리뷰도 기존 T48 단언이 그대로이고 새 테스트가 수정 전 코드에서 실패함을 직접 확인했습니다.

증거 원본(워크트리 절대 경로, 같은 내용이 main 의 `.issue/373/evidence/` 에 미러됩니다):

- `/home/mineru/Documents/Github/samsara-issue-373-t48/.issue/373/evidence/before/m02-t48-load24-150.log`, `m02-t48-noload-40.log`, `m02-probe.log`, `m02-deterministic-old-code.log`
- `/home/mineru/Documents/Github/samsara-issue-373-t48/.issue/373/evidence/after/m02-t48-load24-150.log`, `m02-t48-noload-40.log`, `m02-full-suite-load40-x3.log`
- `/home/mineru/Documents/Github/samsara-issue-373-t48/.issue/373/evidence/scripts/m02-t48-rate.sh`, `m02-t48-probe.sh`, `m02-full-suite-load.sh`
- `/home/mineru/Documents/Github/samsara-issue-373-t48/.issue/373/evidence/same-family.md`, `review.json`

## 남은 이슈

- 리뷰 low 1. 비동기 spawn 실패(`error` 이벤트) 중 신호가 오면 `exit` 가 오지 않아 1초 타이머로 다시 끝납니다. 정리할 그룹이 없어 고아는 생기지 않고 수정 전과 같은 동작입니다.
- 리뷰 low 2(추론). `spawn` 동기 예외 중에 이미 도착한 신호는 처리기를 떼면서 사라질 수 있습니다. 창이 매우 짧고 인자 오류 같은 드문 경우입니다.
- 리뷰 low 3. 신호를 받은 뒤 이벤트 루프가 1초 넘게 밀리면 재발생 타이머가 `sh` 회수보다 먼저 돌아 좀비가 남을 수 있습니다. 이번에 닫은 창과 다른, 훨씬 드문 경로입니다. 이번 부하 측정 150회와 전체 묶음 3회에서는 나오지 않았습니다.
- 리뷰 low 4. 새 테스트가 실패하면 hook 그룹을 `t.after` 로 정리하지 않아 `sleep 30` 이 30초 남습니다. 회귀가 생겼을 때만의 일이라 고치지 않았습니다.
- 완료 기준 "수정 뒤 독립 QA(fe-qa) cycle 8 재검증" 은 이 세션이 판정하지 않습니다.
