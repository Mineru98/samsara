# REVIEW.md — Repository Tacit Knowledge & Review Context

> **목적**: 코드만 읽어서는 알 수 없는 이 저장소의 **암묵지(장애 패턴, 고위험 경계, 설계 불변식, 필수 도메인 검증)**를 리뷰 에이전트(GPT Dots)와 개발자에게 제공한다.
> **예산(Compactness Budget)**: 최대 **180줄 / 8,000자 이하** 유지. 이 파일은 `RECURSIVE-REVIEW.md` 규약에 따라 재귀적으로 병합·압축·가지치기된다.

---

## 1. 리뷰 우선순위 (Review Order)

1. **의도 (Intent)**: PR 요약이 "무엇을 왜 지금 바꾸는지" 명확히 설명하는가?
2. **필요성 (Necessity)**: 문제 해결에 꼭 필요한 변경만 포함했는가? 불필요한 범위 확장은 없는가?
3. **설계 (Design)**: 기존 아키텍처와 인터페이스를 존중하는가? 임시방편("반창고 코드")으로 구조를 훼손하지 않는가?
4. **소비자 및 실패 조건 (Consumers & Failure Modes)**: 변경 대상의 호출처(consumers), 경계 조건, 롤백/복구 가능성을 확인했는가?
5. **검증 (Verification)**: GitHub CI 및 도메인 필수 테스트가 실제 실행·통과되었는가?

이 저장소에서 먼저 볼 것:
- CI 가 없다. check 0건은 통과 근거가 아니니 §5 를 확인한다.
- 저장소 트리가 곧 플러그인 설치본이다.
- 스킬 Markdown 은 에이전트의 실행 절차다. 문서 변경도 동작 변경이다.

---

## 2. 고위험 경계 및 Blast Radius 매핑

아래 영역을 건드리는 변경은 코드 줄 수와 무관하게 하한 이상으로 판정하고 필수 확인까지 깊게 리뷰한다. 경로는 어디를 깊게 볼지를 알려 줄 뿐이고, `HIGH`는 **"HIGH가 되는 조건"** 열에 해당할 때 판정한다(dots-review-ops `PROMPT.md` 5절). 하한이 `HIGH`인 행은 실질 변경이 곧 그 조건에 해당하는 경우에만 두고, 이유를 조건 열에 적는다.

| 영역 / 경로 패턴 | 위험 사유 | 하한 | HIGH가 되는 조건 | 필수 확인 사항 |
| :--- | :--- | :--- | :--- | :--- |
| `skills/issue-merge/scripts/issue-merge*.mjs`, `tools/shared/worktree-provider.mjs` | merge·close, 워크트리·브랜치 삭제 | `MID` | merge·close·삭제 대상 판정, 승인 검증·head 고정 조건 변경 | 승인 검증·head 고정, 재실행 경로 |
| `tools/shared/issue-common.mjs`, `tools/shared/commit-check.mjs`, `tools/shared/issue-redact*` | 커밋·push, 비밀값 가림 | `MID` | push 대상 브랜치 결정 변경, 비밀값 가림 범위가 줄어듦 | push 대상 브랜치, `scripts/evidence-push-guard.test.mjs`, `scripts/security-secrets.test.mjs` |
| `hooks/**`, `tools/shared/worktree-environment.mjs` | 사용자 컴퓨터의 명령 실행·차단 | `MID` | 실행하는 명령 범위가 넓어지거나 차단·timeout 조건이 약해짐 | 실행 명령 범위, 사용자 승인, timeout |
| `tools/issue-ontology/**`, `tools/shared/issue-ontology.mjs`, `tools/shared/issue-relations.mjs` | 착수·PR·merge 게이트 | `MID` | 게이트 위반·조회 실패가 통과로 바뀜 | 위반·조회 실패가 막히는지 |
| `.claude-plugin/*.json`, `.codex-plugin/plugin.json`, `.agents/plugins/marketplace.json`, `skills/issue-version/scripts/issue-version.mjs` | 설치, 태그·릴리즈 | `MID` | 설치 대상·권한, 태그·릴리즈 생성 방식 변경(버전 값만 올리면 `LOW`) | `node scripts/verify-distribution.mjs` |
| `skills/*/SKILL.md`, `skills/*/references/**`, `agents/**` | 에이전트가 따르는 절차 | `MID` | 확인 없이 하는 일이 늘어남 | 실제 명령·옵션·exit 와 일치 |
| `skills/*/contracts/*-phase-api-v1.json`, `skills/*/schemas/issue-phase/*` | phase 계약 소비자 | `MID` | phase 계약 호환이 깨짐 | 버전 유지 가능 여부, phase 테스트 |
| `tools/shared/issue-lock.mjs`, `tools/shared/issue-journal.mjs`, `tools/shared/issue-recovery.mjs`, `tools/shared/issue-settings.mjs` | 동시 실행·복구·설정 보존 | `MID` | 설정 신뢰 정책 변경 | 중단·병렬 실행, 기존 키 보존 |

