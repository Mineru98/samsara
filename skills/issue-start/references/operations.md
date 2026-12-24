# issue-start 단계별 세부 (원문 이동)

`SKILL.md` 의 상태 조회·0~4단계에서 옮긴 원문이다. 커밋·push·게시·승인 조건은 SKILL.md 본문에 있다.

# 상태 조회

진행 중·중단된 작업, 남은 lock, scheduler, agent 대응은 `node <skill>/scripts/issue-start.mjs operations|worktrees|locks|queue|agents|doctor [--json]` 로 본다.
완료율과 이슈별 막힌 이유를 표 한 장으로 보려면 `progress <n>...|--version <X.Y.Z> [--json]` 을 쓴다.
이슈 묶음 하나를 의존 그래프와 함께 한 번에 보려면 `overview <n>... [--mermaid] [--offline] [--json]` 을 쓴다.
읽기 전용이고 승인 근거가 아니다. 명령·JSON 구조·복구 안내는 `references/observe.md`.
`worktree` 가 exit 7(`RECOVERY_HOLD`)로 멈추면 `operations` 로 기록과 분류를 먼저 본다.


## 0단계 — provider 별 인증

```text
provider.type = github   gh 인증. 실패하면 `gh-setup` 스킬로 설치·로그인을 끝낸 뒤 이어서 진행
provider.type = jira     ~/.issue/settings.json 의 provider.jira + tokenEnv 환경변수
```

PR 은 트래커와 무관하게 GitHub 에 올라간다. Jira 를 쓰더라도 `gh` 로그인은 여전히 필요하다.

## 1단계 — TodoWrite 항목

```text
1.  인자 분기 및 전제 확인
2.  이슈 수집 (본문·코멘트·이미지)
3.  작업 성격 판정
4.  코드베이스 대조 분석 + plan.md
5.  워크트리 생성
6.  before 증거 캡처 (pure 상태)
7.  구현
8.  작업 트리 커밋
8.5 코드 리뷰 (issue-review)
9.  after 증거 캡처 (바운딩 박스 포함)
10. 증거를 기본 브랜치에 미러 커밋·푸시
11. 이슈에 전후 리포트 코멘트
12. 메인 체크아웃의 기본 브랜치 최신화
13. 다음 행동 선택
```

## 2단계 — 진행 상태 라벨

수집에 성공하면 스크립트가 진행 상태 라벨을 `status:plan` 으로 옮긴다(출력의 `STATUS=`).
이슈를 잡았다는 신호이므로 별도 호출이 필요 없다. 막으려면 `--no-status`.
GitHub 이슈 상태도 함께 Todo 로 맞춘다(워크트리 생성 뒤에는 In progress). stderr 에 `! GitHub 이슈 상태를 맞추지 못했다` 가 나와도 라벨은 옮겨졌으므로 계속 진행한다.

## 2단계 — 착수 게이트

`fetch`·`worktree`·`gate` 가 같은 판정(`issue-relations.mjs` `evaluateGate`, ADR-020)을 트래커 실시간 조회로 한다. `worktree` 는 `fetch` 가 저장한 `issue.json` 본문을 쓰지 않는다.

```bash
node <skill>/scripts/issue-start.mjs gate {issue_number}   # GATE=ready|blocked|unverified · GATE_REASONS=… · ready 가 아니면 exit 2
```

원판정이 계약 검증을 통과하고 저장됐으면 stderr에 `GATE_RECORDED=true`를 출력한다. 검증 실패로 `unverified` 대체본을 저장한 경우, 기록 쓰기 실패, `fetch`·`worktree`의 `--dry-run`, 기록하지 않는 재진입은 `GATE_RECORDED=false`다. 대체본 저장 후에는 실패로 종료한다. 이 값은 착수 허용 여부가 아니다. 다른 대상의 판정도 기록하지만 착수는 막는다.

```text
BLOCKED_BY           본문 `## 선행 이슈` ∪ Blocked by 중 끝나지 않은 것(닫힘 또는 status:close 가 끝남, 다른 저장소는 닫힘만)
HAS_OPEN_SUB_ISSUES  열린 sub-issue 가 남은 상위 이슈
PARENT_BLOCKED       조상 이슈가 BLOCKED_BY (그 조상의 하위 이슈끼리 건 의존은 상속하지 않는다)
PARENT_CLOSED        조상 이슈가 닫혔다            — 넘길 수 없다
ISSUE_CLOSED         이 이슈가 닫혔다              — 넘길 수 없다
UNVERIFIED           조회 실패 · 목록 잘림 · gh 2.94.0 미만 · 판정 대상(origin·트래커)이 현재와 다르거나 확인 불가(이것은 넘길 수 없다)
```

막히면 사유를 보고하고 AskUserQuestion 으로 묻는다(선행을 먼저 끝내기 / 병행 착수 / 중단). 병행 착수를 고르면 `fetch`·`worktree` 에 `--allow-pending-predecessors` 를 붙인다. 넘긴 사유는 `<git-common-dir>/samsara/gates/<n>.json` 의 `bypassed` 에 남는다. 관계 필드가 없는 GHES 는 본문 선행만 판정하고 경고한다. Jira 는 본문 선행만 본다.

## 3단계 — 판정 신호

```text
frontend 신호   스크린샷 첨부, "화면/버튼/레이아웃/깨짐/반응형", 라벨 ui·design·frontend
backend 신호    "느림/타임아웃/500/중복/정합성/쿼리", 라벨 api·performance·backend·db
both            사용자 플로우 전체를 다루거나 API 계약 변경이 화면에 영향
neither         문서·설정만 바뀜 — 캡처 대신 변경 근거를 글로 남긴다
```

## 4단계 계획 문서 구성


1. **이슈 요약** — 문제 / 요구사항 / 완료 기준 (이미지에서 읽어낸 내용 포함)
2. **원인 가설** — 근거가 되는 `path:line`
3. **작업 계획** — 순서 있는 변경 목록, 파일 단위
4. **검증 방법** — 저장소의 실제 스크립트를 확인해 명령을 특정
5. **증거 계획** — 캡처할 URL·상태·뷰포트, 박스를 그릴 셀렉터, 백엔드면 측정 지표와 명령
6. **미해결 질문** — 제품 결정이 필요하면 AskUserQuestion
