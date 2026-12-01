## 작업 요약

Worktrunk 도입을 성능 개선으로 볼 근거가 있는지, Native Git 과 같은 작업량·같은 기계에서 재서 수치로 정했습니다(설계 29장, GIT-35). 측정한 13개 항목 어디에서도 Worktrunk 가 빠르지 않아, 성능을 이유로 권장할 영역은 없고 native 를 기본으로 유지합니다.
측정 중 Worktrunk Provider 의 14.5 위반(사용자 저장소의 `worktrunk.*` 설정을 덮어씀)을 찾아 고쳤습니다.

브랜치 `chore/218-worktree-benchmark`, 커밋 `2f600c7` `9992712` `791e468` `dbd0c06` `00db2a0` `ff31981`. 결과 문서는 `docs/architecture/0.4.0/18-worktree-benchmark.md` 입니다.

## 성능 비교

공개용 2회 측정(커밋 `791e468`, 항목마다 표본 10, 동시 10). 비율은 worktrunk median ÷ native median 입니다. 판정 규칙은 측정 전에 정했습니다. 시도 10회 미만이면 판정하지 않고, 실패율을 먼저 보고, 한쪽 p95 가 다른 쪽 median 보다 작을 때만 빠르다고 봅니다.

| 지표 | native median | worktrunk median | 1회차 판정 | 2회차 판정 |
| --- | ---: | ---: | --- | --- |
| 워크트리 생성 (`issue-start worktree`) | 240 ms | 291 ms | native-faster **×1.22** | native-faster **×1.23** |
| 워크트리 조회, 2개 (`provider.list`) | 2.27 ms | 53 ms | native-faster **×23.36** | native-faster **×18.87** |
| 워크트리 조회, 11개 | 2.90 ms | 72 ms | native-faster **×24.79** | native-faster **×21.21** |
| 워크트리 제거 (`issue-merge cleanup`) | 523 ms | 651 ms | native-faster ×1.25 | no-clear-difference ×0.97 |
| provider 명령만 | 67 ms | 89 ms | native-faster ×1.32 | no-clear-difference ×1.05 |
| 병렬 생성 10개 wall time (T05) | 1,233 ms | 1,504 ms | native-faster **×1.22** | native-faster **×1.23** |
| 병렬 정리 10개 wall time | 1,107 ms | 1,823 ms | native-faster **×1.65** | native-faster **×1.71** |
| 환경 setup cold / warm | 176 / 150 ms | 180 / 165 ms | no-clear-difference | no-clear-difference |
| merge preflight 충돌 없음 / 있음 | 77 / 66 ms | 63 / 61 ms | no-clear-difference | no-clear-difference |
| 중단 복구 (보류 + `--recover`) | 255 ms | 263 ms | no-clear-difference | no-clear-difference |
| 디스크: 워크트리 / cache 복사본 | 8.05 / 14.07 MiB | 8.05 / 14.07 MiB | 같음 | 같음 |

median 은 1회차 값입니다. 실패율은 두 회차 모든 항목 0% 입니다. 확인용 측정까지 7회 중 `worktrunk-faster` 판정은 0건입니다.

측정: `node scripts/benchmark-worktree.mjs --wt <wt>`, Worktrunk v0.83.0 (`/tmp/claude-1000/-home-mineru-Documents-Github-samsara/9a2202cb-0ee6-43c3-b854-82c2e4e1edbf/scratchpad/wt-bin/v0.83.0/worktrunk-aarch64-unknown-linux-musl/wt`, PATH 에는 설치하지 않음). 격리된 임시 합성 저장소(추적 파일 2,000개 × 4KB, 작업량 커밋 `626513f` 두 provider 동일), Cortex-X925 + Cortex-A725 20코어, Ubuntu 24.04.5 aarch64, ext4(reflink 미지원), git 2.43.0, Node v24.22.1, load average 3.9~8.9(다른 세션과 공유하는 기계라 표본마다 provider 순서를 번갈아 돌림). 원본은 `docs/architecture/0.4.0/benchmark/2026-12-01-run{1,2}.json`.

한계 요인(`limiter.sh`, GIT_TRACE): `wt switch --create` 는 git 을 18번, `wt list`·`wt remove` 는 22번 띄웁니다. native 는 각각 4·1·2번입니다. 생성 240 ms 중 provider 명령은 약 67 ms 이고 나머지 약 170 ms 는 두 provider 가 같은 SAMSARA 단계라서, provider 명령이 0 ms 가 돼도 1.4배 넘게 빨라질 수 없습니다. 병렬 정리에서 차이가 커지는 것은 `wt remove` 가 `git-admin` lock 안에서 더 오래 걸려 직렬 구간이 길어지기 때문입니다.

## 권장 범위

| 영역 | 권장 | 근거 |
| --- | --- | --- |
| 기본 provider | native | 생성 ×1.22~1.23, 병렬 생성 ×1.22~1.23 |
| `git.provider=worktrunk` 를 고른 사용자의 생성·제거 | 허용, 성능 이점 없음 | 이슈마다 생성 약 50 ms, 병렬 정리 10개에 약 0.7 s 추가. 실패율은 같음 |
| 조회 | native 유지 | ×19~25. 제품 코드도 이미 native 로 조회 |
| 많은 에이전트의 병렬 생성·정리 | native | 병렬 정리 ×1.65~1.71 |
| 환경 setup, merge preflight, 중단 복구 | 지금 구현 유지 | provider 차이 없음 |
| 14.10 의 evidence·detached·pure-tree·merge simulation·검증·복구 워크트리 | native 유지 | detached 미지원, 생성·제거 이점 없음 |