---

## 3. 설계 불변식 (Architecture & Contract Invariants)

- **공통 모듈 원본**: `tools/shared/` 만 고친다. `skills/*/scripts/*` 의 같은 이름 파일은 `scripts/build-shared-modules.mjs` 산출물이다. 대상은 `SHARED_MODULES` 에 등록한다.
- **스킬 단독 설치**: 스크립트는 자기 스킬 폴더 밖을 import 하지 않는다. 플러그인에는 `npm install` 단계가 없다.
- **에이전트 사본**: `agents/*.toml` 이 `skills/*/agents/roles/*.toml` 의 원본이다. `agents/claude/*.md` 와 `agents/*.md` 는 `model` 줄만 다르다. 지시 본문은 toml 과 같다.
- **생성물**: `skills/*/contracts/issue-phase-capability-bundle-v1.json` 은 손으로 고치거나 충돌을 풀지 않는다. `scripts/build-phase-capability-bundle.mjs` 로 다시 만든다.
- **Fail-closed**: 착수·merge·push 판정에서 확인하지 못한 상태는 통과가 아니다(`docs/architecture/0.4.0/adr/*.md`).
- **정본**: 판정은 실제 Git·GitHub 상태로 한다. Journal 은 의도와 진행의 기록이다.
- **설정 신뢰**: `git.worktrunk.hooksEnabled`·`autoSetup` 의 `true`는 사용자 설정에서만 받는다. 저장소 설정은 커밋으로 들어오는 입력이다.
- **CLI 계약**: 스킬은 stdout `KEY=VALUE`·JSON 과 exit code 로 분기한다. 호출 문서를 함께 바꾼다. 출력 규칙: `docs/architecture/0.4.0/19-error-code-map.md`.
- **단일 판정**: 착수 가능 여부는 `tools/shared/issue-relations.mjs` 하나로 판정한다.

---

## 4. 알려진 장애 패턴 및 암묵지 (Known Incident Patterns)

> **작성 규칙**: `[패턴/대상] → [원인/실패 조건] → [필수 규칙]` 한 줄. CI/린터가 자동 차단하는 항목은 삭제한다.

