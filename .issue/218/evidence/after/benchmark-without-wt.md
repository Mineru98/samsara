[bench] wt: not-run (없음)
[bench] warm-up
[bench] 생성·조회·제거 2회
[bench] provider 명령 단독 2회
[bench] 병렬 3개 생성·정리 2라운드
[bench] 환경 setup cold 2회
[bench] 환경 setup warm 2회
[bench] merge preflight 2회
[bench] 중단 복구 2회
### 측정 조건 (설계 29.5)

| 항목 | 값 |
| --- | --- |
| Repository | 격리된 임시 합성 저장소(추적 파일 50개 × 4KB, 50개 디렉터리) + 임시 bare origin. 사용자 저장소에서 돌리지 않는다 |
| Commit SHA (작업량) | `c1aefb431f04be50273028594281c58762f89030` (두 provider 동일: true) |
| Commit SHA (samsara) | `ff31981f07b2af2c28d0fb501778c00557f979d3` |
| Hardware | Cortex-X925 + Cortex-A725, 논리 CPU 20, RAM 121.7 GiB |
| Operating System | Ubuntu 24.04.5 LTS, Linux 7.0.0-1019-nvidia arm64 |
| Filesystem | ext4, reflink unsupported |
| Git Version | git version 2.43.0 |
| Worktrunk Version | not-run: wt 를 찾지 못했다(--wt, SAMSARA_TEST_WT, PATH) |
| Node.js | v24.22.1 |
| Cache Condition | 워크트리 작업: warm. OS page cache 는 비우지 않는다(root 권한 없음). provider 마다 생성·정리 1회를 버리고 시작한다. 환경 cold: 의존성 cache 없음. 승인된 pre-start hook 이 .bench-deps 를 새로 만든다(설치 대역). 환경 warm: 원본 체크아웃의 .bench-deps 를 승인된 cache 로 복사하고 hook 은 건너뛴다 |
| Concurrent Agent Count | 3 (병렬 항목). 나머지는 1 |
| Workload | 추적 파일 50개 × 4KB, 의존성 10개 × 4KB, gh 는 가짜(이슈 CLOSED, PR MERGED) |
| Sample Count | 항목마다 2 (판정 최소 10) |
| Resource Usage | GNU time: 프로세스 트리의 user+sys CPU 초, 최대 RSS |
| Load Average (1·5·15분) | 시작 11.25 8.52 6.66, 끝 10.51 8.42 6.63 |
| 측정 시각 | 2026-12-01T01:34:12.940Z |

### 결과

