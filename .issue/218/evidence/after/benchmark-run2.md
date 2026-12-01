### 측정 조건 (설계 29.5)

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
| Load Average (1·5·15분) | 시작 4.53 4.18 5.15, 끝 8.85 5.29 5.37 |
| 측정 시각 | 2026-12-01T01:22:30.251Z |

### 결과

| 항목 | Provider | 성공/시도 | 실패율 | median | p95 | min | max | CPU median | max RSS median |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 워크트리 생성 (issue-start worktree) | native | 10/10 | 0.0% | 241 ms | 266 ms | 200 ms | 266 ms | 0.22 s | 62 MiB |
| 워크트리 생성 (issue-start worktree) | worktrunk | 10/10 | 0.0% | 298 ms | 308 ms | 258 ms | 308 ms | 0.29 s | 62 MiB |
| 워크트리 조회 (provider.list, 워크트리 2개) | native | 10/10 | 0.0% | 2.39 ms | 2.97 ms | 2.13 ms | 2.97 ms | - | - |
| 워크트리 조회 (provider.list, 워크트리 2개) | worktrunk | 10/10 | 0.0% | 45 ms | 61 ms | 39 ms | 61 ms | - | - |
| 워크트리 제거 (issue-merge cleanup) | native | 10/10 | 0.0% | 537 ms | 585 ms | 304 ms | 585 ms | 0.53 s | 63 MiB |
| 워크트리 제거 (issue-merge cleanup) | worktrunk | 10/10 | 0.0% | 521 ms | 673 ms | 358 ms | 673 ms | 0.57 s | 63 MiB |
| provider 명령만 (git worktree add / wt switch --create) | native | 10/10 | 0.0% | 68 ms | 80 ms | 52 ms | 80 ms | - | - |
| provider 명령만 (git worktree add / wt switch --create) | worktrunk | 10/10 | 0.0% | 72 ms | 100 ms | 66 ms | 100 ms | - | - |
| 병렬 생성 wall time (T05) | native | 10/10 | 0.0% | 1225 ms | 1358 ms | 1202 ms | 1358 ms | - | - |
| 병렬 생성 wall time (T05) | worktrunk | 10/10 | 0.0% | 1508 ms | 1569 ms | 1442 ms | 1569 ms | - | - |
| 병렬 생성 중 프로세스 하나 | native | 100/100 | 0.0% | 730 ms | 1218 ms | 224 ms | 1346 ms | - | - |
| 병렬 생성 중 프로세스 하나 | worktrunk | 100/100 | 0.0% | 867 ms | 1500 ms | 257 ms | 1564 ms | - | - |
| 워크트리 조회 (provider.list, 워크트리 11개) | native | 10/10 | 0.0% | 3.11 ms | 3.65 ms | 1.99 ms | 3.65 ms | - | - |
| 워크트리 조회 (provider.list, 워크트리 11개) | worktrunk | 10/10 | 0.0% | 66 ms | 85 ms | 61 ms | 85 ms | - | - |
| 병렬 정리 wall time | native | 10/10 | 0.0% | 1062 ms | 1152 ms | 954 ms | 1152 ms | - | - |
| 병렬 정리 wall time | worktrunk | 10/10 | 0.0% | 1813 ms | 1890 ms | 1704 ms | 1890 ms | - | - |
| 환경 setup cold (hook 설치) | native | 10/10 | 0.0% | 178 ms | 256 ms | 154 ms | 256 ms | 0.19 s | 63 MiB |
| 환경 setup cold (hook 설치) | worktrunk | 10/10 | 0.0% | 179 ms | 270 ms | 160 ms | 270 ms | 0.19 s | 63 MiB |
| 환경 setup warm (cache 복사) | native | 10/10 | 0.0% | 160 ms | 208 ms | 136 ms | 208 ms | 0.16 s | 64 MiB |
| 환경 setup warm (cache 복사) | worktrunk | 10/10 | 0.0% | 168 ms | 212 ms | 140 ms | 212 ms | 0.17 s | 64 MiB |
| merge preflight (충돌 없음) | native | 10/10 | 0.0% | 63 ms | 90 ms | 59 ms | 90 ms | 0.06 s | 54 MiB |
| merge preflight (충돌 없음) | worktrunk | 10/10 | 0.0% | 69 ms | 113 ms | 56 ms | 113 ms | 0.07 s | 54 MiB |
| merge preflight (충돌 있음) | native | 10/10 | 0.0% | 65 ms | 86 ms | 58 ms | 86 ms | 0.06 s | 54 MiB |
| merge preflight (충돌 있음) | worktrunk | 10/10 | 0.0% | 68 ms | 120 ms | 55 ms | 120 ms | 0.07 s | 54 MiB |
| 중단 복구 (재실행 보류 + --recover) | native | 10/10 | 0.0% | 260 ms | 352 ms | 248 ms | 352 ms | 0.25 s | 62 MiB |
| 중단 복구 (재실행 보류 + --recover) | worktrunk | 10/10 | 0.0% | 295 ms | 337 ms | 235 ms | 337 ms | 0.29 s | 63 MiB |

### 판정

규칙: 표본 10개 미만이면 insufficient-samples. 실패율이 다르면 실패가 적은 쪽. 한쪽 p95 < 다른 쪽 median 일 때만 빠르다고 본다. 비율은 worktrunk median ÷ native median.

| 항목 | native median | worktrunk median | 판정 | 비율 |
| --- | --- | --- | --- | --- |
| 워크트리 생성 (issue-start worktree) | 241 ms | 298 ms | native-faster | ×1.23 |
| 워크트리 조회 (provider.list, 워크트리 2개) | 2.39 ms | 45 ms | native-faster | ×18.87 |
| 워크트리 제거 (issue-merge cleanup) | 537 ms | 521 ms | no-clear-difference | ×0.97 |
| provider 명령만 (git worktree add / wt switch --create) | 68 ms | 72 ms | no-clear-difference | ×1.05 |
| 병렬 생성 wall time (T05) | 1225 ms | 1508 ms | native-faster | ×1.23 |
| 병렬 생성 중 프로세스 하나 | 730 ms | 867 ms | no-clear-difference | ×1.19 |
| 워크트리 조회 (provider.list, 워크트리 11개) | 3.11 ms | 66 ms | native-faster | ×21.21 |
| 병렬 정리 wall time | 1062 ms | 1813 ms | native-faster | ×1.71 |
| 환경 setup cold (hook 설치) | 178 ms | 179 ms | no-clear-difference | ×1.01 |
| 환경 setup warm (cache 복사) | 160 ms | 168 ms | no-clear-difference | ×1.05 |
| merge preflight (충돌 없음) | 63 ms | 69 ms | no-clear-difference | ×1.10 |
| merge preflight (충돌 있음) | 65 ms | 68 ms | no-clear-difference | ×1.05 |
| 중단 복구 (재실행 보류 + --recover) | 260 ms | 295 ms | no-clear-difference | ×1.14 |

### 디스크 사용량

| Provider | 워크트리 하나 (파일 크기 합) | 워크트리 하나 (할당 블록) | .git/worktrees/<이름> | 환경 warm 의 .bench-deps 복사본 (할당 블록) |
| --- | --- | --- | --- | --- |
| native | 8.03 MiB | 8.05 MiB | 0.20 MiB | 14.07 MiB |
| worktrunk | 8.03 MiB | 8.05 MiB | 0.20 MiB | 14.07 MiB |

reflink unsupported. copy-on-write 가 없어 cache 를 복사하는 워크트리마다 14.07 MiB 가 그대로 늘어난다. 동시 10개면 140.74 MiB.
