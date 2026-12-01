# 18. Native Git 대비 Worktrunk 벤치마크

설계 29장(GIT-35, 이슈 #218)의 측정 결과다. Worktrunk 도입을 성능 개선으로 보지 않고, Native Git 과 같은 작업량·같은 기계에서 비교해 어느 영역에 Worktrunk 를 권장하고 어느 영역을 native 로 유지할지 수치로 정한다.

## 결론

측정한 13개 항목 어디에서도 Worktrunk 가 native 보다 빠르지 않았다. 공개용 2회와 그 전의 확인용 5회, 모두 7회 측정에서 `worktrunk-faster` 판정은 0건이다. 확인용 한 회차에서 병렬 생성이 `worktrunk-fewer-failures` 로 나온 것은 native 쪽 실패 1건 때문이다([아래](#병렬-생성-중-한-번-git-저장소가-아니다-원인-미확정-진단-보강)). 그래서 성능을 이유로 Worktrunk 를 권장하는 영역은 없다. Worktrunk 는 사용자가 `git.provider=worktrunk` 로 고른 경우의 생성·제거에만 쓰고, 나머지는 native 로 유지한다(아래 [권장 범위](#권장-범위)).

두 회차 모두 native 가 빨랐던 항목은 생성(×1.22~1.23), 조회(×19~25), 병렬 생성 10개(×1.22~1.23), 병렬 정리 10개(×1.65~1.71)다. 단일 제거와 provider 명령 단독은 회차마다 판정이 갈렸다. 환경 setup, merge preflight, 중단 복구는 두 회차 모두 차이가 없었다. 이 세 가지는 provider 와 상관없는 SAMSARA 코드라서 예상과 같다.

측정 중 Worktrunk Provider 의 명세 미충족 하나를 찾아 고쳤다. `wt` 는 옵션과 무관하게 저장소 `.git/config` 에 자기 상태를 쓴다. SAMSARA 가 워크트리를 만들 때마다 사용자의 `worktrunk.history`(`wt switch -` 가 돌아갈 곳)가 덮어써졌다. 설계 14.5 "사용자의 Worktrunk 설정을 SAMSARA가 무단으로 변경하지 않는다" 위반이다([찾은 결함](#측정-중-찾은-결함)).

## 실행 방법

```sh
node scripts/benchmark-worktree.mjs [--wt <wt 실행 파일>] [--samples 10] [--width 10] \
  [--files 2000] [--file-kb 4] [--deps-files 400] [--deps-kb 32] [--out result.json] [--report report.md]
```

`wt` 는 `--wt`, `SAMSARA_TEST_WT`, PATH 순서로 찾는다. 못 찾으면 native 만 측정하고 worktrunk 항목은 모두 `not-run` 으로 남긴다. 통과나 0 으로 세지 않는다. 이 동작은 `scripts/benchmark-worktree.test.mjs` 가 wt 를 PATH 에서 숨기고 끝까지 돌려 확인한다.

스크립트는 임시 폴더에 HOME, bare origin, 합성 저장소를 새로 만들고 실제 `issue-start.mjs worktree`·`environment`, `issue-merge.mjs cleanup`·`preflight` 프로세스를 띄운다. 사용자 저장소와 사용자 git·Worktrunk 설정은 읽지도 바꾸지도 않는다. GitHub 은 가짜 `gh`(이슈 CLOSED, PR MERGED)로 대신한다. 두 provider 의 작업량 커밋 SHA 가 같은지 조건 표에 남긴다.

측정 방법의 요점은 다음과 같다.

- 표본마다 provider 순서를 번갈아 돌린다. 측정 중 기계 부하가 바뀌어도 한쪽에만 쌓이지 않게 하기 위해서다. 이 기계는 다른 세션과 함께 쓰므로 시작·끝 load average 를 조건에 남긴다.
- 표본마다 실제로 그 provider 가 실행했는지 확인한다. `issue-start` 의 `PROVIDER=` 출력과 `cleanup` JSON 의 `provider` 가 기대와 다르면 실패로 센다.
- 조회는 `provider.list()` 를 같은 프로세스에서 부른 시간이다. 프로세스 기동 비용이 없고, 자원 사용량 열은 비어 있다.
- 자원 사용량은 GNU time 이 잰 프로세스 트리의 user+sys CPU 와 최대 RSS 다. 병렬 항목은 wall time 만 잰다.
- 판정 규칙은 측정 전에 정했다. 시도가 10회 미만이면 `insufficient-samples` 로 판정하지 않는다. 실패율이 다르면 실패가 적은 쪽으로 본다. 시간은 성공 표본이 양쪽 10개 이상일 때만 비교하고, 한쪽 p95 가 다른 쪽 median 보다 작을 때만 빠르다고 본다. 비율은 worktrunk median ÷ native median 이다. 리뷰 뒤 실패율을 성공 표본 수보다 먼저 보도록 순서를 고쳤다(`scripts/benchmark-worktree.mjs` `verdict`). 공개용 2회는 모든 항목의 실패율이 0 이라 판정이 같다. 저장한 원본에 고친 규칙을 다시 적용해 확인했다(`.issue/218/evidence/after/verdict-recheck.txt`).

## 측정 조건 (설계 29.5)

공개용 1회차 조건이다. 2회차는 측정 시각과 load average(시작 4.53 4.18 5.15, 끝 8.85 5.29 5.37)만 다르다. 원본은 [benchmark/2026-12-01-run1.json](benchmark/2026-12-01-run1.json), [benchmark/2026-12-01-run2.json](benchmark/2026-12-01-run2.json) 이다.

| 항목 | 값 |
| --- | --- |
| Repository | 격리된 임시 합성 저장소(추적 파일 2000개 × 4KB, 50개 디렉터리) + 임시 bare origin. 사용자 저장소에서 돌리지 않는다 |
| Commit SHA (작업량) | `626513f3936dcc0372032515c04e1c2214554411` (두 provider 동일: true) |
| Commit SHA (samsara) | `791e468822715f1a23317c44b24bdeb44151542e` |
| Hardware | Cortex-X925 + Cortex-A725, 논리 CPU 20, RAM 121.7 GiB |
| Operating System | Ubuntu 24.04.5 LTS, Linux 7.0.0-1019-nvidia arm64 |
| Filesystem | ext4, reflink unsupported |
| Git Version | git version 2.43.0 |
| Worktrunk Version | v0.83.0 (`/tmp/claude-1000/-home-mineru-Documents-Github-samsara/9a2202cb-0ee6-43c3-b854-82c2e4e1edbf/scratchpad/wt-bin/v0.83.0/worktrunk-aarch64-unknown-linux-musl/wt`) |
| Node.js | v24.22.1 |
| Cache Condition | 워크트리 작업: warm. OS page cache 는 비우지 않는다(root 권한 없음). provider 마다 생성·정리 1회를 버리고 시작한다. 환경 cold: 의존성 cache 없음. 승인된 pre-start hook 이 .bench-deps 를 새로 만든다(설치 대역). 환경 warm: 원본 체크아웃의 .bench-deps 를 승인된 cache 로 복사하고 hook 은 건너뛴다 |
| Concurrent Agent Count | 10 (병렬 항목). 나머지는 1 |
| Workload | 추적 파일 2000개 × 4KB, 의존성 400개 × 32KB, gh 는 가짜(이슈 CLOSED, PR MERGED) |
| Sample Count | 항목마다 10 (판정 최소 10) |
| Resource Usage | GNU time: 프로세스 트리의 user+sys CPU 초, 최대 RSS |
| Load Average (1·5·15분) | 시작 4.76 3.86 5.22, 끝 4.53 4.18 5.15 |
| 측정 시각 | 2026-12-01T01:20:08.194Z |


## 결과

1회차 전체 표다. 2회차 표는 `.issue/218/evidence/after/benchmark-run2.md` 에 있다.

| 항목 | Provider | 성공/시도 | 실패율 | median | p95 | min | max | CPU median | max RSS median |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 워크트리 생성 (issue-start worktree) | native | 10/10 | 0.0% | 240 ms | 263 ms | 219 ms | 263 ms | 0.21 s | 62 MiB |
| 워크트리 생성 (issue-start worktree) | worktrunk | 10/10 | 0.0% | 291 ms | 338 ms | 251 ms | 338 ms | 0.28 s | 62 MiB |
| 워크트리 조회 (provider.list, 워크트리 2개) | native | 10/10 | 0.0% | 2.27 ms | 3.00 ms | 1.95 ms | 3.00 ms | - | - |
| 워크트리 조회 (provider.list, 워크트리 2개) | worktrunk | 10/10 | 0.0% | 53 ms | 66 ms | 44 ms | 66 ms | - | - |
| 워크트리 제거 (issue-merge cleanup) | native | 10/10 | 0.0% | 523 ms | 613 ms | 269 ms | 613 ms | 0.52 s | 63 MiB |
| 워크트리 제거 (issue-merge cleanup) | worktrunk | 10/10 | 0.0% | 651 ms | 698 ms | 375 ms | 698 ms | 0.70 s | 63 MiB |
| provider 명령만 (git worktree add / wt switch --create) | native | 10/10 | 0.0% | 67 ms | 79 ms | 52 ms | 79 ms | - | - |
| provider 명령만 (git worktree add / wt switch --create) | worktrunk | 10/10 | 0.0% | 89 ms | 96 ms | 69 ms | 96 ms | - | - |
| 병렬 생성 wall time (T05) | native | 10/10 | 0.0% | 1233 ms | 1334 ms | 1095 ms | 1334 ms | - | - |
| 병렬 생성 wall time (T05) | worktrunk | 10/10 | 0.0% | 1504 ms | 1546 ms | 1428 ms | 1546 ms | - | - |
| 병렬 생성 중 프로세스 하나 | native | 100/100 | 0.0% | 743 ms | 1228 ms | 220 ms | 1325 ms | - | - |
| 병렬 생성 중 프로세스 하나 | worktrunk | 100/100 | 0.0% | 841 ms | 1492 ms | 258 ms | 1535 ms | - | - |
| 워크트리 조회 (provider.list, 워크트리 11개) | native | 10/10 | 0.0% | 2.90 ms | 3.59 ms | 1.79 ms | 3.59 ms | - | - |
| 워크트리 조회 (provider.list, 워크트리 11개) | worktrunk | 10/10 | 0.0% | 72 ms | 97 ms | 64 ms | 97 ms | - | - |
| 병렬 정리 wall time | native | 10/10 | 0.0% | 1107 ms | 1192 ms | 937 ms | 1192 ms | - | - |
| 병렬 정리 wall time | worktrunk | 10/10 | 0.0% | 1823 ms | 1950 ms | 1724 ms | 1950 ms | - | - |
| 환경 setup cold (hook 설치) | native | 10/10 | 0.0% | 176 ms | 219 ms | 156 ms | 219 ms | 0.18 s | 63 MiB |
| 환경 setup cold (hook 설치) | worktrunk | 10/10 | 0.0% | 180 ms | 211 ms | 144 ms | 211 ms | 0.19 s | 63 MiB |
| 환경 setup warm (cache 복사) | native | 10/10 | 0.0% | 150 ms | 178 ms | 129 ms | 178 ms | 0.16 s | 64 MiB |
| 환경 setup warm (cache 복사) | worktrunk | 10/10 | 0.0% | 165 ms | 187 ms | 143 ms | 187 ms | 0.17 s | 64 MiB |
| merge preflight (충돌 없음) | native | 10/10 | 0.0% | 77 ms | 83 ms | 57 ms | 83 ms | 0.07 s | 54 MiB |
| merge preflight (충돌 없음) | worktrunk | 10/10 | 0.0% | 63 ms | 88 ms | 56 ms | 88 ms | 0.06 s | 54 MiB |
| merge preflight (충돌 있음) | native | 10/10 | 0.0% | 66 ms | 79 ms | 55 ms | 79 ms | 0.07 s | 54 MiB |
| merge preflight (충돌 있음) | worktrunk | 10/10 | 0.0% | 61 ms | 92 ms | 56 ms | 92 ms | 0.05 s | 54 MiB |
| 중단 복구 (재실행 보류 + --recover) | native | 10/10 | 0.0% | 255 ms | 291 ms | 229 ms | 291 ms | 0.23 s | 63 MiB |
| 중단 복구 (재실행 보류 + --recover) | worktrunk | 10/10 | 0.0% | 263 ms | 303 ms | 234 ms | 303 ms | 0.25 s | 63 MiB |


## 판정 (두 회차)

| 항목 | 1회차 native / worktrunk median | 1회차 판정 | 2회차 native / worktrunk median | 2회차 판정 |
| --- | --- | --- | --- | --- |
| 워크트리 생성 (issue-start worktree) | 240 / 291 ms | native-faster ×1.22 | 241 / 298 ms | native-faster ×1.23 |
| 워크트리 조회, 2개 (provider.list) | 2.27 / 53 ms | native-faster ×23.36 | 2.39 / 45 ms | native-faster ×18.87 |
| 워크트리 제거 (issue-merge cleanup) | 523 / 651 ms | native-faster ×1.25 | 537 / 521 ms | no-clear-difference ×0.97 |
| provider 명령만 (git worktree add / wt switch --create) | 67 / 89 ms | native-faster ×1.32 | 68 / 72 ms | no-clear-difference ×1.05 |
| 병렬 생성 10개 wall time (T05) | 1233 / 1504 ms | native-faster ×1.22 | 1225 / 1508 ms | native-faster ×1.23 |
| 병렬 생성 중 프로세스 하나 | 743 / 841 ms | no-clear-difference ×1.13 | 730 / 867 ms | no-clear-difference ×1.19 |
| 워크트리 조회, 11개 (provider.list) | 2.90 / 72 ms | native-faster ×24.79 | 3.11 / 66 ms | native-faster ×21.21 |
| 병렬 정리 10개 wall time | 1107 / 1823 ms | native-faster ×1.65 | 1062 / 1813 ms | native-faster ×1.71 |
| 환경 setup cold (hook 설치) | 176 / 180 ms | no-clear-difference ×1.02 | 178 / 179 ms | no-clear-difference ×1.01 |
| 환경 setup warm (cache 복사) | 150 / 165 ms | no-clear-difference ×1.10 | 160 / 168 ms | no-clear-difference ×1.05 |
| merge preflight (충돌 없음) | 77 / 63 ms | no-clear-difference ×0.82 | 63 / 69 ms | no-clear-difference ×1.10 |
| merge preflight (충돌 있음) | 66 / 61 ms | no-clear-difference ×0.92 | 65 / 68 ms | no-clear-difference ×1.05 |
| 중단 복구 (재실행 보류 + --recover) | 255 / 263 ms | no-clear-difference ×1.03 | 260 / 295 ms | no-clear-difference ×1.14 |

두 회차의 판정이 갈린 단일 제거와 provider 명령 단독은 차이가 잡음 범위에 있다는 뜻으로 읽는다. 어느 쪽이 빠르다고 확정하지 않는다.

## 디스크 사용량

| Provider | 워크트리 하나 (파일 크기 합) | 워크트리 하나 (할당 블록) | .git/worktrees/<이름> | 환경 warm 의 .bench-deps 복사본 (할당 블록) |
| --- | --- | --- | --- | --- |
| native | 8.03 MiB | 8.05 MiB | 0.20 MiB | 14.07 MiB |
| worktrunk | 8.03 MiB | 8.05 MiB | 0.20 MiB | 14.07 MiB |

reflink unsupported. copy-on-write 가 없어 cache 를 복사하는 워크트리마다 14.07 MiB 가 그대로 늘어난다. 동시 10개면 140.74 MiB.

워크트리 본체와 `.git/worktrees/<이름>` 크기는 두 provider 가 같다. Worktrunk 도 내부에서 `git worktree add` 를 부르기 때문이다(아래 한계 요인). 저장 공간 차이는 provider 가 아니라 cache 복사에서 나온다. cache 복사는 SAMSARA 의 `copyCacheEntry` 가 provider 와 상관없이 한다. copy-on-write 복제(`COPYFILE_FICLONE`)를 먼저 시도하고, 지원하지 않는 파일시스템에서는 일반 복사로 바뀐다. 이 기계(ext4)는 reflink 를 지원하지 않는다. 그래서 cache 를 복사하는 워크트리마다 의존성 크기(이 작업량에서 14.07 MiB)가 그대로 늘어나고, 동시 에이전트 10개면 140.7 MiB 다. 실제 `node_modules` 처럼 수백 MiB 인 cache 라면 같은 비율로 커진다(추정). reflink 를 지원하는 파일시스템(btrfs, XFS reflink, APFS)에서는 측정하지 않았다(not-run).

## 한계 요인

숫자가 왜 그 크기인지는 `.issue/218/evidence/lever/limiter.sh` 로 따로 쟀다(결과 `.issue/218/evidence/after/limiter.txt`). `GIT_TRACE` 로 명령 하나가 띄우는 git 프로세스 수를 세고, 기동 시간을 20회 median 으로 쟀다.

| 명령 | git 프로세스 수 | 기동 시간 median |
| --- | --- | --- |
| `git worktree add -b` | 4 | git 3.7 ms |
| `wt switch --create --base --path --no-cd --no-hooks --format=json` | 18 (그중 `git worktree add -b` 1회) | wt 6.85 ms |
| `git worktree list --porcelain -z` | 1 | - |
| `wt list --format=json` | 22 | - |
| `git worktree remove` | 2 | - |
| `wt remove --no-delete-branch --foreground --no-hooks --format=json` | 22 | - |
| `node -e 0` | - | 23.1 ms |

이 표가 결과를 설명한다.

- 조회가 19~25배 느린 것은 `wt list` 가 git 을 22번 띄우고, SAMSARA 가 호출마다 격리용 빈 설정 파일을 만들고 `worktrunk.*` 설정을 앞뒤로 읽어 되돌리기(git 2회 이상) 때문이다. native 는 git 한 번이다.
- 생성에서 native 와 Worktrunk 의 차이(1회차 51 ms, 2회차 57 ms)는 provider 명령 단독 차이(22 ms, 3 ms)보다 크다. 나머지는 이번에 넣은 설정 복원(아래 결함)이 wt 호출마다 더하는 git 설정 읽기 2회와 바뀐 키 되돌리기로 본다(추정). 복원을 넣기 전 첫 측정(`.issue/218/evidence/after/pre-fix-run.json`, 부하가 더 높았던 때)에서는 생성 차이가 26 ms 였다. 생성 전체 240 ms 중 provider 명령은 약 67 ms 다. 나머지 약 170 ms 는 node 기동(23 ms), 받아오기, lock, Journal, postcondition, 이슈 메타데이터 복사로 두 provider 가 같다. 그래서 provider 명령이 0 ms 가 되더라도 생성은 약 1.4배 이상 빨라질 수 없다(계산).
- 병렬 생성 10개의 wall time(약 1.23 s)이 단일 생성(약 0.24 s)의 10배가 아니라 5배인 것은 각 프로세스가 대부분의 단계를 동시에 하고, Git 공용 디렉터리를 바꾸는 구간만 `git-admin` lock 으로 줄을 서기 때문이다(11 ADR Lock 계약). 프로세스 하나의 median(743 ms)이 단일 생성의 3배인 것이 그 대기다.
- 병렬 정리에서 차이가 커지는 것(×1.65~1.71)도 같은 이유다. `wt remove` 의 git 22회가 lock 안에서 실행되어 직렬 구간이 길어진다. 10개면 차이가 약 0.7 s 쌓인다. 단일 제거는 전체 약 520 ms 중 provider 몫이 작아 회차마다 판정이 갈렸다.
- 환경 setup, merge preflight, 중단 복구는 provider 를 거치지 않거나(setup, preflight) 재조정을 native git 으로 한다(복구). 차이가 없는 것이 맞다.
- 환경 setup 은 warm(cache 복사, 150~160 ms)이 cold(설치 대역, 176~178 ms)보다 20 ms 남짓 빠를 뿐이다. 이 측정의 "설치" 는 같은 바이트를 쓰는 node 스크립트라서 실제 패키지 관리자의 내려받기·빌드 비용이 없다. cache 재사용이 실제 의존성 설치를 얼마나 줄이는지는 이 측정으로 정하지 않는다.

## 측정 중 찾은 결함

### Worktrunk 가 저장소 설정의 `worktrunk.*` 를 바꾼다 (설계 14.5, 고침)

`wt` v0.83.0 은 옵션과 무관하게 저장소 설정에 자기 상태를 쓴다. `wt switch` 는 `worktrunk.history`·`worktrunk.history-path`·`worktrunk.hints.<이름>` 을, `wt list` 는 `worktrunk.default-branch` 를 쓴다(`.issue/218/evidence/lever/worktrunk-config-writes.sh`, 결과 `.issue/218/evidence/after/worktrunk-config-writes.txt`). 끄는 옵션은 없다(`wt switch --help`: "Updated automatically on every `wt switch`"). SAMSARA 가 사용자 설정 파일 대신 빈 `--config` 를 넘겨도 이 쓰기는 막히지 않는다.

그래서 `git.provider=worktrunk` 로 워크트리를 만들 때마다 사용자가 쓰던 `wt switch -` 의 대상이 SAMSARA 가 만든 브랜치 기준으로 바뀌었다. `worktrunk.default-branch` 는 Worktrunk 의 기본 브랜치 판정에 쓰인다. 14.5 의 "사용자의 Worktrunk 설정을 SAMSARA가 무단으로 변경하지 않는다" 를 지키지 못한 것이다.

조치는 모든 `wt` 호출이 지나는 `runWorktrunk`(`tools/shared/worktree-provider.mjs`)에 있다. 실행 전 `worktrunk.*` 값을 읽고, 실행 뒤 달라진 키만 그때 값으로 되돌린다. 생성·제거는 이미 `git-admin` lock 안에서 실행되므로 이 되돌림이 다른 SAMSARA 생성·제거와 겹치지 않는다. `wt list` 는 lock 밖이라 동시에 돈 생성의 쓰기를 옛 값으로 덮을 수 있지만, 제품 코드의 조회는 native 로 해서 Worktrunk list 를 부르지 않는다. 설정을 읽거나 되돌리지 못하면 `PROVIDER_ENV_UNPREDICTABLE` 로 실패한다. 회귀 테스트는 `worktree-provider.test.mjs` 의 `[native|worktrunk(scripted)|worktrunk(real)] 생성·조회·제거가 저장소의 worktrunk.* 설정을 바꾸지 않는다(설계 14.5)` 다. 수정 전에는 worktrunk 두 종류가 실패했다(`.issue/218/evidence/before/provider-config-test-red.txt`).

### 병렬 생성 중 한 번 "git 저장소가 아니다" (#333 에서 원인 확정, 고침)

`2f600c7` 에서 돌린 확인용 측정 한 회차에서 native 병렬 생성 100개 중 1개가 `ERROR: git 저장소가 아니다: <새 워크트리 경로>` 로 실패했다(`.issue/218/evidence/after/pre-diagnostic-run1.json`). 같은 회차 worktrunk 100개는 모두 성공했다. 메시지 형태로 보면 생성이 끝난 뒤 `autoSetupEnvironment` → `environmentSettings` → `repoSettingsLocation` 이 새 워크트리에서 실행한 `git worktree list --porcelain` 이 실패했거나 빈 출력을 냈다. 이 호출은 `git-admin` lock 밖이다.

그 뒤 native 병렬 생성 약 1,500회(같은 측정 5회 500, native 전용 측정 3회 300, 생성·정리를 번갈아 돌리는 재현 스크립트 700)와 연결된 워크트리 안에서 동시 add·remove 중 조회 799회를 돌렸지만 다시 나오지 않았다. 원인은 확정하지 못했다. 다만 `repoSettingsLocation`·`repoIdentity` 가 git 이 시그널로 죽거나 실행되지 못한 경우까지 모두 "git 저장소가 아니다" 로 바꿔 원인을 지웠다. 이 부분은 고쳤다(`9992712`). 이제 오류에 git 의 종료 코드·시그널·stderr 첫 줄이 붙는다. 남은 위험은 [09 R-30](09-risk-register.md) 에 적었다.

#333 에서 원인을 git 사유로 확정했다. 다른 프로세스가 워크트리를 만들고 지우는 동안 연결된 워크트리에서 `git worktree list --porcelain` 을 반복해 읽으면(`.issue/333/evidence/lever/worktree-list-race.mjs`, git 2.43.0) 15초 3회 측정의 중앙값으로 37회가 exit 128 로 실패했다(`.issue/333/evidence/before/race-raw-15s-{1,2,3}.json`). stderr 는 네 가지다. 만드는 중에는 `failed to read <repo>/.git/worktrees/<x>/commondir: Success`(빈 파일)·`… No such file or directory`, 지우는 중에는 `failed to read '<repo>/.git/worktrees/<x>/locked'` 와 `Invalid path '<repo>/.git/worktrees/<x>': No such file or directory` 다. #320 의 `readWorktreeList` 재시도는 `failed to read …worktrees/` 만 다시 읽었다. 그래서 #320 코드(`d34564e`)로 읽으면 같은 측정에서 `Invalid path` 만 중앙값 14회 그대로 실패했다(`.issue/333/evidence/before/race-retry-15s-{1,2,3}.json`). T05 는 정리(remove)와 새 생성을 동시에 돌리므로 이 경로를 탄다. 고친 뒤 같은 측정 3회(읽기 8,732·14,117·20,383회)에서 실패는 모두 0회다(`.issue/333/evidence/after/race-retry-15s-{1,2,3}.json`). `scripts/parallel-worktree-recovery.test.mjs` 를 50회 반복해 T05 native 250라운드를 포함한 전 회차가 통과했다(`.issue/333/evidence/after/repeat-50/summary.txt`). `T05 [worktrunk(real)]` 는 측정 기계에 wt 가 없어 not-run 이다. 수정은 `tools/shared/issue-lock.mjs` `readWorktreeList` 가 `Invalid path …worktrees/` 도 다시 읽는 것뿐이다. 목록 읽기는 계속 lock 밖이고, 읽는 쪽이 일시 상태를 다시 읽는 [ADR](11-adr.md) git-admin 계약 그대로다.

## 측정하지 않은 항목

설계 29.1~29.3 중 아래는 측정하지 않았다. 통과나 0 으로 세지 않는다.

| 항목 | 상태 | 사유 |
| --- | --- | --- |
| Dependency Installation Time (실제 패키지 관리자) | not-run | 네트워크·레지스트리에 따라 달라 같은 조건을 만들 수 없다. 설치는 결정적인 대역으로만 쟀다 |
| Development Server Startup, Test Environment Initialization | not-run | SAMSARA 워크플로가 띄우지 않는다. provider 와 무관한 프로젝트 hook 의 몫이다 |
| reflink 지원 파일시스템의 저장 공간 | not-run | 이 기계는 ext4 다 |
| Conflict Analysis Time | 일부 | merge preflight(충돌 있음)만 쟀다. 충돌 해소(resolver)는 에이전트 추론이 대부분이라 provider 비교 대상이 아니다 |
| Scheduler Processing Time, Review Revalidation Cost, Agent Idle Time | not-run | provider 를 거치지 않는다. 29.4 Maintainability 와 함께 #219 가 다룬다 |
| OS page cache 를 비운 cold 측정 | not-run | root 권한이 없다. 워크트리 작업은 warm 이고 provider 마다 1회를 버렸다 |

## 권장 범위

| 영역 | 권장 | 근거 |
| --- | --- | --- |
| 기본 provider | native | 생성 ×1.22~1.23, 병렬 생성 10개 ×1.22~1.23 으로 Worktrunk 가 느리고 빠른 항목은 없다 |
| `git.provider=worktrunk` 를 고른 사용자의 생성·제거 | 허용, 성능 이점은 없음 | 이슈마다 생성 약 50 ms, 병렬 정리 10개에 약 0.7 s 를 더 쓴다. 실패율은 같다(0%). 사용자가 Worktrunk 의 경로 규칙·도구에 맞추고 싶을 때의 선택지다 |
| 워크트리 조회 | native 유지 | ×19~25. 지금 제품 코드도 조회·검사는 native 로 한다(`inspect`, `issue-merge-guard.mjs` 의 `nativeGitProvider.list`) |
| 동시 에이전트가 많은 병렬 생성·정리 | native | `git-admin` lock 안의 provider 구간이 길어져 병렬 정리 ×1.65~1.71 |
| 환경 setup·cache 복사 | SAMSARA 구현 유지 | provider 차이 없음. Worktrunk hook 은 쓰지 않는다(15장) |
| merge preflight, 중단 복구 | native 유지 | provider 차이 없음 |
| Evidence·Detached·pure-tree·Merge Simulation·임시 검증·내부 복구 워크트리(14.10) | native 유지 | Worktrunk 는 detached 를 지원하지 않고(04), 지원하는 생성·제거도 이점이 없다 |

다음 경우 다시 측정한다. `wt` 의 새 버전을 지원 범위에 넣을 때, reflink 를 지원하는 파일시스템을 쓸 때, 저장소가 이 작업량보다 훨씬 클 때다. 큰 저장소에서는 checkout 비용이 커져 비율이 1 에 가까워질 것으로 본다. Worktrunk 도 결국 `git worktree add` 로 checkout 하므로 앞설 이유는 보이지 않는다(추정).