- [PR 본문·커밋 메시지] → `Closes #N` 류는 통합 테스트 전에 이슈를 닫고, AI attribution 줄은 금지다(`skills/issue-merge/references/verify-and-close.md`) → 둘 다 넣지 않는다.
- [`gh`·`curl` 조회] → 실패·시간 초과·잘린 목록·이상 응답을 "없음"으로 읽으면 오진행한다(#353, ADR-020) → 실패로 구분한다.
- [원격 쓰기] → 시간 초과 뒤 재전송은 중복을 만들 수 있다(#353) → 원격 상태를 확인한 뒤 재시도한다.
- [merge·close·관계 연결 재실행] → 새 기록이 앞선 실패를 가리거나 중간부터 잇지 못했다(#344, #379, `3ee8ea7`) → 중단 뒤 재실행 시나리오를 테스트한다.
- [의존·상위 관계] → 따로 검사하면 얽힌 순환·교착을 놓친다(`3ee8ea7`, `75e4d4e`, `de4866e`) → 합친 그래프로 간접·외부 이슈까지 검사한다.
- [이슈 본문 Markdown 파싱] → 코드 펜스·인용·중첩 목록 맥락의 오판이 반복됐다(#448, `2b42bed`, `3a4c7f1`) → 맥락별로 테스트하고, 해석 못 한 참조는 거부한다.
- [Git 공용 디렉터리] → 워크트리 생성·삭제·fetch 가 겹치면 실패한다(#263, #320, #333) → 변경은 `git-admin` lock 안에서, 밖의 목록 조회는 `tools/shared/issue-lock.mjs` 의 `readWorktreeList` 로 한다.
- [`gh-setup` 다중 구현] → `skills/gh-setup/scripts/gh-env.mjs` 와 `skills/gh-setup/scripts/gh_env.py` 의 동작·문구가 반복해서 어긋났다(#393, #399, #419) → 두 구현과 테스트를 함께 바꾼다. `skills/gh-setup/scripts/gh-env.sh`·`skills/gh-setup/scripts/gh-env.ps1` 폴백은 기존 설정을 덮지 않는다.
- [스크립트 진입점 판정] → symlink 경로(macOS 임시 폴더)에서 본문을 건너뛰고 exit 0 으로 끝났다(`9858dbf`) → 양쪽을 realpath 로 비교한다.
- [새 CLI·옵션] → 값 옵션이 다음 옵션을 삼킨 적이 있고(#389), `scripts/cli-usage.test.mjs` 의 대상 목록은 수동이다 → 새 진입점·옵션을 테스트에 추가한다.
- [오류 메시지의 외부 출력·받은 값] → 토큰이 섞일 수 있다(#387, #392) → `tools/shared/issue-redact.mjs` 를 거쳐 낸다.
- [`.issue/*/evidence/**`] → 커밋되며 플러그인 설치본에도 들어간다(`docs/platforms.md`) → 비밀값·개인정보·로컬 경로를 담지 않는다.

---

## 5. 필수 검증 및 도메인 테스트 매트릭스

린터·타입체크·PR 템플릿도 없다. 루트에서 실행해 PR 본문에 결과·skip 사유를 남긴다.

| 변경 영역 | 커맨드 |
| :--- | :--- |
| 모든 스크립트 | 대응 테스트 `node --test <파일>` |
| `tools/shared/**` | `node scripts/build-shared-modules.mjs` → `sh scripts/check-shared.sh` |
| `agents/**` | `node scripts/build-skill-agents.mjs` → `node --test scripts/agent-copies.test.mjs` |
| start·end·merge 의 스크립트·SKILL·references·계약, 공통 모듈 | `node scripts/build-phase-capability-bundle.mjs` → 같은 커맨드에 `--check` |
| CLI 인자·출력 | `node --test scripts/cli-usage.test.mjs` |
| `skills/*/SKILL.md` | `node --test scripts/skill-size.test.mjs` |
| merge·cleanup | `node --test skills/issue-merge/scripts/*.test.mjs` |
| 게이트 | `node --test tools/issue-ontology/ontology.test.mjs tools/shared/issue-relations.test.mjs` |
| `hooks/**` | `node --test hooks/check-cli.test.mjs skills/issue-create/scripts/issue-create.test.mjs` |
| `skills/gh-setup/**` | `node --test skills/gh-setup/scripts/gh-env.test.mjs` (skip 확인) |
| 매니페스트·설치 구조 | 커밋 후 `node scripts/verify-distribution.mjs` |
| 릴리즈 | `sh scripts/release-check.sh` (전체 회귀·배포 검사) |

- `scripts/verify-distribution.mjs` 와 `scripts/platform-table.mjs --check` 는 커밋된 `HEAD` 를 본다. 미커밋 수정은 검증하지 않는다.
- 검사 기준은 Linux 다. macOS 실패는 `docs/platforms.md` 기록과 대조한다. Windows 저장소 검사는 미지원이다.
- **임의 실행 금지**: `skills/issue-create/scripts/issue-create.mjs` 의 `create`, `skills/issue-plan/scripts/issue-plan.mjs` 의 `register`·`project`·`sync`, `skills/issue-merge/scripts/issue-merge.mjs` 의 `merge`·`close`·`cleanup`, `skills/issue-version/scripts/issue-version.mjs` 의 `pr`·`release`·`run`·`cleanup`·`after <버전>`, `skills/gh-setup/scripts/gh-env.sh` 의 `install`. 실제 GitHub·사용자 환경을 바꾼다.
- `--check` 없는 `scripts/platform-table.mjs` 는 `docs/platforms.md` 를 덮어쓴다.
- 유료·외부 환경이 필요하면 사용자에게 선택을 요청한다.

---

## 6. 리뷰 노이즈 방지 (Do Not Block On)

- 스타일·들여쓰기, 커밋의 한영 혼용.
- 기능·보안·회귀와 무관한 취향성 리팩토링은 `INFO`로만 남기고 `PASS`를 막지 않는다.
- 스킬별 사본 중복과 번들의 sha256 변화(의도된 구조).
- `docs(issue-N)` 증거 커밋의 기본 브랜치 직접 반영(의도된 흐름, 내용만 확인).
- 릴리즈가 아닌 PR 의 낡은 `docs/platforms.md` 저장소 검사 행(`INFO`).
- `docs/architecture/0.4.0/**` 분석 문서의 옛 줄 번호·상태(시점 기록).


---

## 7. 후속 이슈와 검증 불가 항목 (Do Not Spawn)

- `MINOR`·`INFO`는 Receipt에만 남긴다. 후속 이슈는 이번 diff가 만들지 않았고 PR 범위 밖이라 이월한 `MAJOR`(`FOLLOW_UP`)로만 만들고, 라벨은 다음 패치 버전이다.
- 실기기 확인, 저장소 설정 변경, 운영 DB 측정처럼 에이전트가 수행할 수 없는 확인은 결함이 아니다. `EVIDENCE`에 "미검증: <항목>"으로 적고 이를 이유로 `CHANGES_REQUIRED`를 내지 않는다. 그 확인이 이슈 완료 조건이면 Orchestrator가 그 이슈에 `needs:user`를 붙이고, 새 이슈는 만들지 않는다.

---

<!-- review:meta
LAST_COMPACTED: 2026-12-13
CYCLE: 1
LINE_BUDGET: 180
-->
