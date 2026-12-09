## 작업 요약

`watchdog.sh` 의 GitHub 조회(`check_issues`, 선행 이슈 게이트, `check_prs`, `check_repo`)를 `gh issue/pr/release/run`(GraphQL)에서 `gh api repos/{owner}/{repo}/...`(REST)로 바꿨습니다. GraphQL 한도가 소진돼도 조회가 이어지므로, 끝난 배치를 완료로 확정하지 못하거나 오케스트레이터를 거짓 경보로 깨우는 일이 없어집니다. 출력 형식은 그대로입니다.

- 이슈 목록: `issues?labels=&state=all`(PR 은 `pull_request` 키로 거르고 state 는 대문자로 맞춤). 응답의 본문·라벨·관계 요약을 한 회차 캐시에 두어 이슈별 추가 조회를 없앴습니다. 목록에 없는 추적 이슈와 배치 밖 선행만 `issues/<n>` 으로 따로 읽습니다(404·410 은 `MISSING`).
- 관계: 이슈 응답의 요약(`parent_issue_url`, `sub_issues_summary`, `issue_dependencies_summary`)이 가리킬 때만 `parent`·`sub_issues`·`dependencies/blocked_by`·`dependencies/blocking` 을 읽어 `deps --facts` 가 받던 모양으로 조립합니다.
- PR: `pulls?state=open` → 번호별 `pulls/<n>`(`mergeable`·`mergeable_state`) → `commits/<sha>/check-runs`·`status` 로 같은 tsv 칸을 만듭니다. 최근 merge 는 `pulls?state=closed` 에서 `merged_at` 이 있는 것, CI 는 `actions/runs`, 릴리즈는 `releases/tags/v<버전>` 입니다.

## 비교

실제 저장소(`--issues 519,504 --rounds 1`, 가짜 herdr·호출 기록용 gh 래퍼)에서 1회 점검한 결과입니다.

| 지표 | 전 | 후 |
| --- | ---: | ---: |
| gh 호출 수 (열린 PR 2개) | 39 (전부 GraphQL) | 29 (전부 REST) |
| 그중 GraphQL 하위 명령(`issue`·`pr`·`run`·`release`) | 39 | **0** |
| 열린 PR 4개일 때 gh 호출 수 | 미측정 (같은 시점에 PR 2개만 있었음) | 35 |
| 열린 PR 하나 추가당 호출 | 목록 1회에 포함 | **+3 (REST)** |
| watchdog 테스트 | 29/29 통과 | 31/31 통과 |

`상태 서명`·`origin/main` 해시·그 사이 새로 열린 PR 을 뺀 `status.txt` 는 전/후가 같습니다(배치 이슈, 선행 대기 `#518 ← #493`, 열린 PR 줄, 최근 merge 15개와 순서, 릴리즈 줄). 원본은 `.issue/519/evidence/before/`, `after/` 의 `live-status.txt`, `live-gh-calls.txt`, `test.txt` 입니다. PR 2개 기준 호출 기록은 `after/live-gh-calls-2pr.txt` 입니다.

## 변경 파일

- `skills/issue-watch/scripts/watchdog.sh` — REST 조회(`rest`, `pyjson`, `issue_json` 도우미와 위 5개 조회)
- `skills/issue-watch/scripts/watchdog.test.mjs` — 가짜 gh 가 REST 응답 모양(소문자 state, PR 섞인 목록, `mergeable_state`, 이어 붙은 페이지)으로 답하도록 교체. `issue/pr/run/release` 하위 명령은 실패시키고, 그 호출이 0건임과 GraphQL 가 막혀도 `DONE` 을 쓰는 회귀 테스트, 페이지 이어 붙임 테스트를 추가
- `skills/issue-watch/scripts/watchdog-integration.test.mjs` — 가짜 gh 에 REST 경로(관계 요약·하위 조회 포함)를 추가하고, 이슈를 한 회차에 한 번만 읽는지 단언
- `skills/issue-watch/SKILL.md` — 조회가 REST 임을 반영

## 검증

- `node --test skills/issue-watch/scripts/watchdog.test.mjs skills/issue-watch/scripts/watchdog-integration.test.mjs` 31/31 통과(`after/test.txt`)
- 신규 회귀 테스트는 변경 전 `watchdog.sh` 에서 실패하고 변경 후 통과함을 확인했습니다.
- `scripts/external-calls`, `skill-size`, `cli-usage`, `security-secrets`, `attribution` 테스트 49/49 통과
- 코드 리뷰(`issue-review`) 2회: critical 0 · high 0 · medium 0 · low 1 (`review.json`). 첫 리뷰의 `parent_issue_url` 누락 우려는 부모가 있는 #484(상위 #485)로 실측해 목록 응답에도 키가 있음(부모가 없을 때만 생략)을 확인했습니다.
- 변경 후 GraphQL 한도와 무관하게 `조회 오류: 없음` 으로 1회 점검이 끝났습니다.

## 남은 이슈

- 호출량: REST 로 바꾸면 열린 PR 마다 호출이 3회씩 늘어납니다. 측정은 PR 2개 29회, PR 4개 35회이고, 같은 증가율로 외삽하면 PR 11개 배치는 회차당 약 55회, 30초 간격이면 시간당 약 6,600건으로 core 한도(5,000/시간, 오케스트레이터·에이전트와 공유)를 넘습니다. PR 이 많은 배치에서는 `--interval` 을 60초 이상으로 늘려 써야 하고, `pulls/<n>`·체크 조회를 줄이는 방법(조건부 요청 등)은 후속 과제입니다. 이번 범위에서는 기본 간격을 바꾸지 않았습니다.
- `pulls?state=closed` 를 최근 갱신순으로 100건 받아 `merged_at` 이 있는 것을 번호 내림차순 15개로 고르므로, 이전(merged 상태 생성순 15개)과 드물게 순서·구성이 다를 수 있습니다(low).
- `pyjson` 은 응답을 읽지 못한 사유를 남기지 않습니다. 필드가 달라져 실패하면 `조회 오류` 로만 보입니다(low).
- 테스트 스텁이 combined status 의 `statuses`·관계 하위 조회를 여러 페이지로 나누지 않습니다. 같은 `pyjson` 경로를 쓰므로 위험은 낮습니다(low, 리뷰 지적).
- 범위 밖: `issue-merge.mjs`, issue-start/end 의 코멘트·라벨·PR 생성의 GraphQL 의존은 그대로입니다. 상위 이슈 #504 에서 다룹니다.
