## 작업 요약

워크트리를 만든 뒤 환경 준비는 지금까지 에이전트가 손으로 했습니다. 이 변경으로, 켠 저장소에서만 SAMSARA 가 승인한 setup 을 실행하고 끝날 때까지 기다립니다. 준비가 끝나고 소스 트리 무결성을 확인하기 전에는 before 증거와 구현 커밋이 막힙니다.
환경 관리는 Provider 계약과 분리된 새 모듈 `tools/shared/worktree-environment.mjs`(`setupEnvironment`, `teardownEnvironment`, `runApprovedHooks`)에 있습니다. Worktrunk 는 그대로 `--no-hooks` 로 부르고, hook 은 SAMSARA 가 자기 승인 기록으로 실행합니다(ADR-011 accepted).
기본값은 꺼짐입니다(`git.worktrunk.hooksEnabled`, `git.worktrunk.autoSetup` 모두 false, 정책 키). 꺼져 있으면 `worktree`·`guard` 출력과 before 캡처가 이전과 같습니다.

## 변경 전후 (재현)

같은 재현 스크립트([after/demo.sh](https://github.com/Mineru98/samsara/blob/main/.issue/211/evidence/after/demo.sh))를 임시 저장소와 가짜 HOME 으로 돌렸습니다. `.config/wt.toml` 에는 `pre-start`(1초 걸림)와 `post-start` 가 있고, 원본 체크아웃의 `node_modules/pkg/` 에는 `.env` 가 있습니다.

| 시나리오 | 전 | 후 |
| --- | --- | --- |
| `issue-start.mjs environment` | `알 수 없는 모드` exit 1 | 하위 명령 있음(준비·`--check`·`--approve-hook`·`--approve-cache`·`--teardown`) |
| 승인 없는 `pre-start` 로 `worktree` | 환경 준비 단계 없음 | **exit 9** `ENVIRONMENT_HOLD=HOOK_NOT_APPROVED`, hook 실행 안 됨 |
| 그 상태에서 before 캡처 | 제한 없음 | **exit 9** `BEFORE_BLOCKED=HOOK_NOT_APPROVED` |
| 그 상태에서 `guard` | `checks` 3개 | **exit 3** `environmentReady: false` |
| `environment.json` 이 깨진 상태에서 `guard` | - | **exit 3** `environmentReady: false`, 사유 `SETUP_UNKNOWN: <원인>`(스택 없음). `capture.mjs` 는 `BEFORE_BLOCKED=SETUP_UNKNOWN` |
| `environment --check --teardown` 등 배타 옵션 동시 지정, 값 없는 `--approve-hook` | - | **exit 1** 충돌 옵션·값 누락을 이름으로 알리고 아무것도 하지 않음 |
| 승인 뒤 준비가 도는 중 before 캡처 | 제한 없음 | **exit 9** `BEFORE_BLOCKED=SETUP_RUNNING` |
| 준비 완료 뒤 | - | `ENVIRONMENT=completed`, `BEFORE_GATE=ok` |
| `post-start` | - | 실행 안 함, `unsupported (hook-type-unverified)` |
| cache | - | `node_modules` 만 복사, `pkg/.env` 는 빠짐. `.issue` 승인은 exit 1 로 거부 |
| `--teardown` | - | `REMOVED=node_modules`. 원본은 그대로 |

원본은 [before/environment-absent.txt](https://github.com/Mineru98/samsara/blob/main/.issue/211/evidence/before/environment-absent.txt), [after/demo.txt](https://github.com/Mineru98/samsara/blob/main/.issue/211/evidence/after/demo.txt) 입니다.

## 완료 기준 대응

| 기준 | 확인 |
| --- | --- |
| T15 승인 안 된 hook 은 실행되지 않고 `HOOK_NOT_APPROVED` | 단위: 승인 없음, 같은 명령이 Worktrunk `approvals.toml` 에 있어도 실행 안 함, 승인 뒤 명령이 바뀌면 무효, 손으로 범위 밖 timeout 으로 바꾼 승인 무효. 통합: `worktree` exit 9 → `--approve-hook` → `environment` completed |
| T14 hook 실패 시 `HOOK_FAILED`, 구현 단계로 안 넘어감 | 단위: exit 3, 시간 초과(그룹째 정리), 로그 secret 가림. 통합: 재실행해도 매번 exit 9. guard `environmentReady=false` 로 무확인 커밋 차단 |
| T48 background hook 이 끝나기 전 before 차단 | 단위: hook 이 백그라운드 프로세스를 남기면 그 그룹만 정리하고 실패, 준비 중 `capture.mjs` 가 `BEFORE_BLOCKED=SETUP_RUNNING`, setup 프로세스가 SIGTERM 으로 끝나면 hook 그룹 정리 뒤 `SETUP_INTERRUPTED` |
| T49 cache 결과에 `.issue/`·secret 없음 | 단위·통합: allowlist 만 복사, 금지 이름(`.issue`·`.env*`·`.npmrc`·키·인증 파일)은 어느 깊이에서든 빠짐, 원본 밖 링크·워크트리 밖 대상·추적 파일·기존 경로는 건드리지 않음 |
| T63 Native Git hook·외부 실행 신뢰 경계 문서화·검증 | [15-environment-trust-boundary.md](https://github.com/Mineru98/samsara/blob/9d3aa84a4a5cc3d443eb07e8ae9341dec503a843/docs/architecture/0.4.0/15-environment-trust-boundary.md) 7절. 통합: `core.hooksPath` 의 `post-checkout` 과 smudge filter 가 native 생성 중 돌고 SAMSARA 는 끄지 않음(`core.hooksPath` 값 유지), 추적 파일을 바꾸면 `SOURCE_TREE_CHANGED`. submodule 은 git 2.43.0 `worktree add` 가 `submodule.recurse=true` 여도 채우지 않음을 실측 |
| 기능을 끈 상태(기본값)에서 기존 흐름 불변 | 통합 `#211 기본값(꺼짐)`: `wt.toml` hook 이 있어도 실행 안 함, `worktree` 키 3개, guard `checks` 키 3개, `BEFORE_GATE=ok`. 기존 T10·T01·T67 출력 비교 테스트 유지 |
| 기준선 Risk 매핑 R-24 | `--yes` 를 붙이지 않고 SAMSARA 승인(명령 sha256)만 인정. 09 R-24 완화 갱신 |

## 설계 결정

- 실행 순서는 설계 15.4 를 따릅니다: 워크트리 생성 → `.issue/<n>/` 복사 → 승인된 cache 복사 → 포트 할당 → 승인된 `pre-start` → hook 프로세스 그룹 종료 확인 → 소스 트리 무결성 → before 증거. 13 문서 Phase 2 행의 "setup 은 before 캡처 뒤에 돈다" 는 이슈 본문·15.4·T48 과 충돌해 바로잡았고, pure 를 "추적 소스 트리가 기준 커밋과 같다" 로 정의해 ADR-011 에 근거를 남겼습니다.
- 지원 hook 은 실측(04 매트릭스 `hook-control-yes`)으로 실행 시점을 확인한 `pre-start` 하나입니다. `post-start` 등은 실행하지 않고 보고만 합니다.
- 승인 기록은 `<git-common-dir>/samsara/environment-approvals.json` 입니다. 저장소 트리 밖이라 브랜치 내용으로 승인이 들어오지 않습니다. hook 종류·이름·명령 sha256·timeout(1ms~24시간)이 모두 맞아야 합니다. 준비 실행과 `--approve-hook` 은 이슈 워크트리 안에서만 합니다.
- "background 시작은 완료가 아니다" 는 프로세스 그룹으로 판정합니다. `sh` 가 끝난 뒤 0.5초 안에 그룹이 비지 않으면 `HOOK_FAILED (background-process)` 이고, 정리는 SAMSARA 가 띄운 그룹 id 하나에만 신호를 보냅니다.
- 환경 기록 `<worktree>/.issue/<n>/environment.json` 이 상태 기계(running → completed | failed → torn-down)입니다. before 차단(`capture.mjs`), `environment --check`, guard 가 같은 판정 `beforeEvidenceGate` 를 씁니다.
- 포트는 해시로 시작 위치만 정하고, 다른 워크트리 기록과 실제 bind 로 비어 있음을 확인합니다. DB·컨테이너는 hook 몫이며 `SAMSARA_ENV_ID=issue-<n>` 으로 이름을 나눕니다.
- 새 exit code 9 와 출력 키는 기능을 켠 저장소에서만 나옵니다. 02 계약 표, ADR-011, SKILL.md 5·6단계, `references/worktree.md`·`evidence-capture.md` 에 반영했습니다.

## 변경 파일

- `tools/shared/worktree-environment.mjs`: 환경 관리 모듈(신규). 사본은 빌드로 `skills/issue-{start,end}/scripts/` 에 생성
- `tools/shared/worktree-environment.test.mjs`: 단위 29건(1건 root 에서 skip)
- `tools/shared/capture.mjs`: before 경로면 `beforeEvidenceGate` 확인, `BEFORE_BLOCKED` · exit 9
- `tools/shared/issue-settings.mjs`: `git.worktrunk.hooksEnabled`·`autoSetup` (boolean, 기본 false, 정책 키)
- `skills/issue-start/scripts/issue-start.mjs`: `worktree` 뒤 자동 준비, `environment` 하위 명령(배타 옵션·값 누락 거부), guard `environmentReady`(읽기 실패는 `SETUP_UNKNOWN`)
- `skills/issue-start/scripts/issue-start-worktree.test.mjs`: `#211` 통합 9건(1건 `[real]` not-run)
- `scripts/build-shared-modules.mjs` 와 두 테스트: 새 공통 모듈 등록(16 sources, 58 copies)
- `skills/issue-start/SKILL.md`, `references/worktree.md`, `references/evidence-capture.md`: exit 9 대응과 환경 준비 절차
- `docs/architecture/0.4.0/15-environment-trust-boundary.md`(신규), `11-adr.md`(ADR-011 accepted, ADR-002 trade-off), `13-phase-acceptance-criteria.md`, `09-risk-register.md`, `02-existing-contract-inventory.md`, `README.md`
- `skills/*/contracts/issue-phase-capability-bundle-v1.json`: 빌드 재생성(82/82)

## 검증

- 전체 테스트 697건 중 689건 통과, 실패 0. skip 8건은 모두 Worktrunk(`wt`)가 이 기계에 없어 **not-run** 이고 통과로 세지 않았습니다(기준선 7건 + 새 `#211 [real]` 1건). 착수 전 기준선은 640건 중 633건 통과, skip 7. [before/baseline-tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/211/evidence/before/baseline-tests.txt), [after/full-suite.txt](https://github.com/Mineru98/samsara/blob/main/.issue/211/evidence/after/full-suite.txt), [after/environment-tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/211/evidence/after/environment-tests.txt)
- `scripts/check-shared.sh` 16 sources·58 copies 일치, `build-phase-capability-bundle.mjs --check` 82/82 일치
- 구현과 분리된 코드 리뷰를 6회 돌렸습니다(1차는 사용량 한도로 중단되어 다시 실행). critical·high 는 한 번도 없었고, medium 5건과 그에 붙은 low 일부(timeout 상한, 신호 종료 시 hook 그룹 고아, 주 체크아웃 실행, 준비 중 예외의 running 고착, 부분 복사, 워크트리 밖 링크로 쓰기, teardown 경로 재검증, torn-down 뒤 소유 승계)는 모두 이 이슈에서 고치고 회귀 테스트를 붙였습니다.
- 첫 리포트 뒤 검토에서 결함으로 판정된 두 건(guard 가 깨진 `environment.json` 에서 예외로 끝남, `environment` 배타 옵션을 조용히 하나만 실행)과 리뷰가 찾은 값 누락 옵션 무시를 `18d6422`·`7f46b81` 에서 고쳤습니다. 회귀 테스트는 수정 전 코드에서 실패하고 수정 후 통과하는 것을 확인했습니다. 최종 리뷰는 지적 0건입니다. [review.json](https://github.com/Mineru98/samsara/blob/main/.issue/211/evidence/review.json)
- 작업 중 main 에 #208 이 들어와 rebase 했습니다. 겹친 곳은 공통 모듈 목록 한 줄이었고 두 변경(`worktree-provider` 를 issue-merge 에, `worktree-environment` 를 issue-end 에)을 모두 살렸습니다.
- 다른 0.4.0 이슈와 문서 번호가 겹쳐 오케스트레이터 배정(14=#264, 15=#211, 16=#263)대로 신뢰 경계 문서를 `15-environment-trust-boundary.md` 로 옮기고 링크·번호를 고쳤습니다(`0819d50`, 동작 변화 없음).
- 화면 변경이 없어 증거는 캡처 대신 명령 출력입니다.
- **not-run**: 실제 Worktrunk 로 `wt.toml` 의 `pre-start` 가 SAMSARA 생성에서 돌지 않는지(`#211 [real]`), Git LFS 저장소, `post-start` 의 실제 실행 시점.

## 남은 이슈

완료 기준과 무관한 개선입니다.

- guard 는 `torn-down` 기록에서도 `environmentReady=false` 로 막습니다. teardown 은 정리 단계라 실제로 커밋이 막힐 일은 드물지만, 필요하면 torn-down 을 통과로 볼지 정해야 합니다.
- 준비 도중 SIGKILL 로 죽으면 그 실행이 복사한 cache 기록이 남지 않아 teardown 이 지우지 못합니다(워크트리 제거 때 함께 사라집니다).
- hook 출력은 메모리에 모았다가 끝날 때 로그로 씁니다. 신호로 끝나면 로그가 남지 않습니다.
- 문서 15 의 4절 "한계"(`setsid` 이탈, 명령이 부르는 스크립트 내용은 sha256 에 들지 않음, 사용자 환경변수 전달, 동시 시작의 짧은 경쟁 구간)는 설계상 남긴 한계입니다.
