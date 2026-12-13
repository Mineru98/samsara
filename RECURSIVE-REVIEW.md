# RECURSIVE-REVIEW.md — Self-Improving & Anti-Bloat Protocol for `REVIEW.md`

> **목적**: 머지된 PR, 리뷰 결함, 롤백 및 운영 장애에서 얻은 교훈을 `REVIEW.md`에 **재귀적으로 반영**하되, 문서가 무한정 비대해지지 않도록 **엄격한 용량 예산과 압축·가지치기 규칙**을 강제한다.
> **저장소 성격**: Claude Code·Codex 용 이슈 워크플로 플러그인이다. 공개 저장소이고, 스킬 Markdown 과 Node·셸·Python 스크립트가 사용자 컴퓨터에서 Git·GitHub 상태를 바꾼다. CI 는 없다.

---

## 1. 재귀 업데이트 트리거 (When to Run)

모든 PR마다 `REVIEW.md`를 수정하지 않는다. 아래 조건 중 **하나 이상**에 해당할 때만 갱신을 검토한다.

1. **반복·암묵지 결함 발견**: 리뷰 중 `CHANGES_REQUIRED` 또는 `BLOCK`이 발생했고, 그 원인이 코드만 봐서는 알 수 없는 도메인 암묵지·소비자 의존성·숨은 실패 조건이었던 경우
2. **`HIGH` 리스크 상향 또는 사용자 개입**: 위험 등급 분류가 빗나갔거나, 사용자가 `HIGH` PR 승인 과정에서 새로운 정책/경계 기준을 제시한 경우
3. **머지 후 장애 / 롤백 / Forward-Fix**: `STATE: merged` 이후 회귀, 롤백, 또는 긴급 수정 PR이 발생한 경우
4. **기존 규칙의 진부화(Stale)**: `REVIEW.md`에 적힌 경로, 테스트 커맨드, 제약이 실제 코드베이스와 어긋나거나 CI 도구로 대체된 경우
5. **등급 과잉(Over-classification)**: 최근 병합된 PR 20건 중 최신 Receipt가 `HIGH`인 비율이 40%를 넘거나(병합된 PR이 20건 미만이면 판단하지 않는다), 고위험 경계 표의 같은 행 때문에 `HIGH`가 된 PR이 연속 3건 사용자에게 수정 요청 없이 승인된 경우. 그 행의 하한을 내리거나 "HIGH가 되는 조건"을 좁힌다.
6. **후속 이슈 증식**: 같은 종류의 리뷰 지적이 후속 이슈 3건 이상으로 이어졌거나, 한 PR의 리뷰가 3회차까지 `PASS`를 받지 못한 경우. 암묵지라면 규칙이나 테스트로 올리고, 아니라면 `REVIEW.md` 6·7절에 "이슈로 만들 필요 없는 지적"으로 추가한다.

이 저장소의 갱신 신호는 다음과 같다.

- GitHub Actions 워크플로가 새로 생긴 경우. §1·§5 의 "CI 없음" 서술과 자동 차단되는 항목을 정리한다.
- ADR 이 추가되거나 대체된 경우(`docs/architecture/0.4.0/11-adr.md`, `docs/architecture/0.4.0/adr/`)
- `scripts/release-check.sh` 의 검사 항목, `scripts/build-shared-modules.mjs` 의 `SHARED_MODULES`, `scripts/build-skill-agents.mjs` 의 역할 목록이 바뀐 경우
- 새 스킬, 새 CLI 진입점, 새 hook, 새 phase 계약 버전이 추가된 경우
- 지원 호스트나 플랫폼이 바뀐 경우(`.claude-plugin/`, `.codex-plugin/`, `docs/platforms.md`)
- 릴리즈 뒤 설치본에서만 드러난 결함이 수정된 경우

**갱신 금지 대상**: 단순 오탈자, 일회성 실수, 이미 Linter/Typecheck/CI가 자동으로 차단하는 규칙은 `REVIEW.md`에 추가하지 않는다.

---

## 2. 무한 증식 방지 및 압축 규약 (Anti-Bloat Rules)

`REVIEW.md`는 매 리뷰마다 컨텍스트 윈도우에 로드되므로 **작고 날카로워야 한다**.

| 규약 | 강제 기준 |
| :--- | :--- |
| **1. 하드 용량 상한 (Hard Cap)** | `REVIEW.md`는 **최대 180줄 / 8,000자**를 초과할 수 없다. 추가 후 85%(약 153줄)를 넘기면 반드시 압축(Compaction)을 먼저 수행한다. |
| **2. 로그식 나열 금지 (Merge & Generalize)** | PR 번호나 날짜별 일기를 계속 덧붙이지 않는다. 동일한 근본 원인을 가진 2개 이상의 사례는 **1개의 일반화된 불변식(Invariant)**으로 병합한다. |
| **3. 도구 이관 및 삭제 (Promote to CI & Prune)** | `REVIEW.md`의 규칙이 Linter, 타입 시스템, 단위/통합 테스트, GitHub Actions 등 **결정론적 코드로 강제되기 시작했다면 즉시 `REVIEW.md`에서 삭제**한다. 이 저장소에는 CI·린터·타입체크가 없다. 테스트와 `scripts/release-check.sh`(전체 회귀, `check-shared`, capability bundle, platform table, `verify-distribution`)는 사람이나 릴리즈 흐름이 실행할 때만 막는다. 이 검사가 잡는 규칙은 §4 에서 지우고, 실행 커맨드는 §5 에 남긴다. 스킬 스크립트의 게이트는 스크립트를 거치지 않는 PR 병합을 대신 검사하지 않는다. |
| **4. 경로·커맨드 실존 검증 (Decay Check)** | 저장소에서 삭제되거나 이름이 바뀐 파일 경로·테스트 커맨드·모듈을 가리키는 규칙은 정리하거나 최신 경로로 치환한다. |
| **5. 한 줄 압축 포맷** | 새 암묵지 항목은 `[대상/패턴] → [실패 조건/근거] → [필수 규칙]` 형태의 **단일 불릿**으로 작성한다. |