| 항목 | Provider | 성공/시도 | 실패율 | median | p95 | min | max | CPU median | max RSS median |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 워크트리 생성 (issue-start worktree) | native | 2/2 | 0.0% | 174 ms | 196 ms | 152 ms | 196 ms | 0.13 s | 57 MiB |
| 워크트리 생성 (issue-start worktree) | worktrunk | - | - | not-run | - | - | - | - | - |
| 워크트리 조회 (provider.list, 워크트리 2개) | native | 2/2 | 0.0% | 2.58 ms | 2.88 ms | 2.28 ms | 2.88 ms | - | - |
| 워크트리 조회 (provider.list, 워크트리 2개) | worktrunk | - | - | not-run | - | - | - | - | - |
| 워크트리 제거 (issue-merge cleanup) | native | 2/2 | 0.0% | 240 ms | 244 ms | 235 ms | 244 ms | 0.22 s | 62 MiB |
| 워크트리 제거 (issue-merge cleanup) | worktrunk | - | - | not-run | - | - | - | - | - |
| provider 명령만 (git worktree add / wt switch --create) | native | 2/2 | 0.0% | 9.13 ms | 10 ms | 8.13 ms | 10 ms | - | - |
| provider 명령만 (git worktree add / wt switch --create) | worktrunk | - | - | not-run | - | - | - | - | - |
| 병렬 생성 wall time (T05) | native | 2/2 | 0.0% | 288 ms | 296 ms | 281 ms | 296 ms | - | - |
| 병렬 생성 wall time (T05) | worktrunk | - | - | not-run | - | - | - | - | - |
| 병렬 생성 중 프로세스 하나 | native | 6/6 | 0.0% | 212 ms | 293 ms | 155 ms | 293 ms | - | - |
| 병렬 생성 중 프로세스 하나 | worktrunk | - | - | not-run | - | - | - | - | - |
| 워크트리 조회 (provider.list, 워크트리 4개) | native | 2/2 | 0.0% | 2.34 ms | 2.80 ms | 1.89 ms | 2.80 ms | - | - |
| 워크트리 조회 (provider.list, 워크트리 4개) | worktrunk | - | - | not-run | - | - | - | - | - |
| 병렬 정리 wall time | native | 2/2 | 0.0% | 362 ms | 365 ms | 359 ms | 365 ms | - | - |
| 병렬 정리 wall time | worktrunk | - | - | not-run | - | - | - | - | - |
| 환경 setup cold (hook 설치) | native | 2/2 | 0.0% | 90 ms | 92 ms | 87 ms | 92 ms | 0.09 s | 58 MiB |
| 환경 setup cold (hook 설치) | worktrunk | - | - | not-run | - | - | - | - | - |
| 환경 setup warm (cache 복사) | native | 2/2 | 0.0% | 95 ms | 109 ms | 81 ms | 109 ms | 0.10 s | 57 MiB |
| 환경 setup warm (cache 복사) | worktrunk | - | - | not-run | - | - | - | - | - |
| merge preflight (충돌 없음) | native | 2/2 | 0.0% | 102 ms | 116 ms | 89 ms | 116 ms | 0.08 s | 54 MiB |
| merge preflight (충돌 없음) | worktrunk | - | - | not-run | - | - | - | - | - |
| merge preflight (충돌 있음) | native | 2/2 | 0.0% | 73 ms | 79 ms | 67 ms | 79 ms | 0.07 s | 54 MiB |
| merge preflight (충돌 있음) | worktrunk | - | - | not-run | - | - | - | - | - |
| 중단 복구 (재실행 보류 + --recover) | native | 2/2 | 0.0% | 223 ms | 232 ms | 213 ms | 232 ms | 0.21 s | 63 MiB |
| 중단 복구 (재실행 보류 + --recover) | worktrunk | - | - | not-run | - | - | - | - | - |

### 판정

규칙: 시도 10회 미만이면 insufficient-samples. 실패율이 다르면 실패가 적은 쪽. 성공 표본이 양쪽 10개 이상일 때만 시간을 비교하고, 한쪽 p95 < 다른 쪽 median 일 때만 빠르다고 본다. 비율은 worktrunk median ÷ native median.

| 항목 | native median | worktrunk median | 판정 | 비율 |
| --- | --- | --- | --- | --- |
| 워크트리 생성 (issue-start worktree) | 174 ms | not-run | not-run | - |
| 워크트리 조회 (provider.list, 워크트리 2개) | 2.58 ms | not-run | not-run | - |
| 워크트리 제거 (issue-merge cleanup) | 240 ms | not-run | not-run | - |
| provider 명령만 (git worktree add / wt switch --create) | 9.13 ms | not-run | not-run | - |
| 병렬 생성 wall time (T05) | 288 ms | not-run | not-run | - |
| 병렬 생성 중 프로세스 하나 | 212 ms | not-run | not-run | - |
| 워크트리 조회 (provider.list, 워크트리 4개) | 2.34 ms | not-run | not-run | - |
| 병렬 정리 wall time | 362 ms | not-run | not-run | - |
| 환경 setup cold (hook 설치) | 90 ms | not-run | not-run | - |
| 환경 setup warm (cache 복사) | 95 ms | not-run | not-run | - |
| merge preflight (충돌 없음) | 102 ms | not-run | not-run | - |
| merge preflight (충돌 있음) | 73 ms | not-run | not-run | - |
| 중단 복구 (재실행 보류 + --recover) | 223 ms | not-run | not-run | - |

### 디스크 사용량

| Provider | 워크트리 하나 (파일 크기 합) | 워크트리 하나 (할당 블록) | .git/worktrees/<이름> | 환경 warm 의 .bench-deps 복사본 (할당 블록) |
| --- | --- | --- | --- | --- |
| native | 0.41 MiB | 0.44 MiB | 0.04 MiB | 0.08 MiB |
| worktrunk | not-run | - | - | - |

reflink unsupported. copy-on-write 가 없어 cache 를 복사하는 워크트리마다 0.08 MiB 가 그대로 늘어난다. 동시 3개면 0.25 MiB.