## 측정 중 찾아 고친 결함

- **14.5 위반, 고침.** `wt` v0.83.0 은 옵션과 무관하게 저장소 `.git/config` 에 `worktrunk.history`·`history-path`·`hints.*`(switch), `worktrunk.default-branch`(list)를 씁니다. 그래서 SAMSARA 가 워크트리를 만들 때마다 사용자의 `wt switch -` 대상이 바뀌었습니다. 모든 wt 호출이 지나는 `runWorktrunk` 에서 실행 전 `worktrunk.*` 를 읽고 바뀐 키만 되돌립니다. 회귀 테스트를 native·scripted·실제 wt 세 종류로 추가했고, 수정 전에는 worktrunk 두 종류가 실패했습니다.
- **진단 보강.** 확인용 측정 한 회차에서 native 병렬 생성 100개 중 1개가 `git 저장소가 아니다` 로 실패했습니다. 이후 약 1,500회에서는 재현되지 않아 원인을 확정하지 못했습니다. 오류가 git 의 종료 코드·시그널·stderr 를 지우고 있었으므로, 다음 발생 때 원인이 남도록 고쳤습니다. 위험 목록 R-30 에 적었습니다.

## 변경 파일

- `scripts/benchmark-worktree.mjs`: 벤치마크. 격리 임시 저장소, 29.5 조건, median·p95·실패율·CPU·RSS, wt 가 없으면 worktrunk 항목 not-run
- `scripts/benchmark-worktree.test.mjs`: wt 를 숨기고 끝까지 도는지, 판정 규칙, 통계
- `tools/shared/worktree-provider.mjs` (+ 사본 2개): `worktrunk.*` 저장소 설정 복원
- `tools/shared/issue-lock.mjs`, `issue-settings.mjs` (+ 사본 14개): 저장소 판정 실패에 git 사유 포함
- `skills/issue-start/scripts/worktree-provider.test.mjs`, `tools/shared/issue-lock.test.mjs`: 회귀 테스트
- `skills/*/contracts/issue-phase-capability-bundle-v1.json`: 공유 모듈 변경에 따른 재생성
- `docs/architecture/0.4.0/18-worktree-benchmark.md`, `benchmark/*.json`: 결과·권장 범위·원본
- `docs/architecture/0.4.0/09`, `13`, `16`, `README.md`: R-30·R-31, 결과 링크, T05 worktrunk 행 not-run → passed

## 검증

- 전체 테스트 `node --test $(git ls-files '*.test.mjs')` (`ff31981`, `SAMSARA_TEST_WT` 로 실제 wt v0.83.0 사용): 789건 중 788 통과, 실패 0, skip 1(`pwsh` 없음). 실제 wt 가 필요한 테스트도 모두 실행됨. 변경 전 기준선은 782건 중 772 통과, skip 10(wt 없음 9 포함)
- T05 worktrunk(real) 병렬 10개 생성·정리 통과. 16 문서의 not-run 행을 passed 로 바꿈
- wt 없이 벤치마크 실행: exit 0, worktrunk 항목 모두 not-run (`benchmark-without-wt.md`)
- `sh scripts/check-shared.sh`, `node scripts/build-phase-capability-bundle.mjs --check`, `node scripts/verify-distribution.mjs` 모두 exit 0
- 코드 리뷰(별도 서브에이전트) 3회. 1차 medium 2·low 4, 2차 low 5, 3차 low 2. critical·high 0. medium 전부와 low 대부분을 고침

증거 원본: `.issue/218/evidence/` 의 `after/benchmark-run{1,2}.md`, `after/limiter.txt`, `after/worktrunk-config-writes.txt`, `before/provider-config-test-red.txt`, `after/regression.txt`, `after/verdict-recheck.txt`, `after/pre-diagnostic-run1.json`, `lever/*.sh`.

## 남은 이슈

- R-30 원인 미확정. 다음 발생 시 오류에 남는 git 사유로 원인을 정해야 합니다
- 미측정(not-run): 실제 패키지 관리자 설치 시간, 개발 서버·테스트 환경 기동, reflink 파일시스템 저장 공간, OS page cache 를 비운 cold, scheduler·review 재검증·agent idle(#219 와 함께)
- 리뷰 low: 지표 키 `discover-1` 은 메인 워크트리를 빼고 `discover-11` 은 넣어 키 이름이 다름(화면 라벨은 2개·11개로 바름. 공개 원본과의 호환 때문에 유지). 생성이 한쪽만 실패하면 조회·제거 지표가 실패율 판정으로 바뀜(사유 문자열로 구분 가능, 현재 결과에는 해당 없음)
- `verify-distribution` 의 `cache-copy-policy` 항목이 "#211 이 아직 구현되지 않았다" 로 not-run 을 보고합니다. #211 은 merge 됐으므로 이 문구는 낡았습니다. #264 영역이라 이 이슈에서 고치지 않았습니다
- 측정은 aarch64 musl 빌드 wt 하나로만 했습니다