---

## 3. 재귀 개선 실행 절차 (Execution Loop)

트리거 조건 충족 시 다음 순서로 `REVIEW.md`를 갱신한다. 리뷰 에이전트(Dots)는 갱신 신호와 근거를 Receipt의 `NEXT`로 전달하고, 파일 수정과 PR 작성은 Orchestrator가 한다.

1. **신호 수집 (Collect)**:
   - 최근 머지된 PR의 diff, `<!-- dots:review -->` 지적 사항, `<!-- orchestrator:state -->` 메모, 머지 후 Incident/Fix PR을 확인한다.
   - `git log -E --grep='^(fix|revert|hotfix)'` 로 반복 수정 지점을 찾는다. 생성물인 capability bundle 의 변경 횟수는 근거로 세지 않는다.
   - GitHub 이슈, `.issue/*/evidence/**` 의 리뷰 결과와 리포트, GitHub 릴리즈 노트를 읽는다.
   - `docs/architecture/0.4.0/09-risk-register.md`, ADR, `docs/platforms.md` 를 대조한다. 시점 기록이므로 현재 코드에서 다시 확인한 것만 옮긴다.
   - 트리거 5·6은 숫자로 판단한다. `gh pr list --state merged --limit 20 --json number,comments`로 PR마다 마지막 `<!-- dots:review -->`의 `RISK`와 `ROUND`를 세고, 리뷰 지적을 옮겨 만든 열린 후속 이슈("후속", "FOLLOW_UP" 같은 이관 표기가 있는 이슈)를 센다. 측정값은 갱신 PR 본문에 적는다.
2. **암묵지 필터링 (Filter)**:
   - *"이 교훈은 코드만 읽어서는 알 수 없고, 현재 CI가 자동으로 잡지 못하는가?"* → **아니오**면 즉시 중단한다.
3. **병합 및 재구성 (Synthesize & Compact)**:
   - 기존 `REVIEW.md` 섹션(고위험 경계 표, 설계 불변식, 알려진 장애 패턴, 검증 매트릭스) 중 가장 적절한 위치에 병합한다.
   - 중복 표현 제거, 유사 규칙 통합, CI로 이관된 항목 삭제를 통해 **총 줄 수 ≤ 180줄**을 맞춘다.
4. **무결성 검증 (Verify)**:
   - `REVIEW.md` 내 언급된 모든 파일 경로와 테스트 커맨드가 현재 저장소에 실제로 존재하는지 확인한다. 저장소 루트에서 아래를 실행한다.
     - 용량: `python3 -I -c "s=open('REVIEW.md',encoding='utf-8').read(); print(len(s.splitlines()), len(s))"`
     - 경로: 경로·glob 마다 `git ls-files -- '<경로>'`. 출력이 비면 낡은 참조다.
     - 커맨드: 대상 스크립트가 `git ls-files` 에 있는지 확인한다. 하위 명령은 그 스크립트의 `--help` 로 대조한다.
     - 생성물 정합성: `sh scripts/check-shared.sh`, `node scripts/build-phase-capability-bundle.mjs --check`
   - 하단 `<!-- review:meta -->`의 `LAST_COMPACTED`와 `CYCLE`을 갱신한다.
5. **안전한 반영 (Commit / PR)**:
   - 변경사항이 단순 규칙/문서 보완이면 `LOW`, 고위험 경계(`HIGH` 판정 기준)를 변경하는 경우에는 `MID` 이상 PR로 올려 [dots-review-ops PROMPT.md](https://github.com/Mineru98/dots-review-ops/blob/main/PROMPT.md)의 Review Receipt 규약을 거쳐 병합한다.
   - 고위험 경계 표의 하한을 내리거나 "HIGH가 되는 조건"을 좁히는 갱신은 리뷰 기준을 완화하는 정책 변경이다. Risk와 무관하게 트리거 5의 수치와 함께 사용자 확인을 받은 뒤 병합한다.

---

## 4. 압축 자가 점검 체크리스트

`REVIEW.md`를 수정하는 PR/커밋은 아래 항목을 모두 통과해야 한다.

- [ ] 총 줄 수가 **180줄 이하**, 총 글자 수가 **8,000자 이하**인가?
- [ ] "깨끗한 코드를 작성하라" 같은 모호한 일반론이 아니라 **구체적 실패 조건과 검증 방법**이 적혀 있는가?
- [ ] CI/Linter가 이미 잡는 항목이 중복 기재되어 있지 않은가?
- [ ] 참조하는 경로·스크립트·테스트 커맨드가 현재 HEAD에서 유효한가?
- [ ] 공개해도 되는 내용인가? 비밀값, 개인정보, 로컬 경로, 아직 고치지 않은 약점의 재현 방법이 없어야 한다.
- [ ] 공통 모듈과 에이전트 규칙이 스킬별 사본이 아니라 원본(`tools/shared/`, `agents/`)을 가리키는가?
- [ ] 고위험 경계 표의 모든 행에 "HIGH가 되는 조건"이 적혀 있고, 하한이 `HIGH`인 행에는 그 이유가 적혀 있는가?
- [ ] 이번 갱신이 등급이나 규칙을 올리기만 했다면, 내려야 할 행이 없는지 트리거 5의 수치로 확인했는가?
